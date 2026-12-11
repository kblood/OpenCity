// R7-8: the farm gate, one command. Builds, runs scripts/gate-smoke.mjs in both worlds on the GPU farm, prints the matrix.
//   node scripts/farm-gate.mjs [--world=both|legacy|real] [--parts=...] [--tier=MEDIUM] [--lane=r7-8] [--local]   (--local: this PC's GPU instead of the farm)
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: { world: { type: 'string', default: 'both' }, parts: { type: 'string', default: '' }, lane: { type: 'string', default: 'gate' }, tier: { type: 'string', default: '' }, local: { type: 'boolean' } } });
const args = [`--world=${values.world}`, '--out=test-results/gate', ...(values.parts ? [`--parts=${values.parts}`] : []), ...(values.tier ? [`--tier=${values.tier}`] : [])];
const run = spawnSync(process.execPath, ['scripts/gpu-run.mjs', `--lane=${values.lane}`, ...(values.local ? ['--local'] : []), '--', 'npx', 'vite', 'build', '&&', 'node', 'scripts/gate-smoke.mjs', ...args], { windowsHide: true, stdio: 'inherit' });
process.exit(run.status ?? 1);
