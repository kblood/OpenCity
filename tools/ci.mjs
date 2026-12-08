// The CI pipeline, shared by .github/workflows/ci.yml and `npm run ci`.
//   node tools/ci.mjs                  every step, in order, then a summary
//   node tools/ci.mjs --step lint      just one step (the workflow runs one step per name)
// Steps: lint, syntax, restore, test, vendor, assets, build. GPU smokes are not CI: the runner has no GPU.
// `restore` fetches the vendored code at the commits in vendor.lock.json (tools/fetch-vendor.mjs) when src/vendor is absent
// or on a CI runner, so every later step runs on exactly the locked vendor tree.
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

  // Restore src/vendor and the synced asset folders from vendor.lock.json. Locally an existing copy is kept: it may be a
  // lane's work in progress (`vendor` then reports whether it matches the lock).
  restore() {
    const present = existsSync(join(root, 'src/vendor')) && existsSync(join(root, 'public/vehicle-assets'))
      && existsSync(join(root, 'public/avatar-assets')) && existsSync(join(root, 'public/gunshot-audio')) && existsSync(join(root, 'public/animal-assets'));
    if (present && !process.env.CI) {
      console.log('NOTICE: src/vendor is present, so it is kept (not a CI runner). `vendor` checks it against the lock.');
      return SKIPPED;
    }
    return run(['tools/fetch-vendor.mjs']);
  },

  test: () => run(['--test']),

  // Every vendored file must match its sha256 in vendor.lock.json, and the game's imports must resolve inside it.
  vendor: () => run(['tools/sync.mjs', '--check']),

  // Report-only until the listed gaps are closed (`--strict` fails on gaps); NC/ND licences always fail.
  assets: () => run(['tools/asset-licences.mjs']),

  // vite directly: `npm run build` would first run `sync`. The output goes to a temp folder so a CI run never overwrites
  // the dist/ that the lanes' browser runs serve under the shared .build-lock.
  build() {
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
