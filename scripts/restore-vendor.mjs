// Restore the synced vendor folders when any file vendor.lock.json lists is missing, then exit; a no-op when all are there.
//   node scripts/gpu-run.mjs -- node scripts/restore-vendor.mjs '&&' npx vite build '&&' node scripts/<smoke>.mjs
// A farm runner older than the VENDOR_DIRS fix (public/weapon-assets) cleans that folder out of its checkout after the first job
// on a lock and does not restore it while the lock hash is unchanged, so `vite build` then stops on the missing weapon models.
// A job step may only run scripts/<name>.mjs, so this wraps tools/fetch-vendor.mjs for such a runner.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { missingSyncedFiles } from '../tools/vendor-dirs.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const missing = missingSyncedFiles(root);
if (!missing.length) {
  console.log('restore-vendor: every synced file is there');
} else {
  console.log(`restore-vendor: ${missing.length} synced file(s) missing (e.g. ${missing.slice(0, 3).join(', ')}); running tools/fetch-vendor.mjs`);
  const run = spawnSync(process.execPath, ['tools/fetch-vendor.mjs'], { windowsHide: true, cwd: root, stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
}
