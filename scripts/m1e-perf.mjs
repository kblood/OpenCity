// M1-E perf A/B on one machine, one build: the GPU bench (draws, triangles, frame p50/p95, renderer textures and geometries)
// and the load-memory probe (peak process memory of one load), with the car materials on and off (`?carMaterials=off`, the cars
// as before M1-E), in the order given. Two steps of one farm job make an ABBA, so both sides share the machine and its warm-up:
//   node scripts/gpu-run.mjs --lane=m1e -- npx vite build '&&' node scripts/m1e-perf.mjs --order=on,off '&&' node scripts/m1e-perf.mjs --order=off,on
// [--tier=medium] [--scenarios=lineup,drive] [--duration=20] [--out=test-results/m1e/perf]. Each side writes
// <out>/bench-<side>-<stamp>/ (the bench's JSON and Markdown) and <out>/memory/<tier>-<side>-<stamp>.json.
import { spawnSync } from 'node:child_process';

const arg = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const order = arg('order', 'on,off').split(',');
const tier = arg('tier', 'medium').toLowerCase();
const scenarios = arg('scenarios', 'lineup,drive');
const duration = arg('duration', '20');
const out = arg('out', 'test-results/m1e/perf');
for (const side of order) if (!['on', 'off'].includes(side)) throw new Error(`--order takes on and off (got ${side})`);

const failed = [];
function run(script, args) {
  console.log(`[m1e-perf] node ${script} ${args.join(' ')}`);
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit' });
  if (result.status !== 0) failed.push(`${script} ${args.join(' ')}: exit ${result.status ?? result.signal}`);
}
for (const side of order) {
  const stamp = `${side}-${Date.now().toString(36)}`;
  run('scripts/opencity-gpu-bench.mjs', ['--existing-dist', `--tiers=${tier}`, `--scenarios=${scenarios}`, `--duration=${duration}`,
    `--results-dir=${out}/bench-${stamp}`, ...(side === 'off' ? ['--query=carMaterials=off'] : [])]);
  run('scripts/load-memory-probe.mjs', [`--tier=${tier}`, `--out=${out}/memory`, `--name=${tier}-${stamp}`,
    ...(side === 'off' ? ['--params=carMaterials=off'] : [])]);
}
for (const line of failed) console.log(`[m1e-perf] FAILED ${line}`);
console.log(failed.length ? 'M1E PERF FAIL' : 'M1E PERF PASS');
process.exitCode = failed.length ? 1 : 0;
