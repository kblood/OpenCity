#!/usr/bin/env node
// U1 (OpenCityUnity): the browser minimap's base layer as a north-up PNG at a known scale, for the Unity top-down overlay check
// (docs/SLICE_PLAN.md U1: "a top-down screenshot overlays the browser minimap within 0.5 m").
//
//   node tools/city-minimap.mjs --rect=-24,-24,616,524 --ppm 8 --out test-results/city-minimap/ledger.png
//
// It runs the game's own `drawRealBase` (src/game/navigation/real-map.js) on the real city, into a small software canvas that
// implements the Canvas 2D calls the base layer uses (fillRect, axis-aligned and diagonal strokes with butt caps, ellipse
// fills) with point sampling at pixel centres and no anti-aliasing, so every edge lands on an exact pixel. Pixel (px, py)
// covers world x in [x0 + px / ppm, x0 + (px + 1) / ppm] and z in [z0 + py / ppm, ...]: +x right, +z down, the JS frame
// seen from above exactly as the minimap draws it. A JSON sidecar records the rect, scale and the palette of road classes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const load = file => import(pathToFileURL(join(ROOT, file)).href);

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = buf => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
/** RGB8 pixels to a PNG file. */
export function encodePng(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 3 + 1)] = 0; rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

const parseColour = c => { const m = /^#([0-9a-f]{6})$/i.exec(c); if (!m) throw new Error(`colour ${c}`); const v = parseInt(m[1], 16); return [v >> 16, (v >> 8) & 255, v & 255]; };

/** A Canvas 2D stand-in over an RGB buffer, in world metres: the caller's rect and scale are the transform. */
export function softwareCanvas({ rect: [x0, z0, x1, z1], ppm, background = '#1b2a30' }) {
  const width = Math.round((x1 - x0) * ppm), height = Math.round((z1 - z0) * ppm);
  const rgb = Buffer.alloc(width * height * 3);
  const put = (px, py, c) => { const o = (py * width + px) * 3; rgb[o] = c[0]; rgb[o + 1] = c[1]; rgb[o + 2] = c[2]; };
  // Pixel centres covered by a world rectangle (half-open on the far side, so abutting rects never overlap).
  const fillWorldRect = (ax, az, bx, bz, c) => {
    const [rx0, rx1] = [Math.min(ax, bx), Math.max(ax, bx)], [rz0, rz1] = [Math.min(az, bz), Math.max(az, bz)];
    const px0 = Math.max(0, Math.ceil((rx0 - x0) * ppm - 0.5)), px1 = Math.min(width - 1, Math.ceil((rx1 - x0) * ppm - 0.5) - 1);
    const py0 = Math.max(0, Math.ceil((rz0 - z0) * ppm - 0.5)), py1 = Math.min(height - 1, Math.ceil((rz1 - z0) * ppm - 0.5) - 1);
    for (let py = py0; py <= py1; py++) for (let px = px0; px <= px1; px++) put(px, py, c);
  };
  const fillPolygon = (pts, c) => {
    const zs = pts.map(p => p[1]), lo = Math.max(0, Math.floor((Math.min(...zs) - z0) * ppm)), hi = Math.min(height - 1, Math.ceil((Math.max(...zs) - z0) * ppm));
    for (let py = lo; py <= hi; py++) {
      const wz = z0 + (py + 0.5) / ppm, xs = [];
      for (let i = 0; i < pts.length; i++) { const [a, b] = [pts[i], pts[(i + 1) % pts.length]]; if ((a[1] <= wz) !== (b[1] <= wz)) xs.push(a[0] + (wz - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const px0 = Math.max(0, Math.ceil((xs[k] - x0) * ppm - 0.5)), px1 = Math.min(width - 1, Math.ceil((xs[k + 1] - x0) * ppm - 0.5) - 1);
        for (let px = px0; px <= px1; px++) put(px, py, c);
      }
    }
  };
  fillWorldRect(x0, z0, x1, z1, parseColour(background));
  let path = [], current = null;
  const ctx = {
    fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt',
    fillRect(x, z, w, h) { fillWorldRect(x, z, x + w, z + h, parseColour(this.fillStyle)); },
    beginPath() { path = []; current = null; },
    moveTo(x, z) { current = [[x, z]]; path.push({ kind: 'line', pts: current }); },
    lineTo(x, z) { if (!current) this.moveTo(x, z); else current.push([x, z]); },
    ellipse(cx, cz, rx, rz) { const pts = []; for (let i = 0; i < 256; i++) { const a = (i / 256) * Math.PI * 2; pts.push([cx + rx * Math.cos(a), cz + rz * Math.sin(a)]); } path.push({ kind: 'shape', pts }); current = null; },
    fill() { const c = parseColour(this.fillStyle); for (const p of path) if (p.pts.length > 2) fillPolygon(p.pts, c); },
    stroke() {
      if (this.lineCap !== 'butt') throw new Error(`lineCap ${this.lineCap}`);
      const c = parseColour(this.strokeStyle), h = this.lineWidth / 2;
      for (const p of path) for (let i = 1; i < p.pts.length; i++) {
        const [a, b] = [p.pts[i - 1], p.pts[i]];
        if (a[1] === b[1]) fillWorldRect(a[0], a[1] - h, b[0], b[1] + h, c);
        else if (a[0] === b[0]) fillWorldRect(a[0] - h, a[1], b[0] + h, b[1], c);
        else { const len = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / len * h, nz = (b[0] - a[0]) / len * h;
          fillPolygon([[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]], c); }
      }
    },
    save() {}, restore() {}, setTransform() {}, fillText() {},
  };
  return { ctx, width, height, rgb };
}

async function main() {
  const { values } = parseArgs({ options: { rect: { type: 'string', default: '0,0,600,510' }, ppm: { type: 'string', default: '8' }, out: { type: 'string' } } });
  const rect = values.rect.split(',').map(Number), ppm = Number(values.ppm);
  if (rect.length !== 4 || rect.some(v => !Number.isFinite(v)) || !(ppm > 0)) throw new Error('--rect x0,z0,x1,z1 --ppm n');
  const { generateRealCity } = await load('src/game/city/real-city.js');
  const { drawRealBase } = await load('src/game/navigation/real-map.js');
  const city = generateRealCity();
  const canvas = softwareCanvas({ rect, ppm });
  drawRealBase(canvas.ctx, city);
  const out = resolve(values.out ?? join(ROOT, 'test-results', 'city-minimap', 'minimap.png'));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodePng(canvas.width, canvas.height, canvas.rgb));
  const { ROAD } = { ROAD: { arterial: '#6f8791', downtown: '#5f7882', collector: '#566f79', local: '#4b636c' } };
  writeFileSync(out.replace(/\.png$/, '.json'), `${JSON.stringify({ schema: 'opencity.minimap-base.v1', source: 'src/game/navigation/real-map.js drawRealBase', rect, ppm,
    width: canvas.width, height: canvas.height, axes: { right: '+x', down: '+z' }, roadColours: ROAD, alleyColour: '#4b636c', background: '#1b2a30' }, null, 1)}\n`);
  console.log(`city-minimap: ${canvas.width}x${canvas.height} at ${ppm} px/m -> ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
