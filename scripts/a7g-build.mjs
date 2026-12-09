// Build this checkout into a named directory under the shared OpenCity build lock:
//   node scripts/a7g-build.mjs test-results/a7g/dist-control
// The lock lives in the main OpenCity checkout (OPENCITY_LOCK_ROOT), so worktree builds queue with every lane.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { acquirePatiently } from './a7f-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const lockRoot = process.env.OPENCITY_LOCK_ROOT ?? resolve(root, '../../OpenCity');
const outDir = resolve(root, process.argv[2] ?? 'test-results/a7g/dist');
const gameDev = resolve(root, '../..');
const env = { ...process.env,
  GAMESYSTEMS_DIR: process.env.GAMESYSTEMS_DIR ?? resolve(gameDev, 'temp/gs-main'),
  GAMESYSTEMS_MELEE_DIR: process.env.GAMESYSTEMS_MELEE_DIR ?? resolve(gameDev, 'temp/gs-melee'),
  CONTRACTS_DIR: process.env.CONTRACTS_DIR ?? resolve(gameDev, 'NightfallContractsWebXR-interaction') };
const unlock = await acquirePatiently(lockRoot);
try {
  execFileSync(process.execPath, ['tools/sync.mjs'], { cwd: root, stdio: 'inherit', env });
  await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  console.log('built', outDir);
} finally { unlock(); }
