// Builds target C (native exe) and target D (wasm32 + wasm-bindgen glue + wasm-opt -O3) with at most 4 cargo jobs.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const native = join(root, 'native');
const env = { ...process.env, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? '4' };
const run = (cmd, args, cwd = native) => { console.log(`> ${cmd} ${args.join(' ')}`); execFileSync(cmd, args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' }); };
run('cargo', ['build', '--release']);
run('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--lib']);
run('wasm-bindgen', ['--target', 'web', '--out-dir', 'pkg', 'target/wasm32-unknown-unknown/release/r6core.wasm']);
// Same treatment rapier.js gets before publishing: binaryen's optimiser on the final module.
run(join(root, 'node_modules', '.bin', 'wasm-opt'), ['-O3', '--enable-bulk-memory', '--enable-nontrapping-float-to-int', '--enable-sign-ext', '--enable-mutable-globals', '--enable-reference-types', '--enable-multivalue', 'pkg/r6core_bg.wasm', '-o', 'pkg/r6core_bg.wasm']);
