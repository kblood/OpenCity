// Runs several T1 smoke modes back to back under ONE hold of the shared build lock (each capped at 15 minutes):
//   OPENCITY_SMOKE_GPU=1 node scripts/with-build-lock.mjs -- node scripts/t1-run.mjs bus,metro [--dist=...] [--tiers=...]
import { spawnSync } from 'node:child_process';
const modes = (process.argv[2] ?? 'bus').split(',');
const rest = process.argv.slice(3);
let code = 0;
for (const mode of modes) {
  const result = spawnSync(process.execPath, ['scripts/t1-transit-smoke.mjs', `--${mode}`, ...rest], { windowsHide: true, stdio: 'inherit', timeout: 15 * 60_000, env: { ...process.env, OPENCITY_LOCK_HELD: '1' } });
  if (result.status !== 0) { code = 1; console.error(`T1 ${mode}: exit ${result.status ?? result.signal}`); }
}
process.exit(code);
