// U1 (OpenCityUnity): the city export for the Unity client (tools/city-export.mjs) and the minimap base raster (tools/city-minimap.mjs).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SCHEMA, SECTIONS, buildExport } from '../tools/city-export.mjs';
import { softwareCanvas } from '../tools/city-minimap.mjs';
import { REAL_SCALE, kerbToKerb } from '../src/game/city/scale.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const built = await buildExport();
const file = path => built.files.get(path);
const jsonOf = path => JSON.parse(file(path));
const sha = data => createHash('sha256').update(data).digest('hex');

test('the export hash is the same in two separate processes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'city-export-'));
  try {
    const hashes = [1, 2].map(n => {
      execFileSync(process.execPath, ['tools/city-export.mjs', '--out', join(dir, String(n))], { windowsHide: true, cwd: ROOT, stdio: 'pipe' });
      return JSON.parse(readFileSync(join(dir, String(n), 'city.lock.json'), 'utf8'));
    });
    assert.equal(hashes[0].exportSha256, hashes[1].exportSha256);
    assert.deepEqual(hashes[0].files, hashes[1].files);
    assert.equal(hashes[0].exportSha256, built.lock.exportSha256, 'in-process build matches the CLI');
    const check = execFileSync(process.execPath, ['tools/city-export.mjs', '--check', join(dir, '1')], { windowsHide: true, cwd: ROOT, encoding: 'utf8' });
    assert.match(check, /matches/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the lock lists every file with its sha256, and the export hash is over that list', () => {
  const { lock } = built;
  assert.equal(lock.schema, SCHEMA);
  assert.equal(Object.keys(lock.files).length, built.files.size);
  for (const [path, data] of built.files) assert.equal(lock.files[path], sha(data), path);
  const lines = Object.entries(lock.files).map(([path, h]) => `${h}  ${path}\n`).join('');
  assert.equal(lock.exportSha256, sha(lines));
  assert.deepEqual(Object.keys(lock.files), [...Object.keys(lock.files)].sort());
});

test('layout: 192 m tiles anchored at -48, 768 m cells of at most 4 x 4 tiles, the downtown quadrant inside', () => {
  const layout = jsonOf('layout.json');
  assert.deepEqual(layout.grid, { tile: 192, cell: 768, tileAnchor: -48, cellAnchor: -432 });
  for (const t of layout.tiles) {
    assert.equal(t.bounds.minX, -48 + 192 * t.i);
    assert.equal(t.bounds.maxZ - t.bounds.minZ, 192);
    const cell = layout.cells.find(c => c.key === t.cell);
    assert.ok(cell.tiles.includes(t.key));
    assert.ok(t.bounds.minX >= cell.bounds.minX && t.bounds.maxX <= cell.bounds.maxX && t.bounds.minZ >= cell.bounds.minZ && t.bounds.maxZ <= cell.bounds.maxZ, t.key);
  }
  for (const c of layout.cells) assert.ok(c.tiles.length <= 16);
  const downtown = layout.districts.find(d => d.id === 'downtown');
  assert.deepEqual(downtown.polygon[2].map(v => Math.round(v)), [598, 506], 'Ledger Heights is the 592 x 500 m downtown quadrant');
  assert.equal(layout.profiles.downtown.rightOfWay, 18.9);
  assert.equal(layout.profiles.arterial.rightOfWay, 30.3);
  assert.equal(layout.profiles.arterial.kerbToKerb, kerbToKerb(REAL_SCALE.streets.arterial));
  assert.equal(layout.storey.office, 3.9);
  assert.equal(layout.storey.lobby, 5.5);
});

test('tile binaries: section table, sizes and sha256 agree; roads keep their kerb-to-kerb width', () => {
  const layout = jsonOf('layout.json');
  let roads = 0;
  for (const t of layout.tiles) {
    const index = jsonOf(`tiles/${t.key}.json`), bin = file(`tiles/${t.key}.bin`);
    assert.equal(index.binary.sha256, sha(bin));
    assert.equal(index.binary.bytes, bin.length);
    let end = 0;
    for (const [name, fields] of Object.entries(SECTIONS)) {
      const s = index.binary.sections[name];
      assert.deepEqual(s.fields, fields);
      assert.equal(s.offset, end);
      end += s.count * s.stride;
    }
    assert.equal(end, bin.length);
    const s = index.binary.sections.roads;
    for (let r = 0; r < s.count; r++) {
      const v = k => bin.readDoubleLE(s.offset + r * s.stride + k * 8);
      const [x0, z0, x1, z1, cls] = [v(0), v(1), v(2), v(3), v(4)];
      assert.ok(x0 >= t.bounds.minX && x1 <= t.bounds.maxX && z0 >= t.bounds.minZ && z1 <= t.bounds.maxZ, 'clipped to the tile');
      const width = layout.classes[cls] === 'alley' ? null : layout.profiles[layout.classes[cls]].kerbToKerb;
      const across = Math.min(x1 - x0, z1 - z0), along = Math.max(x1 - x0, z1 - z0);
      if (width && along > width + 1) assert.ok(Math.abs(across - width) < 1e-9 || across < width, `${t.key} road ${across} vs ${width}`);
      roads++;
    }
  }
  assert.ok(roads > 50);
});

test('anchors carry their tile and the point one metre ahead (the handedness golden)', () => {
  const { anchors } = jsonOf('anchors.json');
  assert.ok(anchors.length >= 60);
  for (const a of anchors) {
    const [x, y, z] = a.position;
    assert.ok(Math.abs(Math.hypot(a.ahead[0] - x, a.ahead[2] - z) - 1) < 1e-12, a.name);
    assert.ok(Math.abs(Math.atan2(a.ahead[0] - x, a.ahead[2] - z) - Math.atan2(Math.sin(a.yaw), Math.cos(a.yaw))) < 1e-9, a.name);
    assert.equal(a.ahead[1], y);
    assert.match(a.tile, /^-?\d+_-?\d+$/);
  }
  assert.ok(anchors.some(a => a.name === 'spawn'));
});

test('the graph and far massing cover the city', () => {
  const graph = jsonOf('graph.json');
  assert.ok(graph.lanes.length > 300 && graph.intersections.length > 50 && graph.walk.nodes.length > 100);
  for (const lane of graph.lanes) assert.ok(lane.path.length >= 2 && lane.tile);
  const cells = [...built.files.keys()].filter(p => p.startsWith('cells/'));
  const sites = cells.reduce((n, p) => n + jsonOf(p).massing.length, 0);
  assert.equal(sites, built.lock.counts.sites);
});

test('the minimap software canvas puts a fillRect edge on the exact pixel', () => {
  const canvas = softwareCanvas({ rect: [0, 0, 10, 10], ppm: 4, background: '#000000' });
  canvas.ctx.fillStyle = '#ffffff';
  canvas.ctx.fillRect(2.5, 1, 5, 2);
  const at = (px, py) => canvas.rgb[(py * canvas.width + px) * 3];
  assert.equal(at(9, 5), 0);       // x 2.25..2.5: outside
  assert.equal(at(10, 5), 255);    // x 2.5..2.75: inside
  assert.equal(at(29, 5), 255);    // x 7.25..7.5: inside
  assert.equal(at(30, 5), 0);
  canvas.ctx.strokeStyle = '#808080';
  canvas.ctx.lineWidth = 2;
  canvas.ctx.beginPath();
  canvas.ctx.moveTo(0, 8);
  canvas.ctx.lineTo(10, 8);
  canvas.ctx.stroke();
  assert.equal(at(5, 27), 0);      // z 6.75..7: above the 7..9 band
  assert.equal(at(5, 28), 128);
  assert.equal(at(5, 35), 128);
  assert.equal(at(5, 36), 0);
});
