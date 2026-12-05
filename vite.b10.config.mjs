import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
// temporary: B9's working-copy view.js is mid-edit and does not parse; build with its staged version
const staged = fileURLToPath(new URL('./src/game/buildings/view.b10tmp.js', import.meta.url));
export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  worker: { format: 'es' },
  plugins: [{
    name: 'b10-staged-view',
    enforce: 'pre',
    resolveId(source, importer) {
      if (/(^|\/)view\.js$/.test(source) && importer && /buildings[\\/]/.test(importer) && !source.includes('b10tmp')) return staged;
      return null;
    },
  }],
});
