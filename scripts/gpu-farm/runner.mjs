// R3 GPU farm runner: claims jobs from the broker and runs them on this machine's GPU: one at a time by default, or
// several at once with `slots: { gpu, cpu }` in its config (stage 2, see docs/GPU_FARM.md).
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
// Stage 2 (slots): the runner reports its slots, running jobs, free VRAM / commit (sampled, scripts/lib/peaks.mjs) and an
// upcoming reservation with every claim, and the broker runs admission (scripts/lib/admission.mjs) for it. Slot k > 0
// has its own checkout (<checkout>-s<k>), OPENCITY_SLOT=k (ports shifted by scripts/lib/slot-port.mjs), its own temp dir,
// and a leftover sweep scoped to the pids its sampler saw in that job's tree. Exclusive jobs run alone. Checkout, npm ci
// and vendor restores take turns (one shared vendor cache); the jobs share one build-lock hold (cpu jobs too, unless
// the config sets cpuSkipsLock).
// Reservations (PAUSE with `from`): jobs expected to run past `from` are not offered; from `from` on, running jobs
// go back to the queue at their next step boundary (POST /jobs/<id>/release, no attempt counted).
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  JOB_CAP_MS, STEP_CAP_MS, UNITY_EDITOR_CAP_MS, besideLimits, chromeWrapper, claimRoom, editorJob, playerDisplayMode, visibleFarmJob, visibleFarmStep, unityEditorCommand, isGitRef, isSha, lateForWindow, noteSpan, memoryGuardReason, normalizeSlots, parseComputeApps, parseMeminfo, pauseWindow, repoInfo, shouldYield,
  siblingUrl, stepAside, tierName, validateSteps,
} from './core.mjs';
import { call, exitWith, loadConfig, moduleClosure, runnerHome } from './config.mjs';
import { killStepTree, removeTree, runStep } from './step.mjs';
import { privateDesktopLaunch } from '../lib/hidden-steps.mjs';
import { LAUNCHER_VERSION, clientProblem } from '../lib/launcher-version.mjs';
import { acquireBuildLock } from '../build-lock.mjs';
import { cpuPercentFrom, governSelf } from './governor.mjs';
import { classOf } from '../lib/job-class.mjs';
import { stopPid, sweepLeftovers } from '../lib/job-hygiene.mjs';
import { DEFAULT_GUARD, guardCheck, PeakTracker, startSampler } from '../lib/peaks.mjs';
import { watchNvidia } from '../lib/nvidia-card.mjs';
import { missingSyncedFiles, readLock, syncedDirs } from '../../tools/vendor-dirs.mjs';
import { buildPlatform, publishBuild } from './unity-build.mjs';
import { guardPlayer, playerArgsProblem } from '../lib/player-network.mjs';

const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const config = loadConfig();
const home = runnerHome(config);
const baseWork = resolve(config.checkout || join(home, 'work'));
// A job's checkout: <checkout> for OpenCity in slot 0, <checkout>-<repo> for another repo, -s<k> for slot k > 0.
const workDir = (repoId, index = 0) => `${baseWork}${index ? `-s${index}` : ''}${repoId === 'opencity' ? '' : `-${repoId}`}`;
const SLOTS = normalizeSlots(config.slots);
const SLOT_COUNT = SLOTS.gpu + SLOTS.cpu;
const MULTI = SLOT_COUNT > 1;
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
// The same, off the event loop: with several slots a checkout of one job must not stall the others' log flushes and claims.
const execFileAsync = promisify(execFile);
const gitAsync = async (cwd, ...args) => (await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 2 ** 20, windowsHide: true })).stdout.trim();
const sha256 = file => existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'none';
const stamp = (work, name, value) => {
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
// An NVIDIA card on Linux says it through nvidia-smi (one long-lived child, scripts/lib/nvidia-card.mjs).
const nvidiaWatch = process.platform === 'linux' && !amd && nvidia(['--query-gpu=name', '--format=csv,noheader']).trim() ? watchNvidia() : null;
/** The card's memory now: { vramUsedMb, vramTotalMb }, null where nobody can say. */
const cardMemory = () => (amd ? { vramUsedMb: amd.usedMb(), vramTotalMb: amd.totalMb } : nvidiaWatch?.latest() ?? { vramUsedMb: null, vramTotalMb: null });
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
// yield.beside: a model that jobs may run beside (core.besideLimits). What it holds on the card, as of the last look.
let modelMb = 0;
const isModel = pid => { try { return readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === yieldConfig.beside.process; } catch { return false; } };
const besideOn = Boolean(yieldConfig.beside?.process && nvidiaWatch);
/** The yield settings that hold now, and how many programs of the job under `rootPid` are on the card (counted beside the model only). */
function roomNow(rootPid = null) {
  if (!besideOn) return { limits: windows ? {} : yieldConfig, programs: 0 };
  const held = nvidiaWatch.held();
  modelMb = [...held].reduce((sum, [pid, mb]) => sum + (isModel(pid) ? mb : 0), 0);
  const parent = pid => { try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]); } catch { return 0; } };
  const under = pid => { for (let at = pid; at > 1; at = parent(at)) if (at === rootPid) return true; return false; };
  return { limits: besideLimits(yieldConfig, modelMb), programs: modelMb && rootPid ? [...held.keys()].filter(under).length : 0 };
}
let foreignVramMb = null; // VRAM other programs held at the last idle check (admission's foreign GPU use)
function yieldReason() {
  let apps, util;
  if (amd) {
    // No per-process list: VRAM used beyond the idle desktop's baseline counts as another program (the TTS model).
    apps = [{ pid: -1, mb: Math.max(0, amd.usedMb() - (yieldConfig.baselineMb ?? 0)) }];
    util = amd.busy();
  } else {
    apps = parseComputeApps(nvidia(['--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits']));
    util = Number(nvidia(['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits']).trim().split(/\r?\n/)[0]) || 0;
    if (besideOn) {
      const model = new Set(apps.filter(app => isModel(app.pid)).map(app => app.pid));
      modelMb = apps.reduce((sum, app) => sum + (model.has(app.pid) ? app.mb : 0), 0);
      apps = apps.filter(app => !model.has(app.pid));
      if (model.size) util = 0; // whose work it is cannot be told; other programs still show by their memory
    }
  }
  foreignVramMb = apps.reduce((sum, app) => sum + (Number(app.mb) || 0), 0);
  const reason = shouldYield({ apps, util }, { yieldVramMb: yieldConfig.vramMb, yieldUtil: yieldConfig.util }) ?? (windows ? null : claimRoom(cardMemory(), besideLimits(yieldConfig, modelMb)));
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
async function changedFiles(work) {
  const out = new Map();
  try {
    for (const line of (await gitAsync(work, 'status', '--porcelain', '-uall', '-z')).split('\0').filter(Boolean)) {
      if (/^.D|^D/.test(line)) continue;
      const rel = line.slice(3);
      if (VENDOR_DIRS.some(dir => rel.startsWith(`${dir}/`)) || rel.startsWith('.farm/') || /^dist[^/]*\//.test(rel)) continue;
      try { const info = statSync(join(work, rel)); if (info.isFile()) out.set(rel, { mtime: info.mtimeMs, size: info.size }); } catch { /* gone */ }
    }
  } catch { /* not a checkout yet */ }
  return out;
}

// ---------------------------------------------------------------- slots, sampler, shared state
// Jobs running now: id -> ctx { job, index (slot index), slot ('gpu' | 'cpu'), cls, startedAt, work, child, tracker, ... }.
const running = new Map();
let idleSince = Date.now(); // null while a job runs
let lastNonCpuStart = 0; // admission's stagger: when a job that is not cpu last began its steps (touched the GPU)
let brokerStage2 = false; // the broker answered /claim with `admission: 2` (it runs admission and has /release)
const iso = ms => (ms ? new Date(ms).toISOString() : null);
const nextFreeSlot = () => {
  const used = new Set([...running.values()].map(ctx => ctx.index));
  for (let index = 0; index < SLOT_COUNT; index += 1) if (!used.has(index)) return index;
  return null;
};

// With several slots, one long-lived sampler (scripts/lib/peaks.mjs) measures every job's process tree, feeds the claim
// report (free VRAM and commit) and runs the guard: when the machine is in danger it stops the job that causes it (or
// the youngest), exit 137. One slot keeps the pre-stage-2 behaviour (no sampler; the Linux memory guard per job).
const guardLimits = (() => {
  const given = { ...DEFAULT_GUARD, ...(config.memoryGuard ?? {}), ...(config.guard ?? {}) };
  if (!(given.maxVramPercent > 0)) given.maxVramPercent = 1000; // 0 = off, as in memoryGuardReason
  if (!(given.minAvailableMb > 0)) given.minAvailableMb = 0;
  return given;
})();
let cardLowSince = null; // since when less than yield.minFreeVramMb is free
/** Stops a job's running step for another program on the card; the job then goes back to the queue (Released). */
function makeRoom(ctx, reason) {
  ctx.aside = reason;
  ctx.note(`${reason}; stopping the step, the job goes back to the queue`);
  say(`${ctx.job.id}: ${reason}; making room, the job goes back to the queue`);
  try { if (ctx.child) ctx.kill(ctx.child); } catch (error) { ctx.note(`could not stop the step: ${error.message}`); }
}
let idleSample = null; // the last sample taken with nothing running: admission's idle baseline
const vramHistory = []; // [{ t, mb }] over the last 10 s: admission's plateau test
// A sample older than this is not reported: a sampler that died (its PowerShell child exited, a WMI hang) must not keep
// feeding admission an old, idle picture while the guard has stopped running. It is restarted instead (checkSampler).
const SAMPLE_STALE_MS = 10_000;
const SAMPLER_RESTART_MS = 30_000;
const startMachineSampler = () => startSampler({ onSample: sample => {
  if (!running.size) idleSample = sample;
  if (Number.isFinite(sample.vramUsedMb)) {
    vramHistory.push({ t: sample.t, mb: sample.vramUsedMb });
    while (vramHistory.length && vramHistory[0].t < sample.t - 10_000) vramHistory.shift();
  }
  const jobs = [];
  for (const ctx of running.values()) {
    if (!ctx.tracker) continue;
    ctx.usage = ctx.tracker.add(sample);
    ctx.peak.vramMb = Math.max(ctx.peak.vramMb, ctx.usage.vramMb);
    ctx.peak.commitMb = Math.max(ctx.peak.commitMb, ctx.usage.commitMb);
    jobs.push({ id: ctx.job.id, class: ctx.cls, startedAt: ctx.startedAt, usage: ctx.usage, stopping: Boolean(ctx.guard || ctx.aside) });
  }
  // Room for another program first (yield.minFreeVramMb): that job goes back to the queue, one the guard stops has failed.
  // One at a time, the youngest: what it gives back may be enough for the others.
  const youngest = [...running.values()].filter(ctx => ctx.cls !== 'cpu' && ctx.stepsAt).sort((a, b) => b.startedAt - a.startedAt)[0];
  const { limits, programs } = roomNow(youngest?.child?.pid);
  for (const ctx of running.values()) if (ctx.stepsAt) noteSpan(ctx.model, modelMb > 0);
  const aside = stepAside({ ...sample, programs }, limits, cardLowSince);
  cardLowSince = aside.lowSince;
  if (aside.reason && ![...running.values()].some(ctx => ctx.aside)) {
    if (youngest) { makeRoom(youngest, aside.reason); return; }
  }
  const breach = guardCheck(sample, jobs, guardLimits);
  const victim = breach && running.get(breach.victim);
  if (victim?.child && !victim.guard) {
    victim.guard = breach.reason;
    victim.note(`guard: ${breach.reason}; stopping this job's step and everything it started`);
    say(`${victim.job.id}: guard: ${breach.reason}; stopping it`);
    victim.child.memoryGuard = true;
    try { victim.kill(victim.child); } catch (error) { victim.note(`could not stop the step: ${error.message}`); }
  }
}, onError: () => {} });
let sampler = MULTI ? startMachineSampler() : null;
let samplerSince = Date.now();
const freshSample = () => {
  const sample = sampler?.latest();
  return sample && Date.now() - (Number.isFinite(sample.t) ? sample.t : 0) < SAMPLE_STALE_MS ? sample : null;
};
/** Restarts a sampler that has gone silent (at most every SAMPLER_RESTART_MS), tracking the running jobs' trees again. */
function checkSampler() {
  if (!sampler || Date.now() - samplerSince < SAMPLER_RESTART_MS) return;
  const last = sampler.latest();
  if (last && Date.now() - (Number.isFinite(last.t) ? last.t : 0) < SAMPLER_RESTART_MS) return; // slow, not dead
  say(`the machine sampler has been silent ${last ? `for ${Math.round((Date.now() - last.t) / 1000)} s` : 'since it started'}; restarting it`);
  try { sampler.stop(); } catch { /* already gone */ }
  sampler = startMachineSampler();
  samplerSince = Date.now();
  vramHistory.length = 0;
  for (const ctx of running.values()) if (ctx.child?.pid) sampler.track(ctx.child.pid, ctx.child.startedAt);
}

/**
 * What the broker's admission needs to know about this machine now. Without a fresh sample (one slot, or a sampler
 * that went silent) memory is unknown, so admission starts nothing beside a running job. A job that is not cpu and has
 * not begun its steps yet (checkout, npm ci, the lock wait) counts as just started: its load is still to come, so the
 * stagger holds the next one.
 */
function machineReport() {
  const sample = freshSample();
  const loading = [...running.values()].some(ctx => ctx.cls !== 'cpu' && !ctx.stepsAt);
  const state = { lastStartAgoMs: loading ? 0 : lastNonCpuStart ? Date.now() - lastNonCpuStart : null, foreignVramMb: running.size ? null : foreignVramMb };
  if (!sample) return state;
  const rise = vramHistory.length > 1 ? Math.max(0, vramHistory.at(-1).mb - Math.min(...vramHistory.map(each => each.mb))) : null;
  return { ...state, vramTotalMb: sample.vramTotalMb, vramUsedMb: sample.vramUsedMb, commitLimitMb: sample.commitLimitMb, commitUsedMb: sample.commitUsedMb,
    idleVramMb: idleSample?.vramUsedMb ?? null, idleCommitMb: idleSample?.commitUsedMb ?? null, vramRiseMb: rise };
}
const runningReport = () => [...running.values()].map(ctx => ({ id: ctx.job.id, class: ctx.cls, slot: ctx.slot, slotIndex: ctx.index,
  startedAgoMs: Date.now() - ctx.startedAt, usage: ctx.usage ? { vramMb: ctx.usage.vramMb, commitMb: ctx.usage.commitMb } : null }));

// Checkout, npm ci, vendor restore and player downloads take turns: the slots share one vendor cache and the network.
let prepareTail = Promise.resolve();
const prepareTurn = fn => { const turn = prepareTail.then(fn, fn); prepareTail = turn.catch(() => {}); return turn; };

const abortable = (promise, signal) => (!signal ? promise : new Promise((done, fail) => {
  if (signal.aborted) { fail(signal.reason ?? new Error('aborted')); return; }
  const onAbort = () => fail(signal.reason ?? new Error('aborted'));
  signal.addEventListener('abort', onAbort, { once: true });
  promise.then(value => { signal.removeEventListener('abort', onAbort); done(value); }, error => { signal.removeEventListener('abort', onAbort); fail(error); });
}));

// The machine's build lock. One slot: per job, as before. Several slots: the jobs share one hold that lasts while any of
// them runs (admission decides what runs together; the lock keeps local lanes off meanwhile). cpu jobs share it too: a
// local lane on the machine may hold the lock for a benchmark, and a farm `node --test` or vite build beside it would
// skew its frame times. `"cpuSkipsLock": true` in the config lets cpu jobs run without the lock, for a runner whose
// machine has no local lanes. While the shared hold is older than SHARED_LOCK_MAX_MS the runner starts no new job, so it
// drains and lets local lanes in.
const SHARED_LOCK_MAX_MS = 30 * 60_000;
const shared = { count: 0, release: null, pending: null, since: null };
const dropShared = () => {
  shared.count -= 1;
  if (shared.count === 0 && shared.release) { shared.release(); shared.release = null; shared.since = null; }
};
async function holdLock(ctx, signal) {
  if (!MULTI) {
    ctx.note(`waiting for the build lock at ${lockRoot}`);
    const release = await acquireBuildLock(lockRoot, { timeoutMs: 60 * 60_000, signal, launcher: LAUNCHER_VERSION }); // the log flusher keeps the claim alive
    ctx.note('build lock held');
    return release;
  }
  if (ctx.cls === 'cpu' && config.cpuSkipsLock === true) { ctx.note('cpu job: runs without the build lock (cpuSkipsLock)'); return () => {}; }
  shared.count += 1;
  try {
    if (!shared.release) {
      ctx.note(`waiting for the build lock at ${lockRoot}`);
      shared.pending ??= acquireBuildLock(lockRoot, { timeoutMs: 60 * 60_000, launcher: LAUNCHER_VERSION }).then(release => {
        if (shared.count === 0) { release(); return; } // every waiter gave up meanwhile
        shared.release = release;
        shared.since = Date.now();
      }).finally(() => { shared.pending = null; });
      await abortable(shared.pending, signal);
      ctx.note('build lock held (shared by this runner\'s jobs)');
    } else ctx.note('build lock already held by this runner; sharing it');
  } catch (error) { dropShared(); throw error; }
  let dropped = false;
  return () => { if (!dropped) { dropped = true; dropShared(); } };
}

class Released extends Error {}

// ---------------------------------------------------------------- one job
async function runJob(ctx) {
  const { job } = ctx;
  const started = ctx.startedAt;
  const token = job.token;
  const q = `?token=${encodeURIComponent(token)}`;
  let buffer = '';
  const out = text => { buffer += text; };
  const note = message => out(`[farm ${config.machine}${MULTI ? ` slot ${ctx.index}` : ''}] ${message}\n`);
  ctx.note = note;
  const work = ctx.work;
  // Stops a step's tree. Several slots on Windows: the recorded pid, then the leftovers descended from it that this job's
  // sampler saw (never another slot's processes). Linux: the process group and what still runs in this slot's checkout.
  ctx.kill = child => {
    if (!MULTI || !windows) return killStepTree(child, { windows, dir: work });
    if (child.exitCode === null && child.signalCode === null) stopPid(child.pid);
    const others = [...running.values()].filter(other => other !== ctx).flatMap(other => [...(other.tracker?.seen ?? []), ...(other.usage?.pids ?? [])]);
    return sweepLeftovers(child.pid, child.startedAt, { seen: ctx.tracker?.seen, exempt: [sampler?.pid, ...others].filter(Boolean) }).length;
  };
  const flush = async () => {
    const chunk = buffer;
    buffer = '';
    try { await call(config, `/jobs/${job.id}/log${q}`, { method: 'POST', raw: chunk, headers: { 'content-type': 'text/plain' } }); }
    catch (error) {
      if (error.status === 409) {
        if (!ctx.lost) say(`${job.id}: claim gone on the broker (cancelled by its client?); stopping it`);
        ctx.lost = true;
        ctx.stop.abort();
        if (ctx.child) ctx.kill(ctx.child);
      }
      else buffer = chunk + buffer; // broker briefly away: keep the text and try again
    }
  };
  const flusher = setInterval(flush, 1500);
  // RAM during the job (Linux, one slot): the lowest MemAvailable and the most swap in use, noted at the end of the log.
  // The memory guard stops the running step's whole tree when RAM runs low or the GPU's VRAM is nearly full (core.mjs
  // memoryGuardReason: what hung Mint on 2026-12-05). config.memoryGuard: { minAvailableMb, maxVramPercent }; 0 = off.
  // With several slots the sampler's guard (above) does this for all of them.
  const memory = { minAvailableMb: null, maxSwapUsedMb: null, totalSwapMb: null, maxVramMb: null, totalVramMb: null, guard: null };
  const sampleMemory = () => {
    if (windows || MULTI) return;
    try {
      const { availableMb, swapUsedMb } = parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
      if (availableMb !== null) memory.minAvailableMb = Math.min(memory.minAvailableMb ?? Infinity, availableMb);
      if (swapUsedMb !== null) memory.maxSwapUsedMb = Math.max(memory.maxSwapUsedMb ?? 0, swapUsedMb);
      const { vramUsedMb, vramTotalMb } = cardMemory();
      if (vramTotalMb) memory.totalVramMb = vramTotalMb;
      if (vramUsedMb !== null) memory.maxVramMb = Math.max(memory.maxVramMb ?? 0, vramUsedMb);
      const { limits, programs } = roomNow(ctx.child?.pid);
      if (ctx.stepsAt) noteSpan(ctx.model, modelMb > 0);
      const aside = stepAside({ vramUsedMb, vramTotalMb, programs }, limits, cardLowSince);
      cardLowSince = aside.lowSince;
      if (aside.reason && ctx.stepsAt && ctx.cls !== 'cpu' && !ctx.aside) makeRoom(ctx, aside.reason);
      const reason = ctx.child && !ctx.aside && !memory.guard && memoryGuardReason({ availableMb, vramUsedMb, vramTotalMb }, config.memoryGuard);
      if (reason) {
        memory.guard = reason;
        note(`memory guard: ${reason}; stopping the step and everything it started`);
        ctx.child.memoryGuard = true;
        ctx.kill(ctx.child);
      }
    } catch { /* no /proc */ }
  };
  const memorySampler = setInterval(sampleMemory, 1000);
  sampleMemory();
  // Everything that must stop when this job ends, however it ends (see abandonJob).
  const deadline = setTimeout(() => {
    ctx.expired = true;
    note(`job cap ${Math.round(JOB_CAP_MS / 60_000)} min reached, stopping`);
    ctx.stop.abort();
    if (ctx.child) ctx.kill(ctx.child);
  }, JOB_CAP_MS);
  ctx.timers = [flusher, memorySampler, deadline];
  ctx.flush = flush;
  ctx.q = q;
  const repoId = job.repo ?? 'opencity';
  const info = repoInfo(repoId);
  const opencity = repoId === 'opencity';
  let player = null; // the unpacked Unity player for unity-player steps

  // Runs argv with output into the job log; resolves the exit code (124 on the step cap).
  const run = (argv, { cwd = work, env = process.env, cap = STEP_CAP_MS, label = argv.join(' '), hide = true } = {}) => runStep(argv, {
    cwd, env, cap, label, hide, windows, dir: work, out, note, kill: ctx.kill,
    nice: !windows && Number(config.nice ?? (config.yield ? 10 : 0)),
    onStart: child => {
      ctx.child = child;
      if (sampler) { ctx.tracker = new PeakTracker(child.pid, child.startedAt); sampler.track(child.pid, child.startedAt); }
    },
    onEnd: () => {
      if (sampler && ctx.child) sampler.untrack(ctx.child.pid);
      ctx.child = null;
      ctx.tracker = null;
    },
  });
  const node = process.execPath;
  const npm = windows ? [process.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', 'npm ci --no-audit --no-fund'] : ['npm', 'ci', '--no-audit', '--no-fund'];
  // A step boundary: a lost claim ends the job; a reservation that began hands it back to the queue, unless it was
  // cleared (reserve.mjs --clear) or ran out before this boundary: then the job carries on.
  const boundary = () => {
    if (ctx.lost) throw new Error('claim lost');
    if (ctx.expired) throw new Error(`the job cap of ${Math.round(JOB_CAP_MS / 60_000)} min was reached`);
    if (ctx.aside) throw new Released(ctx.aside);
    if (ctx.releaseReason) {
      const window = readWindow();
      if (window.state === 'active' && window.release) throw new Released(ctx.releaseReason);
      note(`the reservation that was to take this job back is ${window.state === 'none' ? 'over or cleared' : 'no longer active'}; carrying on`);
      say(`${job.id}: reservation gone before the step boundary; keeping the job`);
      ctx.releaseReason = null;
      ctx.yieldCtl = new AbortController();
    }
  };

  let exitCode = 1;
  let error = null;
  let release = null;
  let released = null;
  let vendor = null;
  let jobTmp = null;
  let before = new Map();
  try {
    note(`job ${job.id} for lane ${job.lane ?? '?'}: ${info.name} ${job.ref} @ ${job.sha.slice(0, 10)} on ${gpu} (driver ${driver})`
      + `${MULTI ? `; ${ctx.cls} job in a ${ctx.slot} slot (index ${ctx.index}, checkout ${work})` : ''}`);
    if (!isGitRef(job.ref) || !isSha(job.sha)) throw new Error('bad ref or sha');
    // A job from an out-of-date client (an older broker may still queue one) is not run: exit 2, nothing started.
    const stale = clientProblem(job.launcherVersion);
    if (stale) { exitCode = 2; throw new Error(`refused: ${stale}`); }
    if (visibleFarmJob(validateSteps(job.steps, {}, repoId)) && !privateDesktop) { exitCode = 2; throw new Error('refused: a headed / windowed job needs a private desktop, and this runner has none'); }
    boundary();
    const steps = await prepareTurn(async () => {
      boundary();
      // 1. Checkout: a separate clone; fetch the pushed ref from origin and insist on the exact sha. A slot's first clone
      // borrows the runner's own objects (--reference-if-able ... --dissociate), so it does not download the repo again.
      if (!existsSync(join(work, '.git'))) {
        mkdirSync(work, { recursive: true });
        const origin = git(repo, 'remote', 'get-url', 'origin');
        const url = opencity ? origin : config.repos?.[repoId] || siblingUrl(origin, repoId);
        const reference = opencity ? ['--reference-if-able', repo, '--dissociate'] : [];
        if (await run(['git', 'clone', '--no-checkout', '--quiet', ...reference, url, work], { cap: 10 * 60_000, cwd: dirname(work) }) !== 0) {
          throw new Error(`git clone into ${work} failed`);
        }
      }
      const ref = isSha(job.ref) ? job.ref : `refs/heads/${job.ref}`;
      if (await run(['git', 'fetch', '--no-tags', '--quiet', 'origin', ref], { cap: 5 * 60_000 }) !== 0) throw new Error(`git fetch ${job.ref} failed`);
      const fetched = await gitAsync(work, 'rev-parse', 'FETCH_HEAD');
      if (fetched !== job.sha) throw new Error(`${job.ref} is ${fetched}, the job names ${job.sha}`);
      await gitAsync(work, 'checkout', '--quiet', '--force', '--detach', job.sha);
      if (opencity) {
        VENDOR_DIRS = syncedDirs(readLock(work));
        await gitAsync(work, 'clean', '-ffdxq', '-e', 'node_modules', '-e', '.vendor-cache', '-e', '.farm', '-e', '/dist',
          ...VENDOR_DIRS.flatMap(dir => ['-e', dir]));
      } else await gitAsync(work, 'clean', '-ffdxq', '-e', '.farm'); // its result roots are gitignored, so this empties them too
      if (opencity) rmSync(join(work, 'test-results'), { recursive: true, force: true });
      const checked = validateSteps(job.steps, {}, repoId);
      for (const step of checked) {
        const files = step.kind === 'unity-editor' ? ['tools/unity-run.mjs'] : ['vite', 'unity-player'].includes(step.kind) ? [] : [step.argv[0], step.blend];
        for (const file of files.filter(Boolean)) { // a player's args are not files
          if (!existsSync(join(work, file))) throw new Error(`${file} is not in ${job.sha.slice(0, 10)}`);
        }
        if (step.kind === 'blender' && !blender) throw new Error('no Blender on this runner');
        if (step.kind === 'unity-player' && step.platform !== unityPlayer) throw new Error(`this runner does not run ${step.platform} players`);
        if (step.kind === 'unity-editor' && !unityEditor) throw new Error('this runner has no Unity editor (config.unityEditor)');
      }
      if (checked.some(step => step.kind === 'unity-player')) {
        if (!job.artifact || job.artifact.platform !== unityPlayer) throw new Error('a Unity player job without a matching artifact');
        const argsProblem = checked.filter(step => step.kind === 'unity-player').map(step => playerArgsProblem(step.argv ?? [])).find(Boolean);
        if (argsProblem) { exitCode = 2; throw new Error(`refused: ${argsProblem}`); }
        try { player = await fetchPlayer(job.artifact, note); } catch (caught) { if (caught.refused) exitCode = 2; throw caught; }
      }

      // 2. node_modules and vendor, only when their locks changed (OpenCity only; outside the GPU lock: CPU and network only).
      if (opencity) {
        const pkgHash = sha256(join(work, 'package-lock.json'));
        if (stamp(work, 'npm') !== pkgHash || !existsSync(join(work, 'node_modules'))) {
          if (await run(npm, { cap: 10 * 60_000, label: 'npm ci' }) !== 0) throw new Error('npm ci failed');
          stamp(work, 'npm', pkgHash);
        }
        // The vendor must be exactly what this commit's vendor.lock.json names. A lock that cannot be restored fails the job:
        // running on the vendor an earlier job left here would test stale code (W0 on Mint: the lane's lock pinned a
        // GameSystems commit without the world-layout extension its sync config wanted, and the job ran on old assets).
        const vendorHash = sha256(join(work, 'vendor.lock.json'));
        const tracksVendor = (await gitAsync(work, 'ls-tree', '--name-only', job.sha, 'src/vendor')) !== '';
        let restored = false;
        if (stamp(work, 'vendor') !== vendorHash || missingSyncedFiles(work).length) {
          stamp(work, 'vendor', 'restoring'); // a failed or interrupted restore never passes for a good one later
          const code = await run([node, 'tools/fetch-vendor.mjs', '--cache', join(home, 'vendor-cache')], { cap: 10 * 60_000 });
          if (code !== 0) {
            throw new Error(`vendor.lock.json of ${job.sha.slice(0, 10)} cannot be restored (tools/fetch-vendor.mjs exit ${code}), so the `
              + 'job does not run on an older vendor. Usually the lock pins a GameSystems commit that is not pushed or lacks an '
              + 'extension the sync config needs: push GameSystems, run `npm run sync` and commit vendor.lock.json.');
          }
          stamp(work, 'vendor', vendorHash);
          restored = true;
        }
        // A snapshot that carries src/vendor (the lane's live GameSystems sync) wins over the locked vendor.
        if (tracksVendor) await gitAsync(work, 'checkout', '--quiet', '--force', job.sha, '--', 'src/vendor');
        let sources = {};
        try { sources = JSON.parse(readFileSync(join(work, 'vendor.lock.json'), 'utf8')).sources ?? {}; } catch { /* recorded as null */ }
        vendor = { lockSha256: vendorHash, gameSystems: sources.GameSystems?.commit, creatureKit: sources.CreatureKit?.commit,
          characterCreator: sources.CharacterCreator?.commit, srcVendor: tracksVendor ? 'lane' : 'lock', restored };
        note(`vendor: lock ${vendorHash.slice(0, 12)}, GameSystems ${String(vendor.gameSystems).slice(0, 10)}; `
          + `src/vendor from the ${tracksVendor ? 'lane snapshot' : 'lock'}; ${restored ? 'restored for this job' : 'already restored for this lock'}`);
      }
      return checked;
    });

    // 3. This machine's GPU lock, then the steps. A reservation that begins while the job waits ends the wait.
    boundary();
    before = await changedFiles(work);
    for (;;) {
      if (editorJob(steps)) { ctx.note('Unity editor job: no GPU lock; unity-run takes an editor slot'); break; }
      try { release = await holdLock(ctx, AbortSignal.any([ctx.stop.signal, ctx.yieldCtl.signal])); break; }
      catch (caught) {
        // The wait ended because a reservation began: hand the job back, or wait on if the window is already gone.
        if (!ctx.releaseReason || ctx.stop.signal.aborted) throw caught;
        boundary();
      }
    }
    // The job begins its steps here: for admission's stagger this is when its GPU load starts (not the claim, which
    // is followed by checkout, npm ci and the lock wait).
    ctx.stepsAt = Date.now();
    if (ctx.cls !== 'cpu') lastNonCpuStart = ctx.stepsAt;
    // A fresh temp dir per job, deleted afterwards. Puppeteer puts each Chrome profile (and its crash dumps) under TMPDIR,
    // so a Chrome that crashed can no longer leave its profile on a full disk. config.tmpDir moves it to another disk or a
    // tmpfs.
    jobTmp = join(tmpRoot, job.id);
    mkdirSync(jobTmp, { recursive: true });
    const env = { ...process.env, ...(config.env ?? {}), ...(besideOn && modelMb ? yieldConfig.beside.env : {}), ...job.env, OPENCITY_LOCK_HELD: '1', OPENCITY_LOCK_ROOT: lockRoot,
      OPENCITY_SMOKE_GPU: '1', ...(tierName(config.maxTier) ? { OPENCITY_MAX_TIER: tierName(config.maxTier) } : {}), OPENCITY_FARM_JOB: job.id, OPENCITY_FARM_MACHINE: config.machine, OPENCITY_FARM_GPU: gpu,
      TMPDIR: jobTmp, TMP: jobTmp, TEMP: jobTmp };
    if (MULTI) {
      // Slot k shifts every slot-aware port by 10000 x k (scripts/lib/slot-port.mjs); a fixed smoke port would collide.
      env.OPENCITY_SLOT = String(ctx.index);
      if (ctx.index) delete env.OPENCITY_SMOKE_PORT;
    }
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
      boundary();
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
    // Stopped to make room: not its fault. A last step that ended well all the same is a result, and is kept.
    if (ctx.aside && exitCode !== 0 && !ctx.lost && !ctx.expired && !memory.guard && !ctx.guard) throw new Released(ctx.aside);
    if (memory.guard) error = `memory guard stopped the job: ${memory.guard}`;
    if (ctx.guard) error = `guard stopped the job: ${ctx.guard}`;
  } catch (caught) {
    if (caught instanceof Released || (ctx.releaseReason && !ctx.lost && !ctx.expired)) released = caught instanceof Released ? caught.message : ctx.releaseReason;
    else {
      error = caught.message;
      note(`error: ${error}`);
      exitCode = exitCode || 1;
    }
  } finally {
    release?.();
    if (jobTmp) removeJobTmp(jobTmp, note);
  }

  if (released) {
    // Back to the queue: no results, no attempt counted. The next runner (or this one after the window) starts it afresh.
    for (const timer of ctx.timers) { clearInterval(timer); clearTimeout(timer); }
    note(`released at a step boundary: ${released}; the job goes back to the queue`);
    await flush();
    try {
      await call(config, `/jobs/${job.id}/release${q}`, { method: 'POST', body: { reason: released } });
      say(`${job.id}: released back to the queue (${released})`);
    } catch (caught) {
      // An older broker has no /release: report the job failed so its client is not left waiting.
      say(`${job.id}: release failed (${caught.message}); reporting it failed`);
      await reportDone(job.id, q, { exitCode: 1, files: [], error: `released for a reservation, but the broker could not take it back: ${caught.message}`,
        durationMs: Date.now() - started, vendor });
    }
    ctx.done = true;
    return;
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
    for (const root of ctx.lost ? [] : info.results) {
      for (const file of walk(join(work, root))) await upload(file, relative(work, file).split('\\').join('/'));
    }
    for (const [rel, changed] of ctx.lost ? [] : await changedFiles(work)) {
      if (info.results.some(root => rel.startsWith(`${root}/`)) || changed.size >= 20 * 1024 * 1024) continue;
      if (before.get(rel)?.mtime === changed.mtime) continue;
      await upload(join(work, rel), `${info.records}/${job.id}/extra/${rel}`);
    }
  } catch (caught) { note(`collecting results failed: ${caught.message}`); error ??= `collecting results failed: ${caught.message}`; }
  // A model beside the job (yield.beside) makes measured frame times worth less: one line in the log, and a result file.
  const model = ctx.model.length && !ctx.lost ? { process: yieldConfig.beside.process, seconds: Math.round(ctx.model.reduce((sum, { from, to }) => sum + to - from, 0) / 1000),
    spans: ctx.model.map(({ from, to }) => ({ from: iso(from), to: iso(to) })) } : null;
  if (model) {
    model.text = `MODEL ON THE CARD during this job: ${model.process}, ${model.seconds} s in all, ${model.spans.map(({ from, to }) => `${from} to ${to}`).join(', ')}`;
    try {
      const file = join(work, info.records, job.id, 'model-on-card.json');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(model, null, 1)}\n`);
      await upload(file, `${info.records}/${job.id}/model-on-card.json`);
    } catch (caught) { note(`model-on-card.json: ${caught.message}`); }
  }
  if (Date.now() > uploadDeadline) note('result upload stopped after 10 min; the files uploaded so far are reported');
  clearInterval(memorySampler);
  clearTimeout(deadline);
  if (memory.minAvailableMb !== null) {
    note(`memory: lowest MemAvailable ${memory.minAvailableMb} MB, swap in use up to ${memory.maxSwapUsedMb ?? '?'} MB`
      + `${memory.maxVramMb !== null ? `, VRAM up to ${memory.maxVramMb} of ${memory.totalVramMb} MB` : ''}`);
  }
  if (model) note(model.text);
  if (sampler) note(`peaks of this job's process trees: VRAM ${ctx.peak.vramMb} MB, commit ${ctx.peak.commitMb} MB`);
  note(`exit ${exitCode} after ${Math.round((Date.now() - started) / 1000)} s, ${files.length} result files`);
  clearInterval(flusher);
  await flush();
  if (!ctx.lost) await reportDone(job.id, q, { exitCode, files, error, durationMs: Date.now() - started, vendor });
  ctx.done = true;
}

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

// Whatever goes wrong inside runJob, its timers stop and the broker hears of it. A runJob that threw used to leave its
// log flusher running: it kept heartbeating the claim, the broker never requeued the job, and the client waited for ever.
async function abandonJob(ctx, caught) {
  if (ctx.done) return;
  ctx.done = true;
  for (const timer of ctx.timers ?? []) { clearInterval(timer); clearTimeout(timer); }
  say(`${ctx.job.id}: the runner failed while running it (${caught.message}); reporting it failed`);
  await ctx.flush?.().catch(() => {});
  await reportDone(ctx.job.id, `?token=${encodeURIComponent(ctx.job.token)}`, { exitCode: 1, files: [], error: `runner error: ${caught.message}` });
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
// Self-update: the runner exits 75 (the supervisor pulls and restarts it) when anything it runs changed on
// origin/master: scripts/gpu-farm/** and every repo module those files import (scripts/lib/**, scripts/build-lock.mjs).
// config.autoUpdate: false turns this off (a private test runner on a lane branch).
let lastUpdateCheck = 0;
function codeChanged() {
  if (config.autoUpdate === false) return false;
  // The supervisor's pull failed (local edits, no network): do not exit for an update it cannot apply (supervise.mjs).
  if (Date.now() < Number(process.env.OPENCITY_GPU_FARM_UPDATE_AFTER || 0)) return false;
  if (Date.now() - lastUpdateCheck < 5 * 60_000) return false;
  lastUpdateCheck = Date.now();
  try {
    git(repo, 'fetch', '--quiet', 'origin', 'master');
    const watched = [...new Set(['scripts/gpu-farm', 'scripts/lib/private-desktop.ps1', ...moduleClosure(repo, ['scripts/gpu-farm/runner.mjs', 'scripts/gpu-farm/supervise.mjs'])])];
    return spawnSync('git', ['-C', repo, 'diff', '--quiet', 'HEAD', 'FETCH_HEAD', '--', ...watched], { stdio: 'ignore', windowsHide: true }).status === 1;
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
say(`${config.machine} (${gpu}, driver ${driver}) -> ${config.broker}; checkout ${baseWork}; lock ${lockRoot}; ${blender ?? 'no Blender'}; ${unityPlayer ? `Unity ${unityPlayer} players` : 'no Unity players'}; ${unityEditor ? `Unity editor ${unityEditor} (${unitySlots} slots)` : 'no Unity editor'}`
  + `${config.maxTier ? `; max tier ${tierName(config.maxTier)}` : ''}${config.browser === false ? '; no browser jobs unless pinned here' : ''}; tmp ${tmpRoot}`
  + `; slots ${SLOTS.gpu} gpu + ${SLOTS.cpu} cpu${MULTI ? ' (sampler and guard on)' : ''}; home ${home}${config.autoUpdate === false ? '; no self-update' : ''}`);
// PAUSE: another program on this machine (a benchmark, a game test) asks the farm to keep off. The file may hold JSON
// {"by": "...", "from": "<ISO time>", "until": "<ISO time>"} (scripts/gpu-farm/reserve.mjs writes it):
//   - without `from`, a pause from now: the runner finishes what it runs, then claims nothing until `until` (without
//     `until` a pause lapses 3 h after the file was last written, so a forgotten file cannot stall the farm);
//   - with `from`, a reservation window: before `from` the broker offers only jobs expected (p90 of the script's learned
//     run times) to end before it; from `from` the runner claims nothing and hands running jobs back to the queue at
//     their next step boundary; at `until` (default `from` + 3 h) it is over.
// status.json next to it says what the runner is doing: { state, job, jobs, running, slots, since, idleSince, pid,
// reservation }; scripts/gpu-farm/wait-idle.mjs waits on it until no job runs.
const pauseFile = join(home, 'PAUSE');
const statusFile = join(home, 'status.json');
function readWindow() {
  if (!existsSync(pauseFile)) return { state: 'none' };
  let info = {};
  try { info = JSON.parse(readFileSync(pauseFile, 'utf8') || '{}'); } catch { info = {}; }
  if (!info || typeof info !== 'object') info = {};
  let mtimeMs = Date.now();
  try { mtimeMs = statSync(pauseFile).mtimeMs; } catch { return { state: 'none' }; }
  return pauseWindow(info, mtimeMs);
}
let reserve = { state: 'none' };
let lastState = '';
let stateSince = Date.now();
function writeStatus(state = lastState) {
  const jobs = [...running.keys()];
  const reservation = reserve.state === 'none' ? null : { state: reserve.state, by: reserve.by ?? null, from: iso(reserve.from), until: iso(reserve.until) };
  try {
    writeFileSync(statusFile, JSON.stringify({ state: jobs.length ? 'running' : state || 'idle', job: jobs[0] ?? null, jobs, running: jobs.length,
      slots: SLOTS, since: iso(stateSince), idleSince: jobs.length ? null : iso(idleSince), pid: process.pid, reservation }, null, 2));
  } catch { /* next time */ }
}
function setState(state) {
  if (state === lastState) return;
  say(state);
  lastState = state;
  stateSince = Date.now();
  writeStatus(state);
}

// Waits up to `ms`, or until a job ends.
const wakers = new Set();
const nap = ms => new Promise(done => {
  const timer = setTimeout(finish, ms);
  function finish() { clearTimeout(timer); wakers.delete(finish); done(); }
  wakers.add(finish);
});
const wake = () => { for (const finish of [...wakers]) finish(); };

function start(job, index) {
  const cls = classOf(job);
  const ctx = { job, index, cls, slot: job.slot ?? (cls === 'cpu' && SLOTS.cpu ? 'cpu' : 'gpu'), startedAt: Date.now(), work: workDir(job.repo ?? 'opencity', index),
    child: null, tracker: null, usage: null, model: [], peak: { vramMb: 0, commitMb: 0 }, stop: new AbortController(), yieldCtl: new AbortController(),
    releaseReason: null, lost: false, expired: false, guard: null, done: false, stepsAt: null, note: () => {} };
  running.set(job.id, ctx);
  idleSince = null;
  say(`claimed ${job.id} (${job.ref})${MULTI ? `: ${cls} job, ${ctx.slot} slot ${index}; ${running.size} running` : ''}`);
  setState('running');
  writeStatus('running');
  sweepStaleTmp();
  runJob(ctx).catch(async caught => {
    say(`${job.id}: ${caught.stack ?? caught.message}`);
    await abandonJob(ctx, caught);
  }).finally(() => {
    running.delete(job.id);
    if (!running.size) idleSince = Date.now();
    lastState = '';
    writeStatus('idle');
    wake();
  });
}

// A job the broker matched against a claim sent before PAUSE was written (the long poll waits up to 15 s): give it back
// at once, unstarted, with no attempt counted, so a reservation is kept however late it was written. It never runs here:
// when the broker cannot take it back, nothing heartbeats its claim, so the broker requeues it after RUNNER_STALE_MS.
async function handBack(job, reason) {
  say(`${job.id}: ${reason}; handing it back unstarted`);
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await call(config, `/jobs/${job.id}/release?token=${encodeURIComponent(job.token)}`, { method: 'POST', body: { reason } });
      return;
    } catch (error) {
      if (error.status === 409 || error.status === 404) { say(`${job.id}: the broker no longer has this claim (${error.status}); nothing to hand back`); return; }
      say(`${job.id}: hand-back attempt ${attempt} failed (${error.message})`);
      if (attempt < 4) await delay(1000 * 2 ** (attempt - 1));
    }
  }
  say(`${job.id}: could not hand it back; not running it either. Without heartbeats its claim lapses and the broker requeues it`);
}

let draining = null; // 'stop' | 'update': claim nothing more, exit once the running jobs end
let lastWaiting = null; // the broker's last `waiting` (why admission started nothing), logged on change
// Admission settings sent with every claim: the config's `admission` overrides, with the foreign-VRAM limit defaulting to
// this runner's own yield threshold. Otherwise a runner that tolerates a small model on its GPU (Mint: yield.vramMb
// 4000) would be refused every GPU job by the broker's default 1500 MB while it does not yield itself.
// What must stay free for another program (yield.minFreeVramMb) is admission's reserve too.
const admissionCapacity = { yieldVramMb: yieldConfig.vramMb, ...(config.admission ?? {}),
  ...(yieldConfig.minFreeVramMb > 0 && !windows ? { reserve: { vramMb: yieldConfig.minFreeVramMb, ...(config.admission?.reserve ?? {}) } } : {}) };
idleSince = Date.now();
for (;;) {
  if (!draining && existsSync(stopFile)) { draining = 'stop'; say(`STOP file present; ${running.size ? `finishing ${running.size} job(s), then ` : ''}exiting`); }
  if (!draining && codeChanged()) { draining = 'update'; say(`runner code changed on origin/master; ${running.size ? `finishing ${running.size} job(s), then ` : ''}exiting for the supervisor to update`); }
  if (draining && !running.size) { exitWith(draining === 'stop' ? 0 : 75); break; }
  checkSampler();
  const previous = reserve.state;
  reserve = readWindow();
  if (reserve.state !== previous) writeStatus();
  // A reservation began: running jobs go back to the queue at their next step boundary (a broker without /release is
  // older than this runner: its jobs then just finish, as under a plain pause).
  if (reserve.state === 'active' && reserve.release && brokerStage2) {
    for (const ctx of running.values()) {
      if (ctx.releaseReason) continue;
      ctx.releaseReason = reserve.reason;
      ctx.note(`reservation: ${reserve.reason}; handing the job back at the next step boundary`);
      say(`${ctx.job.id}: ${reserve.reason}; releasing it at the next step boundary`);
      ctx.yieldCtl.abort();
    }
  }
  const blocked = draining ? `draining (${draining})` : reserve.state === 'active' ? reserve.reason : null;
  const sharedTooLong = shared.since && Date.now() - shared.since > SHARED_LOCK_MAX_MS;
  // Room for another job: a free slot, nothing exclusive running, and with jobs running only on a stage-2 broker (an
  // older one does no admission), without a shared GPU to yield to, and not while a long shared lock hold drains.
  const full = nextFreeSlot() === null || [...running.values()].some(ctx => ctx.cls === 'exclusive')
    || (running.size > 0 && (!brokerStage2 || Boolean(config.yield) || sharedTooLong));
  if (running.size && (full || blocked)) {
    setState(blocked ? `running ${running.size}; ${blocked}` : 'running');
    await nap(10_000);
    continue;
  }
  // Another program busy on the GPU: yield it. A runner with cpu slots still takes cpu jobs meanwhile (`cpuOk`): they
  // never touch the GPU. While only cpu jobs run, the GPU check is still accurate (none of them is on the GPU).
  const gpuWhy = blocked || [...running.values()].some(ctx => ctx.cls !== 'cpu') ? null : yieldReason();
  const reason = blocked ?? gpuWhy;
  const cpuOk = !blocked && Boolean(gpuWhy) && SLOTS.cpu > 0;
  if (!running.size) setState(reason ? `yielding: ${reason}${cpuOk ? ' (cpu jobs only)' : ''}` : 'idle');
  const index = nextFreeSlot();
  try {
    const answer = await call(config, '/claim', { method: 'POST', timeout: 30_000, body: {
      machine: config.machine, gpu, driver, platform: process.platform, blender, unityPlayer, ...(unityEditor ? { unityEditor, unitySlots } : {}), maxTier: tierName(config.maxTier), browser: config.browser !== false, launcherVersion: LAUNCHER_VERSION, privateDesktop,
      slots: SLOTS, nextSlot: index, running: runningReport(), state: machineReport(), capacity: admissionCapacity,
      reservedInMs: reserve.state === 'upcoming' ? reserve.inMs : null,
      reservation: reserve.state === 'none' ? null : { by: reserve.by ?? null, from: iso(reserve.from), until: iso(reserve.until) },
      idleSince: iso(idleSince), yielding: Boolean(reason), cpuOk, reason, waitMs: reason && !cpuOk ? 0 : running.size ? 5000 : 15_000 } });
    brokerStage2 = answer?.admission === 2;
    if (answer?.job) {
      lastWaiting = null;
      const late = brokerStage2 ? lateForWindow(answer.job, readWindow()) : null;
      if (late) await handBack(answer.job, late);
      else start(answer.job, index);
      continue;
    }
    // Why admission started nothing, logged when it changes (also while idle: a runner the broker keeps refusing, such
    // as one whose memory is unknown and another program holds VRAM, must say so in its own log, not only in /health).
    // Compared without its numbers ("stagger: last start 12 s ago"), so a reason is logged once, not every poll.
    const waitingKey = answer?.waiting ? String(answer.waiting).replace(/\d+/g, '#') : null;
    if (waitingKey !== lastWaiting) {
      lastWaiting = waitingKey;
      if (waitingKey) say(`admission: ${answer.waiting}`);
    }
    if (reason && !(cpuOk && brokerStage2)) await nap(10_000);
  } catch (error) {
    if (lastState !== 'broker unreachable') say(`broker unreachable or claim failed: ${error.message}`);
    lastState = 'broker unreachable';
    await nap(10_000);
  }
}
sampler?.stop();
nvidiaWatch?.stop();
