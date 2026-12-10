import { defineConfig } from 'vite';
import { resolveBuildInfo } from './tools/build-info.mjs';
import { missingSyncedFiles } from './tools/vendor-dirs.mjs';

// R5: the milestone, short sha and date that the HUD label shows, plus the "What's new" list (docs/milestones/<ver>.md).
const buildInfo = resolveBuildInfo({ root: import.meta.dirname });

// The synced public/ folders (weapon models, vehicles, avatars, ...) are gitignored and copied into dist as they are. A build
// without them used to pass and serve index.html for every missing file (the SPA fallback), so the game and the smokes
// failed far from the cause. Fail the build here instead, naming the files.
const syncedAssets = {
  name: 'opencity-synced-assets',
  apply: 'build',
  buildStart() {
    const missing = missingSyncedFiles(import.meta.dirname, { only: 'public/' });
    if (missing.length) {
      this.error(`${missing.length} synced asset file(s) listed in vendor.lock.json are missing, e.g. ${missing.slice(0, 3).join(', ')}. `
        + 'Run `npm run sync` (or `node tools/fetch-vendor.mjs` in a clean clone) before `vite build`.');
    }
  },
};

export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  worker: { format: 'es' },
  // R4-3: Jolt as a separate .wasm (compiled while it downloads) instead of the 3.6 MB base64 `wasm-compat` build; same API.
  resolve: { alias: [{ find: /^jolt-physics$/, replacement: 'jolt-physics/wasm' }] },
  define: { __OPENCITY_BUILD__: JSON.stringify(buildInfo) },
  plugins: [syncedAssets],
});
