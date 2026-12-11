// P1 A/B on one machine: the build at --base (default: the public test build) against this checkout, interleaved tier by tier,
// so both see the same machine state. Runs scripts/p1-player-lag.mjs (this checkout's copy) on both builds.
//   node scripts/gpu-run.mjs --machine=X -- node scripts/p1-ab.mjs --base=6fa4000 --tiers=minimal,low,medium,high --seconds=120
//   --auto           the "after" runs use the AUTO preference (the player's default) instead of a pinned tier, and the "before"
//                    runs use MEDIUM (what AUTO meant before P1); give one tier name in --tiers for the label.
//   --cpu-throttle=N --uncapped --phases=walk,drive --width --height --dpr are passed through.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const flag = name => process.argv.includes(`--${name}`);
const base = option('base', '6fa4000');
// --head=REV builds the 'after' side from a commit instead of this checkout (an A/B of one lane's range on a busy master).
const head = option('head');
const tiers = option('tiers', 'minimal,low,medium,high').split(',');
const label = option('label', 'ab');
const out = option('out', `test-results/p1/ab/${label}`);
const work = resolve(root, 'test-results/p1/ab/work');
const vite = resolve(root, 'node_modules/vite/bin/vite.js');
const pass = ['seconds', 'cpu-throttle', 'phases', 'width', 'height', 'dpr'].flatMap(name => option(name) ? [`--${name}=${option(name)}`] : [])
  .concat(flag('uncapped') ? ['--uncapped'] : []);
const run = (command, args, cwd = root) => {
  console.log(`p1-ab: ${command} ${args.join(' ')}${cwd === root ? '' : ` (in ${cwd})`}`);
  const result = spawnSync(command, args, { windowsHide: true, cwd, stdio: 'inherit', shell: false });
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}`);
};

mkdirSync(work, { recursive: true });
// A commit's tree, unpacked next to this checkout so it resolves the same node_modules by walking up; its own vendor lock.
const unpack = (rev, name) => {
  const dir = resolve(work, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = execFileSync('git', ['archive', '--format=tar', rev], { windowsHide: true, cwd: root, maxBuffer: 1 << 30 });
  // cwd, not -C: Git for Windows' GNU tar reads 'C:' in a path as a remote host.
  execFileSync('tar', ['-x'], { windowsHide: true, cwd: dir, input: archive });
  run(process.execPath, ['tools/fetch-vendor.mjs'], dir);
  return dir;
};
run(process.execPath, [vite, 'build', '--outDir', resolve(work, 'dist-before'), '--emptyOutDir'], unpack(base, 'before-src'));
run(process.execPath, [vite, 'build', '--outDir', resolve(work, 'dist-after'), '--emptyOutDir'], head ? unpack(head, 'after-src') : root);
if (!existsSync(resolve(work, 'dist-before/index.html')) || !existsSync(resolve(work, 'dist-after/index.html'))) throw new Error('a build is missing');

const auto = flag('auto');
for (const tier of tiers) {
  for (const side of ['before', 'after']) {
    const args = ['scripts/p1-player-lag.mjs', `--dist=${resolve(work, `dist-${side}`)}`, `--out=${out}`, `--label=${label}-${side}-${tier}`,
      `--tiers=${auto && side === 'before' ? 'medium' : tier}`, ...pass];
    if (auto && side === 'after') args.push('--auto', '--query=autoQuality=on');
    run(process.execPath, args);
  }
}
console.log(`p1-ab: done; reports in ${out}`);
