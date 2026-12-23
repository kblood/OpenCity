#!/usr/bin/env node
// The farm side of scripts/farm-bevy.mjs: builds and tests one pushed OpenCityBevy commit on a Linux runner.
//   node scripts/farm-bevy-job.mjs --sha=<40 hex> --name=<result folder> --steps=prepare|fmt|clippy|test|build|smoke|package|lock|web-check|web-prepare|web|web-names,... [--release]
// Every step runs even when an earlier one failed; exit 0 only when all passed. `prepare` only compiles, stops itself after 13
// minutes and never fails: a slow machine takes several of them for its first build (the farm stops a step after 15).
// How many compilers run side by side follows from the free memory; how many games, scripts/smoke.mjs of the game decides itself.
// Logs, summary.json and pictures: test-results/bevy/<name>/, written as they are made: what a stopped job had done is not lost. No sound: OPENCITY_MUTE=1, and ALSA's default device is null.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { cpus, homedir, hostname, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { cargoJobs, countTests, diskNeedMb, diskProblem, DISK_FLOOR_MB, freeDiskMb, freeMemoryMb, isWeb, MEMORY, parseJob, PREPARE_MS, PREPARES, RUSTUP, rustCapable, rustupUrl, sha256, stepCommands, WEB_TOOLS } from './lib/farm-rust.mjs';

const REPO = 'https://github.com/kblood/OpenCityBevy.git';
const LIBS = '/usr/lib/x86_64-linux-gnu';
const started = Date.now();
const clean = text => String(text).replaceAll(homedir(), '~');
const note = message => console.log(clean(`[bevy] ${message}`));

let job;
try { job = parseJob(process.argv.slice(2)); } catch (error) { console.error(`farm-bevy-job: ${error.message}`); process.exit(2); }
const linker = spawnSync('which', ['cc'], { encoding: 'utf8', windowsHide: true }).stdout?.trim();
if (!rustCapable({ platform: process.platform, arch: process.arch, threads: cpus().length, totalMb: totalmem() / 2 ** 20, linker })) {
  console.error('farm-bevy-job: needs x86_64 Linux with a C linker, 4 threads and 12 GB of RAM'); process.exit(2);
}

const root = join(homedir(), '.opencity', 'gpu-farm', 'rust');
const dir = name => join(root, name);
const work = dir('src'), target = dir('target'), bin = dir('cargo/bin'), pc = dir('pkgconfig');
const out = resolve('test-results', 'bevy', job.name);
for (const folder of [work, pc, out]) mkdirSync(folder, { recursive: true });

/** Stops a command and everything it started, without a process group of its own (the runner must still reach them). */
function stopTree(pid) {
  const parents = new Map();
  for (const entry of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try { const stat = readFileSync(`/proc/${entry}/stat`, 'utf8'); parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])); } catch { /* it ended */ }
  }
  const tree = [pid];
  for (const parent of tree) for (const [child, ppid] of parents) if (ppid === parent) tree.push(child);
  for (const each of tree) { try { process.kill(each, 'SIGKILL'); } catch { /* it ended */ } }
}

// What the job took, twice a second; the disk floor stops it, and too little memory the compile that runs (`thrifty`).
let child = null, lowDisk = null, low = Infinity, vram = 0, thrifty = false, short = false;
// OPENCITY_FARM_STOP_MB: a higher limit, to try the stop on a machine that has enough.
const stopMb = Number(process.env.OPENCITY_FARM_STOP_MB) || MEMORY.stopMb;
const freeMemory = () => freeMemoryMb(readFileSync('/proc/meminfo', 'utf8'));
const cards = existsSync('/sys/class/drm') ? readdirSync('/sys/class/drm').map(card => `/sys/class/drm/${card}/device/mem_info_vram_used`).filter(existsSync) : [];
const watch = setInterval(() => {
  const free = freeMemory();
  low = Math.min(low, free);
  if (thrifty && !short && child && free < stopMb) { short = true; stopTree(child.pid); }
  for (const card of cards) { try { vram = Math.max(vram, Number(readFileSync(card, 'utf8')) / 2 ** 20); } catch { /* none */ } }
  if (!lowDisk && (lowDisk = diskProblem({ freeMb: freeDiskMb(root) })) && child) stopTree(child.pid);
}, 500);

/** Runs one command, output to the job log and `log`; resolves { code, text, late } (late: stopped at `until`). */
const run = (argv, { env, cwd = work, until = Infinity, log = null } = {}) => new Promise(done => {
  let text = '', late = false;
  note(`$ ${argv.join(' ').replaceAll(`${bin}/`, '')}`);
  child = spawn(argv[0] === 'node' ? process.execPath : argv[0], argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const pid = child.pid;
  const timer = Number.isFinite(until) ? setTimeout(() => { late = true; stopTree(pid); }, Math.max(1, until - Date.now())) : null;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { const line = clean(data); text += line; log?.write(line); process.stdout.write(line); });
  child.on('error', error => { clearTimeout(timer); child = null; done({ code: 127, text: `${text}${error.message}\n`, late }); });
  child.on('close', code => { clearTimeout(timer); child = null; done({ code: code ?? 1, text, late }); });
});
const must = async (what, argv, options) => { const { code } = await run(argv, options); if (lowDisk) throw new Error(lowDisk); if (code !== 0) throw new Error(`${what} failed (exit ${code})`); };

// Waiting for memory never takes more than this of a job, and none of it near the farm's 15 minute step cap.
let patience = MEMORY.waitMs, stopped = 0;
async function waitForMemory() {
  const from = Date.now();
  while (freeMemory() < MEMORY.startMb && Date.now() - from < patience && Date.now() - started < PREPARE_MS - 180_000) await new Promise(done => setTimeout(done, 2000));
  patience -= Date.now() - from;
  if (Date.now() - from > 1000) note(`waited ${Math.round((Date.now() - from) / 1000)} s for memory; ${Math.round(freeMemory())} MB free`);
}
/** A cargo command with as many compilers as fit now. Short of memory it stops and goes on with half of them, down to one. */
async function cargo(argv, options) {
  for (;;) {
    await waitForMemory();
    const jobs = cargoJobs(cpus().length, freeMemory(), stopped);
    note(`${jobs} parallel compilers, ${Math.round(freeMemory())} MB of memory free`);
    // The last try is not stopped here any more: the farm's own guard still is.
    [short, thrifty] = [false, jobs > 1];
    const result = await run(argv, { ...options, env: { ...options.env, CARGO_BUILD_JOBS: String(jobs), ...(stopped ? { RUST_TEST_THREADS: String(jobs) } : {}) } });
    thrifty = false;
    if (!short || result.code === 0) return result;
    stopped += 1;
    note(`stopped with ${Math.round(low)} MB of memory left; goes on with fewer compilers`);
  }
}

const env = { ...process.env, CARGO_HOME: dir('cargo'), RUSTUP_HOME: dir('rustup'), CARGO_TARGET_DIR: target,
  CARGO_INCREMENTAL: '0', CARGO_TERM_COLOR: 'never', CARGO_PROFILE_DEV_DEBUG: 'line-tables-only', PKG_CONFIG_PATH: pc, PATH: `${bin}:${process.env.PATH}`,
  OPENCITY_MUTE: '1', ALSA_CONFIG_PATH: join(pc, 'silent.conf') };
delete env.RUSTUP_TOOLCHAIN;
// The build for the browser lies apart, and may go whenever the other one needs its disk.
const webTarget = dir('target-web'), webTools = dir('web-tools');
const webEnv = { ...env, CARGO_TARGET_DIR: webTarget, PATH: `${WEB_TOOLS.map(tool => join(webTools, tool.bin)).join(':')}:${env.PATH}` };
// A program people download must not name this machine's user: panic messages hold source paths.
if (job.release) env.CARGO_ENCODED_RUSTFLAGS = `--remap-path-prefix=${homedir()}=/build`;

async function setUp() {
  const git = (...args) => execFileSync('git', ['-C', work, ...args], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  if (!existsSync(join(work, '.git'))) { git('init', '--quiet'); git('remote', 'add', 'origin', REPO); }
  git('fetch', '--quiet', '--no-tags', '--depth', '1', 'origin', job.sha);
  git('checkout', '--quiet', '--force', '--detach', job.sha);
  git('clean', '-ffdxq', '-e', '/assets/imported');
  // Every fetch leaves a pack of some 20 MB; only the commit of this job is kept, or a small disk fills up unseen.
  git('reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all');
  git('repack', '-a', '-d', '-q');
  git('prune', '--expire=now');

  // Disk first. A build folder made with other dependencies is made anew when the new ones would not fit beside it.
  const deps = sha256(['Cargo.lock', 'Cargo.toml', 'rust-toolchain.toml'].map(file => readFileSync(join(work, file), 'utf8')).join('\0') + (env.CARGO_ENCODED_RUSTFLAGS ?? ''));
  const stamp = name => { try { return readFileSync(dir(name), 'utf8'); } catch { return null; } };
  const toolchain = sha256(readFileSync(join(work, 'rust-toolchain.toml')));
  const check = () => diskProblem({ freeMb: freeDiskMb(root), needMb: diskNeedMb({ toolchain: stamp('toolchain') === toolchain, built: stamp('built') === deps }) });
  if (check() && existsSync(webTarget)) { note('the build for the browser makes room'); rmSync(webTarget, { recursive: true, force: true }); }
  if (check() && existsSync(target)) { note('the old build does not fit beside a new one; starting it anew'); rmSync(target, { recursive: true, force: true }); rmSync(dir('built'), { force: true }); }
  const refusal = check();
  if (refusal) throw new Error(`refused: ${refusal}`);
  note(`commit ${job.sha.slice(0, 10)}; disk: ${freeDiskMb(root)} MB free, floor ${DISK_FLOOR_MB} MB`);

  // libudev (gamepads) and ALSA (sound) are on every desktop, but the link name and the .pc file come with a -dev
  // package. Ours point at the system's libraries; the crates bring their own declarations and need no headers.
  for (const [name, file, version] of [['udev', 'libudev.so.1', '255'], ['asound', 'libasound.so.2', '1.2.11']]) {
    if (!existsSync(join(LIBS, file))) throw new Error(`${file} is missing on this machine`);
    if (!existsSync(join(pc, `lib${name}.so`))) symlinkSync(join(LIBS, file), join(pc, `lib${name}.so`));
    const pcName = name === 'asound' ? 'alsa' : 'libudev';
    writeFileSync(join(pc, `${pcName}.pc`), `Name: ${pcName}\nDescription: ${file} of this machine\nVersion: ${version}\nLibs: -L${pc} -l${name}\nCflags:\n`);
  }
  writeFileSync(env.ALSA_CONFIG_PATH, 'pcm.!default { type null }\nctl.!default { type null }\n');

  if (!existsSync(join(bin, 'rustup'))) {
    note(`installing rustup ${RUSTUP.version} into the farm folder`);
    const response = await fetch(rustupUrl, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`rustup-init: HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (sha256(data) !== RUSTUP.sha256) throw new Error('rustup-init does not match its sha256; not run');
    const init = join(tmpdir(), 'rustup-init');
    writeFileSync(init, data);
    chmodSync(init, 0o755);
    await must('rustup-init', [init, '-y', '--no-modify-path', '--profile', 'minimal', '--default-toolchain', 'none'], { env });
  }
  if (stamp('toolchain') !== toolchain) {
    await must('the toolchain install', ['rustup', 'toolchain', 'install', '--no-self-update'], { env });
    writeFileSync(dir('toolchain'), toolchain);
  }
  if (job.steps.some(isWeb)) {
    await must('the wasm target', ['rustup', 'target', 'add', 'wasm32-unknown-unknown'], { env });
    for (const tool of WEB_TOOLS.filter(tool => !existsSync(join(webTools, tool.bin)))) {
      note(`fetching ${tool.name} into the farm folder`);
      const response = await fetch(tool.url, { signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`${tool.name}: HTTP ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (sha256(data) !== tool.sha256) throw new Error(`${tool.name} does not match its sha256; not unpacked`);
      mkdirSync(webTools, { recursive: true });
      const file = join(tmpdir(), `${tool.name}.tar.gz`);
      writeFileSync(file, data);
      await must(`unpacking ${tool.name}`, ['tar', '-xzf', file, '-C', webTools], { env });
      rmSync(file, { force: true });
    }
  }
  if (job.steps.some(name => name !== 'fmt' && name !== 'lock' && name !== 'web-check')) {
    // Checked against assets.lock.json; a match costs nothing. Making the city export needs an OpenCity checkout, which
    // lives in the job's temp folder only.
    await must('fetching the assets', ['node', 'tools/fetch-assets.mjs'], { env: { ...env, OPENCITY_CACHE_DIR: join(tmpdir(), 'city') } });
    rmSync(join(tmpdir(), 'city'), { recursive: true, force: true });
  }
  return () => writeFileSync(dir('built'), deps);
}

const results = [];
let failed = false;
const summary = () => writeFileSync(join(out, 'summary.json'), `${JSON.stringify({ schema: 'opencity.farm-bevy.v1', sha: job.sha, machine: hostname(), release: job.release, steps: results }, null, 1)}\n`);
try {
  const built = await setUp();
  for (const name of job.steps) {
    low = Infinity; vram = 0;
    const begin = Date.now();
    const log = createWriteStream(join(out, `${name}.log`));
    let result;
    // Until it is done it counts as failed: whatever stops this job may leave no time to say so.
    results.push({ step: name, ok: false, error: 'stopped before it ended' });
    summary();
    // The smoke's pictures go straight to the results.
    for (const argv of stepCommands(name, { release: job.release, ...(name === 'smoke' || isWeb(name) ? { out } : {}) })) {
      result = await (argv[0] === 'cargo' && argv[1] !== 'fmt' || PREPARES.includes(name) ? cargo : run)(argv, { env: isWeb(name) ? webEnv : env, log, until: PREPARES.includes(name) ? started + PREPARE_MS : Infinity });
      if (result.code !== 0) break;
    }
    log.end();
    if (lowDisk) throw new Error(`disk guard stopped ${name}: ${lowDisk}`);
    if (name !== 'fmt' && name !== 'lock' && !isWeb(name) && result.code === 0) built();
    if (name === 'lock') copyFileSync(join(work, 'Cargo.lock'), join(out, 'Cargo.lock'));
    // The sound is in the repository as it is.
    if (name === 'web' || name === 'web-names') rmSync(join(out, name, 'assets'), { recursive: true, force: true });
    const seconds = Math.round((Date.now() - begin) / 100) / 10;
    const ok = result.code === 0 || PREPARES.includes(name);
    if (name === 'prepare') rmSync(join(out, 'prepare.log'), { force: true });
    results[results.length - 1] = { step: name, ok, exit: result.code, seconds, tests: name === 'test' ? countTests(result.text) : undefined,
      lowestMemAvailableMb: Number.isFinite(low) ? Math.round(low) : null, highestVramMb: Math.round(vram) || undefined };
    summary();
    note(`${name}: ${result.late ? 'time is up, goes on in the next step' : ok ? 'ok' : `FAILED, exit ${result.code}`} in ${seconds} s; ${Number.isFinite(low) ? `lowest MemAvailable ${Math.round(low)} MB, highest VRAM ${Math.round(vram)} MB; ` : ''}${freeDiskMb(root)} MB of disk free`);
    failed ||= !ok;
  }
} catch (error) { note(`error: ${error.message}`); results.push({ step: 'set-up', ok: false, error: clean(error.message) }); failed = true; }
clearInterval(watch);
// What the packaging wrote in the game's checkout.
if (existsSync(join(work, 'test-results', 'linux-play'))) cpSync(join(work, 'test-results', 'linux-play'), join(out, 'linux-play'), { recursive: true });
summary();
process.exitCode = failed ? 1 : 0;
