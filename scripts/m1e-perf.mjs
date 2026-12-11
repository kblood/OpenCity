// M1-E perf A/B on one machine, one build: the GPU bench (draws, triangles, frame p50/p95, renderer textures and geometries)
// and the load-memory probe (peak process memory of one load), with the car materials on and off (`?carMaterials=off`, the cars
// as before M1-E), in the order given. Steps of one farm job make an ABBA and a BAAB, so both sides share the machine and its
// warm-up; each step runs two sides (about 12 min), and `--build` builds first, so four steps hold both orders:
//   node scripts/gpu-run.mjs --lane=m1e -- node scripts/m1e-perf.mjs --build --order=on,off '&&' node scripts/m1e-perf.mjs --order=off,on //     '&&' node scripts/m1e-perf.mjs --order=off,on '&&' node scripts/m1e-perf.mjs --order=on,off
// Per side: the lineup (every car model up close) on --lineup-tiers, the drive on --drive-tiers, the memory probe on
// --memory-tier, uncapped (Chrome's frame-rate limit and vsync off), so frame time is the cost.
// [--lineup-tiers=high,medium,low,minimal] [--drive-tiers=medium] [--memory-tier=medium] [--duration=15] [--out=test-results/m1e/perf].
// Each side writes <out>/<side>-<stamp>-<scenario>/ (the bench's JSON and Markdown) and <out>/memory/<tier>-<side>-<stamp>.json.
import { spawnSync } from 'node:child_process';

const arg = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const order = arg('order', 'on,off').split(',');
const lineupTiers = arg('lineup-tiers', 'high,medium,low,minimal');
const driveTiers = arg('drive-tiers', 'medium');
const memoryTier = arg('memory-tier', 'medium').toLowerCase();
const duration = arg('duration', '15');
const out = arg('out', 'test-results/m1e/perf');
for (const side of order) if (!['on', 'off'].includes(side)) throw new Error(`--order takes on and off (got ${side})`);

const failed = [];
if (process.argv.includes('--build')) {
  console.log('[m1e-perf] npx vite build');
  const built = spawnSync('npx', ['vite', 'build'], { windowsHide: true, stdio: 'inherit', shell: process.platform === 'win32' });
  if (built.status !== 0) throw new Error(`vite build failed: exit ${built.status ?? built.signal}`);
}
function run(script, args) {
  console.log(`[m1e-perf] node ${script} ${args.join(' ')}`);
  const result = spawnSync(process.execPath, [script, ...args], { windowsHide: true, stdio: 'inherit' });
  if (result.status !== 0) failed.push(`${script} ${args.join(' ')}: exit ${result.status ?? result.signal}`);
}
for (const side of order) {
  const stamp = `${side}-${Date.now().toString(36)}`;
  const off = side === 'off' ? ['--query=carMaterials=off'] : [];
  for (const [scenario, tiers] of [['lineup', lineupTiers], ['drive', driveTiers]]) {
    if (!tiers) continue;
    run('scripts/opencity-gpu-bench.mjs', ['--existing-dist', '--uncapped', `--tiers=${tiers}`, `--scenarios=${scenario}`, `--duration=${duration}`,
      `--results-dir=${out}/${stamp}-${scenario}`, ...off]);
  }
  if (memoryTier !== 'none') {
    run('scripts/load-memory-probe.mjs', [`--tier=${memoryTier}`, `--out=${out}/memory`, `--name=${memoryTier}-${stamp}`,
      ...(side === 'off' ? ['--params=carMaterials=off'] : [])]);
  }
}
for (const line of failed) console.log(`[m1e-perf] FAILED ${line}`);
console.log(failed.length ? 'M1E PERF FAIL' : 'M1E PERF PASS');
process.exitCode = failed.length ? 1 : 0;
