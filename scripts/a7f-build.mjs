// Build into a dedicated directory under the shared build lock: node scripts/a7f-build.mjs test-results/a7f/dist-x
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { acquirePatiently as acquireBuildLock } from './a7f-lock.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = resolve(root, process.argv[2] ?? 'test-results/a7f/dist');
const unlock = await acquireBuildLock(root);
try {
  execFileSync(process.execPath, ['tools/sync.mjs'], { windowsHide: true, cwd: root, stdio: 'inherit' });
  await build({ root, build: { outDir, emptyOutDir: true } });
} finally { unlock(); }
