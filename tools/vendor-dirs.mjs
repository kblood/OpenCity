// The folders `tools/sync.mjs` writes, read from vendor.lock.json instead of a hand-kept list.
// They are gitignored (generated from the pinned GameSystems, CharacterCreator and creature-kit commits), so every flow that
// cleans or rebuilds a checkout must know all of them: the farm runner (`git clean` keeps them, a missing one is restored),
// `tools/ci.mjs restore` and the build guard in vite.config.js. A hand-kept list once lacked public/weapon-assets, so farm
// checkouts lost it on every job, `dist/weapon-assets/validation.json` fell through to index.html and w2-weapons failed.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The top-level synced folders a lock describes: `src/vendor` plus each copy outside it (`public/weapon-assets`, ...). */
export function syncedDirs(lock) {
  const dirs = new Set(['src/vendor']);
  for (const key of Object.keys(lock?.copies ?? {})) dirs.add(key === 'src/vendor' || key.startsWith('src/vendor/') ? 'src/vendor' : key);
  return [...dirs].sort();
}

/** The lock of a checkout, or null when it has none (or it does not parse). */
export function readLock(root) {
  try { return JSON.parse(readFileSync(join(root, 'vendor.lock.json'), 'utf8')); } catch { return null; }
}

/**
 * Every synced file the lock lists that is missing from `root`, as `<copy>/<file>` paths (empty when all are there).
 * `only` limits it to copies under that prefix (`public/` for what a build serves).
 */
export function missingSyncedFiles(root, { lock = readLock(root), only = '' } = {}) {
  const missing = [];
  for (const [key, copy] of Object.entries(lock?.copies ?? {})) {
    if (!key.startsWith(only)) continue;
    for (const file of Object.keys(copy.files ?? {})) if (!existsSync(join(root, key, file))) missing.push(`${key}/${file}`);
  }
  return missing;
}
