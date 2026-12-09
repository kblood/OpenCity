// Runs the R6 matrix: every target --rounds times (default 3), one GPU-queue job per run so other lanes interleave.
// The order rotates each round so no target always runs first or last. Invoke from the OpenCity checkout root:
//   node experiments/r6-native-bench/harness/run-matrix.mjs [--rounds=3] [--targets=a,b,c]
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const openCity = join(here, '..', '..', '..');
const DEFAULT = ['chrome-headed', 'chrome-headless', 'electron', 'native-dx12', 'native-vulkan', 'wasm-webgl', 'wasm-webgpu',
  'chrome-headed-pptr', 'chrome-headless-poll', 'chrome-headless-uncapped', 'chrome-headless-swiftshader'];
const { values } = parseArgs({ options: { rounds: { type: 'string', default: '3' }, targets: { type: 'string' } } });
const targets = values.targets ? values.targets.split(',') : DEFAULT;
const harness = relative(openCity, join(here, 'run-bench.mjs')).replaceAll('\\', '/');
const failures = [];
for (let round = 0; round < Number(values.rounds); round += 1) {
  const order = targets.map((_, i) => targets[(i + round * 3) % targets.length]);
  for (const target of order) {
    console.log(`\n=== round ${round + 1}: ${target}`);
    const result = spawnSync(process.execPath, [join(openCity, 'scripts', 'gpu-run.mjs'), '--lane=r6', '--local', '--', 'node', harness, `--target=${target}`],
      { cwd: openCity, stdio: 'inherit' });
    if (result.status !== 0) failures.push(`${target} round ${round + 1}: exit ${result.status}`);
  }
}
console.log(failures.length ? `\nfailures:\n${failures.join('\n')}` : '\nall runs passed');
