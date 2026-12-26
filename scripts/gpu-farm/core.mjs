// R3 GPU farm: the pure parts (allow-list, job queue, pinning, result paths, GPU yield). No I/O except the optional
// state file the queue persists to, so tests/gpu-farm.test.js can cover everything here without a network or a GPU.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
// Stage 2 scheduling: the broker runs the stage-1 admission (scripts/lib/admission.mjs) for runners that report slots.
// These modules import core.mjs back; that cycle is safe because none of them calls into core at load time.
import { capacityOf, pickNext } from '../lib/admission.mjs';
import { CLASSES, classifyJob, classOf, percentile, primaryScript, seedCost, stricter } from '../lib/job-class.mjs';
import { MAX_SLOTS, portInSlot } from '../lib/slot-port.mjs';

export const DEFAULT_PORT = 47710;
export const STEP_CAP_MS = 15 * 60_000; // the build-lock rule: at most 15 min per hold, per step
// After a step's own process exits, how long processes it started may keep its stdout/stderr open before the runner
// stops them and moves on (a Chrome, crashpad or server that inherited the pipes would otherwise hang the job).
export const STEP_GRACE_MS = 15_000;
// Everything a runner does for one job (steps, npm, vendor, results) stops at this age, whatever it is waiting for: the
// job ends failed instead of holding its claim. The broker fails a claim older than JOB_CLAIM_MAX_MS even when the runner never answers.
export const JOB_CAP_MS = 2 * 3600_000;
export const JOB_CLAIM_MAX_MS = JOB_CAP_MS + 30 * 60_000;
// Every folder tools/fetch-vendor.mjs restores (vendor.lock.json `copies`): the runner keeps them out of `git clean` and
// restores the vendor when one is missing. Most are gitignored, so a folder left off this list is wiped by the clean of
// every job and never comes back while the lock hash is unchanged (public/weapon-assets did: combat smokes got the SPA
// fallback HTML for weapon-assets/validation.json on the farm).
export const VENDOR_DIRS = ['src/vendor', 'public/avatar-assets', 'public/vehicle-assets', 'public/animal-assets', 'public/gunshot-audio',
  'public/facade-assets', 'public/weapon-assets'];
// A Unity editor step (an IL2CPP build, a cold import) holds no GPU lock, only an editor slot, and may take this long.
export const UNITY_EDITOR_CAP_MS = 90 * 60_000;

/**
 * The pids of every process descended from `rootPid` that started at or after `sinceMs`, from a process list of
 * `{ pid, ppid, started }` (started in ms). On Windows an orphan keeps its dead parent's pid as ParentProcessId, so
 * this still finds what a step left behind after the step itself has exited. The start-time check skips unrelated
 * processes that got a recycled pid.
 */
export function descendantPids(procs, rootPid, sinceMs = 0) {
  const children = new Map();
  for (const proc of procs) {
    if (proc.pid === proc.ppid || !(proc.started >= sinceMs - 1000)) continue;
    if (!children.has(proc.ppid)) children.set(proc.ppid, []);
    children.get(proc.ppid).push(proc.pid);
  }
  const found = [];
  const queue = [rootPid];
  const seen = new Set(queue);
  while (queue.length) {
    for (const pid of children.get(queue.shift()) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      found.push(pid);
      queue.push(pid);
    }
  }
  return found;
}
export const MAX_STEPS = 4;
export const RUNNER_STALE_MS = 90_000; // a claimed job whose runner is silent this long goes back to pending
export const RUNNER_LIVE_MS = 30_000; // a runner heard from (claim poll or job heartbeat) this recently is live
export const RUNNER_LOST_MS = 120_000; // silent this long: the broker alerts and gpu-run warns
export const JOB_TTL_MS = 24 * 3600_000;
// A client polls its job every second. A queued or running job whose client has been silent this long (killed, even
// with taskkill /F where no handler runs) is cancelled, so its runner stops instead of working for nobody. Five
// minutes, not two: a PC paging hard stalls the broker and its clients together for minutes (2026-12-05), and a
// client's retries must outlast that.
export const CLIENT_STALE_MS = 5 * 60_000;
// The broker reaps every 15 s. A longer gap between reaps means the broker itself was not running (the PC stalled or
// slept): nobody could poll or heartbeat meanwhile, so that silence is not held against clients or runners.
export const REAP_STALL_MS = 60_000;

// ---------------------------------------------------------------- repos
// The farm runs commits of three repos; a fourth, OpenCityBevy, is local only (gpu-run here, under the lock and on the
// private desktop like every local job; normalizeStep refuses it on a runner, which has no Rust build of it). Each has its own step shapes, result roots (what may come back) and the folder
// the client writes its job records to (gitignored in that repo). OpenCityUnity jobs run a Unity player build that comes
// with the job as a zip artifact (never through git); the commit only gives them a checkout to write results into.
export const REPOS = {
  opencity: { name: 'OpenCity', results: ['test-results'], records: 'test-results/gpu-farm' },
  gamesystems: { name: 'GameSystems', results: ['renders', 'tests/out'], records: 'tests/out/gpu-farm' },
  opencityunity: { name: 'OpenCityUnity', results: ['test-results'], records: 'test-results/gpu-farm' },
  opencitybevy: { name: 'OpenCityBevy', results: ['test-results'], records: 'test-results/gpu-farm' },
};
export const repoInfo = repo => {
  const info = REPOS[repo ?? 'opencity'];
  if (!info) throw new Error(`unknown repo ${repo} (${Object.keys(REPOS).join(', ')})`);
  return info;
};
/** The farm repo id for a git remote URL (`.../GameSystems.git` -> gamesystems), or null. */
export function repoFromUrl(url) {
  const name = String(url ?? '').trim().replace(/\/+$/, '').split(/[/:]/).pop().replace(/\.git$/i, '').toLowerCase();
  return Object.keys(REPOS).find(id => REPOS[id].name.toLowerCase() === name) ?? null;
}
/** The clone URL of another farm repo next to `originUrl` (same host and owner), e.g. OpenCity's -> GameSystems'. */
export const siblingUrl = (originUrl, repo) => String(originUrl).trim().replace(/[^/:]+?(\.git)?\/*$/i, `${repoInfo(repo).name}.git`);

// ---------------------------------------------------------------- allow-list
// A job step is argv, never a shell string. Only these shapes run on a runner:
//   OpenCity:
//     node scripts/<name>.mjs [args]      a repo script at the job's commit (not a wrapper, not *.local.mjs)
//     npx vite build [args]               the build (vendor is restored by the runner, so no prebuild sync)
//     npm run <name>                      only when package.json maps it to one of the two shapes above
//   GameSystems:
//     blender [--factory-startup] [-b] [file.blend] --python <scripts/...py | tools/blender/...py> [-- args]
//                                         the runner always adds --factory-startup -b --python-exit-code 1
//   OpenCityUnity:
//     [path/]Unity.exe | Unity <editor options> [-- method args]    (`unity-editor`; only on a runner that advertises
//                                         `unityEditor`, the one PC with the Unity licence, or locally on it.) The step
//                                         runs through that repo's tools/unity-run.mjs (warm editor slot, FIFO, 50 GB
//                                         guard), which adds -batchmode, -nographics, -projectPath, -logFile, -testResults
//                                         and -quit itself. Editor options: -runTests -testPlatform EditMode|PlayMode|
//                                         StandaloneWindows64, -testFilter/-testCategory/-assemblyNames X, -executeMethod
//                                         OpenCity.EditorTools.Ci.<Name>, -buildTarget StandaloneWindows64|StandaloneLinux64
//     [path/]OpenCity.exe | OpenCity.x86_64 [player options] -- --smoke [args]
//                                         the player from the job's artifact zip (sha256-checked); player options are
//                                         -screen-width/-screen-height N, -screen-fullscreen 0|1, -window-mode
//                                         exclusive|windowed|borderless, -force-d3d12|-force-d3d11|-force-vulkan and
//                                         -logFile <test-results/...>; the args after -- must include --smoke.
//                                         --offscreen after -- is the headless display mode: the player starts with its
//                                         window hidden (SW_HIDE) and its cameras render off screen (OpenCityUnity's
//                                         SmokeDisplay), so no window shows and the focus never moves; --windowed asks
//                                         for a normal window. gpu-run makes a local player step headless unless it says
//                                         --windowed (withHeadlessPlayer). -batchmode, -nographics and -headless/--headless
//                                         are refused anywhere in the step (Unity reads them after -- too): a Unity 6
//                                         player in batch mode forces the Null graphics device.
// Player words that put a Unity 6 player in batch mode on the Null graphics device (nothing renders). Unity reads them
// anywhere on its command line, after `--` too, and case-insensitively.
const NULL_DEVICE_WORDS = new Set(['-batchmode', '-nographics', '-headless', '--headless']);
const SCRIPT = /^scripts\/[A-Za-z0-9][\w.-]*\.mjs$/;
const BLENDER_SCRIPT = /^(scripts|tools\/blender)\/([A-Za-z0-9][\w.-]*\/)*[A-Za-z0-9][\w.-]*\.py$/;
const BLEND_FILE = /^([A-Za-z0-9][\w.-]*\/)*[A-Za-z0-9][\w.-]*\.blend$/;
const BLENDER_FLAGS = new Set(['--factory-startup', '-b', '--background', '-noaudio']);
const WRAPPERS = new Set(['scripts/with-build-lock.mjs', 'scripts/a7g-locked.mjs', 'scripts/gpu-run.mjs']);
const SAFE_ARG = /^[\w@%+=:,./-]*$/;
const PLAYER_EXE = { 'opencity.exe': 'win64', 'opencity.x86_64': 'linux64' };
const EDITOR_EXE = new Set(['unity.exe', 'unity']);
const PLAYER_FLAGS = new Set(['-force-d3d12', '-force-d3d11', '-force-vulkan']);
const PLAYER_VALUES = {
  '-screen-width': /^\d{3,4}$/, '-screen-height': /^\d{3,4}$/, '-screen-fullscreen': /^[01]$/,
  '-window-mode': /^(exclusive|windowed|borderless)$/, '-logFile': /^test-results\/([\w.-]+\/)*[\w.-]+\.(log|txt)$/,
};
const ENV_KEY = /^(OPENCITY_|VITE_|A7[A-Z]_|C9_|B\d+_)[A-Z0-9_]*$/;
const ENV_BLOCK = new Set(['OPENCITY_LOCK_ROOT', 'OPENCITY_LOCK_HELD', 'OPENCITY_GPU_FARM', 'OPENCITY_GPU_FARM_URL',
  'OPENCITY_GPU_FARM_SECRET', 'OPENCITY_GPU_FARM_CONFIG']);

/** Why `arg` is refused, or null. Args are paths and flags: no parent dirs, no absolute paths, no shell syntax. */
export function argProblem(arg) {
  if (typeof arg !== 'string') return 'not a string';
  if (arg.length > 300) return 'too long';
  if (!SAFE_ARG.test(arg)) return `characters outside [\\w@%+=:,./-] in ${JSON.stringify(arg)}`;
  if (arg.split(/[=,:]/).some(part => part.split('/').includes('..'))) return `parent directory in ${arg}`;
  if (/(^|[=,])\//.test(arg) || /(^|[=,])[A-Za-z]:/.test(arg)) return `absolute path in ${arg}`;
  return null;
}

/**
 * Normalises one step's argv to a runnable shape, or throws with the reason. `pkgScripts` is package.json "scripts" (for
 * `npm run`). Accepts `node`, `node.exe` or an absolute node path as argv[0] so a lane can pass process.execPath.
 * Returns { kind: 'node'|'vite'|'blender', argv } where argv starts at the script (node, blender) or at `build` (vite);
 * a blender step may also carry `blend`, the .blend file Blender opens first. A `unity-player` step's argv is the player's
 * args (the executable comes from the job's artifact) and `platform` says which build it needs (win64, linux64).
 * `repo` picks the allowed shapes.
 */
export function normalizeStep(argv, pkgScripts = {}, repo = 'opencity') {
  if (!Array.isArray(argv) || !argv.length) throw new Error('empty step');
  repoInfo(repo);
  const [head, ...rest] = argv;
  const exe = String(head).replace(/\\/g, '/').split('/').pop().toLowerCase();
  if (repo === 'gamesystems') {
    if (exe !== 'blender' && exe !== 'blender.exe') {
      throw new Error(`not allowed on the farm for GameSystems: ${argv.join(' ')} (blender ... --python scripts/<name>.py -- args)`);
    }
    return normalizeBlender(rest);
  }
  if (repo === 'opencityunity') {
    if (EDITOR_EXE.has(exe)) return { kind: 'unity-editor', argv: normalizeEditorArgs(rest) };
    const platform = PLAYER_EXE[exe];
    if (!platform) throw new Error(`not allowed on the farm for OpenCityUnity: ${argv.join(' ')} (OpenCity.exe [player options] -- --smoke ...)`);
    return { kind: 'unity-player', platform, argv: normalizePlayerArgs(rest) };
  }
  if (repo === 'opencitybevy') throw new Error('OpenCityBevy jobs run on this PC only (gpu-run --local)');
  if (exe === 'node' || exe === 'node.exe') {
    let [script, ...args] = rest;
    script = String(script ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!SCRIPT.test(script)) throw new Error(`not an allowed script: ${script || '(none)'} (only scripts/<name>.mjs)`);
    if (script.endsWith('.local.mjs')) throw new Error(`${script} is local-only`);
    if (WRAPPERS.has(script)) throw new Error(`${script} is a lock wrapper; pass the command it wraps`);
    if (script.startsWith('scripts/gpu-farm')) throw new Error('farm scripts cannot be jobs');
    for (const arg of args) { const problem = argProblem(arg); if (problem) throw new Error(problem); }
    return { kind: 'node', argv: [script, ...args] };
  }
  if ((exe === 'npx' || exe === 'npx.cmd') && rest[0] === 'vite' && rest[1] === 'build') {
    const args = rest.slice(2);
    for (const arg of args) { const problem = argProblem(arg); if (problem) throw new Error(problem); }
    return { kind: 'vite', argv: ['build', ...args] };
  }
  if ((exe === 'npm' || exe === 'npm.cmd') && rest[0] === 'run' && rest.length === 2) {
    const body = pkgScripts[rest[1]];
    if (rest[1] === 'build') return { kind: 'vite', argv: ['build'] }; // prebuild's live sync needs sibling repos
    if (typeof body !== 'string') throw new Error(`no package.json script ${rest[1]}`);
    const words = body.trim().split(/\s+/);
    if (words.some(word => /[;&|<>`$()]/.test(word))) throw new Error(`npm script ${rest[1]} is not a single command`);
    return normalizeStep(words[0] === 'vite' ? ['npx', ...words] : words, {});
  }
  throw new Error(`not allowed on the farm: ${argv.join(' ')} (node scripts/<name>.mjs, npx vite build, npm run <script>)`);
}

/** Blender's args after the executable: a few harmless flags, an optional .blend, one --python script, then `--` args. */
function normalizeBlender(words) {
  const cut = words.indexOf('--');
  const head = cut < 0 ? words : words.slice(0, cut);
  const args = cut < 0 ? [] : words.slice(cut + 1);
  let script = null;
  let blend = null;
  for (let i = 0; i < head.length; i += 1) {
    const word = String(head[i]).replace(/\\/g, '/');
    if (BLENDER_FLAGS.has(word)) continue;
    if (word === '--python-exit-code') { i += 1; continue; }
    if (word === '--python' || word === '-P') {
      if (script) throw new Error('one --python script per step');
      script = String(head[i + 1] ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
      i += 1;
      continue;
    }
    if (word.startsWith('--python=')) {
      if (script) throw new Error('one --python script per step');
      script = word.slice(9).replace(/^\.\//, '');
      continue;
    }
    const file = word.replace(/^\.\//, '');
    if (!blend && BLEND_FILE.test(file)) { blend = file; continue; }
    throw new Error(`blender option not allowed on the farm: ${head[i]} (only --factory-startup, -b, a .blend and --python)`);
  }
  if (!script || !BLENDER_SCRIPT.test(script)) {
    throw new Error(`not an allowed Blender script: ${script || '(none)'} (scripts/**/<name>.py or tools/blender/**/<name>.py)`);
  }
  for (const arg of args) { const problem = argProblem(arg); if (problem) throw new Error(problem); }
  return blend ? { kind: 'blender', argv: [script, ...args], blend } : { kind: 'blender', argv: [script, ...args] };
}

/** A Unity player's args: a few display/backend/log options, then `--` and the smoke harness's args (--smoke required). */
function normalizePlayerArgs(words) {
  const cut = words.indexOf('--');
  if (cut < 0) throw new Error('a Unity player step needs `-- --smoke ...` (the smoke harness args)');
  const nullDevice = words.map(String).find(word => NULL_DEVICE_WORDS.has(word.toLowerCase()));
  if (nullDevice) throw new Error(`${nullDevice}: the player then runs on the Null graphics device and renders nothing (a headless smoke says --offscreen after --)`);
  const head = words.slice(0, cut).map(String);
  const out = [];
  for (let i = 0; i < head.length; i += 1) {
    const word = head[i];
    if (PLAYER_FLAGS.has(word)) { out.push(word); continue; }
    const pattern = PLAYER_VALUES[word];
    const value = String(head[i + 1] ?? '').replace(/\\/g, '/');
    if (!pattern) throw new Error(`player option not allowed on the farm: ${word} (${[...PLAYER_FLAGS, ...Object.keys(PLAYER_VALUES)].join(', ')})`);
    if (!pattern.test(value) || value.split('/').includes('..')) throw new Error(`bad value for ${word}: ${JSON.stringify(head[i + 1] ?? '')}`);
    out.push(word, value);
    i += 1;
  }
  const smoke = [];
  const tail = words.slice(cut + 1).map(String);
  for (let i = 0; i < tail.length; i += 1) {
    const problem = argProblem(tail[i]);
    if (problem) throw new Error(problem);
    // `--tier X` becomes `--tier=X`, the form jobTier reads, so the broker always routes the job by its tier.
    if (tail[i] === '--tier' && tail[i + 1] !== undefined && !tail[i + 1].startsWith('--')) {
      const problemValue = argProblem(tail[i + 1]);
      if (problemValue) throw new Error(problemValue);
      smoke.push(`--tier=${tail[i + 1]}`);
      i += 1;
    } else smoke.push(tail[i]);
  }
  if (!smoke.includes('--smoke')) throw new Error('a Unity player step must run the smoke harness (--smoke after --)');
  if (smoke.includes('--offscreen') && smoke.includes('--windowed')) throw new Error('--offscreen and --windowed exclude each other');
  return [...out, '--', ...smoke];
}

/**
 * A Unity player step's display mode: 'headless' (--offscreen after --: started hidden, cameras render off screen) or
 * 'windowed'. `argv` is the player's args (everything after the executable).
 */
export const playerDisplayMode = (argv = []) => (argv.indexOf('--') >= 0 && argv.slice(argv.indexOf('--') + 1).includes('--offscreen') ? 'headless' : 'windowed');

/**
 * A player's args made headless: --offscreen at the end of the smoke args. The caller then starts the player hidden
 * (SW_HIDE), so it shows no window and takes no focus; its cameras render off screen (OpenCityUnity's SmokeDisplay).
 * Args that already say --offscreen or --windowed, or that have no `--` part, come back unchanged.
 */
export function withHeadlessPlayer(argv = []) {
  const cut = argv.indexOf('--');
  if (cut < 0 || argv.slice(cut + 1).some(word => word === '--windowed' || word === '--offscreen')) return argv;
  return [...argv, '--offscreen'];
}

/**
 * A Unity editor step's args (the same allow-list as OpenCityUnity's tools/unity-run.mjs, which checks them again):
 * -runTests with -testPlatform (and optional filters), or -executeMethod OpenCity.EditorTools.Ci.<Name> with an optional
 * -buildTarget and `--` method args. -batchmode, -projectPath, -logFile, -quit and every other option are refused: the
 * runner adds what it needs.
 */
function normalizeEditorArgs(words) {
  const cut = words.indexOf('--');
  const head = (cut < 0 ? words : words.slice(0, cut)).map(String);
  const methodArgs = cut < 0 ? [] : words.slice(cut + 1).map(String);
  const out = [];
  let kind = null;
  let platform = null;
  const value = (i, test) => {
    const next = head[i + 1];
    if (next === undefined || !test(next)) throw new Error(`bad value for ${head[i]}: ${JSON.stringify(next ?? '')}`);
    return next;
  };
  for (let i = 0; i < head.length; i += 1) {
    const word = head[i];
    if (word === '-runTests') {
      if (kind === 'method') throw new Error('-runTests and -executeMethod in one step');
      kind = 'tests';
      out.push(word);
    } else if (word === '-testPlatform') {
      platform = value(i, v => ['EditMode', 'PlayMode', 'StandaloneWindows64'].includes(v));
      out.push(word, platform);
      i += 1;
    } else if (['-testFilter', '-testCategory', '-assemblyNames'].includes(word)) {
      out.push(word, value(i, v => /^[\w.;:|*+-]{1,200}$/.test(v)));
      i += 1;
    } else if (word === '-executeMethod') {
      if (kind === 'tests') throw new Error('-runTests and -executeMethod in one step');
      kind = 'method';
      out.push(word, value(i, v => /^OpenCity\.EditorTools\.Ci\.[A-Z]\w{0,60}$/.test(v)));
      i += 1;
    } else if (word === '-buildTarget') {
      out.push(word, value(i, v => ['StandaloneWindows64', 'StandaloneLinux64'].includes(v)));
      i += 1;
    } else {
      throw new Error(`Unity editor option not allowed on the farm: ${word} (-runTests -testPlatform X, -testFilter, -testCategory, `
        + '-assemblyNames, -executeMethod OpenCity.EditorTools.Ci.<Name>, -buildTarget; the runner adds -batchmode and the rest)');
    }
  }
  if (!kind) throw new Error('a Unity editor step needs -runTests or -executeMethod OpenCity.EditorTools.Ci.<Name>');
  if (kind === 'tests' && !platform) throw new Error('-runTests needs -testPlatform EditMode, PlayMode or StandaloneWindows64');
  if (kind === 'tests' && methodArgs.length) throw new Error('arguments after -- are for -executeMethod only');
  for (const arg of methodArgs) { const problem = argProblem(arg); if (problem) throw new Error(problem); }
  return methodArgs.length ? [...out, '--', ...methodArgs] : out;
}

/** Does the job run the Unity editor (unity-editor steps)? Those go only to a runner that advertises `unityEditor`. */
export const editorJob = (steps = []) => steps.some(step => step?.kind === 'unity-editor');

/**
 * Does this validated step ask for a window someone would see: a player without --offscreen, or --headed / --windowed in
 * a node step's args? On a farm runner such a step runs only on a private desktop (a Windows runner that reports
 * `privateDesktop: true`); every other runner never claims the job.
 */
export const visibleFarmStep = step => (step?.kind === 'unity-player' ? playerDisplayMode(step.argv) === 'windowed'
  : step?.kind === 'node' && (step.argv ?? []).slice(1).some(word => word === '--headed' || word === '--windowed'));
export const visibleFarmJob = (steps = []) => steps.some(visibleFarmStep);

/**
 * The command a runner (or gpu-run on the licensed PC) runs for a unity-editor step, in the OpenCityUnity checkout:
 * that repo's tools/unity-run.mjs, with the farm job id as the unity-run job id (its record is then
 * test-results/unity-run/<id>.json) and the lane for the slot snapshot's name.
 */
export function unityEditorCommand(step, { node = 'node', job, lane = 'farm', slots = null } = {}) {
  if (step?.kind !== 'unity-editor') throw new Error('not a unity-editor step');
  if (!/^[a-z0-9]{6,32}$/.test(String(job))) throw new Error(`bad job id ${job}`);
  const safeLane = String(lane ?? 'farm').replace(/[^\w.-]+/g, '-').slice(0, 40) || 'farm';
  return [node, 'tools/unity-run.mjs', `--lane=${safeLane}`, `--job=${job}`, ...(slots ? [`--slots=${Number(slots)}`] : []), '--', ...step.argv];
}

/** The build platforms (win64, linux64) a job's Unity player steps need; empty for other jobs. */
export const playerPlatforms = (steps = []) => [...new Set(steps.filter(step => step?.kind === 'unity-player').map(step => step.platform))];

/** A job's player artifact as the client declares it: { sha256, name, platform, bytes }, or null when malformed. */
export function artifactInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) return null;
  if (!Object.values(PLAYER_EXE).includes(raw.platform)) return null;
  const name = typeof raw.name === 'string' && /^[\w.-]{1,120}\.zip$/.test(raw.name) ? raw.name : `${raw.sha256.slice(0, 12)}.zip`;
  const bytes = Number.isSafeInteger(raw.bytes) && raw.bytes > 0 ? raw.bytes : null;
  return { sha256: raw.sha256, name, platform: raw.platform, bytes };
}

/** The command line a normalised step stands for (what normalizeStep accepts again). */
export function stepArgv(step) {
  if (!step?.argv) return step;
  if (step.kind === 'vite') return ['npx', 'vite', ...step.argv];
  if (step.kind === 'unity-player') return [step.platform === 'linux64' ? 'OpenCity.x86_64' : 'OpenCity.exe', ...step.argv];
  if (step.kind === 'unity-editor') return ['Unity.exe', ...step.argv];
  if (step.kind === 'blender') {
    const [script, ...args] = step.argv;
    return ['blender', ...(step.blend ? [step.blend] : []), '--python', script, '--', ...args];
  }
  return ['node', ...step.argv];
}

/** Splits argv on `&&` tokens into steps; unwraps a leading lock wrapper (`node scripts/with-build-lock.mjs -- ...`). */
export function splitSteps(argv) {
  const steps = [[]];
  for (const word of argv) {
    if (word === '&&') steps.push([]);
    else steps.at(-1).push(word);
  }
  return steps.filter(step => step.length).map(step => {
    const script = String(step[1] ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (/node(\.exe)?$/i.test(step[0]) && WRAPPERS.has(script)) {
      const split = step.indexOf('--');
      return split >= 0 ? step.slice(split + 1) : step;
    }
    return step;
  });
}

/** Validates a job's steps (argv arrays, or already-normalised steps). Returns the normalised steps or throws. */
export function validateSteps(steps, pkgScripts, repo = 'opencity') {
  if (!Array.isArray(steps) || !steps.length) throw new Error('no steps');
  if (steps.length > MAX_STEPS) throw new Error(`at most ${MAX_STEPS} steps per job`);
  const normalized = steps.map(step => normalizeStep(stepArgv(step), pkgScripts, repo));
  // An editor job builds or tests in an editor slot without the GPU lock; a player job needs a GPU and a build. Never both.
  if (editorJob(normalized) && normalized.some(step => step.kind !== 'unity-editor')) throw new Error('a Unity editor job runs editor steps only');
  return normalized;
}

/** Keeps only env vars a job may set on a runner (OPENCITY_* and a few lane prefixes), with plain one-line values. */
export function filterEnv(env = {}) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!ENV_KEY.test(key) || ENV_BLOCK.has(key)) continue;
    if (typeof value !== 'string' || value.length > 500 || /[\r\n\0]/.test(value)) continue;
    out[key] = value;
  }
  return out;
}

export const isGitRef = ref => typeof ref === 'string' && /^(gpu\/[\w.-]+(\/[\w.-]+)*|[0-9a-f]{40})$/.test(ref) && !ref.includes('..');
export const isSha = sha => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);

/**
 * The vendor a job ran on, as a runner reports it: vendor.lock.json's sha256, the commits it pins, where src/vendor came
 * from ('lock', or 'lane' when the snapshot carried the lane's own src/vendor) and whether it was restored for this job.
 * Anything else a runner sends is dropped.
 */
export function vendorInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const hex = value => (typeof value === 'string' && /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value) ? value : null);
  return {
    lockSha256: hex(raw.lockSha256),
    gameSystems: hex(raw.gameSystems),
    creatureKit: hex(raw.creatureKit),
    characterCreator: hex(raw.characterCreator),
    srcVendor: ['lock', 'lane'].includes(raw.srcVendor) ? raw.srcVendor : null,
    restored: typeof raw.restored === 'boolean' ? raw.restored : null,
  };
}

// ---------------------------------------------------------------- result paths
/**
 * A result path from a runner, made safe to write under the lane's checkout: POSIX, no `..`, and under one of the
 * repo's result roots (OpenCity: test-results/; GameSystems: renders/ and tests/out/).
 */
export function safeResultPath(rel, repo = 'opencity') {
  if (typeof rel !== 'string' || !rel || rel.length > 400) return null;
  const clean = rel.replace(/\\/g, '/');
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return null;
  const parts = clean.split('/');
  if (parts.some(part => part === '..' || part === '.' || part === '' || /[\0<>:"|?*]/.test(part))) return null;
  const roots = REPOS[repo ?? 'opencity']?.results ?? [];
  if (!roots.some(root => clean.startsWith(`${root}/`))) return null;
  return clean;
}

// ---------------------------------------------------------------- GPU matching and yield
const squash = text => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** `gpu-class=5090` matches "NVIDIA GeForce RTX 5090"; `3080ti` matches "... RTX 3080 Ti". */
export const gpuMatches = (gpuName, gpuClass) => !gpuClass || squash(gpuName).includes(squash(gpuClass));

// Quality tiers, lightest first. A runner whose config sets `maxTier` only takes jobs up to that tier: Mint's renderer
// crashed on W0's HIGH run (three back-to-back HIGH page loads in one tab, 15 GB of RAM), so Mint runs MEDIUM at most.
export const TIERS = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];
const tierRank = name => TIERS.indexOf(String(name ?? '').toUpperCase());
export const tierName = name => TIERS[tierRank(name)] ?? null;

/**
 * The heaviest tier a job's steps ask for, from `--tier=`, `--tiers=a,b` or `--quality=` arguments; or `declared` (gpu-run
 * --tier=) when that is heavier; null when nothing names a tier (the job is then not routed by tier).
 */
export function jobTier(steps = [], declared = null) {
  let rank = tierRank(declared);
  for (const step of steps) {
    for (const arg of Array.isArray(step) ? step : step?.argv ?? []) {
      const match = /^--(?:tiers?|quality)=(.+)$/i.exec(String(arg));
      if (match) for (const name of match[1].split(',')) rank = Math.max(rank, tierRank(name.trim()));
    }
  }
  return TIERS[rank] ?? null;
}

/**
 * Jobs that may open a browser: every node script step (smokes, captures, benches). Vite builds and Blender do not, and
 * neither does a job of class `cpu` (the broker only keeps that class when the script names agree, see JobQueue.add).
 */
export const needsBrowser = job => job?.class !== 'cpu' && (job?.steps ?? []).some(step => (Array.isArray(step) ? 'node' : step.kind ?? 'node') === 'node');

/** MemAvailable and used swap, in MB, from /proc/meminfo text; null fields when a line is missing. */
export function parseMeminfo(text = '') {
  const kb = name => { const match = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text); return match ? Number(match[1]) : null; };
  const [available, swapTotal, swapFree] = [kb('MemAvailable'), kb('SwapTotal'), kb('SwapFree')];
  return {
    availableMb: available === null ? null : Math.round(available / 1024),
    swapUsedMb: swapTotal === null || swapFree === null ? null : Math.round((swapTotal - swapFree) / 1024),
  };
}

/**
 * Why a running job must be stopped to save the machine, or null. On 2026-12-05 Mint (15 GB RAM, 24 GB VRAM) hung for
 * good: a smoke loaded the game a second time in the same tab, the renderer grew past 8.8 GB (HigherRendererMemoryLimit
 * had lifted its 8 GB cap) and the 7900 XTX's VRAM went from 9.4 to 25.7 GB, so amdgpu spilled buffers into system RAM
 * that no OOM kill could free. MemAvailable fell from 8.4 GB to 1.2 GB in 30 s, swap ran out, and the OOM killer took
 * the desktop, sshd's neighbours and tailscale before the box locked up in a VRAM eviction. Stopping the job's tree
 * while there is still memory left frees all of it.
 *   sample: { availableMb, vramUsedMb, vramTotalMb } (nulls are skipped); limits: { minAvailableMb, maxVramPercent }.
 */
export function memoryGuardReason(sample = {}, { minAvailableMb = 3072, maxVramPercent = 85 } = {}) {
  const { availableMb = null, vramUsedMb = null, vramTotalMb = null } = sample;
  if (availableMb !== null && minAvailableMb > 0 && availableMb < minAvailableMb) {
    return `MemAvailable ${availableMb} MB is under ${minAvailableMb} MB`;
  }
  if (vramUsedMb !== null && vramTotalMb && maxVramPercent > 0 && maxVramPercent < 100 && vramUsedMb > vramTotalMb * maxVramPercent / 100) {
    return `VRAM ${vramUsedMb} of ${vramTotalMb} MB in use (over ${maxVramPercent} %; the rest would spill into system RAM)`;
  }
  return null;
}

/**
 * Why a job must make room for another program on the card, or null: less than `minFreeVramMb` (yield.minFreeVramMb) is free,
 * the job's own use counted. That is what a model needs to load at any time. The job did nothing wrong, so the runner stops
 * its step and gives it back to the queue with no attempt counted. `lowSince` is when it first was too little (null: it is not);
 * within `asideSeconds` the job may make room by itself (the game's scripts/smoke.mjs does) and keep going.
 * Unknown memory is no reason here (memoryGuardReason and a dead card have their own watch); claimRoom is strict instead.
 * `programs` is how many programs of the job are on the card: more than `mostPrograms` (besideLimits) is the same reason.
 */
export function stepAside({ vramUsedMb = null, vramTotalMb = null, programs = 0 } = {}, { minFreeVramMb = 0, asideSeconds = 0, mostPrograms = Infinity } = {}, lowSince = null, now = Date.now()) {
  if (!(minFreeVramMb > 0) || vramUsedMb === null || !vramTotalMb) return { lowSince: null, reason: null };
  const free = vramTotalMb - vramUsedMb;
  if (free >= minFreeVramMb && programs <= mostPrograms) return { lowSince: null, reason: null };
  const since = lowSince ?? now;
  const why = free < minFreeVramMb ? `${free} MB of video memory free, ${minFreeVramMb} MB must stay free` : `${programs} of its programs on the card, ${mostPrograms} may be beside the model`;
  return { lowSince: since, reason: now - since >= asideSeconds * 1000 ? why : null };
}

/**
 * The yield settings that hold now. While the model of `yield.beside` ({ process, minFreeVramMb, jobVramMb, programs, env }) is on
 * the card (`modelMb`) its memory is taken already: what must stay free is `beside.minFreeVramMb`, a job takes
 * `beside.jobVramMb`, and at most `beside.programs` (default 1) of its programs may be on the card.
 */
export function besideLimits({ beside = null, ...settings } = {}, modelMb = 0) {
  if (!beside?.process || !(beside.minFreeVramMb > 0) || !(modelMb > 0)) return settings;
  return { ...settings, minFreeVramMb: beside.minFreeVramMb, jobVramMb: beside.jobVramMb ?? settings.jobVramMb, mostPrograms: beside.programs ?? 1 };
}

/** Writes one look into `spans` ([{ from, to }] in ms): the model was on the card. Looks at most `joinMs` apart are one span. */
export function noteSpan(spans, on, now = Date.now(), joinMs = 15_000) {
  if (!on) return spans;
  const last = spans.at(-1);
  if (last && now - last.to <= joinMs) last.to = now; else spans.push({ from: now, to: now });
  return spans;
}

/** Why an idle runner has no room for a job on the card, or null: `minFreeVramMb` plus what a job takes (`jobVramMb`) must be free. */
export function claimRoom({ vramUsedMb = null, vramTotalMb = null } = {}, { minFreeVramMb = 0, jobVramMb = 0 } = {}) {
  if (!(minFreeVramMb > 0)) return null;
  if (vramUsedMb === null || !vramTotalMb) return 'free video memory is unknown';
  const [free, need] = [vramTotalMb - vramUsedMb, minFreeVramMb + jobVramMb];
  return free < need ? `${free} MB of video memory free, a job needs ${need} MB (${minFreeVramMb} MB must stay free)` : null;
}

/**
 * The /bin/sh wrapper a Linux runner points CHROME_PATH at, so `chromeArgs` from its config reach every Chrome a smoke
 * launches. Chrome keeps only the LAST --enable-features / --disable-features switch, and Puppeteer always passes both
 * after ours, so those two lists are merged into the caller's switches (or appended when the caller has none) instead
 * of being put in front, where they were silently dropped. Every other arg goes in front of the caller's, and a
 * `--key=value` of ours also drops the caller's own `--key=...`: Chrome keeps the last one, and the smokes hard-code
 * `--use-angle=d3d11`, which on Linux leaves no WebGL at all (the Lenovo iGPU runner needs `--use-angle=vulkan`).
 */
export function chromeWrapper(chrome, chromeArgs = []) {
  const quote = text => `'${String(text).replace(/'/g, "'\\''")}'`;
  const lists = new Map([['--enable-features', []], ['--disable-features', []]]);
  const plain = [];
  for (const arg of chromeArgs.map(String)) {
    const at = arg.indexOf('=');
    const flag = at > 0 ? arg.slice(0, at) : arg;
    if (at > 0 && lists.has(flag)) lists.get(flag).push(...arg.slice(at + 1).split(',').filter(Boolean));
    else plain.push(arg);
  }
  const lines = ['#!/bin/sh'];
  const merged = [...lists].filter(([, values]) => values.length).map(([flag, values]) => ({ flag, name: flag.slice(2).replace('-', '_'), values }));
  const ours = [...new Set(plain.map(arg => /^(--[A-Za-z0-9][\w-]*)=/.exec(arg)?.[1]).filter(Boolean))];
  if (merged.length || ours.length) {
    for (const { name, values } of merged) lines.push(`${name}=${quote(values.join(','))}`, `${name}_seen=`);
    lines.push('for a in "$@"; do', '  shift', '  case "$a" in');
    for (const { flag, name } of merged) lines.push(`    ${flag}=*) a="$a,$${name}"; ${name}_seen=1 ;;`);
    if (ours.length) lines.push(`    ${ours.map(flag => `${flag}=*`).join('|')}) continue ;;`);
    lines.push('  esac', '  set -- "$@" "$a"', 'done');
    for (const { flag, name } of merged) lines.push(`[ -n "$${name}_seen" ] || set -- "$@" "${flag}=$${name}"`);
  }
  lines.push(`exec ${[chrome, ...plain].map(quote).join(' ')} "$@"`);
  return `${lines.join('\n')}\n`;
}

/** Whether a runner capped at `maxTier` may take a job of `tier` (no cap, or no known tier: yes). */
export const tierAllowed = (tier, maxTier) => tierRank(maxTier) < 0 || tierRank(tier) < 0 || tierRank(tier) <= tierRank(maxTier);

// ---------------------------------------------------------------- stage 2: routing, gates, slots, reservations
// Merge gates. A gate job is protected: a pending one is never cancelled for client silence, only its own lane may
// cancel it, and it is claimed before older jobs. A job is a gate when its lane is a gate lane (`gate`, `farm-gate`, or
// either with a suffix such as `gate-0.3`), or when a step runs the gate itself (gate-smoke, farm-gate): `npm run gate --
// --lane=m1e` and `farm-gate.mjs --lane=bus-2` submit under the feature lane's name. A job that runs a script testing
// every tier (gate-smoke, world-matrix, farm-gate) needs an uncapped runner; world-matrix is routed like a gate but not
// protected (it is a lane's own check, not a merge gate).
export const GATE_LANE = /^(farm-)?gate([-_.][\w.-]*)?$/i;
export const GATE_SCRIPTS = new Set(['scripts/gate-smoke.mjs', 'scripts/world-matrix.mjs', 'scripts/farm-gate.mjs']);
export const GATE_RUN_SCRIPTS = new Set(['scripts/gate-smoke.mjs', 'scripts/farm-gate.mjs']);
export const isGateLane = lane => GATE_LANE.test(String(lane ?? ''));
export const isGateJob = job => isGateLane(job?.lane) || (job?.steps ?? []).some(step => GATE_RUN_SCRIPTS.has(stepScript(step)));
// A pending gate whose client has been silent this long is cancelled after all (a lane that died for good).
export const GATE_PENDING_MAX_MS = 6 * 3600_000;

/** The repo script a step runs (`scripts/x.mjs`), for argv arrays and normalised steps alike; null for other steps. */
export function stepScript(step) {
  if (Array.isArray(step)) {
    const exe = String(step[0] ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase();
    return exe === 'node' || exe === 'node.exe' ? String(step[1] ?? '').replace(/\\/g, '/').replace(/^\.\//, '') : null;
  }
  return (step?.kind ?? 'node') === 'node' ? String(step?.argv?.[0] ?? '') : null;
}

/** Whether a job judges every tier: a gate lane, or a gate-smoke / world-matrix / farm-gate step. */
export const testsAllTiers = job => isGateJob(job) || (job?.steps ?? []).some(step => GATE_SCRIPTS.has(stepScript(step)));

/**
 * The tier a runner must cover to take a job (tier-aware routing):
 *   - a job that tests every tier (gates, world-matrix): HIGH, so only an uncapped (or HIGH) runner takes it;
 *   - a job that names its tier (--tier=, --tiers=, --quality=, gpu-run --tier=): that tier;
 *   - a browser job that names none: HIGH (it may render anything; a capped runner would quietly cap it with
 *     OPENCITY_MAX_TIER and "pass" without testing the heavier tiers);
 *   - anything else (builds, Blender, cpu-class scripts, Unity players without a tier): null, any runner.
 * A job pinned to a runner (--machine=) is routed by the tier it names only, as before: that is how a capped runner
 * qualifies.
 */
export function routeTier(job) {
  const named = job?.tier ?? jobTier(job?.steps ?? []);
  if (job?.machine) return named;
  if (testsAllTiers(job)) return 'HIGH';
  if (named) return named;
  return needsBrowser(job) ? 'HIGH' : null;
}

/** Whether `runner` may take `job` at all (pins, Blender, players, tier, browser, GPU class), whatever its status. */
export function runnerTakes(job, runner) {
  if (job.machine && job.machine.toLowerCase() !== String(runner.machine).toLowerCase()) return false;
  if (job.steps?.some(step => step?.kind === 'blender') && !runner.blender) return false; // runners say if they have Blender
  // Unity player jobs go to runners that say they run players of that platform (older runners never do).
  if (job.artifact && runner.unityPlayer !== job.artifact.platform) return false;
  if (!tierAllowed(routeTier(job), runner.maxTier)) return false; // a runner capped below the job's tier never takes it
  // A runner with `browser: false` takes builds, Blender and cpu jobs only, unless the job is pinned to it (how it is
  // re-qualified).
  if (runner.browser === false && !job.machine && needsBrowser(job)) return false;
  // Unity editor jobs go only to the runner with the Unity licence, which says so (`unityEditor`: its editor version).
  if (editorJob(job.steps ?? []) && !runner.unityEditor) return false;
  // A headed / windowed job runs only where its window lands on a private desktop of the runner (nobody's screen).
  if ((job.visible || visibleFarmJob(job.steps ?? [])) && runner.privateDesktop !== true) return false;
  return gpuMatches(runner.gpu, job.gpuClass);
}

/**
 * A runner's slots from its config: { gpu, cpu }, default { gpu: 1, cpu: 0 } (one job at a time, as before stage 2).
 * At most MAX_SLOTS (4) in all, since slot k shifts ports by 10000 x k; cpu slots give way first.
 */
export function normalizeSlots(raw) {
  const count = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : fallback);
  let gpu = count(raw?.gpu, 1);
  let cpu = count(raw?.cpu, 0);
  if (gpu + cpu < 1) gpu = 1;
  gpu = Math.min(gpu, MAX_SLOTS);
  cpu = Math.min(cpu, MAX_SLOTS - gpu);
  return { gpu, cpu };
}

/** The ports a job binds in slot `index`: slot-aware ones shifted; a job that is not slotSafe may keep some, so both. */
export function jobPortsInSlot(job, index = 0) {
  if (!Array.isArray(job?.ports)) return null;
  if (!index) return job.ports;
  const shifted = job.ports.map(port => portInSlot(port, index));
  return job.slotSafe ? shifted : [...new Set([...job.ports, ...shifted])];
}

/** The cost of a job on a runner OS: what the client measured or seeded for that OS, else the class seed. */
export function jobCostOn(job, os) {
  const key = os === 'win32' ? 'win32' : 'linux';
  const given = job?.cost?.[key];
  if (given && Number.isFinite(given.vramMb) && Number.isFinite(given.commitMb)) return { vramMb: given.vramMb, commitMb: given.commitMb };
  const { vramMb, commitMb } = seedCost(classOf(job), { script: durationKey(job), os: key === 'win32' ? 'win32' : 'linux' });
  return { vramMb, commitMb };
}

/** What a job's run time is learned under: the script its cost key names, else its primary script. */
export function durationKey(job) {
  const fromKey = typeof job?.costKey === 'string' ? job.costKey.split('|')[0] : '';
  if (fromKey) return fromKey;
  try { return primaryScript((job?.steps ?? []).map(step => stepArgv(step))); } catch { return 'unknown'; }
}

// Reservation windows: without learned durations a job is expected to take this long per step.
export const DEFAULT_STEP_MS = 10 * 60_000;
export const DURATIONS_KEPT = 20;

/**
 * How long a job is expected to run, in ms: the p90 of its script's last 20 run times once there are 3, else the
 * longest one seen plus half, else DEFAULT_STEP_MS per step. `durations` maps durationKey -> [ms].
 */
export function expectedMs(job, durations = {}) {
  const samples = (durations?.[durationKey(job)] ?? []).filter(Number.isFinite).slice(-DURATIONS_KEPT);
  if (samples.length >= 3) return percentile(samples, 0.9);
  if (samples.length) return Math.round(Math.max(...samples) * 1.5);
  return DEFAULT_STEP_MS * Math.max(1, job?.steps?.length ?? 1);
}

/**
 * The PAUSE file as a window: `info` is its JSON ({ by, from, until }), `mtimeMs` when it was written.
 *   - no `from`: a plain pause, active from now (until `until`, else 3 h after the file was written), running jobs finish;
 *   - with `from`: a reservation. Before `from` it is `upcoming` (runners start only jobs expected to end in time); from
 *     `from` it is `active`, runners claim nothing and release their running jobs at the next step boundary (`release`).
 *     Without `until` it ends 3 h after `from`.
 * Returns { state: 'none'|'upcoming'|'active', by, from, until, inMs, release, reason }.
 */
export const PAUSE_MAX_MS = 3 * 3600_000;
export function pauseWindow(info, mtimeMs, now = Date.now()) {
  if (!info) return { state: 'none' };
  const by = typeof info.by === 'string' && info.by ? info.by.slice(0, 80) : null;
  const from = Date.parse(info.from ?? '') || null;
  const until = Date.parse(info.until ?? '') || (from ? from + PAUSE_MAX_MS : (mtimeMs ?? now) + PAUSE_MAX_MS);
  const iso = ms => new Date(ms).toISOString();
  if (now >= until) return { state: 'none', by, from, until };
  if (from && now < from) {
    return { state: 'upcoming', by, from, until, inMs: from - now, release: false,
      reason: `reserved${by ? ` by ${by}` : ''} from ${iso(from)} until ${iso(until)}` };
  }
  return { state: 'active', by, from, until, inMs: 0, release: Boolean(from),
    reason: `${from ? 'reserved' : 'paused'}${by ? ` by ${by}` : ''} until ${iso(until)}` };
}

/**
 * Why a just-claimed job must go back unstarted because of the runner's window (`pauseWindow`), else null: the window
 * is active, or it is upcoming and the job's `expectedMs` (sent by the broker with the claim) runs past its start. A
 * job without `expectedMs` (an older broker) is kept.
 */
export function lateForWindow(job, window) {
  if (window?.state === 'active') return window.reason;
  if (window?.state === 'upcoming' && Number.isFinite(job?.expectedMs) && job.expectedMs > window.inMs) {
    return `${window.reason}; it is expected to run ${Math.round(job.expectedMs / 1000)} s`;
  }
  return null;
}

/**
 * When a reservation starts, from a CLI value: an ISO time, `now`, `+30m` / `+2h`, or `HH:MM` (today, or tomorrow when
 * that has passed). Returns ms, or null when it cannot be read.
 */
export function parseWhen(text, now = Date.now()) {
  const value = String(text ?? '').trim();
  if (!value || value === 'now') return now;
  const rel = /^\+(\d+(?:\.\d+)?)\s*(s|m|min|h)?$/i.exec(value);
  if (rel) return now + Number(rel[1]) * ({ s: 1000, h: 3600_000 }[String(rel[2] ?? 'm').toLowerCase()] ?? 60_000);
  const clock = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (clock) {
    const at = new Date(now);
    at.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (at.getTime() <= now) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Whether a runner's status.json says it runs nothing (`alive`: is its pid still running). Old files have no `jobs`. */
export function statusIdle(status, alive = true) {
  if (!status || !alive) return true;
  if (Array.isArray(status.jobs)) return status.jobs.length === 0;
  return status.state !== 'running';
}

/** The WebGL renderer strings the smokes logged ("renderer":"ANGLE (...)"), deduplicated. What Chrome really drew on. */
export function renderersIn(logText = '') {
  return [...new Set([...String(logText).matchAll(/"renderer"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(match => match[1]))];
}

/**
 * Does the runner's GPU label disagree with what Chrome rendered on? Compares the label's model number (5090, 7900, and
 * three-digit iGPU ones such as Intel HD Graphics 620) with each renderer. A software renderer (SwiftShader, llvmpipe)
 * is always a mismatch. null when it cannot tell (no renderer logged, or a label without a model number).
 */
export function rendererMismatch(gpuLabel, renderers) {
  const model = /\b(\d{3,4})\b/.exec(gpuLabel ?? '')?.[1];
  const software = renderer => /swiftshader|llvmpipe|softpipe|basic render/i.test(renderer);
  const off = renderers.filter(renderer => software(renderer) || (model && !renderer.includes(model)));
  return off.length ? off : null;
}

/**
 * Should an idle runner leave the GPU alone? `apps` is nvidia-smi compute apps [{ pid, mb }], `util` the GPU utilisation
 * in percent. Another program (the Mint TTS job) holding VRAM or keeping the GPU busy means yield.
 */
export function shouldYield({ apps = [], util = 0, ownPids = new Set() }, { yieldVramMb = 1500, yieldUtil = 40 } = {}) {
  const foreign = apps.filter(app => !ownPids.has(app.pid)).reduce((sum, app) => sum + (Number.isFinite(app.mb) ? app.mb : 0), 0);
  if (foreign >= yieldVramMb) return `another process holds ${foreign} MB VRAM`;
  if (util >= yieldUtil) return `GPU busy at ${util}%`;
  return null;
}

/** Parses `nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits`. "[N/A]" memory counts as 0. */
export function parseComputeApps(text) {
  return String(text ?? '').split(/\r?\n/).map(line => line.split(',').map(cell => cell.trim())).filter(cells => /^\d+$/.test(cells[0]))
    .map(([pid, mb]) => ({ pid: Number(pid), mb: /^\d+$/.test(mb ?? '') ? Number(mb) : 0 }));
}

// ---------------------------------------------------------------- queue
/** A client's scheduling facts made safe to keep: numbers in range, known shapes, nothing else. */
const finiteMb = value => (Number.isFinite(value) && value >= 0 && value <= 1e7 ? Math.round(value) : null);
function cleanCost(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const os of ['win32', 'linux']) {
    const vramMb = finiteMb(raw[os]?.vramMb);
    const commitMb = finiteMb(raw[os]?.commitMb);
    if (vramMb !== null && commitMb !== null) out[os] = { vramMb, commitMb };
  }
  return Object.keys(out).length ? out : null;
}
const cleanPorts = ports => (Array.isArray(ports) && ports.length <= 64 && ports.every(port => Number.isInteger(port) && port > 0 && port < 65_536) ? [...ports] : null);
const cleanText = (text, max = 200) => (typeof text === 'string' && text.length <= max && /^[\w|.,:@%+=/-]*$/.test(text) ? text : null);

/**
 * The broker's job table. Jobs: pending -> claimed -> done|failed, or pending -> cancelled, or `local` (a run the client
 * did on its own GPU, recorded so --same-machine-as can point at it). Claims are fenced by a random token. A claimed job
 * can also be released back to pending by its runner (a reservation window began), which counts no attempt.
 *
 * Stage 2: a runner that reports `slots` gets admission (scripts/lib/admission.mjs pickNext) over the jobs it may take,
 * with the free VRAM / commit, running jobs and ports it reports; an older runner (no `slots`) gets the oldest eligible
 * job as before. Gate jobs come first in either case.
 */
export class JobQueue {
  constructor({ file, now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.jobs = new Map();
    this.runners = new Map();
    this.durations = {}; // durationKey -> [ms] of finished runs (reservation windows)
    if (file && existsSync(file)) {
      try {
        const state = JSON.parse(readFileSync(file, 'utf8'));
        for (const job of state.jobs ?? []) this.jobs.set(job.id, job);
        // Known runners survive a restart too, so one that never comes back is still noticed (staleRunners).
        for (const runner of state.runners ?? []) if (runner?.machine) this.runners.set(runner.machine, runner);
        if (state.durations && typeof state.durations === 'object') this.durations = state.durations;
      } catch { /* a torn state file only loses history */ }
    }
    // After a broker restart every live client gets a full grace period to poll again.
    for (const job of this.jobs.values()) if (['pending', 'claimed'].includes(job.status)) job.clientSeen = this.now();
  }

  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ jobs: [...this.jobs.values()], runners: [...this.runners.values()], durations: this.durations }));
    renameSync(temp, this.file);
  }

  /** Resolves `sameMachineAs` to a machine pin. Throws when the referenced job is unknown or has no machine yet. */
  resolvePin(spec) {
    if (!spec.sameMachineAs) return spec.machine ?? null;
    const other = this.jobs.get(spec.sameMachineAs);
    if (!other?.ranOn) throw new Error(`--same-machine-as=${spec.sameMachineAs}: that job has not run anywhere yet`);
    if (spec.machine && spec.machine.toLowerCase() !== other.ranOn.toLowerCase()) throw new Error('machine and same-machine-as disagree');
    return other.ranOn;
  }

  add(spec) {
    const id = spec.id ?? `j${this.now().toString(36)}${randomUUID().slice(0, 6)}`;
    // A client retrying a submit whose response was lost gets the job it already made, never a second one.
    const known = this.jobs.get(id);
    if (known) {
      if ((known.ref ?? null) !== (spec.ref ?? null) || (known.sha ?? null) !== (spec.sha ?? null)) throw new Error(`job ${id} already exists`);
      return known;
    }
    const job = {
      id, status: spec.status ?? 'pending', created: this.now(), lane: spec.lane ?? null, repo: spec.repo ?? 'opencity',
      ref: spec.ref ?? null, sha: spec.sha ?? null, steps: spec.steps, env: filterEnv(spec.env),
      machine: this.resolvePin(spec), gpuClass: spec.gpuClass ?? null, sameMachineAs: spec.sameMachineAs ?? null,
      attempts: 0, ranOn: spec.ranOn ?? null, gpu: spec.gpu ?? null, clientSeen: this.now(), tier: null, artifact: null,
      // Scheduling facts from the client (stage 1 gpu-run sends them; older clients do not, and their jobs count as
      // exclusive with unknown ports: they run alone on a runner with several slots).
      class: null, ports: cleanPorts(spec.ports), slotSafe: spec.slotSafe === true, cost: cleanCost(spec.cost),
      costKey: cleanText(spec.costKey), world: cleanText(spec.world, 20),
      launcherVersion: Number(spec.launcherVersion ?? 0) || 0, visible: false,
    };
    if (job.status === 'pending') {
      if (!isGitRef(job.ref) || !isSha(job.sha)) throw new Error('a farm job needs a pushed gpu/... ref and its full sha');
      job.steps = validateSteps(job.steps, {}, job.repo);
      job.tier = jobTier(job.steps, spec.tier); // from the validated steps: a client cannot declare a job lighter than it is
      // The class: the client's (it follows wrapper scripts in its checkout), never lighter than what the script names
      // alone say here. No class from the client: null, which admission treats as exclusive.
      if (CLASSES.includes(spec.class)) job.class = stricter(spec.class, classifyJob(job.steps.map(step => stepArgv(step))).class);
      job.visible = visibleFarmJob(job.steps); // also from the steps: only a runner with a private desktop takes it
      const platforms = playerPlatforms(job.steps);
      if (platforms.length > 1) throw new Error(`one player build per job (steps need ${platforms.join(' and ')})`);
      if (platforms.length) {
        job.artifact = artifactInfo(spec.artifact);
        if (!job.artifact) throw new Error('a Unity player job needs its build as an artifact (gpu-run --artifact=<zip>)');
        if (job.artifact.platform !== platforms[0]) throw new Error(`the artifact is a ${job.artifact.platform} build, the steps run ${platforms[0]}`);
      }
    }
    this.jobs.set(id, job);
    this.save();
    return job;
  }

  eligible(job, runner) {
    if (job.status !== 'pending') return false;
    if (!runnerTakes(job, runner)) return false;
    // A reservation is coming on that runner: only a job expected to end before it starts.
    if (Number.isFinite(runner.reservedAt) && this.now() + this.expectedMs(job) > runner.reservedAt) return false;
    return true;
  }

  /** How long `job` is expected to run (expectedMs over the learned run times). */
  expectedMs(job) { return expectedMs(job, this.durations); }

  /**
   * Learns a finished run's time under its script (the last DURATIONS_KEPT per script). Only runs that exited 0 count: a
   * smoke that failed fast (a fetch error, a guard kill) would teach a short time, and the fixed one, a single step that
   * is never handed back, would then be offered just before a reservation and run into it.
   */
  learnDuration(job, durationMs, exitCode = 0) {
    if (exitCode !== 0 || !Number.isFinite(durationMs) || durationMs <= 0) return;
    const key = durationKey(job);
    this.durations[key] = [...(this.durations[key] ?? []), Math.round(durationMs)].slice(-DURATIONS_KEPT);
  }

  /**
   * A claim request's runner with its relative times made absolute once (the long poll calls claim() repeatedly with it):
   * `state.lastStartAgoMs` -> `lastStartAt`, `reservedInMs` -> `reservedAt`, each running job's `startedAgoMs` -> `startedAt`.
   */
  normalizeRunner(runner) {
    if (runner?.receivedAt) return runner;
    const now = this.now();
    const ago = ms => (Number.isFinite(ms) && ms >= 0 ? now - ms : null);
    const out = { ...runner, receivedAt: now };
    if (runner?.slots) out.slots = normalizeSlots(runner.slots);
    out.reservedAt = Number.isFinite(runner?.reservedInMs) && runner.reservedInMs >= 0 ? now + runner.reservedInMs : null;
    if (runner?.state && typeof runner.state === 'object') out.lastStartAt = ago(runner.state.lastStartAgoMs);
    if (Array.isArray(runner?.running)) {
      out.running = runner.running.slice(0, MAX_SLOTS).map(each => ({ ...each, startedAt: ago(each?.startedAgoMs) ?? now }));
    }
    return out;
  }

  /** A job as admission sees it on `runner`, in slot `index`. */
  admissionJob(job, runner, index = 0) {
    return { id: job.id, class: classOf(job), cost: jobCostOn(job, runner.platform), ports: jobPortsInSlot(job, index),
      script: durationKey(job), checkout: `${job.repo ?? 'opencity'}#${index}`, queuedAt: job.created };
  }

  /** The machine `runner` reported, as admission reads it: its running jobs (trusted fields from the queue) and memory. */
  machineState(runner) {
    const now = this.now();
    const state = runner.state && typeof runner.state === 'object' ? runner.state : {};
    const num = value => (Number.isFinite(value) ? value : null);
    const running = (runner.running ?? []).filter(each => each && typeof each.id === 'string').map(each => {
      const known = this.jobs.get(each.id);
      const index = Number.isInteger(each.slotIndex) ? each.slotIndex : 0;
      const base = known ? this.admissionJob(known, runner, index)
        : { id: each.id, class: CLASSES.includes(each.class) ? each.class : 'exclusive', cost: { vramMb: 0, commitMb: 0 }, ports: null };
      const usage = each.usage && typeof each.usage === 'object' ? { vramMb: num(each.usage.vramMb), commitMb: num(each.usage.commitMb) } : null;
      return { ...base, slot: ['gpu', 'cpu'].includes(each.slot) ? each.slot : undefined, startedAt: each.startedAt ?? now, usage };
    });
    return { now, running, lastStartAt: runner.lastStartAt ?? 0, vramRiseMb: num(state.vramRiseMb), foreignVramMb: num(state.foreignVramMb) ?? 0,
      vramTotalMb: num(state.vramTotalMb), vramUsedMb: num(state.vramUsedMb), idleVramMb: num(state.idleVramMb),
      commitLimitMb: num(state.commitLimitMb), commitUsedMb: num(state.commitUsedMb), idleCommitMb: num(state.idleCommitMb) };
  }

  /** Admission settings for a runner: its slots, plus the overrides it sends (`admission` in its config). */
  capacityFor(runner) {
    const given = runner.capacity && typeof runner.capacity === 'object' ? runner.capacity : {};
    const pick = Object.fromEntries(['staggerMs', 'plateauMb', 'quietMs', 'quietUtil', 'yieldVramMb', 'maxVramPercent', 'headWaitMs']
      .filter(key => Number.isFinite(given[key]) && given[key] >= 0).map(key => [key, given[key]]));
    const reserve = Object.fromEntries(['vramMb', 'commitMb', 'ramMb'].filter(key => Number.isFinite(given.reserve?.[key]) && given.reserve[key] >= 0)
      .map(key => [key, given.reserve[key]]));
    return capacityOf({ ...pick, reserve, exclusiveOk: given.exclusiveOk !== false, slots: normalizeSlots(runner.slots) });
  }

  /**
   * Atomic within the broker process: the next job `runner` may take becomes claimed by it, or null. Gates first, then
   * oldest first. A runner that reports `slots` gets admission (it may be running jobs already); `runner.waiting` then
   * says why nothing started. The claimed job carries `slot` ('gpu' | 'cpu') and `slotIndex` for such a runner.
   */
  claim(raw) {
    const runner = this.normalizeRunner(raw);
    this.seen(runner);
    // A runner yielding its GPU to another program takes nothing, or only cpu-class jobs when it says so (`cpuOk`).
    if (runner.yielding && !runner.cpuOk) return null;
    let candidates = [...this.jobs.values()].filter(candidate => this.eligible(candidate, runner))
      .sort((a, b) => (Number(isGateJob(b)) - Number(isGateJob(a))) || (a.created - b.created));
    if (runner.yielding && candidates.length) {
      // An exclusive job at the head still drains the runner: cpu jobs do not jump it while the GPU is busy elsewhere.
      if (classOf(candidates[0]) === 'exclusive') {
        this.runners.get(runner.machine).waiting = `draining for exclusive job ${candidates[0].id} (GPU busy: ${runner.reason ?? 'yielding'})`;
        return null;
      }
      candidates = candidates.filter(candidate => classOf(candidate) === 'cpu');
    }
    if (!candidates.length) { this.runners.get(runner.machine).waiting = null; return null; }
    let job = candidates[0];
    let slot = null;
    let slotIndex = null;
    if (runner.slots) {
      slotIndex = Number.isInteger(runner.nextSlot) && runner.nextSlot >= 0 && runner.nextSlot < MAX_SLOTS ? runner.nextSlot : 0;
      const decision = pickNext(candidates.map(each => this.admissionJob(each, runner, slotIndex)), this.machineState(runner), this.capacityFor(runner));
      this.runners.get(runner.machine).waiting = decision.job ? null : decision.reason ?? null;
      if (!decision.job) return null;
      job = this.jobs.get(decision.job.id);
      slot = decision.slot;
    }
    Object.assign(job, { status: 'claimed', claimedBy: runner.machine, ranOn: runner.machine, gpu: runner.gpu,
      driver: runner.driver ?? null, token: randomUUID(), claimedAt: this.now(), lastBeat: this.now(), slot, slotIndex });
    job.attempts += 1;
    this.save();
    return job;
  }

  /**
   * The runner gives a claimed job back (a reservation window began on its machine): it is pending again, at its old
   * place in the queue, and the attempt does not count. Returns the job, or null when `token` is not its claim.
   */
  release(id, token, reason = null) {
    const job = this.owned(id, token);
    if (!job) return null;
    const by = job.claimedBy;
    Object.assign(job, { status: 'pending', token: null, claimedBy: null, ranOn: null, slot: null, slotIndex: null,
      releases: (job.releases ?? 0) + 1, lastRelease: { at: this.now(), by, reason: typeof reason === 'string' ? reason.slice(0, 300) : null } });
    job.attempts = Math.max(0, job.attempts - 1);
    this.save();
    return job;
  }

  /** The job, if `token` is its current claim. */
  owned(id, token) {
    const job = this.jobs.get(id);
    return job && job.status === 'claimed' && token && job.token === token ? job : null;
  }

  beat(id, token) {
    const job = this.owned(id, token);
    if (job) {
      job.lastBeat = this.now();
      // A runner busy with a long job does not ask for work, so its job's heartbeat is what keeps it live. Without
      // this the 5090 dropped off /runners during a 10-minute bench and gpu-run said "no matching runner is live".
      const runner = this.runners.get(job.claimedBy);
      if (runner) Object.assign(runner, { lastSeen: this.now(), busy: job.id, idleSince: null });
      else this.runners.set(job.claimedBy, { machine: job.claimedBy, gpu: job.gpu, driver: job.driver, busy: job.id, lastSeen: this.now() });
    }
    return job;
  }

  finish(id, token, result) {
    const job = this.owned(id, token);
    if (!job) return null;
    Object.assign(job, { status: result.exitCode === 0 ? 'done' : 'failed', finished: this.now(), exitCode: result.exitCode,
      files: result.files ?? [], error: result.error ?? null, durationMs: result.durationMs ?? null, vendor: vendorInfo(result.vendor) });
    this.learnDuration(job, job.durationMs, job.exitCode);
    this.save();
    return job;
  }

  /** A run the client did on this PC has ended (status `local`): its exit code and time, learned like a farm run. */
  finishLocal(id, { exitCode, durationMs } = {}) {
    const job = this.jobs.get(id);
    if (!job || job.status !== 'local') return null;
    Object.assign(job, { exitCode, finished: this.now(), durationMs: Number.isFinite(durationMs) ? durationMs : null });
    this.learnDuration(job, job.durationMs, exitCode);
    this.save();
    return job;
  }

  /**
   * Why a client may not cancel `job`, or null. A gate job (lane gate / farm-gate) is cancelled only by a client of
   * its own lane: another lane's client, or one that does not say its lane (older clients), is refused.
   */
  cancelRefusal(job, lane) {
    if (!job || !isGateJob(job)) return null;
    return lane && String(lane) === String(job.lane) ? null : `job ${job.id} is a ${job.lane} gate; only its own lane may cancel it`;
  }

  /**
   * Cancels a job while nobody has claimed it; with `running`, a claimed job too (its claim token is voided, so the
   * runner's next write gets 409 and it stops the step). Returns true when the job is now cancelled.
   */
  cancel(id, { running = false, reason = null } = {}) {
    const job = this.jobs.get(id);
    if (!job || !(job.status === 'pending' || (running && job.status === 'claimed'))) return job?.status === 'cancelled';
    Object.assign(job, { status: 'cancelled', finished: this.now(), token: null, exitCode: job.exitCode ?? 130,
      error: reason ?? (job.status === 'claimed' ? 'cancelled by its client while running' : null) });
    this.save();
    return true;
  }

  /** A client poll: keeps its queued or running job alive. */
  touch(id) {
    const job = this.jobs.get(id);
    if (job) job.clientSeen = this.now();
    return job;
  }

  seen(runner) {
    this.runners.set(runner.machine, { ...runner, lastSeen: this.now() });
  }

  /**
   * A runner as /health and /runners show it: what it reported (without its bulky claim state), the jobs it holds now
   * (`running`), `idleSince` (null while it runs something) and why admission started nothing (`waiting`).
   */
  runnerView(runner) {
    const { state: _state, capacity: _capacity, running: _running, receivedAt: _received, waitMs: _wait, ...rest } = runner;
    const running = [...this.jobs.values()].filter(job => job.status === 'claimed' && job.claimedBy === runner.machine).map(job => job.id);
    return { ...rest, running, idle: running.length === 0, idleSince: running.length ? null : runner.idleSince ?? null };
  }

  /** Runners that asked for work, or heartbeat a job (`busy`: its id), in the last 30 s. */
  liveRunners() {
    return [...this.runners.values()].filter(runner => this.now() - runner.lastSeen < RUNNER_LIVE_MS).map(runner => this.runnerView(runner));
  }

  /** Runners not heard from for `ms` (default 2 min): stopped, crashed, rebooted or cut off. Forgotten after a week. */
  staleRunners(ms = RUNNER_LOST_MS) {
    for (const [machine, runner] of this.runners) if (this.now() - runner.lastSeen > 7 * 24 * 3600_000) this.runners.delete(machine);
    return [...this.runners.values()].filter(runner => this.now() - runner.lastSeen > ms)
      .map(runner => ({ machine: runner.machine, gpu: runner.gpu, lastSeen: runner.lastSeen, silentS: Math.round((this.now() - runner.lastSeen) / 1000) }));
  }

  /**
   * Cancels jobs whose client went quiet, requeues claims whose runner went quiet (twice at most), and forgets finished
   * jobs after a day. After a gap of REAP_STALL_MS between reaps (the broker was not running), first gives every live
   * client and runner a fresh grace period: their polls and heartbeats could not get through either.
   */
  reap() {
    let changed = false;
    const stalledFor = this.lastReap ? this.now() - this.lastReap : 0;
    this.lastReap = this.now();
    if (stalledFor > REAP_STALL_MS) {
      for (const job of this.jobs.values()) {
        if (!['pending', 'claimed'].includes(job.status)) continue;
        job.clientSeen = Math.max(job.clientSeen ?? 0, this.now());
        if (job.status === 'claimed') job.lastBeat = Math.max(job.lastBeat ?? 0, this.now());
      }
      this.lastStall = { at: this.now(), ms: stalledFor };
      this.stallCount = (this.stallCount ?? 0) + 1;
    }
    for (const job of this.jobs.values()) {
      const silentFor = this.now() - (job.clientSeen ?? this.now());
      // A queued gate keeps its place while its client is silent (a stalled PC, a lane that restarts its client), up to
      // GATE_PENDING_MAX_MS; once claimed it is treated like any job.
      const keptGate = job.status === 'pending' && isGateJob(job) && silentFor <= GATE_PENDING_MAX_MS;
      if (['pending', 'claimed'].includes(job.status) && silentFor > CLIENT_STALE_MS && !keptGate) {
        this.cancel(job.id, { running: true, reason: `its client stopped polling (${Math.round(CLIENT_STALE_MS / 1000)} s)` });
        changed = true;
        continue;
      }
      // A runner that heartbeats a claim for ever (its job code failed and left a log flusher running) must not hold it
      // for ever: the client gets a failed job and its log instead of waiting.
      if (job.status === 'claimed' && this.now() - (job.claimedAt ?? this.now()) > JOB_CLAIM_MAX_MS) {
        Object.assign(job, { status: 'failed', token: null, error: `the claim on ${job.claimedBy} ran over ${Math.round(JOB_CLAIM_MAX_MS / 60_000)} min`,
          exitCode: 124, finished: this.now() });
        changed = true;
        continue;
      }
      if (job.status === 'claimed' && this.now() - job.lastBeat > RUNNER_STALE_MS) {
        Object.assign(job, job.attempts >= 2 ? { status: 'failed', error: `runner ${job.claimedBy} went silent`, exitCode: 1, finished: this.now() }
          : { status: 'pending', token: null, claimedBy: null, ranOn: null });
        changed = true;
      }
      if (['done', 'failed', 'cancelled', 'local'].includes(job.status) && this.now() - (job.finished ?? job.created) > JOB_TTL_MS) {
        this.jobs.delete(job.id);
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  /** The job as a client may see it (no claim token). */
  view(job) {
    if (!job) return null;
    const { token: _token, ...rest } = job;
    return rest;
  }
}
