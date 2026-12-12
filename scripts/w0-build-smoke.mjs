// W0 before/after on one machine: builds this commit (after) and the same tree with src/game/main.js taken from
// `--base` (before: the game without the world adapter), then runs scripts/w0-world-smoke.mjs on one tier.
//
//   node scripts/w0-build-smoke.mjs --tier=medium --base=<master sha>
//
// Both builds go under dist/ (ignored); results go to test-results/w0-world/<tier>/. main.js is restored afterwards.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = arg('tier', 'medium').toUpperCase();
const base = arg('base');
if (!['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'].includes(tier)) throw new Error(`unknown tier ${tier}`);
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) throw new Error('--base=<sha> of master is required');
const run = (cmd, args) => execFileSync(cmd, args, { windowsHide: true, stdio: 'inherit' });
const git = (...args) => execFileSync('git', args, { windowsHide: true, encoding: 'utf8' });
const vite = 'node_modules/vite/bin/vite.js';
const name = tier.toLowerCase();
const after = `dist/w0-after-${name}`, before = `dist/w0-before-${name}`;

try { git('cat-file', '-e', `${base}^{commit}`); } catch { run('git', ['fetch', '--no-tags', '--quiet', 'origin', base]); }
const t0 = Date.now();
run(process.execPath, [vite, 'build', '--outDir', after, '--emptyOutDir']);
const original = git('show', 'HEAD:src/game/main.js');
const current = execFileSync('git', ['show', `${base}:src/game/main.js`], { windowsHide: true });
try {
  writeFileSync('src/game/main.js', current);
  run(process.execPath, [vite, 'build', '--outDir', before, '--emptyOutDir']);
} finally {
  // Put back what the working tree had (on a farm runner that is the job commit).
  try { execFileSync('git', ['checkout', 'HEAD', '--', 'src/game/main.js'], { windowsHide: true }); } catch { writeFileSync('src/game/main.js', original); }
}
console.error(`[w0] ${tier}: builds took ${Math.round((Date.now() - t0) / 1000)} s`);
run(process.execPath, ['scripts/w0-world-smoke.mjs', `--before=${before}`, `--after=${after}`, `--tiers=${tier}`,
  `--out=test-results/w0-world/${name}`, `--port=${5671 + 2 * ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'].indexOf(tier)}`]);
