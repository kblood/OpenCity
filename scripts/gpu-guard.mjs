// Warns when a script that opens Chrome runs outside the GPU lock and the farm. Two Chromes on one GPU skew each
// other's numbers and, on a desktop, take the whole machine; on 2026-12-05 a with-build-lock job and a preview started
// by hand both ran Chrome next to queued gpu-run jobs. Scripts that take the lock themselves (acquireBuildLock) do not
// need this; the ones that do not call `gpuGuard(import.meta.url)` at the top.
//   OPENCITY_GPU_GUARD=refuse turns the warning into exit 2; OPENCITY_GPU_GUARD=off silences it.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Whether a Chrome-opening script runs where nothing serialises it: no lock held for it and no farm job. */
export const unguarded = (env = process.env) => env.OPENCITY_LOCK_HELD !== '1' && !env.OPENCITY_FARM_JOB;

export function gpuGuard(moduleUrl, env = process.env) {
  const script = fileURLToPath(moduleUrl);
  if (!process.argv[1] || resolve(process.argv[1]) !== resolve(script)) return; // imported by another script: its caller decides
  const mode = String(env.OPENCITY_GPU_GUARD ?? 'warn').toLowerCase();
  if (mode === 'off' || !unguarded(env)) return;
  const name = script.replace(/\\/g, '/').replace(/^.*\/scripts\//, 'scripts/');
  const message = `${name} opens Chrome without the GPU lock or the farm. Run it as `
    + `\`node scripts/gpu-run.mjs -- node ${name} ...\` (or with-build-lock) so it queues with the other GPU jobs.`;
  if (mode === 'refuse') {
    console.error(`[gpu-guard] ERROR: ${message} (OPENCITY_GPU_GUARD=refuse)`);
    process.exit(2);
  }
  console.error(`[gpu-guard] WARNING: ${message}`);
}
