// The CI pipeline, shared by .github/workflows/ci.yml and `npm run ci`.
//   node tools/ci.mjs                  every step, in order, then a summary
//   node tools/ci.mjs --step lint      just one step (the workflow runs one step per name)
// Steps: lint, syntax, test, vendor, assets, build. GPU smokes are not CI: the runner has no GPU.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { cpus, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const SKIPPED = Symbol('skipped');

function run(args, options = {}) {
  const result = spawnSync(node, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  return result.status === 0;
}

function trackedScripts() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', '*.js', '*.mjs'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
    const files = out.split('\0').filter(Boolean);
    if (files.length) return files;
  } catch { /* no git: walk */ }
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(join(root, dir))) {
      if (['node_modules', 'dist', 'test-results', '.git', 'vendor'].includes(name)) continue;
      const rel = dir ? posix.join(dir, name) : name;
      if (statSync(join(root, rel)).isDirectory()) walk(rel); else if (/\.m?js$/.test(name)) files.push(rel);
    }
  };
  walk('');
  return files;
}

const steps = {
  // ESLint: parse errors and no-undef are errors, no-unused-vars warns (eslint.config.js).
  lint: () => run(['node_modules/eslint/bin/eslint.js', '.']),

  // node --check on every tracked .js/.mjs file, a few at a time.
  async syntax() {
    const files = trackedScripts();
    const failures = [];
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const file = files[next++];
        await new Promise(done => {
          const child = spawn(node, ['--check', file], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
          let stderr = '';
          child.stderr.on('data', chunk => { stderr += chunk; });
          child.on('close', code => { if (code !== 0) failures.push(`${file}\n${stderr}`); done(); });
        });
      }
    };
    await Promise.all(Array.from({ length: Math.max(2, Math.min(8, cpus().length)) }, worker));
    for (const failure of failures) console.error(failure);
    console.log(`node --check: ${files.length - failures.length}/${files.length} files parse`);
    return failures.length === 0;
  },

  // With src/vendor present this is plain `node --test`. On a runner src/vendor is absent (git-ignored, copied from sibling
  // checkouts), so the files that import it cannot load: each test file runs on its own, files that fail only because
  // src/vendor is missing are listed as skipped, and every other failure still fails the step. Lane R1 removes the exemption.
  async test() {
    if (existsSync(join(root, 'src/vendor'))) return run(['--test']);
    // The files `node --test` discovers by default.
    const pattern = /(^|\/)(test\/.*\.m?js|test\.m?js|test-[^/]*\.m?js|[^/]*[._-]test\.m?js)$/;
    const files = trackedScripts().filter(file => pattern.test(file));
    const skipped = [];
    const failed = [];
    let passed = 0;
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const file = files[next++];
        await new Promise(done => {
          const child = spawn(node, ['--test', file], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
          let output = '';
          child.stdout.on('data', chunk => { output += chunk; });
          child.stderr.on('data', chunk => { output += chunk; });
          child.on('close', code => {
            if (code === 0) passed++;
            else if (/ERR_MODULE_NOT_FOUND[^\n]*src[\\/]vendor|src[\\/]vendor lacks/.test(output)) skipped.push(file);
            else failed.push(`${file}\n${output}`);
            done();
          });
        });
      }
    };
    await Promise.all(Array.from({ length: Math.max(2, Math.min(8, cpus().length)) }, worker));
    for (const failure of failed) console.error(failure);
    console.log(`NOTICE: src/vendor is missing, so ${skipped.length} test file(s) that import it were skipped (lane R1): ${skipped.sort().join(', ')}`);
    console.log(`tests: ${passed} file(s) passed, ${skipped.length} skipped for a missing src/vendor, ${failed.length} failed of ${files.length}`);
    return failed.length === 0;
  },

  // R1 adds vendor.lock.json and `tools/sync.mjs --check`. Until the lock exists this step is skipped with a notice.
  vendor() {
    if (!existsSync(join(root, 'vendor.lock.json'))) {
      console.log('NOTICE: vendor.lock.json does not exist yet (lane R1), so the vendor check is skipped.');
      return SKIPPED;
    }
    return run(['tools/sync.mjs', '--check']);
  },

  // Report-only until the listed gaps are closed (`--strict` fails on gaps); NC/ND licences always fail.
  assets: () => run(['tools/asset-licences.mjs']),

  // The build needs src/vendor, public/avatar-assets and public/vehicle-assets, which `npm run sync` copies from sibling
  // checkouts (git-ignored, so absent on a runner). Skipped there until R1 makes the vendored tree reproducible from the lock.
  build() {
    if (!existsSync(join(root, 'src/vendor')) || !existsSync(join(root, 'public/vehicle-assets'))) {
      console.log('NOTICE: src/vendor or the synced asset folders are missing (git-ignored, copied from sibling checkouts by `npm run sync`), so the build is skipped. Lane R1 will make them reproducible from vendor.lock.json.');
      return SKIPPED;
    }
    // vite directly: `npm run build` would first run `sync`, which needs the sibling checkouts. The output goes to a temp
    // folder so a CI run never overwrites the dist/ that the lanes' browser runs serve under the shared .build-lock.
    const out = mkdtempSync(join(tmpdir(), 'opencity-ci-dist-'));
    try { return run(['node_modules/vite/bin/vite.js', 'build', '--outDir', out, '--emptyOutDir']); } finally { rmSync(out, { recursive: true, force: true }); }
  },
};

const requested = process.argv.flatMap((arg, i, all) => arg === '--step' ? [all[i + 1]] : []);
const names = requested.length ? requested : Object.keys(steps);
for (const name of names) if (!steps[name]) { console.error(`ci: unknown step "${name}". Steps: ${Object.keys(steps).join(', ')}`); process.exit(2); }

const results = [];
for (const name of names) {
  console.log(`\n=== ci: ${name} ===`);
  const started = Date.now();
  let outcome;
  try { outcome = await steps[name](); } catch (error) { console.error(error); outcome = false; }
  const label = outcome === SKIPPED ? 'skipped' : outcome ? 'ok' : 'FAILED';
  results.push(`${name}: ${label} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  if (!outcome) process.exitCode = 1;
}
console.log(`\n=== ci summary ===\n${results.join('\n')}`);
