#!/usr/bin/env node
// U8-core (OpenCityUnity docs/SLICE_PLAN.md §6): export the browser build's missions (src/game/missions/data.js) as
// `opencity.missions-export.v1`, the mission data the Unity client's runner (GameSystems com.gamesystems.missions) reads.
// The JS data and runner stay the source of truth; nothing here changes what the browser build plays.
//
//   node tools/mission-export.mjs [--out <dir>]     write <dir>/missions.json and <dir>/missions.lock.json (default test-results/mission-export)
//   node tools/mission-export.mjs --check <dir>     rebuild in memory and compare with <dir>/missions.lock.json; exit 1 on drift
//   node tools/mission-export.mjs --hash            print only the export hash (no files written)
//
// missions.json (deterministic: same commit gives the same bytes; the generator commit lives only in the lock):
//   schema, frame        as the city export: JS world frame, right-handed, y up, metres, yaw = atan2(x, z)
//   source               where the data, the runner and the placement rules come from
//   rules                the numbers the runner and the host use that are not in the mission data (default radius, clear hold,
//                        delivery speed, follow and escape radii, repeat bonus, start-ring radius)
//   missions[]           every mission in data.js order. Each objective keeps every field the JS runner reads; its `at` grid
//                        offset is replaced by `anchor`, the name of a mission anchor. `start` and `vehicle.anchor` are names too.
//   anchors[]            the mission anchors by name (`<mission>/start`, `<mission>/vehicle`, `<mission>/<objective index>`):
//                        kind (walk: a pavement spot; drive: a road point; vehicle: where the mission car is spawned), the legacy
//                        grid offset, the resolved legacy-world position (exactly what src/game/missions/index.js places), and the
//                        nearest named city anchor (src/game/city/anchors.js) with its distance, so the Unity client can re-map a
//                        mission point onto the real world by name (U8). Objectives without a place (enter, follow's moving
//                        target ...) have no anchor.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const SCHEMA = 'opencity.missions-export.v1';
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const load = file => import(pathToFileURL(join(ROOT, file)).href);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const round = n => Math.round(n * 1e6) / 1e6;

/** The runner and host numbers that are code, not data (src/game/missions/runner.js and index.js). The export test checks them. */
export const RULES = Object.freeze({
  defaultRadius: 9,            // runner.js evaluateObjective: objective.radius ?? 9
  clearSeconds: 0.1,           // runner.js createMissionSystem({ clearSeconds: 0.1 })
  deliverMaxSpeed: 2,          // deliver: |driving.speed| < 2
  followTargetRadius: 2,       // follow: the followed actor within 2 m of the point
  escapeRadius: 18,            // escape: the player within 18 m of the point
  repeatBonus: Object.freeze({ step: 35, maxCount: 20 }),   // index.js finish(): payout + min(count, 20) * 35 on repeatable missions
  startRadius: 2.5,            // index.js: J starts a mission within 2.5 m of its start ring
  sidewalkOffset: Object.freeze([7.3, 0.16, 20]),          // index.js sidewalk(): road crossing + (7.3, 0.16, 20)
  followOffsetZ: -13,          // index.js place(): a follow objective's point is 13 m north of its sidewalk spot
  vehicleOffsetX: -2.5,        // index.js start(): the mission car spawns 2.5 m west of its sidewalk spot, at y 0
});

/** index.js place(): which objectives sit on the road (a car stops there) rather than on the pavement. */
const onRoad = objective => ['deliver', 'loseWanted', 'escape', 'survive'].includes(objective.type) || Boolean(objective.inVehicle);

function generatorCommit() {
  try {
    const commit = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { windowsHide: true, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['-C', ROOT, 'status', '--porcelain', '--', 'src/game/missions', 'src/game/city', 'tools/mission-export.mjs'],
      { windowsHide: true, encoding: 'utf8' }).trim() !== '';
    return { commit, dirty };
  } catch { return { commit: null, dirty: true }; }
}

/** Builds the export in memory: { text, data, lock }. */
export async function buildMissionExport() {
  const { missions } = await load('src/game/missions/data.js');
  const { generateLegacyWorld } = await load('src/game/city/legacy-world.js');
  const { DEFAULT_SEED } = await load('src/game/city/generate.js');
  // The browser build's default world (tile-builder.js citySettings: seed 1704, expanded map, buildings on).
  const city = generateLegacyWorld({ seed: DEFAULT_SEED, expanded: true, buildings: true });
  const block = Math.floor(city.grid.blocks / 2);
  const road = ([x, z]) => [city.coordinates[block + x], 0, city.coordinates[block + z]];
  const sidewalk = offset => {
    const [x, , z] = road(offset);
    return [x + RULES.sidewalkOffset[0], RULES.sidewalkOffset[1], z + RULES.sidewalkOffset[2]];
  };
  const named = Object.values(city.anchors).filter(a => a.kind !== 'view');
  const nearestNamed = position => {
    let best = null, bestD = Infinity;
    for (const a of named) {
      const d = Math.hypot(a.position[0] - position[0], a.position[2] - position[2]);
      if (d < bestD || (d === bestD && a.name < best.name)) { best = a; bestD = d; }
    }
    return best && { name: best.name, distance: round(bestD) };
  };

  const anchors = [];
  const anchor = (name, kind, grid, position) => {
    if (anchors.some(a => a.name === name)) throw new Error(`duplicate mission anchor ${name}`);
    const legacy = position.map(round);
    anchors.push({ name, kind, grid: [...grid], legacy, nearest: nearestNamed(legacy) });
    return name;
  };

  const out = missions.map(mission => {
    const { id, name, contact, payout, repeat = false, start, model, vehicle, locked, objectives } = mission;
    const known = new Set(['id', 'name', 'contact', 'payout', 'repeat', 'start', 'model', 'vehicle', 'locked', 'objectives']);
    for (const key of Object.keys(mission)) if (!known.has(key)) throw new Error(`${id}: unexported mission field ${key}`);
    const entry = { id, name, contact, payout, repeat, start: anchor(`${id}/start`, 'walk', start, sidewalk(start)) };
    if (model) {
      const [x, , z] = sidewalk(vehicle);
      entry.vehicle = { model, locked: Boolean(locked), anchor: anchor(`${id}/vehicle`, 'vehicle', vehicle, [x + RULES.vehicleOffsetX, 0, z]) };
    }
    entry.objectives = objectives.map((objective, index) => {
      const { at, ...rest } = objective;
      const item = { index, ...rest };
      if (at) {
        const kind = onRoad(objective) ? 'drive' : 'walk';
        let position = kind === 'drive' ? road(at) : sidewalk(at);
        if (objective.type === 'follow') position = [position[0], position[1], position[2] + RULES.followOffsetZ];
        item.anchor = anchor(`${id}/${index}`, kind, at, position);
      }
      // Keys in a fixed order: index, type, anchor, then the rest alphabetically (data.js order is not a contract).
      const { index: i, type, anchor: a, ...others } = item;
      return { index: i, type, ...(a ? { anchor: a } : {}), ...Object.fromEntries(Object.entries(others).sort(([p], [q]) => (p < q ? -1 : 1))) };
    });
    return entry;
  });

  const data = {
    schema: SCHEMA,
    frame: { handedness: 'right', up: 'y', units: 'metres', yaw: 'atan2(x, z); 0 faces +z' },
    source: {
      data: 'src/game/missions/data.js', runner: 'src/game/missions/runner.js', placement: 'src/game/missions/index.js',
      engine: 'GameSystems extensions/missions/index.js', world: 'legacy', seed: DEFAULT_SEED,
    },
    rules: RULES,
    missions: out,
    anchors,
  };
  const text = `${JSON.stringify(data, null, 1)}\n`;
  const lock = { schema: SCHEMA, generator: { repo: 'https://github.com/kblood/OpenCity.git', ...generatorCommit(), tool: 'tools/mission-export.mjs' },
    exportSha256: sha256(text), missions: out.map(m => m.id), anchors: anchors.length };
  return { text, data, lock };
}

export function writeMissionExport(dir, { text, lock }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'missions.json'), text);
  writeFileSync(join(dir, 'missions.lock.json'), `${JSON.stringify(lock, null, 1)}\n`);
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, check: { type: 'string' }, hash: { type: 'boolean' } } });
  const built = await buildMissionExport();
  if (values.hash) { console.log(built.lock.exportSha256); return; }
  if (values.check) {
    const want = JSON.parse(readFileSync(join(resolve(values.check), 'missions.lock.json'), 'utf8'));
    if (want.exportSha256 !== built.lock.exportSha256) {
      console.error(`mission-export: drift: ${values.check} has ${want.exportSha256}, the build gives ${built.lock.exportSha256}`);
      process.exitCode = 1;
    } else console.log(`mission-export: ${values.check} matches (${built.lock.exportSha256})`);
    return;
  }
  const dir = resolve(values.out ?? join(ROOT, 'test-results', 'mission-export'));
  writeMissionExport(dir, built);
  console.log(`mission-export: ${built.lock.missions.length} missions, ${built.lock.anchors} anchors in ${dir}`);
  console.log(`mission-export: exportSha256 ${built.lock.exportSha256} (commit ${built.lock.generator.commit?.slice(0, 10)}${built.lock.generator.dirty ? ', dirty' : ''})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
