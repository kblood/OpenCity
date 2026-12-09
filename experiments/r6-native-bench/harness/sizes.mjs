// What each target costs to ship: raw and gzip bytes of what a player downloads or installs.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const files = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
const measure = list => list.reduce((acc, file) => {
  const bytes = readFileSync(file);
  acc.raw += bytes.length;
  acc.gzip += gzipSync(bytes, { level: 9 }).length;
  return acc;
}, { raw: 0, gzip: 0, files: list.length });
const mb = n => +(n / 1048576).toFixed(2);
const electronDist = dirname(require('electron'));
const out = {
  'A three.js + rapier.js (web download)': measure([join(root, 'web/dist/index.html'), join(root, 'web/dist/bench.js')]),
  'B Electron app (install, Chromium runtime + same page)': measure([...files(electronDist), join(root, 'electron/main.cjs'), join(root, 'web/dist/index.html'), join(root, 'web/dist/bench.js')]),
  'C native exe (wgpu + Rapier, release)': measure([join(root, 'native/target/release/r6bench.exe')]),
  'D Rust WASM (web download, wasm-opt -O3)': measure([join(root, 'web/dist/wasm.html'), join(root, 'native/pkg/r6core.js'), join(root, 'native/pkg/r6core_bg.wasm')]),
};
const rows = Object.entries(out).map(([k, v]) => ({ target: k, rawMB: mb(v.raw), gzipMB: mb(v.gzip), files: v.files }));
console.table(rows);
writeFileSync(join(root, 'results', 'sizes.json'), JSON.stringify(rows, null, 2));
