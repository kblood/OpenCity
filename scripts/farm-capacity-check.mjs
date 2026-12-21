// What a Linux farm runner has to spare: RAM, swap, disk, CPU load, build tools and who holds VRAM. Read-only.
//   node scripts/gpu-run.mjs --machine=<runner> --remote -- node scripts/farm-capacity-check.mjs
// The log goes to lanes and reports, so it prints no user names, addresses, paths under a home folder or file lists.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, readlinkSync, statfsSync } from 'node:fs';
import { cpus, homedir, loadavg, release } from 'node:os';
import { join } from 'node:path';

const read = file => { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } };
const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const print = (name, value) => console.log(`${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
if (process.platform !== 'linux') { console.log('farm-capacity-check: Linux runners only'); process.exit(2); }

const meminfo = Object.fromEntries(read('/proc/meminfo').split('\n').map(line => /^(\w+):\s+(\d+)/.exec(line)).filter(Boolean)
  .map(([, key, kb]) => [key, Math.round(Number(kb) / 1024)]));
print('memory MB', { total: meminfo.MemTotal, available: meminfo.MemAvailable, swapTotal: meminfo.SwapTotal, swapFree: meminfo.SwapFree });
const disk = path => safe(() => { const s = statfsSync(path); const gb = n => Math.round(n * s.bsize / 2 ** 30 * 10) / 10; return { totalGb: gb(s.blocks), freeGb: gb(s.bavail) }; });
const farm = join(homedir(), '.opencity', 'gpu-farm');
print('disk /', disk('/'));
print('disk farm folder', disk(farm));
print('disk job checkout', disk('.'));
print('disk /dev/shm', disk('/dev/shm'));
print('cpu', { model: cpus()[0]?.model, threads: cpus().length, load: loadavg().map(n => Math.round(n * 100) / 100), kernel: release() });
print('os', /PRETTY_NAME="([^"]*)"/.exec(read('/etc/os-release'))?.[1] ?? '?');

const first = (cmd, args) => safe(() => {
  const run = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  return run.error ? null : ((run.stdout || run.stderr).split('\n').find(line => line.trim()) ?? '').trim().replaceAll(homedir(), '~').slice(0, 120);
});
for (const [cmd, args] of [['dotnet', ['--version']], ['cargo', ['--version']], ['rustc', ['--version']], ['rustup', ['--version']], ['cc', ['--version']],
  ['gcc', ['--version']], ['clang', ['--version']], ['ld', ['--version']], ['lld', ['--version']], ['mold', ['--version']], ['pkg-config', ['--version']],
  ['git', ['--version']], ['node', ['--version']], ['unzip', ['-v']], ['curl', ['--version']], ['xz', ['--version']], ['ldd', ['--version']], ['vulkaninfo', ['--version']]]) {
  print(`tool ${cmd}`, first(cmd, args) ?? 'missing');
}
for (const lib of ['libudev', 'x11', 'xkbcommon', 'wayland-client', 'alsa', 'vulkan']) {
  print(`dev package ${lib}`, first('pkg-config', ['--modversion', lib]) || 'missing');
}
for (const lib of ['libvulkan.so.1', 'libudev.so.1', 'libxkbcommon.so.0', 'libxkbcommon-x11.so.0', 'libicuuc.so.74']) {
  print(`library ${lib}`, existsSync(`/usr/lib/x86_64-linux-gnu/${lib}`) ? 'yes' : 'no');
}

for (const card of safe(() => readdirSync('/sys/class/drm').filter(name => /^card\d+$/.test(name)), []) ?? []) {
  const dir = `/sys/class/drm/${card}/device`;
  const mb = name => Math.round(Number(read(`${dir}/${name}`)) / 2 ** 20);
  if (read(`${dir}/mem_info_vram_total`)) print(`gpu ${card}`, { vramTotalMb: mb('mem_info_vram_total'), vramUsedMb: mb('mem_info_vram_used'), busyPercent: Number(read(`${dir}/gpu_busy_percent`)) });
}
// VRAM per program, from the DRM fdinfo of the processes this account may read. Names only. One client can have many fds.
const holders = new Map();
for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
  const seen = new Set();
  for (const fd of safe(() => readdirSync(`/proc/${pid}/fd`), []) ?? []) {
    if (!safe(() => readlinkSync(`/proc/${pid}/fd/${fd}`), '')?.startsWith('/dev/dri/')) continue;
    const info = read(`/proc/${pid}/fdinfo/${fd}`);
    const client = /drm-client-id:\s*(\d+)/.exec(info)?.[1];
    const pdev = /drm-pdev:\s*(\S+)/.exec(info)?.[1] ?? '?';
    const kb = Number(/drm-memory-vram:\s*(\d+)/.exec(info)?.[1] ?? 0);
    if (!client || seen.has(client)) continue;
    seen.add(client);
    const key = `${read(`/proc/${pid}/comm`)} on ${pdev}`;
    holders.set(key, (holders.get(key) ?? 0) + kb / 1024);
  }
}
for (const [name, mb] of [...holders].sort((a, b) => b[1] - a[1]).slice(0, 12)) if (mb >= 1) print(`vram ${name}`, `${Math.round(mb)} MB`);

const config = safe(() => JSON.parse(readFileSync(join(homedir(), '.opencity', 'gpu-farm.json'), 'utf8')), {}) ?? {};
print('runner config', { maxTier: config.maxTier, browser: config.browser, nice: config.nice, slots: config.slots, memoryGuard: config.memoryGuard, yield: config.yield, autoUpdate: config.autoUpdate });
const topComm = safe(() => spawnSync('ps', ['-eo', 'rss,comm', '--sort=-rss'], { encoding: 'utf8', timeout: 10_000, windowsHide: true }).stdout.split('\n').slice(1, 9)
  .map(line => /^\s*(\d+)\s+(.+)$/.exec(line)).filter(Boolean).map(([, kb, comm]) => `${comm} ${Math.round(Number(kb) / 1024)}`), []);
print('largest programs, RSS MB', topComm);
print('farm services running', safe(() => ['bonsai|llama', 'ollama'].map(name => `${name}: ${spawnSync('pgrep', ['-c', '-f', name], { encoding: 'utf8', windowsHide: true }).stdout.trim()}`), []));
// The farm's own share of the disk, by folder.
const du = path => safe(() => Math.round(Number(spawnSync('du', ['-sxm', path], { encoding: 'utf8', timeout: 20_000, windowsHide: true }).stdout.split(/\s/)[0])));
const folders = (dir, pattern) => (safe(() => readdirSync(dir, { withFileTypes: true }), []) ?? []).filter(entry => entry.isDirectory() && pattern.test(entry.name));
print('farm folder MB', Object.fromEntries(folders(farm, /./).map(entry => [entry.name, du(join(farm, entry.name))])));
print('job checkouts MB', Object.fromEntries(folders(join(process.cwd(), '..'), /^(work|OpenCity|vendor)/).map(entry => [entry.name, du(join(process.cwd(), '..', entry.name))])));
