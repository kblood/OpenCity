// Bundles target A/B (three.js + rapier.js) into web/dist with esbuild: one minified ES module, the way a game ships.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'web', 'dist');
mkdirSync(out, { recursive: true });
await build({ entryPoints: [join(root, 'web', 'bench.js')], bundle: true, minify: true, format: 'esm', target: 'es2022',
  outfile: join(out, 'bench.js'), logLevel: 'info', legalComments: 'none' });
copyFileSync(join(root, 'web', 'index.html'), join(out, 'index.html'));
// Target D page: the Rust/WASM build, same canvas, same report protocol.
writeFileSync(join(out, 'wasm.html'), readFileSync(join(root, 'web', 'wasm.html')));
console.log(`web build -> ${out}`);
