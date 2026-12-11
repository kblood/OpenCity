// U8-core (OpenCityUnity): the mission export for the Unity client's runner (tools/mission-export.mjs).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, SCHEMA, buildMissionExport } from '../tools/mission-export.mjs';
import { missions } from '../src/game/missions/data.js';
import { createMissionRunner, evaluateObjective } from '../src/game/missions/runner.js';
import { generateLegacyWorld } from '../src/game/city/legacy-world.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const built = await buildMissionExport();
const { data } = built;
const anchors = new Map(data.anchors.map(a => [a.name, a]));

test('the export hash is the same in two separate processes, and --check accepts it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mission-export-'));
  try {
    const locks = [1, 2].map(n => {
      execFileSync(process.execPath, ['tools/mission-export.mjs', '--out', join(dir, String(n))], { windowsHide: true, cwd: ROOT, stdio: 'pipe' });
      return JSON.parse(readFileSync(join(dir, String(n), 'missions.lock.json'), 'utf8'));
    });
    assert.equal(locks[0].exportSha256, locks[1].exportSha256);
    assert.equal(locks[0].exportSha256, built.lock.exportSha256, 'in-process build matches the CLI');
    const text = readFileSync(join(dir, '1', 'missions.json'));
    assert.equal(createHash('sha256').update(text).digest('hex'), locks[0].exportSha256, 'the hash is over the file bytes');
    assert.match(execFileSync(process.execPath, ['tools/mission-export.mjs', '--check', join(dir, '1')], { windowsHide: true, cwd: ROOT, encoding: 'utf8' }), /matches/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('every mission and every field the runner and host read survive the export; places become named anchors', () => {
  assert.equal(data.schema, SCHEMA);
  assert.deepEqual(data.missions.map(m => m.id), missions.map(m => m.id));
  for (const source of missions) {
    const m = data.missions.find(item => item.id === source.id);
    assert.equal(m.name, source.name);
    assert.equal(m.payout, source.payout);
    assert.equal(m.repeat, Boolean(source.repeat));
    assert.deepEqual(anchors.get(m.start).grid, source.start);
    if (source.model) assert.deepEqual([m.vehicle.model, m.vehicle.locked, anchors.get(m.vehicle.anchor).grid], [source.model, Boolean(source.locked), source.vehicle]);
    else assert.equal(m.vehicle, undefined);
    source.objectives.forEach((objective, i) => {
      const { index, anchor, ...rest } = m.objectives[i];
      const { at, ...fields } = objective;
      assert.equal(index, i);
      assert.deepEqual(rest, fields, `${source.id}/${i}`);
      assert.deepEqual(anchor ? anchors.get(anchor).grid : undefined, at, `${source.id}/${i} place`);
    });
  }
  for (const name of new Set(data.missions.flatMap(m => [m.start, m.vehicle?.anchor, ...m.objectives.map(o => o.anchor)]).values())) {
    if (name) assert.ok(anchors.has(name), name);
  }
});

test('Corner Courier: pick-up on the downtown pavement, drop two blocks north-east within 160 s, $115 then $150', () => {
  const courier = data.missions.find(m => m.id === 'corner-courier');
  assert.deepEqual(courier.objectives.map(o => [o.type, o.anchor, o.limit]), [['go', 'corner-courier/0', undefined], ['go', 'corner-courier/1', 160]]);
  const [pickup, drop] = courier.objectives.map(o => anchors.get(o.anchor));
  assert.equal(pickup.kind, 'walk');
  assert.equal(drop.kind, 'walk');
  assert.ok(Math.hypot(drop.legacy[0] - pickup.legacy[0], drop.legacy[2] - pickup.legacy[2]) > 100, 'the drop is blocks away');
  assert.ok(pickup.nearest.name && pickup.nearest.distance < 200);
  assert.equal(courier.payout + Math.min(1, RULES.repeatBonus.maxCount) * RULES.repeatBonus.step, 150);
});

test('anchor positions are what the browser build places (index.js road / sidewalk / follow / vehicle rules)', () => {
  const city = generateLegacyWorld({ seed: data.source.seed, expanded: true, buildings: true });
  const block = Math.floor(city.grid.blocks / 2);
  const road = ([x, z]) => [city.coordinates[block + x], 0, city.coordinates[block + z]];
  const sidewalk = at => { const [x, , z] = road(at); return [x + 7.3, 0.16, z + 20]; };
  for (const a of data.anchors) {
    const want = a.kind === 'drive' ? road(a.grid) : a.kind === 'vehicle' ? (([x, , z]) => [x - 2.5, 0, z])(sidewalk(a.grid)) : sidewalk(a.grid);
    if (/\/\d+$/.test(a.name) && data.missions.flatMap(m => m.objectives).find(o => o.anchor === a.name)?.type === 'follow') want[2] -= 13;
    a.legacy.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, `${a.name}[${i}] ${v} vs ${want[i]}`));
    assert.ok(city.anchors[a.nearest.name], `${a.name}: nearest ${a.nearest.name} is a city anchor`);
  }
});

test('the rules the export states are the ones runner.js applies', () => {
  const at = { x: 0, z: 0 };
  const off = r => ({ x: r, z: 0 });
  const world = (position, extra = {}) => ({ position, point: at, target: null, driving: null, stars: 0, wantedSeen: false, enemies: [], ...extra });
  assert.equal(evaluateObjective({ type: 'go' }, world(off(RULES.defaultRadius))), true);
  assert.equal(evaluateObjective({ type: 'go' }, world(off(RULES.defaultRadius + 1e-9))), false);
  const car = { id: 'c', speed: RULES.deliverMaxSpeed };
  assert.equal(evaluateObjective({ type: 'deliver' }, world(at, { driving: car })), false);
  assert.equal(evaluateObjective({ type: 'deliver' }, world(at, { driving: { ...car, speed: RULES.deliverMaxSpeed - 1e-9 } })), true);
  assert.equal(evaluateObjective({ type: 'escape', radius: 1 }, world(off(RULES.escapeRadius), { target: { position: off(100) } })), true);
  assert.equal(evaluateObjective({ type: 'escape', radius: 1 }, world(off(RULES.escapeRadius + 1e-9), { target: { position: off(100) } })), false);
  assert.equal(evaluateObjective({ type: 'follow' }, world(at, { target: { position: off(RULES.followTargetRadius) } })), true);
  assert.equal(evaluateObjective({ type: 'follow' }, world(at, { target: { position: off(RULES.followTargetRadius + 1e-9) } })), false);
  // the clear hold: a met objective passes after clearSeconds, not before
  let passed = 0;
  const runner = createMissionRunner({ world: () => world(at), enter() {}, finish: () => passed++ });
  runner.start({ objectives: [{ type: 'go' }] });
  runner.step(RULES.clearSeconds * 0.5);
  assert.equal(passed, 0);
  runner.step(RULES.clearSeconds * 0.5);
  assert.equal(passed, 1);
});
