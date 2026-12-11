// R3 GPU farm runner: claims jobs from the broker and runs them on this machine's GPU, one at a time.
//   node scripts/gpu-farm/supervise.mjs     (keeps this alive and up to date; see docs/GPU_FARM.md)
//   node scripts/gpu-farm/runner.mjs        (one runner process; exits 75 when its own code changed upstream)
// Per job: fetch the pushed gpu/... ref from origin (GitHub) into a separate checkout, check the sha, restore vendor
// (tools/fetch-vendor.mjs) and node_modules (npm ci) when their lock files changed, take this machine's build lock,
// run the allow-listed steps (each capped at 15 min), and upload test-results/ to the broker.
// GameSystems jobs (Blender scripts) use a second checkout next to the first (`<checkout>-gamesystems`), skip the
// npm/vendor step, run `blender --factory-startup -b --python <script>` and upload renders/ and tests/out/.
// OpenCityUnity jobs (Unity player smokes) use `<checkout>-opencityunity` for results only: the player comes from the
// job's artifact zip, downloaded from the broker, sha256-checked and unpacked once under ~/.opencity/gpu-farm/artifacts.
// OpenCityUnity editor jobs (builds, EditMode/PlayMode tests) run only on a runner whose config names `unityEditor` (the
// one PC with the Unity licence): each step runs that checkout's tools/unity-run.mjs (an editor slot, not the GPU lock)
// and a player it builds is published to the broker's artifact store (scripts/gpu-farm/unity-build.mjs).
// The runner re-validates every step against the allow-list itself; it never runs a shell string from the queue.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  JOB_CAP_MS, STEP_CAP_MS, UNITY_EDITOR_CAP_MS, chromeWrapper, editorJob, playerDisplayMode, visibleFarmJob, visibleFarmStep, unityEditorCommand, isGitRef, isSha, memoryGuardReason, parseComputeApps, parseMeminfo, repoInfo, shouldYield, siblingUrl, tierName, validateSteps,
} from './core.mjs';
import { call, exitWith, farmHome, loadConfig } from './config.mjs';
import { killStepTree, removeTree, runStep } from './step.mjs';
import { privateDesktopLaunch } from '../lib/hidden-steps.mjs';
import { LAUNCHER_VERSION, clientProblem } from '../lib/launcher-version.mjs';
import { acquireBuildLock } from '../build-lock.mjs';
import { cpuPercentFrom, governSelf } from './governor.mjs';
import { missingSyncedFiles, readLock, syncedDirs } from '../../tools/vendor-dirs.mjs';
import { buildPlatform, publishBuild } from './unity-build.mjs';
import { guardPlayer, playerArgsProblem } from '../lib/player-network.mjs';

const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const config = loadConfig();
const home = join(farmHome(), 'gpu-farm');
const baseWork = resolve(config.checkout || join(home, 'work'));
let work = baseWork; // the checkout of the job being run (OpenCity's, or <checkout>-<repo> for another repo)
const lockRoot = resolve(config.lockRoot || repo);
const stopFile = join(home, 'STOP');
const windows = process.platform === 'win32';
// A Windows runner starts every step that asks for a window (a --windowed player, --headed / --windowed in a node step)
// on a private desktop (scripts/lib/private-desktop.ps1): its windows are on nobody's screen. It says so on its claims
// (`privateDesktop: true`), and only such runners get headed / windowed jobs (core.mjs visibleFarmJob). Linux runners
// have no private desktop and never take them.
const privateDesktop = windows && process.env.OPENCITY_PRIVATE_DESKTOP !== '0';
// The gitignored folders tools/sync.mjs writes (src/vendor, public/weapon-assets, ...): `git clean` keeps them and a missing
// file restores them. Read from the job's vendor.lock.json, so a new synced folder needs no edit here (a hand-kept list
// once lacked public/weapon-assets: every job deleted it and dist/weapon-assets/validation.json served index.html).
let VENDOR_DIRS = syncedDirs(readLock(repo));
delete process.env.OPENCITY_LOCK_HELD;
delete process.env.OPENCITY_LOCK_ROOT;

const say = message => console.log(`${new Date().toISOString()} runner: ${message}`);
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha256 = file => existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'none';
const stamp = (name, value) => {
  const file = join(work, '.farm', name);
  if (value === undefined) return existsSync(file) ? readFileSync(file, 'utf8') : null;
  mkdirSync(join(work, '.farm'), { recursive: true });
  writeFileSync(file, value);
};

function nvidia(args) {
  const result = spawnSync('nvidia-smi', args, { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  return result.status === 0 ? result.stdout : '';
}
// AMD on Linux (Mint's RX 7900 XTX) has no nvidia-smi: read the amdgpu sysfs of the card with the most VRAM.
function amdCard() {
  if (process.platform !== 'linux' || !existsSync('/sys/class/drm')) return null;
  const read = file => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
  const cards = readdirSync('/sys/class/drm').filter(name => /^card\d+$/.test(name)).map(name => `/sys/class/drm/${name}/device`)
    .filter(dir => read(`${dir}/vendor`) === '0x1002' && read(`${dir}/mem_info_vram_total`));
  cards.sort((a, b) => Number(read(`${b}/mem_info_vram_total`)) - Number(read(`${a}/mem_info_vram_total`)));
  if (!cards.length) return null;
  const dir = cards[0];
  return { usedMb: () => Math.round(Number(read(`${dir}/mem_info_vram_used`)) / 2 ** 20), busy: () => Number(read(`${dir}/gpu_busy_percent`)) || 0,
    totalMb: Math.round(Number(read(`${dir}/mem_info_vram_total`)) / 2 ** 20) };
}
const amd = amdCard();
const gpuInfo = () => {
  const [name = null, driver = null] = nvidia(['--query-gpu=name,driver_version', '--format=csv,noheader']).split(/\r?\n/)[0].split(',').map(s => s.trim());
  if (name) return { gpu: config.gpu || name, driver };
  let lspci = '';
  if (process.platform === 'linux') lspci = spawnSync('lspci', [], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
  const vga = lspci.split('\n').filter(line => /VGA|Display|3D/.test(line)).map(line => line.split(': ').slice(1).join(': '));
  return { gpu: config.gpu || vga.find(line => /Navi|Radeon|GeForce|RTX/i.test(line)) || vga[0] || 'unknown GPU',
    driver: amd ? `amdgpu ${spawnSync('uname', ['-r'], { encoding: 'utf8', windowsHide: true }).stdout?.trim()}` : null };
};
const { gpu, driver } = gpuInfo();

// Blender for GameSystems render jobs: `blender` in the config, else the portable install at C:\Tools\Blender, else
// blender on PATH (Linux). A runner without it never claims Blender jobs.
const blenderPath = config.blender || (windows ? 'C:\\Tools\\Blender\\blender.exe'
  : (spawnSync('sh', ['-c', 'command -v blender'], { encoding: 'utf8', windowsHide: true }).stdout ?? '').trim());
const blender = blenderPath && existsSync(blenderPath)
  ? (spawnSync(blenderPath, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).stdout ?? '').split(/\r?\n/)[0].trim() || null
  : null;

// GPU back-off (Mint shares its GPU with TTS voice generation): yield while another process holds VRAM or keeps the GPU
// busy, and only claim after `quietSeconds` of continuous quiet.
const yieldConfig = { vramMb: 1500, util: 40, quietSeconds: 0, ...config.yield };
let quietSince = Date.now();
function yieldReason() {
  let apps, util;
  if (amd) {
    // No per-process list: VRAM used beyond the idle desktop's baseline counts as another program (the TTS model).
    apps = [{ pid: -1, mb: Math.max(0, amd.usedMb() - (yieldConfig.baselineMb ?? 0)) }];
    util = amd.busy();
  } else {
    apps = parseComputeApps(nvidia(['--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits']));
    util = Number(nvidia(['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits']).trim().split(/\r?\n/)[0]) || 0;
  }
  const reason = shouldYield({ apps, util }, { yieldVramMb: yieldConfig.vramMb, yieldUtil: yieldConfig.util });
  if (reason) { quietSince = Date.now(); return reason; }
  const quietFor = (Date.now() - quietSince) / 1000;
  return quietFor < yieldConfig.quietSeconds ? `GPU quiet for ${Math.round(quietFor)} s of ${yieldConfig.quietSeconds}` : null;
}

// Linux Chrome needs ANGLE-on-Vulkan flags for a hardware GPU in headless mode, and the smokes hard-code their Chrome
// args, so `chromeArgs` in the config becomes a tiny wrapper that CHROME_PATH points at. Feature lists are merged with
// Puppeteer's own --enable-features/--disable-features, since Chrome keeps only the last of each (see chromeWrapper).
// HigherRendererMemoryLimit is never passed on: the renderer's 8 GB data cap is what stops a leaking tab before it takes
// the machine (Mint hung for good on 2026-12-05 with the cap at 16 GB; see memoryGuardReason in core.mjs).
const RISKY_FEATURES = new Set(['HigherRendererMemoryLimit']);
function chromePath() {
  if (!config.chrome || !config.chromeArgs?.length || windows) return config.chrome ?? null;
  const wrapper = join(home, 'chrome-gpu.sh');
  const args = config.chromeArgs.map(String).map(arg => arg.startsWith('--enable-features=')
    ? `--enable-features=${arg.slice(18).split(',').filter(name => name && !RISKY_FEATURES.has(name)).join(',')}` : arg)
    .filter(arg => arg !== '--enable-features=');
  writeFileSync(wrapper, chromeWrapper(config.chrome, args), { mode: 0o755 });
  return wrapper;
}

const killTree = child => killStepTree(child, { windows, dir: work });

// Unity player builds this runner can run (config.unityPlayer: false turns them off). Only the matching platform.
const unityPlayer = config.unityPlayer === false ? null : windows ? 'win64' : process.platform === 'linux' ? 'linux64' : null;
const PLAYER_NAMES = { win64: 'OpenCity.exe', linux64: 'OpenCity.x86_64' };
// The Unity editor (opt-in: config.unityEditor, the editor version such as "6000.3.27f1"; config.unitySlots, default 2).
// Only the machine with the Unity licence sets it; every other runner never claims an editor job.
const unityEditor = typeof config.unityEditor === 'string' && /^\d{4}\.\d+\.\d+[a-z]\d+$/.test(config.unityEditor) ? config.unityEditor : null;
const unitySlots = unityEditor ? Math.min(3, Math.max(1, Number(config.unitySlots ?? 2))) : null;
const artifactsDir = join(home, 'artifacts');
// Windows' own bsdtar reads zips; Git Bash puts GNU tar first on PATH, which does not (and takes C: for a host).
const TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

/** Finds the player executable in an unpacked build (at the top or one or two folders down). */
function findPlayer(dir, name, depth = 0) {
  if (existsSync(join(dir, name))) return join(dir, name);
  if (depth >= 2) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.endsWith('_Data') || entry.name.startsWith('.')) continue;
    const found = findPlayer(join(dir, entry.name), name, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * The job's player build, unpacked: downloaded from the broker once per sha256, checked, extracted (tar reads zips on
 * Windows and with bsdtar; unzip elsewhere). Keeps the three most recently used builds. Returns the executable's path.
 */
async function fetchPlayer(artifact, note) {
  const dir = join(artifactsDir, artifact.sha256);
  const ok = join(dir, '.ok');
  if (!existsSync(ok)) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const zip = join(artifactsDir, `${artifact.sha256}.zip.part`);
    note(`fetching player build ${artifact.name} (${artifact.bytes ? `${Math.round(artifact.bytes / 2 ** 20)} MB` : 'size unknown'})`);
    const response = await fetch(`${config.broker}/artifacts/${artifact.sha256}`, {
      headers: config.secret ? { 'x-farm-secret': config.secret } : {}, signal: AbortSignal.timeout(20 * 60_000) });
    if (!response.ok) throw new Error(`artifact ${artifact.sha256.slice(0, 12)}: broker said ${response.status}`);
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body), new Transform({ transform(chunk, _encoding, done) { hash.update(chunk); done(null, chunk); } }),
      createWriteStream(zip));
    const got = hash.digest('hex');
    if (got !== artifact.sha256) { rmSync(zip, { force: true }); throw new Error(`artifact content is ${got.slice(0, 12)}, not ${artifact.sha256.slice(0, 12)}`); }
    const unpack = windows || spawnSync('tar', ['--version'], { encoding: 'utf8', windowsHide: true }).stdout?.includes('bsdtar')
      ? spawnSync(windows ? TAR : 'tar', ['-xf', zip, '-C', dir], { encoding: 'utf8', windowsHide: true, timeout: 10 * 60_000 })
      : spawnSync('unzip', ['-q', '-o', zip, '-d', dir], { encoding: 'utf8', windowsHide: true, timeout: 10 * 60_000 });
    rmSync(zip, { force: true });
    if (unpack.status !== 0) throw new Error(`unpacking the artifact failed: ${(unpack.stderr || unpack.error?.message || '').trim().slice(0, 300)}`);
    writeFileSync(ok, new Date().toISOString());
  } else writeFileSync(ok, new Date().toISOString()); // most recently used
  const exe = findPlayer(dir, PLAYER_NAMES[artifact.platform]);
  if (!exe) throw new Error(`no ${PLAYER_NAMES[artifact.platform]} in the artifact`);
  if (!windows) spawnSync('chmod', ['+x', exe], { windowsHide: true });
  // Launcher v5: a development player's connection stays on 127.0.0.1 (no Windows Firewall prompt on this desktop).
  const network = guardPlayer(exe);
  if (network.patched) note('development player: its player connection is held to 127.0.0.1 (boot.config), no multicast');
  if (network.problem) throw Object.assign(new Error(`refused: ${network.problem}`), { refused: true });
  // Keep the three most recently used builds.
  const kept = readdirSync(artifactsDir, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^[0-9a-f]{64}$/.test(entry.name))
    .map(entry => ({ dir: join(artifactsDir, entry.name), used: existsSync(join(artifactsDir, entry.name, '.ok')) ? statSync(join(artifactsDir, entry.name, '.ok')).mtimeMs : 0 }))
    .sort((a, b) => b.used - a.used);
  for (const old of kept.slice(3)) if (old.dir !== dir) removeTree(old.dir);
  return exe;
}

// Files git sees as new or modified (not ignored), with mtimes: taken before and after the steps, so only what the
// steps themselves wrote outside test-results/ comes back as an extra.
function changedFiles() {
  const out = new Map();
  try {
    for (const line of git(work, 'status', '--porcelain', '-uall', '-z').split('\0').filter(Boolean)) {
      if (/^.D|^D/.test(line)) continue;
      const rel = line.slice(3);
      if (VENDOR_DIRS.some(dir => rel.startsWith(`${dir}/`)) || rel.startsWith('.farm/') || /^dist[^/]*\//.test(rel)) continue;
      try { const info = statSync(join(work, rel)); if (info.isFile()) out.set(rel, { mtime: info.mtimeMs, size: info.size }); } catch { /* gone */ }
    }
  } catch { /* not a checkout yet */ }
  return out;
}

// ---------------------------------------------------------------- one job
async function runJob(job) {
  const started = Date.now();
  const token = job.token;
  const q = `?token=${encodeURIComponent(token)}`;
  let buffer = '';
  let lost = false;
  let current = null;
  const stop = new AbortController(); // the claim is gone (cancelled by its client, or reaped): stop waiting and running
  const out = text => { buffer += text; };
  const flush = async () => {
    const chunk = buffer;
    buffer = '';
    try { await call(config, `/jobs/${job.id}/log${q}`, { method: 'POST', raw: chunk, headers: { 'content-type': 'text/plain' } }); }
    catch (error) {
      if (error.status === 409) {
        if (!lost) say(`${job.id}: claim gone on the broker (cancelled by its client?); stopping it`);
        lost = true;
        stop.abort();
        if (current) killTree(current);
      }
      else buffer = chunk + buffer; // broker briefly away: keep the text and try again
    }
  };
  const flusher = setInterval(flush, 1500);
  // RAM during the job (Linux): the lowest MemAvailable and the most swap in use, noted at the end of the log.
  // The memory guard stops the running step's whole tree when RAM runs low or the GPU's VRAM is nearly full (core.mjs
  // memoryGuardReason: what hung Mint on 2026-12-05). config.memoryGuard: { minAvailableMb, maxVramPercent }; 0 = off.
  const memory = { minAvailableMb: null, maxSwapUsedMb: null, totalSwapMb: null, maxVramMb: null, guard: null };
  const sampleMemory = () => {
    if (windows) return;
    try {
      const { availableMb, swapUsedMb } = parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
      if (availableMb !== null) memory.minAvailableMb = Math.min(memory.minAvailableMb ?? Infinity, availableMb);
      if (swapUsedMb !== null) memory.maxSwapUsedMb = Math.max(memory.maxSwapUsedMb ?? 0, swapUsedMb);
      const vramUsedMb = amd ? amd.usedMb() : null;
      if (vramUsedMb !== null) memory.maxVramMb = Math.max(memory.maxVramMb ?? 0, vramUsedMb);
      const reason = current && !memory.guard && memoryGuardReason({ availableMb, vramUsedMb, vramTotalMb: amd?.totalMb ?? null }, config.memoryGuard);
      if (reason) {
        memory.guard = reason;
        note(`memory guard: ${reason}; stopping the step and everything it started`);
        current.memoryGuard = true;
        killTree(current);
      }
    } catch { /* no /proc */ }
  };
  const sampler = setInterval(sampleMemory, 1000);
  sampleMemory();
  // Everything that must stop when this job ends, however it ends (see abandonJob).
  let expired = false;
  const deadline = setTimeout(() => {
    expired = true;
    note(`job cap ${Math.round(JOB_CAP_MS / 60_000)} min reached, stopping`);
    stop.abort();
    if (current) killTree(current);
  }, JOB_CAP_MS);
  active = { job, q, timers: [flusher, sampler, deadline], flush: () => flush() };
  const note = message => out(`[farm ${config.machine}] ${message}\n`);
  const repoId = job.repo ?? 'opencity';
  const info = repoInfo(repoId);
  const opencity = repoId === 'opencity';
  work = opencity ? baseWork : `${baseWork}-${repoId}`;
  let player = null; // the unpacked Unity player for unity-player steps

  // Runs argv with output into the job log; resolves the exit code (124 on the step cap).
  const run = (argv, { cwd = work, env = process.env, cap = STEP_CAP_MS, label = argv.join(' '), hide = true } = {}) => runStep(argv, {
    cwd, env, cap, label, hide, windows, dir: work, out, note, kill: killTree,
    nice: !windows && Number(config.nice ?? (config.yield ? 10 : 0)),
    onStart: child => { current = child; },
    onEnd: () => { current = null; },
  });
  const node = process.execPath;
  const npm = windows ? [process.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', 'npm ci --no-audit --no-fund'] : ['npm', 'ci', '--no-audit', '--no-fund'];

  let exitCode = 1;
  let error = null;
  let release = null;
  let vendor = null;
  let jobTmp = null;
  let before = new Map();
  try {
    note(`job ${job.id} for lane ${job.lane ?? '?'}: ${info.name} ${job.ref} @ ${job.sha.slice(0, 10)} on ${gpu} (driver ${driver})`);
    if (!isGitRef(job.ref) || !isSha(job.sha)) throw new Error('bad ref or sha');
    // A job from an out-of-date client (an older broker may still queue one) is not run: exit 2, nothing started.
    const stale = clientProblem(job.launcherVersion);
    if (stale) { exitCode = 2; throw new Error(`refused: ${stale}`); }
    if (visibleFarmJob(validateSteps(job.steps, {}, repoId)) && !privateDesktop) { exitCode = 2; throw new Error('refused: a headed / windowed job needs a private desktop, and this runner has none'); }
    // 1. Checkout: a separate clone; fetch the pushed ref from origin and insist on the exact sha.
    if (!existsSync(join(work, '.git'))) {
      mkdirSync(work, { recursive: true });
      const origin = git(repo, 'remote', 'get-url', 'origin');
      const url = opencity ? origin : config.repos?.[repoId] || siblingUrl(origin, repoId);
      execFileSync('git', ['clone', '--no-checkout', '--quiet', url, work], { stdio: 'ignore', windowsHide: true });
    }
    const ref = isSha(job.ref) ? job.ref : `refs/heads/${job.ref}`;
    if (await run(['git', 'fetch', '--no-tags', '--quiet', 'origin', ref], { cap: 5 * 60_000 }) !== 0) throw new Error(`git fetch ${job.ref} failed`);
    const fetched = git(work, 'rev-parse', 'FETCH_HEAD');
    if (fetched !== job.sha) throw new Error(`${job.ref} is ${fetched}, the job names ${job.sha}`);
    git(work, 'checkout', '--quiet', '--force', '--detach', job.sha);
    if (opencity) {
      VENDOR_DIRS = syncedDirs(readLock(work));
      git(work, 'clean', '-ffdxq', '-e', 'node_modules', '-e', '.vendor-cache', '-e', '.farm', '-e', '/dist',
        ...VENDOR_DIRS.flatMap(dir => ['-e', dir]));
    } else git(work, 'clean', '-ffdxq', '-e', '.farm'); // its result roots are gitignored, so this empties them too
    if (opencity) rmSync(join(work, 'test-results'), { recursive: true, force: true });
    const steps = validateSteps(job.steps, {}, repoId);
    for (const step of steps) {
      const files = step.kind === 'unity-editor' ? ['tools/unity-run.mjs'] : ['vite', 'unity-player'].includes(step.kind) ? [] : [step.argv[0], step.blend];
      for (const file of files.filter(Boolean)) { // a player's args are not files
        if (!existsSync(join(work, file))) throw new Error(`${file} is not in ${job.sha.slice(0, 10)}`);
      }
      if (step.kind === 'blender' && !blender) throw new Error('no Blender on this runner');
      if (step.kind === 'unity-player' && step.platform !== unityPlayer) throw new Error(`this runner does not run ${step.platform} players`);
      if (step.kind === 'unity-editor' && !unityEditor) throw new Error('this runner has no Unity editor (config.unityEditor)');
    }
    if (steps.some(step => step.kind === 'unity-player')) {
      if (!job.artifact || job.artifact.platform !== unityPlayer) throw new Error('a Unity player job without a matching artifact');
      const argsProblem = steps.filter(step => step.kind === 'unity-player').map(step => playerArgsProblem(step.argv ?? [])).find(Boolean);
      if (argsProblem) { exitCode = 2; throw new Error(`refused: ${argsProblem}`); }
      try { player = await fetchPlayer(job.artifact, note); } catch (caught) { if (caught.refused) exitCode = 2; throw caught; }
    }

    // 2. node_modules and vendor, only when their locks changed (OpenCity only; outside the GPU lock: CPU and network only).
    if (opencity) {
      const pkgHash = sha256(join(work, 'package-lock.json'));
      if (stamp('npm') !== pkgHash || !existsSync(join(work, 'node_modules'))) {
        if (await run(npm, { cap: 10 * 60_000, label: 'npm ci' }) !== 0) throw new Error('npm ci failed');
        stamp('npm', pkgHash);
      }
      // The vendor must be exactly what this commit's vendor.lock.json names. A lock that cannot be restored fails the job:
      // running on the vendor an earlier job left here would test stale code (W0 on Mint: the lane's lock pinned a
      // GameSystems commit without the world-layout extension its sync config wanted, and the job ran on old assets).
      const vendorHash = sha256(join(work, 'vendor.lock.json'));
      const tracksVendor = git(work, 'ls-tree', '--name-only', job.sha, 'src/vendor') !== '';
      let restored = false;
      if (stamp('vendor') !== vendorHash || missingSyncedFiles(work).length) {
        stamp('vendor', 'restoring'); // a failed or interrupted restore never passes for a good one later
        const code = await run([node, 'tools/fetch-vendor.mjs', '--cache', join(home, 'vendor-cache')], { cap: 10 * 60_000 });
        if (code !== 0) {
          throw new Error(`vendor.lock.json of ${job.sha.slice(0, 10)} cannot be restored (tools/fetch-vendor.mjs exit ${code}), so the `
            + 'job does not run on an older vendor. Usually the lock pins a GameSystems commit that is not pushed or lacks an '
            + 'extension the sync config needs: push GameSystems, run `npm run sync` and commit vendor.lock.json.');
        }
        stamp('vendor', vendorHash);
        restored = true;
      }
      // A snapshot that carries src/vendor (the lane's live GameSystems sync) wins over the locked vendor.
      if (tracksVendor) git(work, 'checkout', '--quiet', '--force', job.sha, '--', 'src/vendor');
      let sources = {};
      try { sources = JSON.parse(readFileSync(join(work, 'vendor.lock.json'), 'utf8')).sources ?? {}; } catch { /* recorded as null */ }
      vendor = { lockSha256: vendorHash, gameSystems: sources.GameSystems?.commit, creatureKit: sources.CreatureKit?.commit,
        characterCreator: sources.CharacterCreator?.commit, srcVendor: tracksVendor ? 'lane' : 'lock', restored };
      note(`vendor: lock ${vendorHash.slice(0, 12)}, GameSystems ${String(vendor.gameSystems).slice(0, 10)}; `
        + `src/vendor from the ${tracksVendor ? 'lane snapshot' : 'lock'}; ${restored ? 'restored for this job' : 'already restored for this lock'}`);
    }

    // 3. This machine's GPU lock, then the steps.
    before = changedFiles();
    if (editorJob(steps)) note('Unity editor job: no GPU lock; unity-run takes an editor slot');
    else {
      note(`waiting for the build lock at ${lockRoot}`);
      release = await acquireBuildLock(lockRoot, { timeoutMs: 60 * 60_000, signal: stop.signal, launcher: LAUNCHER_VERSION }); // the log flusher keeps the claim alive
      note('build lock held');
    }
    // A fresh temp dir per job, deleted afterwards. Puppeteer puts each Chrome profile (and its crash dumps) under TMPDIR,
    // so a Chrome that crashed can no longer leave its profile on a full disk. config.tmpDir moves it to another disk or a
    // tmpfs.
    jobTmp = join(tmpRoot, job.id);
    mkdirSync(jobTmp, { recursive: true });
    const env = { ...process.env, ...(config.env ?? {}), ...job.env, OPENCITY_LOCK_HELD: '1', OPENCITY_LOCK_ROOT: lockRoot,
      OPENCITY_SMOKE_GPU: '1', ...(tierName(config.maxTier) ? { OPENCITY_MAX_TIER: tierName(config.maxTier) } : {}), OPENCITY_FARM_JOB: job.id, OPENCITY_FARM_MACHINE: config.machine, OPENCITY_FARM_GPU: gpu,
      TMPDIR: jobTmp, TMP: jobTmp, TEMP: jobTmp };
    const chrome = chromePath();
    if (chrome) env.CHROME_PATH = chrome;
    const vite = join(work, 'node_modules', 'vite', 'bin', 'vite.js');
    const build = async outDir => {
      const code = await run([node, vite, 'build', ...(outDir ? ['--outDir', outDir] : [])], { env, label: `vite build${outDir ? ` --outDir ${outDir}` : ''}` });
      if (code === 0) writeFileSync(join(work, outDir || 'dist', '.farm-sha'), job.sha);
      return code;
    };
    const builtFor = dir => existsSync(join(work, dir, '.farm-sha')) && readFileSync(join(work, dir, '.farm-sha'), 'utf8') === job.sha;
    exitCode = 0;
    for (const step of steps) {
      if (lost) throw new Error('claim lost');
      if (expired) throw new Error(`the job cap of ${Math.round(JOB_CAP_MS / 60_000)} min was reached`);
      if (step.kind === 'blender') {
        const [script, ...args] = step.argv;
        // Blender resolves a plain relative output path against the drive root, not its cwd, so the script, the .blend and
        // every result-root argument (`renders/x`, `--out=tests/out/x`) become absolute paths inside this checkout.
        const inWork = rel => join(work, rel);
        const rooted = arg => {
          const at = arg.startsWith('--') ? arg.indexOf('=') + 1 : 0;
          const value = arg.slice(at);
          return (at || !arg.startsWith('-')) && info.results.some(root => value === root || value.startsWith(`${root}/`))
            ? arg.slice(0, at) + inWork(value) : arg;
        };
        exitCode = await run([blenderPath, '--factory-startup', '-b', ...(step.blend ? [inWork(step.blend)] : []), '--python-exit-code', '1',
          '--python', inWork(script), '--', ...args.map(rooted)],
          { env, label: `blender ${step.blend ? `${step.blend} ` : ''}--python ${script} -- ${args.join(' ')}` });
      } else if (step.kind === 'unity-editor') {
        const runId = steps.length > 1 ? `${job.id}s${steps.indexOf(step) + 1}` : job.id;
        const editorEnv = { ...env };
        delete editorEnv.OPENCITY_LOCK_ROOT; // the slot semaphore is machine-wide (unity-run's own lock), never the GPU lock's
        delete editorEnv.OPENCITY_LOCK_HELD;
        exitCode = await run(unityEditorCommand(step, { node, job: runId, lane: job.lane ?? 'farm', slots: unitySlots }),
          { env: editorEnv, cap: UNITY_EDITOR_CAP_MS, label: `unity-run (${unityEditor}) ${step.argv.join(' ')}` });
        if (exitCode === 0) {
          const build = await publishBuild({ root: work, id: runId, config, platform: buildPlatform(step) });
          if (build) note(`player build ${build.name}: sha256 ${build.sha256.slice(0, 12)}, ${build.bytes} bytes${build.uploaded ? ', published' : ` (not published: ${build.error})`}`);
        }
      } else if (step.kind === 'unity-player') {
        // The player runs with the job checkout as its cwd; result-root paths (-logFile test-results/x, --out test-results/y)
        // become absolute there, since a player resolves some paths against its own folder.
        const rooted = (arg, previous) => {
          const at = arg.startsWith('--') ? arg.indexOf('=') + 1 : 0;
          const value = arg.slice(at);
          const isPath = at > 0 || ['-logFile', '--out'].includes(previous);
          return isPath && info.results.some(root => value.startsWith(`${root}/`) || value === root) ? arg.slice(0, at) + join(work, value) : arg;
        };
        const args = step.argv.map((arg, i) => rooted(arg, step.argv[i - 1]));
        const logAt = args.indexOf('-logFile');
        if (logAt >= 0) mkdirSync(dirname(args[logAt + 1]), { recursive: true }); // Unity does not create the log's folder
        // A windowed player is started shown, not hidden: its loop draws nothing to a hidden window (see runStep's `hide`).
        // A headless one (--offscreen) on Windows goes on a private desktop (scripts/lib/private-desktop.ps1): no window
        // shows on the runner's desktop and its focus never moves, and the player renders there as windowed. Elsewhere
        // it is started hidden and its cameras render off screen (OpenCityUnity's SmokeDisplay).
        // A windowed one (--windowed, a bench) also goes on the private desktop: it renders there exactly as windowed.
        const headless = playerDisplayMode(step.argv) === 'headless';
        const desktop = privateDesktop;
        note(`player display: ${headless ? 'headless' : 'windowed'} (${desktop ? 'private desktop' : 'window hidden, cameras render off screen'})`);
        const [file, fileArgs, desktopEnv] = desktop ? privateDesktopLaunch([player, ...args]) : [player, args, {}];
        exitCode = await run([file, ...fileArgs], { env: { ...env, ...desktopEnv }, hide: headless || desktop, label: `${PLAYER_NAMES[step.platform]} ${step.argv.join(' ')}` });
      } else if (step.kind === 'vite') {
        const at = step.argv.findIndex(arg => arg === '--outDir' || arg.startsWith('--outDir='));
        const outDir = at < 0 ? null : step.argv[at].includes('=') ? step.argv[at].split('=')[1] : step.argv[at + 1];
        exitCode = await run([node, vite, ...step.argv], { env, label: `vite ${step.argv.join(' ')}` });
        if (exitCode === 0) writeFileSync(join(work, outDir || 'dist', '.farm-sha'), job.sha);
      } else {
        // A smoke that reads a build: make sure that build is this commit's (lanes usually run the build as its own job).
        const distArg = step.argv.find(arg => arg.startsWith('--dist='))?.slice(7);
        const source = readFileSync(join(work, step.argv[0]), 'utf8');
        const dir = distArg ?? (/['"]dist['"]\s*\)/.test(source) ? 'dist' : null); // option('dist', 'dist')
        if (dir && !builtFor(dir)) {
          note(`${dir} is not built for this commit; building it first`);
          exitCode = await build(dir === 'dist' ? null : dir);
          if (exitCode !== 0) break;
        }
        // --headed / --windowed: on the private desktop (headed Chrome there is on no screen; OPENCITY_DESKTOP tells
        // the script so). A plain node step runs as before, hidden.
        const [file, fileArgs, desktopEnv] = visibleFarmStep(step) && privateDesktop ? privateDesktopLaunch([node, ...step.argv]) : [node, step.argv, {}];
        if (file !== node) note('headed step: on the private desktop of this runner');
        exitCode = await run([file, ...fileArgs], { env: { ...env, ...desktopEnv }, label: `node ${step.argv.join(' ')}` });
      }
      if (exitCode !== 0) break;
    }
    if (memory.guard) error = `memory guard stopped the job: ${memory.guard}`;
  } catch (caught) {
    error = caught.message;
    note(`error: ${error}`);
    exitCode = exitCode || 1;
  } finally {
    release?.();
    if (jobTmp) removeJobTmp(jobTmp, note);
  }

  // 4. Results: everything the steps wrote under the repo's result roots (test-results/; renders/ and tests/out/), plus
  // other new or changed files, kept apart under <records>/<job>/extra/ so a result can never overwrite a lane's source.
  const files = [];
  const uploadDeadline = Date.now() + 10 * 60_000;
  const upload = async (file, rel) => {
    if (Date.now() > uploadDeadline) return; // a broker that stopped answering must not hold the job for hours
    try {
      if (statSync(file).size > 100 * 1024 * 1024) { note(`skipping ${rel}: over 100 MB`); return; }
      await call(config, `/jobs/${job.id}/file${q}&path=${encodeURIComponent(rel)}`, { method: 'PUT', raw: readFileSync(file),
        headers: { 'content-type': 'application/octet-stream' }, timeout: 120_000 });
      files.push(rel);
    } catch (caught) { note(`upload ${rel} failed: ${caught.message}`); }
  };
  // Builds under test-results/ (c9's test-results/c9/dist) stay on the runner: a lane needs the evidence, not the bundle.
  const walk = dir => existsSync(dir) && !existsSync(join(dir, '.farm-sha')) && !/^dist/.test(dir.split(/[\\/]/).pop())
    ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]) : [];
  try {
    for (const root of lost ? [] : info.results) {
      for (const file of walk(join(work, root))) await upload(file, relative(work, file).split('\\').join('/'));
    }
    for (const [rel, changed] of lost ? [] : changedFiles()) {
      if (info.results.some(root => rel.startsWith(`${root}/`)) || changed.size >= 20 * 1024 * 1024) continue;
      if (before.get(rel)?.mtime === changed.mtime) continue;
      await upload(join(work, rel), `${info.records}/${job.id}/extra/${rel}`);
    }
  } catch (caught) { note(`collecting results failed: ${caught.message}`); error ??= `collecting results failed: ${caught.message}`; }
  if (Date.now() > uploadDeadline) note('result upload stopped after 10 min; the files uploaded so far are reported');
  clearInterval(sampler);
  clearTimeout(deadline);
  if (memory.minAvailableMb !== null) {
    note(`memory: lowest MemAvailable ${memory.minAvailableMb} MB, swap in use up to ${memory.maxSwapUsedMb ?? '?'} MB`
      + `${memory.maxVramMb !== null ? `, VRAM up to ${memory.maxVramMb} of ${amd.totalMb} MB` : ''}`);
  }
  note(`exit ${exitCode} after ${Math.round((Date.now() - started) / 1000)} s, ${files.length} result files`);
  clearInterval(flusher);
  await flush();
  if (!lost) await reportDone(job.id, q, { exitCode, files, error, durationMs: Date.now() - started, vendor });
  active = null;
}

// The job in flight, so that whatever goes wrong inside runJob, the main loop can still stop its timers and tell the
// broker (abandonJob). A runJob that threw used to leave its log flusher running: it kept heartbeating the claim, the
// broker never requeued the job, and the client waited for ever.
let active = null;

async function reportDone(id, q, result) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try { await call(config, `/jobs/${id}/done${q}`, { method: 'POST', body: result }); return; }
    catch (caught) {
      if (caught.status === 409) { say(`${id}: claim gone on the broker; not reporting`); return; }
      say(`could not report ${id} (attempt ${attempt}): ${caught.message}`);
      await delay(2000 * attempt);
    }
  }
}

async function abandonJob(caught) {
  const job = active;
  active = null;
  if (!job) return;
  for (const timer of job.timers) { clearInterval(timer); clearTimeout(timer); }
  say(`${job.job.id}: the runner failed while running it (${caught.message}); reporting it failed`);
  await job.flush().catch(() => {});
  await reportDone(job.job.id, job.q, { exitCode: 1, files: [], error: `runner error: ${caught.message}` });
}

// A job's temp dir that could not be removed (Chrome still shutting down) is retried before the next job.
const staleTmp = new Set();
function removeJobTmp(dir, note) {
  if (removeTree(dir)) return;
  staleTmp.add(dir);
  note(`could not remove ${dir} yet (something still holds it); the runner retries later`);
}
function sweepStaleTmp() {
  for (const dir of staleTmp) if (removeTree(dir)) staleTmp.delete(dir);
}

// ---------------------------------------------------------------- main loop
let lastUpdateCheck = 0;
function codeChanged() {
  if (Date.now() - lastUpdateCheck < 5 * 60_000) return false;
  lastUpdateCheck = Date.now();
  try {
    git(repo, 'fetch', '--quiet', 'origin', 'master');
    return spawnSync('git', ['-C', repo, 'diff', '--quiet', 'HEAD', 'FETCH_HEAD', '--', 'scripts/gpu-farm', 'scripts/build-lock.mjs', 'tools/vendor-dirs.mjs',
      'scripts/lib/hidden-steps.mjs', 'scripts/lib/private-desktop.ps1', 'scripts/lib/launcher-version.mjs'],
      { stdio: 'ignore', windowsHide: true }).status === 1;
  } catch { return false; }
}

mkdirSync(home, { recursive: true });
// Job temp dirs live in a job-tmp folder of their own (never tmpDir itself, which may be /tmp or /dev/shm). Only this
// runner uses it, so whatever an earlier run left behind (a crash, a kill) goes now.
const tmpRoot = join(resolve(config.tmpDir || home), 'job-tmp');
rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
mkdirSync(tmpRoot, { recursive: true });
writeFileSync(join(home, 'runner.pid'), String(process.pid));
// Windows: the runner and every job it starts share a CPU cap (default 50 % of the cores) at low priority, so a runner
// that is also somebody's desktop stays usable (governor.mjs). Linux steps run at `nice` instead.
const governed = await governSelf({ cpuPercent: cpuPercentFrom(process.env.OPENCITY_CPU_PERCENT ?? config.cpuPercent) });
if (governed) say(governed);
say(`${config.machine} (${gpu}, driver ${driver}) -> ${config.broker}; checkout ${work}; lock ${lockRoot}; ${blender ?? 'no Blender'}; ${unityPlayer ? `Unity ${unityPlayer} players` : 'no Unity players'}; ${unityEditor ? `Unity editor ${unityEditor} (${unitySlots} slots)` : 'no Unity editor'}`
  + `${config.maxTier ? `; max tier ${tierName(config.maxTier)}` : ''}${config.browser === false ? '; no browser jobs unless pinned here' : ''}; tmp ${tmpRoot}`);
// PAUSE: another program on this machine (a benchmark, a game test) asks the farm to keep off. The runner finishes the
// job it is running, then claims nothing while ~/.opencity/gpu-farm/PAUSE exists. The file may hold JSON
// {"by": "...", "until": "<ISO time>"}; without `until` a pause lapses 3 h after the file was last written, so a
// forgotten file cannot stall the farm. status.json next to it says what the runner is doing (state, job, since),
// so the other program can wait for a running farm job to finish before it starts measuring.
const pauseFile = join(home, 'PAUSE');
const statusFile = join(home, 'status.json');
const PAUSE_MAX_MS = 3 * 3600_000;
function pauseReason() {
  if (!existsSync(pauseFile)) return null;
  let info = {};
  try { info = JSON.parse(readFileSync(pauseFile, 'utf8') || '{}'); } catch { info = {}; }
  const until = Date.parse(info.until ?? '') || statSync(pauseFile).mtimeMs + PAUSE_MAX_MS;
  if (Date.now() > until) return null;
  return `paused${info.by ? ` by ${info.by}` : ''} until ${new Date(until).toISOString()}`;
}
function writeStatus(state, job = null) {
  try { writeFileSync(statusFile, JSON.stringify({ state, job, since: new Date().toISOString(), pid: process.pid }, null, 2)); } catch { /* next time */ }
}
let lastState = '';
for (;;) {
  if (existsSync(stopFile)) { say('STOP file present, exiting'); exitWith(0); break; }
  if (codeChanged()) { say('runner code changed on origin/master; exiting for the supervisor to update'); exitWith(75); break; }
  const reason = pauseReason() ?? yieldReason();
  const state = reason ? `yielding: ${reason}` : 'idle';
  if (state !== lastState) { say(state); writeStatus(state); lastState = state; }
  try {
    const { job } = await call(config, '/claim', { method: 'POST', timeout: 30_000, body: {
      machine: config.machine, gpu, driver, platform: process.platform, blender, unityPlayer, ...(unityEditor ? { unityEditor, unitySlots } : {}), maxTier: tierName(config.maxTier), browser: config.browser !== false, launcherVersion: LAUNCHER_VERSION, privateDesktop,
      yielding: !!reason, reason, waitMs: reason ? 0 : 15_000 } });
    if (job) {
      say(`claimed ${job.id} (${job.ref})`);
      writeStatus('running', job.id);
      sweepStaleTmp();
      try { await runJob(job); }
      catch (caught) { say(`${job.id}: ${caught.stack ?? caught.message}`); await abandonJob(caught); }
      lastState = '';
      continue;
    }
    if (reason) await delay(10_000);
  } catch (error) {
    if (lastState !== 'broker unreachable') say(`broker unreachable or claim failed: ${error.message}`);
    lastState = 'broker unreachable';
    await delay(10_000);
  }
}
