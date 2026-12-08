// T1 transit scale bench (no browser): the per-frame cost of the transit core + bus layer + traffic cars with many buses and trains.
//   node scripts/t1-transit-scale.mjs [--out=test-results/t1/scale.json]
// The headway is divided by `k` to multiply the number of vehicles; the observer walks through the city, so some runs are near (real
// traffic cars on the lane graph, simulated trains) and the rest are schedule-only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createTransit } from '../src/vendor/extensions/transit/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { generateCity, DEFAULT_SEED } from '../src/game/city/generate.js';
import { compileOnRoads } from '../src/game/transit/roads.js';
import { createBusLayer } from '../src/game/transit/buses.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const out = process.argv.find(item => item.startsWith('--out='))?.slice(6) ?? 'test-results/t1/scale.json';
const tiers = { HIGH: { near: 260, maxNear: 14 }, MEDIUM: { near: 220, maxNear: 10 }, LOW: { near: 160, maxNear: 6 }, MINIMAL: { near: 110, maxNear: 4 } };
const scaled = k => ({ ...data, lines: data.lines.map(line => ({ ...line, service: Object.fromEntries(Object.entries(line.service).map(([key, value]) => [key, value ? value / k : value])) })) });
const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
const seeded = seed => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const rows = [];
for (const k of [1, 4, 10, 25]) {
  for (const [tier, options] of Object.entries(tiers)) {
    const scheduler = createSimulationScheduler();
    const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, parallelSpacing: 2.65, random: seeded(5) });
    const { net, maps } = compileOnRoads(traffic.network, scaled(k));
    const layer = createBusLayer({ traffic, maps });
    const core = createTransit(net, { seed: 4, ...options, hooks: layer.hooks });
    layer.bind(core);
    const observer = { x: 0, z: 0 };
    let frame = 0, coreSpent = 0;
    const step = () => {
      const t = frame / 30;
      observer.x = Math.sin(t * 0.02) * 300 + 80; observer.z = Math.cos(t * 0.017) * 200 - 60;
      scheduler.tick(frame++ / 30, { active: true, ambient: false, observer });
      layer.sync();
      const began = performance.now();
      core.update(1 / 30, { hour: 13, observers: [observer] });
      coreSpent += performance.now() - began;
    };
    for (let i = 0; i < 18000; i++) step(); // ten minutes: primed and spread out along the lines
    const samples = []; coreSpent = 0;
    for (let i = 0; i < 1800; i++) { const started = performance.now(); step(); samples.push(performance.now() - started); }
    samples.sort((a, b) => a - b);
    const stats = core.stats;
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    rows.push({ k, tier, vehicles: stats.runs, near: stats.near, byLevel: stats.byLevel, cars: layer.buses.size, meanMs: +mean.toFixed(4), coreMeanMs: +(coreSpent / 1800).toFixed(4), p99Ms: +samples[Math.floor(samples.length * 0.99)].toFixed(4), maxMs: +samples.at(-1).toFixed(4) });
    console.log(JSON.stringify(rows.at(-1)));
    layer.dispose(); traffic.dispose(); scheduler.dispose();
  }
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ note: 'scheduler tick + bus layer sync + transit update, per 30 Hz frame; 1800 frames per row after 10 simulated minutes; single JS thread', rows }, null, 2));
