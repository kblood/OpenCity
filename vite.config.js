import { defineConfig } from 'vite';
import { resolveBuildInfo } from './tools/build-info.mjs';

// R5: the milestone, short sha and date that the HUD label shows, plus the "What's new" list (docs/milestones/<ver>.md).
const buildInfo = resolveBuildInfo({ root: import.meta.dirname });

export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  worker: { format: 'es' },
  // R4-3: Jolt as a separate .wasm (compiled while it downloads) instead of the 3.6 MB base64 `wasm-compat` build; same API.
  resolve: { alias: [{ find: /^jolt-physics$/, replacement: 'jolt-physics/wasm' }] },
  define: { __OPENCITY_BUILD__: JSON.stringify(buildInfo) },
});
