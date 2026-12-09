// A7f: copy the A7f paths into the OpenCity-a7f-candidate worktree, build it under the shared lock and stage its dist.
//   node scripts/a7f-cand-build.mjs test-results/a7f/dist-cand3
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquirePatiently } from './a7f-lock.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const worktree = resolve(root, '../OpenCity-a7f-candidate');
const paths = ['src/game/economy/index.js', 'src/game/economy/storefronts.js', 'src/game/vehicles/vehicle-batches.js',
  'src/game/vehicles/visuals.js', 'tests/vehicles.test.js', 'tests/static-batch.test.js', 'tools/sync.mjs',
  ...process.argv.slice(3)];
for (const path of paths) cpSync(resolve(root, path), resolve(worktree, path));
const unlock = await acquirePatiently(root);
try {
  execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: worktree, stdio: 'inherit' });
} finally { unlock(); }
const out = resolve(root, process.argv[2]);
rmSync(out, { recursive: true, force: true });
cpSync(resolve(worktree, 'dist'), out, { recursive: true });
