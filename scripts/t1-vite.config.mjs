// Build config for T1 verification when another lane's file in the shared checkout does not parse (it is mid-edit): such a file is
// read from a copy of what that lane last staged (scripts/t1-fallback/<path with / as __>) instead. The copy travels with the
// working tree, so a GPU-farm runner can use it too. Used only by T1 verification builds, never by the game build.
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { defineConfig } from 'vite';

const root = process.cwd().split('\\').join('/');
const fallback = {
  name: 't1-staged-fallback', enforce: 'pre',
  load(id) {
    const file = id.split('?')[0].split('\\').join('/');
    if (!file.startsWith(root + '/src/') || !file.endsWith('.js') || file.includes('/vendor/')) return null;
    try { parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }); return null; } catch { /* broken: look for a copy */ }
    const rel = file.slice(root.length + 1);
    const copy = new URL(`./t1-fallback/${rel.split('/').join('__')}`, import.meta.url);
    if (!existsSync(copy)) return null;
    this.warn(`t1: ${rel} does not parse; using the last staged copy`);
    return readFileSync(copy, 'utf8');
  },
};
export default defineConfig({ base: './', build: { target: 'es2022' }, worker: { format: 'es' }, plugins: [fallback] });
