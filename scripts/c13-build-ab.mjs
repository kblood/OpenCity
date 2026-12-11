// C13: before / after of the weather system on one machine, in one job. Builds the commit before it (1984ebb^) and the commit itself
// (1984ebb), both on today's src/vendor and public (so the weather extension's tuning is in "after" and the other lanes' work is in
// neither), then alternates the uncapped clear-vs-rain A/B of c13-weather-smoke.mjs between the two builds, so machine load hits both.
//   node scripts/c13-build-ab.mjs --tiers=high --reps=3 --out=test-results/c13/build-ab
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const tiers = arg('tiers', 'high');
const reps = Number(arg('reps', 3));
const out = resolve(root, arg('out', 'test-results/c13/build-ab'));
const builds = { before: '1984ebb^', after: '1984ebb' };
mkdirSync(out, { recursive: true });

function build(name, rev) {
  const dir = resolve(out, 'src-' + name), dist = resolve(out, 'dist-' + name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = execFileSync('git', ['archive', rev], { windowsHide: true, cwd: root, maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x'], { windowsHide: true, input: archive, cwd: dir }); // cwd, not -C: GNU tar reads a drive letter's colon as a remote host
  cpSync(resolve(root, 'src/vendor'), resolve(dir, 'src/vendor'), { recursive: true });
  cpSync(resolve(root, 'public'), resolve(dir, 'public'), { recursive: true });
  const result = spawnSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir'],
    { windowsHide: true, cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.status !== 0 || !existsSync(resolve(dist, 'index.html'))) throw new Error(`build ${name} failed: ${(result.stderr || result.stdout).slice(-800)}`);
  rmSync(dir, { recursive: true, force: true });
  return dist;
}

const dists = Object.fromEntries(Object.entries(builds).map(([name, rev]) => [name, build(name, rev)]));
const summary = { tiers, reps, rows: [] };
for (let rep = 1; rep <= reps; rep++) {
  for (const name of rep % 2 ? ['before', 'after'] : ['after', 'before']) {
    const dir = resolve(out, `${name}-${rep}`);
    const result = spawnSync(process.execPath, [resolve(root, 'scripts/c13-weather-smoke.mjs'), '--ab', ...(name === 'before' ? ['--legacy'] : []),
      `--dist=${dists[name]}`, `--tiers=${tiers}`, '--weather=rain', '--rounds=3', '--seconds=6', `--out=${dir}`], { windowsHide: true, cwd: root, encoding: 'utf8', env: process.env, maxBuffer: 1 << 26 });
    process.stdout.write(`${name} #${rep}\n${result.stdout.split('\n').filter(line => /^(minimal|low|medium|high) \{/.test(line)).join('\n')}\n`);
    try { summary.rows.push({ build: name, rep, ab: JSON.parse(readFileSync(resolve(dir, 'report.json'), 'utf8')).ab }); } catch (error) { console.error(name, rep, 'no report', error.message); }
  }
}
writeFileSync(resolve(out, 'summary.json'), JSON.stringify(summary, null, 1));
for (const tier of tiers.split(',')) {
  for (const name of ['before', 'after']) {
    const rows = summary.rows.filter(row => row.build === name && row.ab?.[tier]);
    const mean = key => rows.length ? (rows.reduce((sum, row) => sum + row.ab[tier][key].mean, 0) / rows.length).toFixed(2) : 'n/a';
    console.log(`${tier} ${name}: clear ${mean('clear')} ms, rain ${mean('rain')} ms (mean of ${rows.length} runs; the weather kind is ${name === 'before' ? 'old rain' : 'new rain'})`);
  }
}
