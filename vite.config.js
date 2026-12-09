import { defineConfig } from 'vite';
import { resolveBuildInfo } from './tools/build-info.mjs';

// R5: the milestone, short sha and date that the HUD label shows, plus the "What's new" list (docs/milestones/<ver>.md).
const buildInfo = resolveBuildInfo({ root: import.meta.dirname });

export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  worker: { format: 'es' },
  define: { __OPENCITY_BUILD__: JSON.stringify(buildInfo) },
});
