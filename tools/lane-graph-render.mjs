// R7-2: top-down debug render of the real-profile lane network as a PNG (no browser, no dependencies).
//   node tools/lane-graph-render.mjs --out test-results/r7-2/overview.png [--center 0,0] [--size 1200] [--px 1400] [--seed 1704]
// Colours: sidewalk grey, verge green, bike teal, parking blue, median olive, lanes dark; lane centre lines are drawn per lane
// index (0 white, 1 yellow, 2 orange) with an arrowhead at the lane end; connectors are thin lines coloured by turn
// (straight white, left magenta, right cyan); junction boxes are ringed by control kind (signal red, stop orange, yield
// yellow); parking runs blue dashes; the walker graph is lime (sidewalks), magenta (crossings) and green (corners).
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { buildStreet } from '../src/vendor/extensions/world-layout/index.js';
import { createRealLaneGraph } from '../src/game/city/real-graph.js';
import { REAL_SCALE } from '../src/game/city/scale.js';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ c >>> 8; return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
export function encodePng(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 3 + 1)] = 0; rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3); }
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const COLOUR = { ground: '#2f3a2f', sidewalk: '#8e8a82', verge: '#4f6f3d', bike: '#2f8f8f', parking: '#3a5f9f', median: '#6b6b3a', lane: '#2b2b2e', turn: '#35353a',
  box: '#2b2b2e', signal: '#ff3030', stop: '#ff9a20', yield: '#ffe040', lane0: '#ffffff', lane1: '#ffe060', lane2: '#ffa040' };

function canvas(width, height, view, px) {
  const rgb = Buffer.alloc(width * height * 3);
  const sx = x => (x - view.x0) * px, sy = z => (z - view.z0) * px;
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < width && y < height) { const i = (y * width + x) * 3; rgb[i] = c[0]; rgb[i + 1] = c[1]; rgb[i + 2] = c[2]; } };
  const api = {
    rgb, width, height, sx, sy,
    fill(c) { for (let i = 0; i < rgb.length; i += 3) { rgb[i] = c[0]; rgb[i + 1] = c[1]; rgb[i + 2] = c[2]; } },
    poly(points, c) {
      const pts = points.map(([x, z]) => [sx(x), sy(z)]);
      const y0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p[1])))), y1 = Math.min(height - 1, Math.ceil(Math.max(...pts.map(p => p[1]))));
      for (let y = y0; y <= y1; y++) {
        const xs = [];
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          if ((a[1] <= y + 0.5) !== (b[1] <= y + 0.5)) xs.push(a[0] + (y + 0.5 - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
        }
        xs.sort((p, q) => p - q);
        for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.round(xs[i])); x < Math.min(width, Math.round(xs[i + 1])); x++) set(x, y, c);
      }
    },
    line(a, b, c, w = 1) {
      const [x0, y0, x1, y1] = [sx(a[0]), sy(a[1]), sx(b[0]), sy(b[1])];
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      const r = Math.max(0, (w - 1) / 2);
      for (let i = 0; i <= n; i++) {
        const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n;
        for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) if (dx * dx + dy * dy <= r * r + 0.25) set(Math.round(x + dx), Math.round(y + dy), c);
      }
    },
    path(points, c, w = 1) { for (let i = 1; i < points.length; i++) api.line(points[i - 1], points[i], c, w); },
    ring(at, radius, c, w = 2) {
      const n = Math.max(24, Math.ceil(radius * px * 2));
      for (let i = 0; i < n; i++) {
        const t0 = i / n * Math.PI * 2, t1 = (i + 1) / n * Math.PI * 2;
        api.line([at[0] + Math.cos(t0) * radius, at[1] + Math.sin(t0) * radius], [at[0] + Math.cos(t1) * radius, at[1] + Math.sin(t1) * radius], c, w);
      }
    },
    disc(at, radius, c) {
      const cx = sx(at[0]), cy = sy(at[1]), r = radius * px;
      for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, c);
    },
  };
  return api;
}

export function renderNetwork(city, { center = [0, 0], size = 1200, px = 1400 } = {}) {
  const scale = px / size;
  const view = { x0: center[0] - size / 2, z0: center[1] - size / 2 };
  const c = canvas(px, px, view, scale);
  const { network } = city;
  c.fill(hex(COLOUR.ground));
  const fine = scale >= 2.5;
  const kindColour = { sidewalk: COLOUR.sidewalk, verge: COLOUR.verge, bike: COLOUR.bike, parking: COLOUR.parking, median: COLOUR.median, lane: COLOUR.lane, turn: COLOUR.turn };
  for (const link of network.links) {
    const street = buildStreet({ section: { ...REAL_SCALE.streets[link.class], id: link.class }, line: link.line });
    for (const s of street.strips) c.poly([...s.edges.left, ...s.edges.right.slice().reverse()], hex(kindColour[s.kind] ?? COLOUR.lane));
  }
  for (const j of network.junctions) {
    const inter = city.laneGraph.intersections.find(i => i.id === j.id);
    c.disc([j.x, j.z], inter.standoff, hex(COLOUR.box));
  }
  const nodes = new Map(city.laneGraph.nodes.map(n => [n.id, n]));
  for (const run of network.parking) c.path(run.points, hex('#8fb4ff'), fine ? 2 : 1);
  const turnColour = { straight: '#d8d8d8', left: '#ff50ff', right: '#40e0ff' };
  for (const e of city.laneGraph.edges) {
    if (e.kind === 'connector') {
      const a = nodes.get(e.from), b = nodes.get(e.to);
      const pts = e.path.length === 3 ? Array.from({ length: 9 }, (_, i) => { const t = i / 8, p = e.path; return [0, 1].map(k => (1 - t) ** 2 * p[0][k] + 2 * (1 - t) * t * p[1][k] + t * t * p[2][k]); }) : [[a.x, a.z], [b.x, b.z]];
      c.path(pts, hex(turnColour[e.turn]), 1);
    }
  }
  for (const e of city.laneGraph.edges) {
    if (e.kind !== 'lane') continue;
    const col = hex(COLOUR[`lane${Math.min(e.laneIndex, 2)}`]);
    const pts = e.path.map(p => [p.x, p.z]);
    c.path(pts, col, fine ? 2 : 1);
    const end = pts.at(-1), [dx, dz] = e.direction, back = Math.max(1.2, 2.2);
    for (const side of [-1, 1]) c.line(end, [end[0] - dx * back * 1.6 + -dz * side * back * 0.7, end[1] - dz * back * 1.6 + dx * side * back * 0.7], col, 1);
  }
  for (const e of network.walk.edges) {
    const nodeA = network.walk.nodes.find(n => n.id === e.a), nodeB = network.walk.nodes.find(n => n.id === e.b);
    const colour = e.kind === 'crossing' ? '#ff40ff' : e.kind === 'corner' ? '#40ff80' : '#b6ff40';
    c.line([nodeA.x, nodeA.z], [nodeB.x, nodeB.z], hex(colour), e.kind === 'crossing' ? 2 : 1);
  }
  for (const j of network.junctions) c.ring([j.x, j.z], Math.max(3, 14 / scale * 1.2), hex(COLOUR[j.control]), 3);
  return { png: encodePng(px, px, c.rgb), view };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, center: { type: 'string', default: '0,0' }, size: { type: 'string', default: '1200' },
    px: { type: 'string', default: '1400' }, seed: { type: 'string', default: '1704' } } });
  const city = createRealLaneGraph({ seed: Number(values.seed) });
  const { png } = renderNetwork(city, { center: values.center.split(',').map(Number), size: Number(values.size), px: Number(values.px) });
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, png);
  console.log(`${values.out} ${png.length} bytes`);
}
