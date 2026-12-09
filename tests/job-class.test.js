import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  classifyJob, classOf, costFor, costKey, describeJob, EXCLUSIVE_SCRIPTS, jobWorld, MEMORY_PROBES, learnedValue, raiseClass, scriptClass, seedCost, stricter,
} from '../scripts/lib/job-class.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const node = (script, ...args) => ['node', `scripts/${script}.mjs`, ...args];

test('the exclusive list: perf, hitch, lag, capture and moving-car smokes run alone', () => {
  for (const name of ['r4-5-hitch', 'p1-player-lag', 'p1-ab', 'r7-7b-player', 'r7-5-bench', 'b9-capture-smoke', 'scratch-smoke',
    'b11-moving-car-smoke', 'bus1-bench', 'opencity-gpu-bench', 'r4-1-perf-ab', 'a7g-hitch', 'l1-perf-probe', 'l1-boot-time', 't1-transit-scale']) {
    assert.equal(classifyJob([node(name)]).class, 'exclusive', name);
  }
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const name of [...EXCLUSIVE_SCRIPTS, ...MEMORY_PROBES]) assert.ok(existsSync(join(root, 'scripts', `${name}.mjs`)), `${name} is a script`);
  // The bench pattern gpu-run pins benches with catches the rest.
  for (const name of ['bus2-bench', 'opencity-soak', 'scratch-ab', 'm1c-ab', 't2-profile', 'a7f-draw-profile']) {
    assert.equal(classifyJob([node(name)]).class, 'exclusive', name);
  }
});

test('gate-smoke is gpu, a vite-only job is cpu, blender is blender', () => {
  assert.equal(classifyJob([['npx', 'vite', 'build'], node('gate-smoke', '--tier=medium')]).class, 'gpu');
  assert.equal(classifyJob([['npx', 'vite', 'build']]).class, 'cpu');
  assert.equal(classifyJob([{ kind: 'vite', argv: ['build'] }]).class, 'cpu');
  assert.equal(classifyJob([node('r3-farm-probe')]).class, 'cpu');
  assert.equal(classifyJob([['blender', '--python', 'scripts/carkit_build.py']]).class, 'blender');
  assert.equal(classifyJob([{ kind: 'blender', argv: ['scripts/x.py'] }, { kind: 'node', argv: ['scripts/r1-player-smoke.mjs'] }]).class, 'gpu');
});

test('wrappers are followed: farm-gate runs gate-smoke, world-matrix runs its --scripts list', () => {
  const gate = classifyJob([node('farm-gate')], { root });
  assert.ok(gate.scripts.includes('scripts/gate-smoke.mjs'));
  assert.equal(gate.class, 'gpu');
  const matrix = classifyJob([node('world-matrix', '--scripts=b9-buildings-smoke,b9-capture-smoke', '--worlds=legacy,real')]);
  assert.equal(matrix.class, 'exclusive', 'b9-capture inside world-matrix makes the whole job exclusive');
  assert.ok(matrix.scripts.includes('scripts/b9-buildings-smoke.mjs'));
});

test('--bench, --ab and --perf flags make any job exclusive', () => {
  assert.equal(classifyJob([node('c13-weather-smoke', '--shots')]).class, 'gpu');
  assert.equal(classifyJob([node('c13-weather-smoke', '--bench')]).class, 'exclusive');
  assert.equal(classifyJob([node('r1-player-smoke', '--ab')]).class, 'exclusive');
  assert.equal(classifyJob([node('r1-player-smoke', '--perf=1')]).class, 'exclusive');
});

test('hybrids are gpu and flagged', () => {
  for (const name of ['c13-weather-smoke', 'c14-animals-smoke', 'c15-water-smoke', 'c16-animals-smoke', 'c9-radio-smoke', 't1-transit-smoke', 'opencity-smoke', 'v2-social-smoke']) {
    const result = classifyJob([node(name)]);
    assert.equal(result.class, 'gpu', name);
    assert.equal(result.hybrid, true, name);
  }
  assert.equal(classifyJob([node('r1-player-smoke')]).hybrid, false);
});

test('memory probes run alone on a small machine only', () => {
  assert.equal(scriptClass('scripts/load-memory-probe.mjs', { vramMb: 12_288, ramMb: 65_536 }), 'exclusive');
  assert.equal(scriptClass('scripts/load-memory-probe.mjs', { vramMb: 24_576, ramMb: 15_000 }), 'exclusive');
  assert.equal(scriptClass('scripts/load-memory-probe.mjs', { vramMb: 32_607, ramMb: 65_536 }), 'gpu');
  assert.equal(scriptClass('scripts/load-memory-probe.mjs'), 'exclusive', 'unknown machine: alone');
});

test('the class can be raised but never lowered; no class means exclusive', () => {
  assert.equal(raiseClass('cpu', 'gpu'), 'gpu');
  assert.equal(raiseClass('gpu', 'cpu'), 'gpu');
  assert.equal(raiseClass('exclusive', 'cpu'), 'exclusive');
  assert.equal(raiseClass('gpu', null), 'gpu');
  assert.equal(classifyJob([node('r1-player-smoke')], { exclusive: true }).class, 'exclusive');
  assert.equal(classOf({}), 'exclusive');
  assert.equal(classOf({ class: 'nonsense' }), 'exclusive');
  assert.equal(classOf({ class: 'cpu' }), 'cpu');
  assert.equal(stricter('blender', 'gpu'), 'gpu');
  assert.equal(stricter(undefined, 'cpu'), 'exclusive');
  assert.equal(classifyJob([]).class, 'exclusive');
});

test('world: --world=both and --worlds lists, OPENCITY_WORLD, legacy by default', () => {
  assert.equal(jobWorld([node('gate-smoke', '--world=both')], {}), 'both');
  assert.equal(jobWorld([node('gate-smoke', '--world=real')], {}), 'real');
  assert.equal(jobWorld([node('world-matrix', '--worlds=legacy,real')], {}), 'both');
  assert.equal(jobWorld([node('gate-smoke', '--world=legacy'), node('r1-player-smoke', '--world=real')], {}), 'both');
  assert.equal(jobWorld([node('r1-player-smoke')], { OPENCITY_WORLD: 'real' }), 'real');
  assert.equal(jobWorld([node('r1-player-smoke')], {}), 'legacy');
});

test('seeds: legacy costs what the real world does until it is measured', () => {
  const legacy = costFor(costKey({ script: 'r1-player-smoke', world: 'legacy', tier: 'MEDIUM', os: 'win32' }), {}, { cls: 'gpu' });
  const real = costFor(costKey({ script: 'r1-player-smoke', world: 'real', tier: 'MEDIUM', os: 'win32' }), {}, { cls: 'gpu' });
  assert.deepEqual([legacy.vramMb, legacy.commitMb], [real.vramMb, real.commitMb]);
  assert.deepEqual(seedCost('gpu', { os: 'win32' }), { vramMb: 11_500, commitMb: 20_000 });
  assert.deepEqual(seedCost('gpu', { os: 'linux' }), { vramMb: 11_500, commitMb: 6000 });
  assert.equal(seedCost('gpu', { os: 'linux', script: 'b3-melee-smoke' }).commitMb, 10_500);
  assert.deepEqual(seedCost('blender', { os: 'win32' }), { vramMb: 4000, commitMb: 4000 });
  assert.deepEqual(seedCost('cpu', { os: 'win32' }), { vramMb: 0, commitMb: 2000 });
  assert.deepEqual(seedCost('exclusive', { os: 'win32' }), seedCost('gpu', { os: 'win32' }));
});

test('learned costs need at least 3 samples, then max(p95 × 1.25, p95 + 800)', () => {
  const key = 'r1-player-smoke|legacy|MEDIUM|win32';
  const two = { [key]: { samples: [{ vramMb: 3000, commitMb: 5000 }, { vramMb: 3100, commitMb: 5200 }] } };
  assert.equal(costFor(key, two, { cls: 'gpu' }).source, 'seed');
  const three = { [key]: { samples: [...two[key].samples, { vramMb: 2900, commitMb: 4800 }] } };
  const learned = costFor(key, three, { cls: 'gpu' });
  assert.equal(learned.source, 'learned');
  assert.equal(learned.vramMb, learnedValue(3100));
  assert.equal(learned.vramMb, 3900, 'p95 + 800 wins for small peaks');
  assert.equal(learned.commitMb, 6500, '5200 × 1.25 wins for large peaks');
  // Only the last 20 samples count.
  const old = { [key]: { samples: [...Array.from({ length: 20 }, () => ({ vramMb: 9000, commitMb: 9000 })), ...Array.from({ length: 20 }, () => ({ vramMb: 1000, commitMb: 1000 }))] } };
  assert.equal(costFor(key, old, { cls: 'gpu' }).vramMb, 1800);
});

test('describeJob keys the cost by script, world, tier and OS', () => {
  const job = describeJob([['npx', 'vite', 'build'], node('gate-smoke', '--world=both', '--tier=medium')], { root, os: 'win32', env: {} });
  assert.equal(job.key, 'gate-smoke|both|MEDIUM|win32');
  assert.equal(job.class, 'gpu');
  assert.equal(job.cost.source, 'seed');
  assert.equal(describeJob([['npx', 'vite', 'build']], { os: 'linux', env: {} }).key, 'vite-build|legacy|ANY|linux');
});

test('npm steps: the package.json script is followed, and a bench behind `npm run` is exclusive', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  assert.equal(classifyJob([['npm', 'run', 't6a:c:benchmark']], { root }).class, 'exclusive');
  assert.equal(classifyJob([['npm', 'run', 't6a:c:benchmark']]).class, 'exclusive', 'by its name even without a checkout');
  assert.equal(classifyJob([['npm', 'run', 'city-loop:soak']], { root }).class, 'exclusive');
  assert.deepEqual(classifyJob([['npm', 'run', 't6a:c:benchmark']], { root }).scripts, ['scripts/opencity-gpu-bench.mjs']);
  assert.equal(classifyJob([['npm', 'run', 'build']], { root }).class, 'cpu');
});

test('learned costs use only samples that ran alone', () => {
  const key = costKey({ script: 'x', world: 'legacy', tier: 'MEDIUM', os: 'win32' });
  const alone = [3000, 3100, 3200].map(vramMb => ({ vramMb, commitMb: 5000, ranAlone: true }));
  const shared = [500, 600, 700, 800].map(vramMb => ({ vramMb, commitMb: 1000, ranAlone: false }));
  const cost = costFor(key, { [key]: { samples: [...alone, ...shared] } }, { cls: 'gpu' });
  assert.deepEqual([cost.source, cost.n, cost.vramMb], ['learned', 3, learnedValue(3200)]);
  assert.equal(costFor(key, { [key]: { samples: shared } }, { cls: 'gpu' }).source, 'seed');
});
