#!/usr/bin/env node
// U8 (OpenCityUnity docs/SLICE_PLAN.md section 6): where the exported missions' anchors stand in the REAL city the Unity client
// imports. tools/mission-export.mjs places them by the legacy 48 m grid rules (its anchors carry the legacy position); the browser
// build itself re-places them in the real world with src/game/missions/places.js missionPlaces(city). This tool runs exactly that
// function on the real city (REAL_SEED) for every anchor of the mission export, so Unity never guesses.
//
//   node tools/mission-places.mjs [--out <dir>]     writes <dir>/mission-places.json (default test-results/mission-places)
//
// mission-places.json (JS frame, right-handed, y up, metres; deterministic):
//   schema, world, seed
//   anchors[]   { name, kind, grid, position }   position = missionPlaces(city).sidewalk | road | parked of the anchor's grid offset
//   safehouse, bed   the Wren Flat phone and cot
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const SCHEMA = 'opencity.mission-places.v1';
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const load = file => import(pathToFileURL(join(ROOT, file)).href);
const round = n => Math.round(n * 1e6) / 1e6;

export async function buildMissionPlaces() {
  const { buildMissionExport } = await load('tools/mission-export.mjs');
  const { generateRealCity, REAL_SEED } = await load('src/game/city/real-city.js');
  const { missionPlaces } = await load('src/game/missions/places.js');
  const exported = (await buildMissionExport()).data;
  const city = generateRealCity({ seed: REAL_SEED });
  const places = missionPlaces(city);
  const at = p => [round(p.x), round(p.y), round(p.z)];
  const anchors = exported.anchors.map(a => {
    const where = a.kind === 'drive' ? places.road(a.grid) : a.kind === 'vehicle' ? places.parked(a.grid) : places.sidewalk(a.grid);
    let position = at(where);
    if (a.kind !== 'walk' && a.kind !== 'drive' && a.kind !== 'vehicle') throw new Error(`anchor ${a.name}: kind ${a.kind}`);
    // follow's moving target starts 13 m north of its pickup (index.js); the offset is a rule of the export
    if (/\/(\d+)$/.test(a.name)) {
      const [m, i] = a.name.split('/');
      const objective = exported.missions.find(x => x.id === m).objectives[Number(i)];
      if (objective.type === 'follow') position = [position[0], position[1], round(position[2] + exported.rules.followOffsetZ)];
    }
    return { name: a.name, kind: a.kind, grid: a.grid, position };
  });
  const data = { schema: SCHEMA, world: 'real', seed: REAL_SEED, source: 'src/game/missions/places.js missionPlaces (real world)',
    anchors, safehouse: at(places.safehouse), bed: at(places.bed) };
  const text = `${JSON.stringify(data, null, 1)}\n`;
  return { text, data, sha256: createHash('sha256').update(text).digest('hex') };
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  const built = await buildMissionPlaces();
  const dir = resolve(values.out ?? join(ROOT, 'test-results', 'mission-places'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'mission-places.json'), built.text);
  console.log(`mission-places: ${built.data.anchors.length} anchors in ${dir} (sha256 ${built.sha256})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
