// R3 GPU farm client: run one GPU command on the first free GPU (this PC or a farm runner). A drop-in for
// with-build-lock: it blocks until done, streams the log, exits with the command's code, and the command's
// test-results/ land in this checkout at the same paths.
//   node scripts/gpu-run.mjs [options] -- node scripts/r1-player-smoke.mjs --out=test-results/r1
//   node scripts/gpu-run.mjs -- npx vite build && node scripts/x-smoke.mjs     (quote the && for your shell: '&&')
// Options:
//   --machine=<name>         run there only (a runner's machine name, or this PC's hostname)
//   --gpu-class=<text>       run on a GPU whose name contains it (5090, 3080ti)
//   --same-machine-as=<job>  run on the machine that ran that job (A/B and before/after bench pairs)
//   --any-machine            let a bench run anywhere (benches default to this PC, so numbers stay comparable)
//   --local / --remote       never / always leave this PC
//   --allow-local-fallback   if the farm cannot take the job (broker down, push or submit failed), wait for this PC's
//                            lock instead of failing (OPENCITY_GPU_FARM_ALLOW_LOCAL=1 does the same). Without it such
//                            a failure exits 3, loudly, so a lane never ends up with a duplicate client on the lock.
//   --tier=<MINIMAL|LOW|MEDIUM|HIGH>  the heaviest quality tier the command renders, when its args do not say it
//                            (--tier=, --tiers=, --quality= in the command are read anyway); runners with a lower
//                            maxTier never get the job
//   --lane=<name>            names the pushed snapshot branch gpu/<lane>/<job> (default: branch or folder name)
//   --exclusive              this job must run alone on its machine (raises the computed class; a job is never made lighter)
//   --timeout=<1800|30m|2h>  (also `--timeout 1800`) the job's run time limit, from when it starts (not the wait for the
//                            lock). Here: its whole process tree is stopped (the spawned pid and its descendants by parent
//                            pid and start time, the player on the private desktop included), the lock is released and
//                            gpu-run exits 124 after a "[timeout]" line. On the farm: the job is cancelled, the runner stops its tree.
// Remote runs need the farm (docs/GPU_FARM.md): the client snapshots this checkout's working tree (tracked changes,
// untracked files under 20 MB, src/vendor) into a commit, pushes it to origin as gpu/<lane>/<id>, and deletes the
// branch when the job is done. The command must be on the allow-list (node scripts/<x>.mjs, npx vite build, npm run
// <script>); anything else runs here under the build lock exactly like with-build-lock.
// GameSystems Blender jobs work the same way from a GameSystems checkout (or with an absolute --python path into one):
//   node <OpenCity>/scripts/gpu-run.mjs -- blender --factory-startup -b --python scripts/carkit_build.py -- --vehicle p1_sedan
// Renders come back under renders/ and tests/out/; the build lock stays OpenCity's (OPENCITY_LOCK_ROOT, else this checkout).
// OpenCityUnity player smokes run a built player that travels as a zip artifact, never through git:
//   node <OpenCity>/scripts/gpu-run.mjs --artifact=Builds/win64-<sha>.zip -- OpenCity.exe -screen-width 2560 \
//     -screen-height 1440 -logFile test-results/smoke/player.log -- --smoke --tier=HIGH --out test-results/smoke
// The zip goes to the broker (PUT /artifacts/<sha256>); a runner downloads, checks and unpacks it. On this PC the zip is
// unpacked under ~/.opencity/gpu-farm/artifacts and the command runs that OpenCity.exe in the checkout, headless: gpu-run
// adds --offscreen and starts the player on a private desktop (scripts/lib/private-desktop.ps1), so no window shows and
// the desktop's focus never moves; there the player renders as windowed (its shots are the windowed pixels). A step
// that says --windowed after -- (perf benches: present, frame pacing, GPU timing) gets a normal window; headless and
// windowed steps go in separate jobs. Remote runners run the steps as given (a step may say --offscreen itself; Windows
// runners on this code then start it on a private desktop too).
// Nothing a job starts may show on this PC's desktop (docs/GPU_FARM.md "No windows on the user's desktop"):
//  - every local step on Windows runs on a private desktop (scripts/lib/hidden-steps.mjs), Chrome and Blender included;
//    a step that asks for a window (--windowed, --headed, a player without --offscreen) or OPENCITY_PRIVATE_DESKTOP=0
//    needs OPENCITY_ALLOW_VISIBLE=1 and prints a loud warning; without it the job goes to a runner or is refused (exit 2);
//  - a GUI job (a node script that may open Chrome, a Unity player) goes to a farm runner when one can take it, and runs
//    here (on the private desktop) only with --local, when it is pinned here, or when no runner can take it;
//  - a stale launcher refuses to start anything (exit 2, scripts/lib/launcher-version.mjs): this checkout, the checkout
//    the job runs in, origin/master, the broker and this machine's runner must not be on a newer launcher version.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireBuildLock } from './build-lock.mjs';
import { hiddenStepsCommand, visibleProblem } from './lib/hidden-steps.mjs';
import { LAUNCHER_VERSION, UNITY_LAUNCHER_FILE, checkLauncher, checkoutTop, originMarker, originUrl, unityCheckoutVersion, unknownOriginProblem } from './lib/launcher-version.mjs';
import { bootConfigOf, guardPlayer, guardStepFolders, playerArgsProblem, resolveToken } from './lib/player-network.mjs';
import { acquirePatiently } from './a7f-lock.mjs';
import {
  TIERS, editorJob, gpuMatches, jobTier, playerDisplayMode, playerPlatforms, unityEditorCommand, repoFromUrl, repoInfo, rendererMismatch, renderersIn,
  routeTier, runnerTakes, safeResultPath, splitSteps, tierAllowed, validateSteps, visibleFarmJob, withHeadlessPlayer,
} from './gpu-farm/core.mjs';
import { call, droppedConnection, exitWith, loadConfig } from './gpu-farm/config.mjs';
import { governSelf } from './gpu-farm/governor.mjs';
import { buildPlatform, publishBuild, sha256File, uploadArtifact, unityRunRecord } from './gpu-farm/unity-build.mjs';
import { appendCosts, loadCosts } from './lib/costs.mjs';
import { costFor, describeJob } from './lib/job-class.mjs';
import { runHygienic, shouldMeasure, timeoutSeconds } from './lib/job-hygiene.mjs';
import { jobPorts } from './lib/job-ports.mjs';

const here = resolve(fileURLToPath(new URL('../', import.meta.url)));
const log = message => console.error(`[farm] ${message}`);
const BENCH = /bench|soak|scratch-ab|[-_]ab[-_.]|profile/i;

function localGpu() {
  const result = spawnSync('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
  const [gpu = 'unknown GPU', driver = null] = result.status === 0 ? result.stdout.split(/\r?\n/)[0].split(',').map(s => s.trim()) : [];
  return { gpu, driver };
}

/** The vendor a local run used: this checkout's vendor.lock.json hash and pins; src/vendor is whatever the checkout holds. */
function localVendor(root, repo) {
  const file = join(root, 'vendor.lock.json');
  if (repo !== 'opencity' || !existsSync(file)) return null;
  const text = readFileSync(file);
  let sources = {};
  try { sources = JSON.parse(text).sources ?? {}; } catch { /* hash only */ }
  return { lockSha256: createHash('sha256').update(text).digest('hex'), gameSystems: sources.GameSystems?.commit ?? null,
    creatureKit: sources.CreatureKit?.commit ?? null, characterCreator: sources.CharacterCreator?.commit ?? null, srcVendor: 'checkout' };
}

/**
 * Runs the command here, holding (or already inside) the build lock, exactly as with-build-lock does, plus the job hygiene
 * of scripts/lib/job-hygiene.mjs (own temp folder, leftovers swept before the lock is released) and, when this process
 * holds the lock itself, the job tree's peak VRAM / commit / GPU spill and the guard's solo floors (scripts/lib/peaks.mjs;
 * OPENCITY_PEAKS=0 turns both off). An exclusive job (a bench, an A/B pair, a probe) is never sampled: the sampler's
 * process and GPU-counter queries every 1.5 s would show up in its frame times.
 */
async function runLocal(command, root, release, { id = null, lockRoot = root, cls = 'exclusive', hide = false, timeoutMs = 0 } = {}) {
  const started = Date.now();
  console.error(`[lock] held, running: ${command.join(' ')}`);
  const holder = !process.env.OPENCITY_FARM_JOB && process.env.OPENCITY_LOCK_HELD !== '1';
  // Windows: the command and its Chrome run under a CPU cap at low priority, so this desktop stays usable (governor.mjs).
  if (holder) { const governed = await governSelf(); if (governed) console.error(`[lock] ${governed}`); }
  const measure = shouldMeasure(command, { cls });
  const env = { OPENCITY_LOCK_HELD: '1', OPENCITY_SMOKE_GPU: '1' };
  // On Windows every local job runs its steps through hidden-steps.mjs: each on a private desktop (Chrome, players and
  // Blender included), spawned without a shell (cmd.exe does not pass SW_HIDE on to what it starts, so
  // `cmd /c player && player` showed the player's window). Elsewhere a hidden (headless player) job does the same.
  const steps = hide || process.platform === 'win32';
  const [argv, runEnv] = steps ? hiddenStepsCommand(command, env) : [command, env];
  const run = await runHygienic(argv, { cwd: root, lockRoot, id, release, measure, cls, env: runEnv,
    shell: !steps && process.platform === 'win32', windowsHide: steps, timeoutMs });
  console.error(`[lock] released after ${Math.round((Date.now() - started) / 1000)} s`);
  if (run.timedOut) console.error(`[timeout] job stopped after its ${Math.round(timeoutMs / 1000)} s timeout; exit 124`);
  return { code: run.code, durationMs: Date.now() - started, peaks: run.peaks, guard: run.guard ?? null, timedOut: Boolean(run.timedOut) };
}

/**
 * What a scheduler needs to know about a job: class (raise-only with --exclusive), world, ports (null when unknown),
 * slotSafe (every port moves with OPENCITY_SLOT), the cost key and cost (learned from costs.json, else the seed).
 * costKey is OS-free (script|world|tier) and cost has one entry per runner OS ({ win32, linux }): a broker admitting the
 * job on a Linux runner must not use this Windows client's numbers. localCostKey is this machine's key (local learning).
 */
export function schedulingFacts(steps, { root, repo = 'opencity', tier = null, exclusive = false, env = process.env, learned = loadCosts().keys } = {}) {
  try {
    const described = describeJob(steps, { env, tier, exclusive, root: repo === 'opencity' ? root : null, learned });
    const scan = repo === 'opencity' && described.scripts.length ? jobPorts(described.scripts, { root }) : { ports: [], unknown: false, aware: true };
    const base = described.key.split('|').slice(0, 3).join('|');
    const cost = Object.fromEntries(['win32', 'linux'].map(os => {
      const each = costFor(`${base}|${os}`, learned, { cls: described.class, script: described.script, os });
      return [os, { vramMb: each.vramMb, commitMb: each.commitMb, source: each.source }];
    }));
    return { class: described.class, reason: described.reasons.at(-1) ?? null, world: described.world, ports: scan.unknown ? null : scan.ports,
      slotSafe: Boolean(scan.aware), costKey: base, localCostKey: described.key, cost };
  } catch (error) {
    // Never in the way of a run: an unreadable job is exclusive, with unknown ports.
    return { class: 'exclusive', reason: `not classified: ${error.message}`, world: 'legacy', ports: null, slotSafe: false, costKey: null, localCostKey: null, cost: null };
  }
}

const startBroker = () => spawn(process.execPath, [join(here, 'scripts', 'gpu-farm', 'broker.mjs')],
  { detached: true, stdio: 'ignore', windowsHide: true }).unref();
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/**
 * The broker's /health, starting the broker detached when nobody answers (loopback brokers only). Parallel clients
 * agree through `<spool>/start.lock` (exclusive create): one starts it, the others wait for it to answer.
 */
export async function reachBroker(config, { start = startBroker, waitMs = 30_000 } = {}) {
  try { return await call(config, '/health', { timeout: 3000 }); } catch { /* start it below */ }
  if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(config.broker) && process.env.OPENCITY_GPU_FARM_BROKER_HOST !== '1') return null;
  const lock = join(config.spool, 'start.lock');
  let mine = false;
  const deadline = Date.now() + waitMs;
  try {
    while (Date.now() < deadline) {
      if (!mine) {
        try {
          mkdirSync(config.spool, { recursive: true });
          writeFileSync(lock, JSON.stringify({ pid: process.pid, time: Date.now() }), { flag: 'wx' });
          mine = true;
          log('broker not running; starting it');
          start();
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          // Another client is starting it. Its lock is stale once that client died or it had 20 s.
          let holder = {};
          try { holder = JSON.parse(readFileSync(lock, 'utf8')); } catch { /* being written */ }
          if ((holder.pid && !alive(holder.pid)) || Date.now() - (holder.time ?? Date.now()) > 20_000) { try { unlinkSync(lock); } catch { /* raced */ } }
        }
      }
      await delay(250);
      try { return await call(config, '/health', { timeout: 2000 }); } catch { /* not up yet */ }
    }
    return null;
  } finally { if (mine) { try { unlinkSync(lock); } catch { /* gone */ } } }
}

/**
 * Submits a job, retrying with backoff (0.5, 1, 2, 4, 8 s) on anything but a 4xx: a dropped connection, a timeout, a
 * broker that is restarting (it is started again if it went away). The job id makes a retry idempotent.
 */
export async function submitJob(config, body, { attempts = 6, backoffMs = 500, reach = reachBroker } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try { return await call(config, '/jobs', { method: 'POST', body, timeout: 15_000 }); }
    catch (error) {
      last = error;
      if (error.status >= 400 && error.status < 500) throw error; // the broker refused the job itself
      if (attempt === attempts) break;
      const wait = backoffMs * 2 ** (attempt - 1);
      log(`submit attempt ${attempt} failed (${error.message}${error.cause?.code ? ` ${error.cause.code}` : ''}); retrying in ${wait} ms`);
      await delay(wait);
      if (droppedConnection(error) && error.cause?.code === 'ECONNREFUSED') await reach(config);
    }
  }
  throw new Error(`submit failed after ${attempts} attempts: ${last.message}${last.cause?.code ? ` (${last.cause.code})` : ''}`);
}

const toplevel = dir => {
  try { return resolve(execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); }
  catch { return null; }
};
const isBlender = step => /(^|[\\/])blender(\.exe)?$/i.test(String(step[0] ?? ''));

/**
 * Which checkout a command belongs to. A Blender step's --python script decides (lanes pass absolute paths into their
 * GameSystems worktree, often through OpenCity's with-build-lock); paths inside that checkout become relative to it.
 * Returns { root, repo, steps } with `steps` as argv arrays ready for the allow-list.
 */
export function resolveTarget(steps, root, cwd = process.cwd()) {
  let target = root;
  const scriptOf = step => {
    const at = step.findIndex(word => word === '--python' || word === '-P');
    if (at >= 0) return step[at + 1];
    return step.find(word => String(word).startsWith('--python='))?.slice(9);
  };
  for (const step of steps.filter(isBlender)) {
    const script = scriptOf(step);
    if (!script) continue;
    const absolute = isAbsolute(script) ? script : [resolve(cwd, script), resolve(root, script)].find(existsSync);
    const top = absolute && toplevel(dirname(absolute));
    if (top) target = top;
  }
  const inside = path => {
    if (!isAbsolute(path)) return path;
    const rel = relative(target, resolve(path));
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : path;
  };
  const rewrite = word => {
    const text = String(word);
    const eq = text.indexOf('=');
    if (text.startsWith('-') && eq > 0) return `${text.slice(0, eq + 1)}${inside(text.slice(eq + 1))}`;
    return inside(text);
  };
  const out = target === root ? steps : steps.map(step => isBlender(step) ? [step[0], ...step.slice(1).map(rewrite)] : step);
  // From .git/config, not a git process (launcher v5: no git spawns before the launcher check; they are slow under load).
  const url = originUrl(target);
  const repo = (url && repoFromUrl(url)) ?? 'opencity'; // no origin: treat as OpenCity
  return { root: target, repo, steps: out };
}

/** Commits the working tree (without touching HEAD, the index or any branch) and pushes it as gpu/<lane>/<id>. */
function snapshot(root, lane, id) {
  const git = (args, options = {}) => execFileSync('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 28, ...options }).trim();
  const head = git(['rev-parse', 'HEAD']);
  const index = join(tmpdir(), `gpu-farm-index-${process.pid}-${randomUUID().slice(0, 8)}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(['read-tree', 'HEAD'], { env });
    git(['add', '-u'], { env });
    // Against the temp index, so files another lane staged but never committed count as new too.
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], { env }).split('\0').filter(Boolean).filter(rel => {
      if (/(^|\/)(\.env[^/]*|.*secret.*|.*credential.*|.*\.pem|.*\.key|.*\.local\.[^/]*|.*\.log)$/i.test(rel)) return false;
      try { return statSync(join(root, rel)).size <= 20 * 1024 * 1024; } catch { return false; }
    });
    if (untracked.length) git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: untracked.join('\0') });
    if (existsSync(join(root, 'src', 'vendor'))) git(['add', '-f', 'src/vendor'], { env });
    const tree = git(['write-tree'], { env });
    const sha = git(['commit-tree', tree, '-p', head, '-m', `gpu-farm snapshot ${id} of ${head.slice(0, 10)} (${lane})`]);
    const ref = `gpu/${lane}/${id}`;
    git(['push', '--quiet', '--no-verify', 'origin', `${sha}:refs/heads/${ref}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { ref, sha };
  } finally { rmSync(index, { force: true }); }
}

const PLAYER_NAMES = { win64: 'OpenCity.exe', linux64: 'OpenCity.x86_64' };
// Windows' own bsdtar reads zips; Git Bash puts GNU tar first on PATH, which does not (and takes C: for a host).
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const findPlayer = (dir, name, depth = 0) => {
  if (existsSync(join(dir, name))) return join(dir, name);
  if (depth >= 2) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.endsWith('_Data') || entry.name.startsWith('.')) continue;
    const found = findPlayer(join(dir, entry.name), name, depth + 1);
    if (found) return found;
  }
  return null;
};

/**
 * A Unity player job's build: the zip's sha256 and size, and (for a run on this PC) the player unpacked under
 * ~/.opencity/gpu-farm/artifacts/<sha256>. `platform` is what the steps run (win64, linux64).
 */
/** The command with every step's player name (the first word of each `&&` step) replaced by the unpacked executable. */
export function withPlayerExe(command, exe) {
  return command.map((word, i) => (i === 0 || command[i - 1] === '&&' ? exe : word));
}

/**
 * The command with every Unity player step (OpenCity.exe / OpenCity.x86_64 as the step's first word) made headless
 * (withHeadlessPlayer: --offscreen, unless the step says --windowed or --offscreen already).
 */
export function withHeadlessPlayers(command) {
  const out = [];
  let step = [];
  const flush = () => out.push(...(isPlayerExe(step[0]) ? [step[0], ...withHeadlessPlayer(step.slice(1))] : step));
  for (const word of command) {
    if (word === '&&') { flush(); out.push(word); step = []; } else step.push(word);
  }
  flush();
  return out;
}

/**
 * The command and env that run `command`'s steps hidden, one by one without a shell (scripts/lib/hidden-steps.mjs):
 * [[node, hidden-steps.mjs], { ...env, OPENCITY_HIDDEN_STEPS: JSON of the steps }].
 */
export { hiddenStepsCommand };

/**
 * Why the OpenCityUnity checkout at `root` must not run an editor step from this PC, or null: on Windows its
 * tools/unity-run.mjs has to start the editor on a private desktop (tools/private-desktop.ps1, OpenCityUnity 2026-12-11).
 */
export function unityRunProblem(root, { platform = process.platform, origin = undefined, marker = originMarker } = {}) {
  if (platform !== 'win32') return null;
  const runner = join(root, 'tools', 'unity-run.mjs');
  let text = '';
  try { text = readFileSync(runner, 'utf8'); } catch { return `${runner} is missing`; }
  if (!existsSync(join(root, 'tools', 'private-desktop.ps1')) || !/private-desktop\.ps1/.test(text)) {
    return `${root} runs the Unity editor on the user's desktop (its tools/unity-run.mjs has no private desktop): rebase it on origin/main and run again`;
  }
  // Launcher v4: the checkout's editor launcher marker must not be older than its origin/main's (as last fetched).
  // Fail closed: when git cannot read origin/main's marker in time, the last version read (cached) stands in; with none
  // cached the editor step is refused with a retry message, never let through unchecked.
  let latest = origin;
  if (origin === undefined) {
    const read = marker(root, 'origin/main', UNITY_LAUNCHER_FILE);
    if (read.source === 'unknown') return unknownOriginProblem(read.problem, `origin/main of ${root}`);
    if (read.source === 'cache') console.error(`[gpu-run] warning: ${read.problem}`);
    latest = read.version;
  }
  const mine = unityCheckoutVersion(root);
  if (latest !== null && latest > mine) {
    return `${root} has editor launcher v${mine}, its origin/main v${latest} (tools/launcher-version.mjs): rebase it on origin/main and run again`;
  }
  return null;
}

/** Is `word` (a bare name or a path) a Unity player executable? */
const isPlayerExe = word => Object.values(PLAYER_NAMES).some(name => name.toLowerCase() === String(word ?? '').split(/[\\/]/).pop().toLowerCase());

/**
 * Focus guard round 6: every player a local job would start goes through guardPlayer, with or without --artifact. A step is a
 * player when its program is named like one (OpenCity.exe, OpenCity.x86_64) or, as a path, has a Unity data folder next to
 * it (<name>_Data, or UnityPlayer.dll): an unguarded dev build ('--local -- build/OpenCity.exe -- --smoke') would listen on every
 * interface and open a Windows Firewall prompt on the user's desktop. A development build's boot.config is rewritten to
 * 127.0.0.1 (its folder is ours to change: the job asked to run it); one that cannot be made safe, or whose boot.config
 * cannot be read, is refused. Returns the first problem, or null. `dirs` are where a relative program is looked for.
 */
export function guardLocalPlayers(command, dirs, { guard = guardPlayer, exists = existsSync, log = () => {}, folders = guardStepFolders } = {}) {
  const problems = [];
  const steps = splitSteps(command);
  for (const step of steps) {
    const word = step[0];
    if (!word) continue;
    // The program as cmd would find it: as given, then with each PATHEXT extension ('build/OpenCity' runs build/OpenCity.exe).
    const hits = resolveToken(word, dirs, { exists }).filter(path => /\.(exe|x86_64)$/i.test(path));
    const exe = hits[0] ?? (/\.(exe|x86_64)$/i.test(word) ? (isAbsolute(word) ? word : resolve(dirs[0] ?? '.', word)) : null);
    if (!exe) continue;
    const unity = exists(bootConfigOf(exe)) || exists(join(dirname(exe), 'UnityPlayer.dll')) || exists(join(dirname(exe), `${basename(exe).replace(/\.(exe|x86_64)$/i, '')}_Data`));
    if (!isPlayerExe(word) && !unity) continue;
    const result = guard(exe);
    if (result.patched) log(`development player ${exe}: boot.config rewritten to 127.0.0.1 only (player connection, no multicast, no debugger)`);
    if (result.problem) problems.push(`${basename(exe)}: ${result.problem}`);
  }
  // Round 7: not every way to start a player names it (cmd /c, start, powershell -c "& x", node -e spawn(...), a .bat, a renamed
  // player): every Unity player under a folder the steps name is guarded too (hidden-steps.mjs repeats this before each step and
  // watches the step's process tree).
  const scanned = folders(steps, dirs, { log });
  problems.push(...scanned.problems);
  return problems[0] ?? null;
}

/** Display mode of each player step of a command: 'headless' or 'windowed' (empty for a command without players). */
export const playerDisplayModes = command => splitSteps(command).filter(step => isPlayerExe(step[0])).map(step => playerDisplayMode(step.slice(1)));

export async function preparePlayer(zip, platform, { unpack = process.platform === (platform === 'win64' ? 'win32' : 'linux') } = {}) {
  if (!existsSync(zip) || !/\.zip$/i.test(zip)) throw new Error(`--artifact=${zip}: not a .zip file`);
  const sha256 = await sha256File(zip);
  const artifact = { sha256, name: basename(zip).replace(/[^\w.-]/g, '_'), platform, bytes: statSync(zip).size };
  if (!unpack) return { artifact, exe: null };
  const dir = join(homedir(), '.opencity', 'gpu-farm', 'artifacts', sha256);
  if (!existsSync(join(dir, '.ok'))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const result = spawnSync(TAR, ['-xf', zip, '-C', dir], { windowsHide: true, encoding: 'utf8', timeout: 10 * 60_000 });
    if (result.status !== 0) throw new Error(`unpacking ${zip} failed: ${(result.stderr || '').trim().slice(0, 300)}`);
  }
  writeFileSync(join(dir, '.ok'), new Date().toISOString());
  const exe = findPlayer(dir, PLAYER_NAMES[platform]);
  if (!exe) throw new Error(`no ${PLAYER_NAMES[platform]} in ${zip}`);
  return { artifact, exe };
}


/** The options gpu-run reads; anything else before `--` is reported (it used to be dropped without a word). */
export const KNOWN_OPTIONS = ['machine', 'gpu-class', 'same-machine-as', 'any-machine', 'local', 'remote', 'allow-local-fallback', 'tier', 'lane',
  'exclusive', 'artifact', 'timeout'];
// Options that also take their value as the next word (`--timeout 1800`): before, that left timeout=true and a "1800" option.
const VALUE_OPTIONS = new Set(['timeout']);

/** argv -> { options, command, unknown } (unknown: the option words gpu-run does not read). */
export function parseArgs(argv) {
  const split = argv.indexOf('--');
  const options = {};
  const unknown = [];
  const words = split < 0 ? [] : argv.slice(0, split);
  for (let i = 0; i < words.length; i += 1) {
    const arg = words[i];
    let [key, value = true] = arg.replace(/^--/, '').split(/=(.*)/s);
    if (value === true && VALUE_OPTIONS.has(key) && i + 1 < words.length && !words[i + 1].startsWith('--')) value = words[++i];
    if (!KNOWN_OPTIONS.includes(key)) unknown.push(arg);
    options[key] = value;
  }
  return { options, command: split < 0 ? [] : argv.slice(split + 1), unknown };
}

/**
 * The client. `root` is the checkout to run in and to bring results back to (with-build-lock passes its own root).
 * Resolves to the exit code.
 */
export async function gpuRun(command, { root: given = here, options = {}, submit = {} } = {}) {
  // Player steps are headless (--offscreen) unless they say --windowed, here and on the farm alike (launcher v3).
  command = withHeadlessPlayers(command);
  const { root, repo, steps } = resolveTarget(splitSteps(command), given);
  const config = loadConfig();
  const me = config.machine;
  // --timeout: the job's run time limit (runHygienic stops its tree here; the farm path cancels the job).
  const timeoutS = options.timeout === undefined ? null : timeoutSeconds(options.timeout);
  if (options.timeout !== undefined && timeoutS === null) { log(`--timeout=${options.timeout}: expected seconds (1800) or 30m / 2h`); return 2; }
  const timeoutMs = timeoutS ? timeoutS * 1000 : 0;
  // Launcher v5: origin/master's marker is read once, first (no git at all when the ref still names the commit read
  // last; else one git process with a 4 s cap), and a marker that cannot be told refuses before the broker is asked.
  const originRead = originMarker(here);
  if (originRead.source === 'unknown') { log(`REFUSED (stale launcher, nothing was started): ${unknownOriginProblem(originRead.problem, `origin/master of ${here}`)}`); return 2; }
  const stale = health => checkLauncher({ here, root: repo === 'opencity' ? root : null, health, machine: me, log, marker: originRead });
  if (process.env.OPENCITY_LOCK_HELD === '1') { // a wrapper holds the lock
    const refused = stale(null);
    if (refused) { log(refused); return 2; }
    return (await runLocal(command, root, () => {}, { timeoutMs })).code;
  }
  const records = repoInfo(repo).records;
  // The GPU lock is per machine: OpenCity's, also for a GameSystems checkout (OPENCITY_LOCK_ROOT, else this script's).
  const lockRoot = process.env.OPENCITY_LOCK_ROOT || (repo === 'opencity' ? root : here);
  const blenderJob = steps.some(isBlender);
  if (options.tier && !TIERS.includes(String(options.tier).toUpperCase())) {
    log(`--tier=${options.tier}: expected one of ${TIERS.join(', ')}`);
    return 2;
  }
  const tier = jobTier(steps, options.tier);
  // The job as the broker routes it (core.runnerTakes): pins, Blender, players, tier (a browser job naming no tier and
  // every gate need an uncapped runner), browser:false runners (cpu-class jobs may go there), GPU class.
  const routed = () => ({ steps: normalized ?? [], machine, gpuClass, tier, class: sched?.class ?? null, lane,
    artifact: artifact ?? (platforms?.length ? { platform: platforms[0] } : null) });
  const fits = runner => (!blenderJob || runner.blender) && runnerTakes(routed(), runner)
    && (!editor || Boolean(runner.unityEditor))
    // A headed / windowed job only goes where it lands on the runner's private desktop (core.mjs visibleFarmJob).
    && (!visibleJob || runner.privateDesktop === true);
  let remoteProblem = null;
  let normalized = null;
  try {
    const pkg = repo === 'opencity' ? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) : {};
    normalized = validateSteps(steps, pkg.scripts, repo);
  } catch (error) { remoteProblem = error.message; }
  // A Unity player job: its build comes from --artifact (unpacked here for a local run; uploaded for a remote one).
  const platforms = normalized ? playerPlatforms(normalized) : [];
  const editor = normalized ? editorJob(normalized) : false; // Unity editor steps (OpenCityUnity builds and tests)
  const visibleJob = normalized ? visibleFarmJob(normalized) : false;
  let artifact = null;
  // Launcher v5: a player step on this PC may not listen on a non-loopback interface (Windows Firewall prompts on the user's
  // desktop): its arguments may not open the player connection or a debugger, and a development build's boot.config is
  // held to 127.0.0.1 (scripts/lib/player-network.mjs). What still would listen does not run here.
  let networkProblem = splitSteps(command).map(step => playerArgsProblem(step.slice(1))).find(Boolean) ?? null; // any step: a renamed player too
  if (platforms.length === 1 && options.artifact) {
    try {
      const prepared = await preparePlayer(resolve(String(options.artifact)), platforms[0]);
      artifact = prepared.artifact;
      // Run here: headless unless a step says --windowed (no window, no focus taken from whoever uses this PC).
      if (prepared.exe) {
        command = withPlayerExe(withHeadlessPlayers(command), prepared.exe);
        const modes = new Set(playerDisplayModes(command));
        // One process tree starts hidden or not: a windowed step started hidden would draw nothing.
        if (modes.size > 1) { log('headless and --windowed player steps need separate jobs (the job starts hidden or shown as a whole)'); return 2; }
        log(`player display: ${[...modes][0]} on this PC${modes.has('headless') ? ' (on a private desktop; a step says --windowed for a window)' : ''}`);
        const network = guardPlayer(prepared.exe);
        if (network.patched) log('development player: its player connection is held to 127.0.0.1 (boot.config of the unpacked copy), no multicast, no debugger');
        networkProblem ??= network.problem;
      }
      log(`player build ${artifact.name}: ${Math.round(artifact.bytes / 2 ** 20)} MB, sha256 ${artifact.sha256.slice(0, 12)}`);
    } catch (error) { log(error.message); return 2; }
  } else if (platforms.length) remoteProblem ??= 'a Unity player job needs --artifact=<zip of the build>';
  // A refused step (remoteProblem) names what is wrong with it; only a valid job without players is "not a player job".
  else if (options.artifact) { log(remoteProblem ? `--artifact: ${remoteProblem}` : '--artifact is only for Unity player jobs (OpenCity.exe ... -- --smoke)'); return 2; }
  // Focus guard round 6: a player run by path (no --artifact) is guarded the same way (an unpacked artifact already was: guardPlayer is idempotent).
  networkProblem ??= guardLocalPlayers(command, [root, process.cwd(), given], { log });
  let machine = options.machine ?? process.env.OPENCITY_GPU_FARM_MACHINE ?? null;
  const gpuClass = options['gpu-class'] ?? process.env.OPENCITY_GPU_FARM_GPU_CLASS ?? null;
  const sameAs = options['same-machine-as'] ?? null;
  const bench = steps.some(step => BENCH.test(step.join(' ')));
  if (bench && !machine && !gpuClass && !sameAs && !options['any-machine']) {
    machine = me;
    log(`bench: pinned to ${me} so numbers stay comparable (--any-machine or --gpu-class=... to move it)`);
  }
  // Scheduling facts (docs/GPU_FARM.md "Slots, classes, admission"): sent with the job, ignored by today's broker.
  const sched = schedulingFacts(steps, { root, repo, tier, exclusive: Boolean(options.exclusive) });
  // The lane names the snapshot branch and is sent with every cancel: the broker refuses to let another lane (or a client
  // that does not say its lane) cancel a gate job.
  const lane = String(options.lane ?? process.env.OPENCITY_GPU_FARM_LANE ?? (() => {
    try { const branch = execFileSync('git', ['-C', root, 'branch', '--show-current'], { windowsHide: true, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); return branch || basename(root); }
    catch { return basename(root); }
  })()).replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'lane';
  const laneQuery = `lane=${encodeURIComponent(lane)}`;
  log(`class ${sched.class}${sched.reason ? ` (${sched.reason})` : ''}, world ${sched.world}, ports ${sched.ports === null ? 'unknown' : sched.ports.join(',') || 'none'}`);
  const allowFallback = Boolean(options['allow-local-fallback']) || process.env.OPENCITY_GPU_FARM_ALLOW_LOCAL === '1';
  // A farm failure ends here unless the lane asked to fall back: lanes run many clients, and a silent fallback onto this
  // PC's lock turned W0's eleven submits into eleven extra waiters.
  const farmFailed = async (message, cleanupRef) => {
    cleanupRef?.();
    if (allowFallback && localOk) {
      log(`${message}; --allow-local-fallback: waiting for this PC's lock instead`);
      return local(await acquirePatiently(lockRoot, { launcher: LAUNCHER_VERSION }));
    }
    log(`ERROR: ${message}. Not falling back to this PC's lock (pass --allow-local-fallback for that).`);
    return 3;
  };
  const broker = options.local ? null : await reachBroker(config);
  // Stale launcher: refuse before anything starts. With --local the broker is only asked (never started) for its version.
  const health = broker ?? await call(config, '/health', { timeout: 1500, retries: 0 }).catch(() => null);
  const refused = stale(health);
  if (refused) { log(refused); return 2; }
  // A runner the broker knows but has not heard from for 2 min is down (stopped, crashed, rebooted, cut off): say so,
  // so a lane that ends up on this PC's queue knows why.
  for (const runner of broker?.stale ?? []) {
    log(`warning: runner ${runner.machine} (${runner.gpu ?? '?'}) not heard from for ${Math.round(runner.silentS / 60)} min; the broker has alerted`);
  }
  if (sameAs && broker) {
    try { machine = (await call(config, `/jobs/${sameAs}`)).ranOn ?? machine; }
    catch (error) { log(`--same-machine-as=${sameAs}: ${error.message}`); return 2; }
    if (!machine) { log(`--same-machine-as=${sameAs}: that job has not run yet`); return 2; }
  }
  const { gpu, driver } = localGpu();
  const localPlatform = process.platform === 'win32' ? 'win64' : process.platform === 'linux' ? 'linux64' : null;
  // A step that would show a window on this PC's desktop runs here only with OPENCITY_ALLOW_VISIBLE=1 (hidden-steps.mjs).
  const shown = editor ? null : visibleProblem(splitSteps(command));
  const localOk = !options.remote && !shown && !networkProblem && (!platforms.length || platforms[0] === localPlatform) && (!machine || machine.toLowerCase() === me.toLowerCase()) && gpuMatches(gpu, gpuClass)
    && tierAllowed(tier, config.maxTier);
  const runners = (broker?.runners ?? []).filter(fits);
  const needTier = routeTier(routed());
  const capped = (broker?.runners ?? []).filter(runner => !tierAllowed(needTier, runner.maxTier)).map(runner => `${runner.machine} (max ${runner.maxTier})`);
  if (capped.length) log(`${needTier}${tier ? '' : ' (no tier named, so any tier)'}: not on ${capped.join(', ')}`);
  const remoteOk = !options.local && broker && !remoteProblem && runners.length > 0;
  if (!remoteOk && options.remote) {
    log(`--remote: cannot leave this PC (${remoteProblem ?? (broker ? 'no matching runner is live' : 'no broker')})`);
    return 2;
  }
  if (shown && !remoteOk) {
    log(`REFUSED: not on this PC: ${shown}${options.local ? '' : `; no farm runner can take it either (${remoteProblem ?? (broker ? 'no matching runner is live'
      + `${visibleJob ? ': a headed / windowed job needs a Windows runner that runs it on its private desktop' : ''}` : 'no broker')})`}`);
    return 2;
  }
  if (shown) log(`not on this PC (${shown}); a farm runner takes it`);
  if (networkProblem && !remoteOk) {
    log(`REFUSED (nothing was started): not on this PC: ${networkProblem}; a local job may not listen on the network (Windows Firewall prompts on the `
      + `user's desktop)${options.local ? '' : `, and no farm runner can take it (${remoteProblem ?? (broker ? 'no matching runner is live' : 'no broker')})`}`);
    return 2;
  }
  if (networkProblem) log(`not on this PC (${networkProblem}); a farm runner takes it`);
  if (!localOk && !remoteOk) {
    log(`nowhere to run: ${machine ? `machine ${machine}` : ''} ${gpuClass ? `gpu-class ${gpuClass}` : ''} ${needTier ? `tier ${needTier}` : ''} has no live runner`
      + `${capped.length ? ` (capped below ${needTier}: ${capped.join(', ')})` : ''}${remoteProblem ? ` (${remoteProblem})` : ''}`);
    return 2;
  }

  const newId = () => `j${Date.now().toString(36)}${randomUUID().slice(0, 4)}`;
  let id = newId();
  const record = async (code, durationMs, peaks = null, extra = {}) => {
    const meta = { job: id, machine: me, gpu, driver, where: 'local', command, exitCode: code, durationMs, vendor: localVendor(root, repo),
      class: sched.class, world: sched.world, costKey: sched.localCostKey, peaks, ...extra, finished: new Date().toISOString() };
    if (platforms.length) meta.playerDisplay = playerDisplayModes(command);
    if (peaks && code === 0 && sched.localCostKey) {
      appendCosts(undefined, [{ key: sched.localCostKey, sample: { vramMb: peaks.vramMb, commitMb: peaks.commitMb, sharedMb: peaks.sharedMb, at: meta.finished,
        ranAlone: true, code, source: 'gpu-run --local' } }]);
    }
    try {
      if (broker) {
        await call(config, '/jobs', { method: 'POST', body: { id, status: 'local', ranOn: me, gpu, steps: [], lane: options.lane ?? null,
          costKey: sched.costKey, launcherVersion: LAUNCHER_VERSION } }); // the broker learns this run's time under its script (reservation windows)
        await call(config, `/jobs/${id}/finish-local`, { method: 'POST', body: { exitCode: code, durationMs } });
      }
      mkdirSync(join(root, records), { recursive: true });
      writeFileSync(join(root, records, `${id}.json`), JSON.stringify(meta, null, 2));
    } catch { /* the run itself is what matters */ }
    log(`job ${id} ran on ${me} (${gpu}): exit ${code}`);
  };
  const local = async release => {
    // hidden-steps prints the loud banner for a step let onto the user's desktop (OPENCITY_ALLOW_VISIBLE=1).
    if (process.platform === 'win32') log(`running on ${me} on a private desktop (launcher v${LAUNCHER_VERSION}): no window shows, the focus stays put`);
    const hide =platforms.length > 0 && playerDisplayModes(command).every(mode => mode === 'headless');
    const { code, durationMs, peaks } = await runLocal(command, root, release, { id, lockRoot, cls: sched.class, hide, timeoutMs });
    if (peaks) log(`peaks: VRAM ${peaks.vramMb} MB, commit ${peaks.commitMb} MB, GPU shared ${peaks.sharedMb} MB`);
    await record(code, durationMs, peaks);
    return code;
  };

  // A Unity editor job runs here, on the PC with the Unity licence, without the GPU lock: the editor runs with -nographics
  // in an editor slot that OpenCityUnity's tools/unity-run.mjs holds (FIFO, 50 GB guard). A build it makes is published
  // to the broker's artifact store for the unity-player jobs that run it.
  if (editor && localOk) {
    if (timeoutMs) log('--timeout does not apply to a unity-editor job: unity-run caps it (--timeout-min)');
    // The editor must start on a private desktop (a PlayMode run took the user's foreground from the Default desktop):
    // an OpenCityUnity checkout whose unity-run predates that is refused, like a stale launcher.
    const unityStale = unityRunProblem(root);
    if (unityStale) { log(`REFUSED (stale OpenCityUnity checkout, nothing was started): ${unityStale}`); return 2; }
    const started = Date.now();
    const unity = [];
    let code = 0;
    const env = { ...process.env };
    delete env.OPENCITY_LOCK_ROOT; // the slot semaphore is machine-wide, never per lane
    delete env.OPENCITY_LOCK_HELD;
    for (const [i, step] of normalized.entries()) {
      const runId = normalized.length > 1 ? `${id}s${i + 1}` : id;
      const argv = unityEditorCommand(step, { node: process.execPath, job: runId, lane: options.lane ?? basename(root) });
      log(`unity-editor step ${i + 1}/${normalized.length} on ${me}, in an editor slot (no GPU lock): ${argv.slice(1).join(' ')}`);
      code = await new Promise(done => {
        const child = spawn(argv[0], argv.slice(1), { cwd: root, stdio: 'inherit', windowsHide: true, env });
        child.on('error', error => { log(`cannot start unity-run: ${error.message}`); done(127); });
        child.on('exit', (status, signal) => done(status ?? (signal ? 1 : 0)));
      });
      const run = unityRunRecord(root, runId);
      const build = code === 0 ? await publishBuild({ root, id: runId, config, platform: buildPlatform(step),
        ...(broker ? {} : { upload: async () => { throw new Error('no broker reachable'); } }) }) : null;
      if (build) {
        log(`player build ${build.name}: ${(build.bytes / 2 ** 20).toFixed(1)} MB zip, ${((build.playerBytes ?? 0) / 2 ** 20).toFixed(1)} MB player, `
          + `sha256 ${build.sha256.slice(0, 12)}${build.uploaded ? ' (in the broker artifact store)' : ` (not uploaded: ${build.error})`}`);
      }
      unity.push({ job: runId, exitCode: code, record: `test-results/unity-run/${runId}.json`, slot: run?.slot ?? null, warmLibrary: run?.warmLibrary ?? null,
        editorS: run?.editorS ?? null, readyS: run?.readyS ?? null, requestToReadyS: run?.requestToReadyS ?? null,
        build: build && { sha256: build.sha256, name: build.name, platform: build.platform, zipBytes: build.bytes, playerBytes: build.playerBytes,
          uploaded: build.uploaded, backend: build.report?.backend ?? null, result: build.report?.result ?? null } });
      if (code !== 0) break;
    }
    await record(code, Date.now() - started, null, { kind: 'unity-editor', unity });
    return code;
  }

  // A GUI job (a node script that may open Chrome, a Unity player) leaves a Windows PC that is somebody's desktop when a
  // runner can take it: no race with this PC's lock, and it runs here (on a private desktop) only when no runner can.
  const gui = process.platform === 'win32' && Array.isArray(normalized) && normalized.some(step => ['node', 'unity-player'].includes(step.kind));
  const preferFarm = gui && remoteOk && localOk;
  if (preferFarm) log(`GUI job: farm first (${runners.map(runner => runner.machine).join(', ')} can take it); --local runs it on this PC's private desktop`);
  if (!remoteOk && !options.local && !broker) return farmFailed(`the broker at ${config.broker} is not answering and could not be started`);
  if (!remoteOk) return local(await acquirePatiently(lockRoot, { launcher: LAUNCHER_VERSION }));
  if (localOk && !preferFarm) {
    // GPU free here right now: no push, no queue.
    try { return await local(await acquireBuildLock(lockRoot, { timeoutMs: 1500, pollMs: 300, launcher: LAUNCHER_VERSION })); }
    catch (error) { if (!error.message.includes('Timed out')) throw error; }
  }

  // Remote (racing this PC's lock when this PC may run it too).
  if (artifact) {
    try { await uploadArtifact(config, resolve(String(options.artifact)), artifact); }
    catch (error) { return farmFailed(error.message); }
  }
  let pushed;
  try { pushed = snapshot(root, lane, id); }
  catch (error) { return farmFailed(`snapshot push failed (${error.message.split('\n')[0]})`); }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(OPENCITY_|VITE_|A7[A-Z]_|C9_|B\d+_)/.test(key)));
  const cleanup = () => spawnSync('git', ['-C', root, 'push', '--quiet', '--no-verify', 'origin', '--delete', pushed.ref], { windowsHide: true, stdio: 'ignore', timeout: 60_000 });
  let job;
  const spec = () => ({ id, lane, repo, ref: pushed.ref, sha: pushed.sha, steps: normalized, env, machine, gpuClass, tier, artifact, launcherVersion: LAUNCHER_VERSION,
    class: sched.class, world: sched.world, ports: sched.ports, slotSafe: sched.slotSafe, cost: sched.cost, costKey: sched.costKey });
  try {
    job = await submitJob(config, spec(), submit);
  } catch (error) {
    // The job may exist after all (a response lost on every attempt): make sure no runner picks it up.
    await call(config, `/jobs/${id}/cancel?running=1&${laneQuery}`, { method: 'POST', timeout: 3000 }).catch(() => {});
    return farmFailed(error.message, cleanup);
  }
  log(`job ${id} queued: ${pushed.ref} @ ${pushed.sha.slice(0, 10)}${machine ? ` on ${machine}` : ''}${gpuClass ? ` gpu ${gpuClass}` : ''}`);

  // Killed while the job is queued or running: cancel it on the broker, so a runner that claimed it stops. (A hard kill
  // runs no handler; then the broker cancels the job once this client stops polling, after CLIENT_STALE_MS.)
  // The handler only cancels and marks the run; the polling loop below then returns 130 and the process drains (no
  // process.exit() here: see exitWith). The timer covers a local child that ignores the signal.
  let finished = false;
  let signalled = false;
  const onSignal = signal => {
    if (finished) return;
    finished = true;
    signalled = true;
    log(`${signal}: cancelling job ${id}`);
    call(config, `/jobs/${id}/cancel?running=1&${laneQuery}`, { method: 'POST', timeout: 3000 }).catch(() => {}).finally(cleanup);
    exitWith(130, 15_000);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])];
  for (const signal of signals) process.on(signal, onSignal);
  try {

  // Race: this PC's lock against a runner's claim.
  const abort = new AbortController();
  let localRelease = null;
  if (localOk && !preferFarm) {
    (async () => {
      for (;;) {
        try {
          const release = await acquireBuildLock(lockRoot, { signal: abort.signal, timeoutMs: 6 * 3600_000, launcher: LAUNCHER_VERSION });
          if (abort.signal.aborted) release(); else localRelease = release;
          return;
        }
        catch (error) { if (abort.signal.aborted) return; await delay(2000); }
      }
    })();
  }
  let offset = 0;
  let quiet = 0;
  let pendingSince = Date.now();
  let resubmits = 0;
  let quietSince = 0;
  let released = 0;
  let claimedSince = 0;
  for (;;) {
    // Poll every second; while the broker does not answer, back off to 2, 4, 8, then every 10 s.
    await delay(quiet ? Math.min(10_000, 1000 * 2 ** Math.min(quiet, 4)) : 1000);
    if (signalled) { abort.abort(); localRelease?.(); return 130; }
    if (localRelease) {
      const { cancelled } = await call(config, `/jobs/${id}/cancel?${laneQuery}`, { method: 'POST' }).catch(() => ({ cancelled: false }));
      if (cancelled) {
        log(`this PC's GPU came free first; running here`);
        cleanup();
        return local(localRelease);
      }
      localRelease(); // a runner claimed it in the meantime
      localRelease = null;
    }
    try {
      job = await call(config, `/jobs/${id}`);
      const text = await call(config, `/jobs/${id}/log?from=${offset}`, { headers: { accept: 'text/plain' } });
      if (text) { process.stdout.write(text); offset += Buffer.byteLength(text); }
      if (quiet) log(`broker answering again after ${Math.round((Date.now() - quietSince) / 1000)} s`);
      quiet = 0;
    } catch (error) {
      if (!quiet++) quietSince = Date.now();
      if (quiet % 10 === 1) log(`broker not answering (${error.message}); still waiting`);
      if (Date.now() - quietSince > 10 * 60_000) { log('broker gone for 10 min; giving up'); abort.abort(); cleanup(); return 1; }
      continue;
    }
    // The broker dropped this job for client silence while this client was in fact waiting: its polls could not get
    // through (the broker or this PC stalled). The snapshot ref is still there, so queue the same job again.
    if (job.status === 'cancelled' && /client stopped polling/.test(job.error ?? '') && resubmits < 3) {
      resubmits += 1;
      const dropped = id;
      id = newId();
      log(`the broker dropped job ${dropped} (${job.error}) though this client was still polling; resubmitting it as ${id}`);
      try { job = await submitJob(config, spec(), submit); }
      catch (error) { log(`resubmit failed (${error.message}); giving up`); abort.abort(); cleanup(); return 3; }
      offset = 0;
      pendingSince = Date.now();
      continue;
    }
    if ((job.releases ?? 0) > released) {
      released = job.releases;
      log(`${job.lastRelease?.by ?? 'the runner'} handed job ${id} back to the queue (${job.lastRelease?.reason ?? 'released'}); it waits for another runner`);
      pendingSince = Date.now();
      claimedSince = 0; // a new claim gets the full time, even if it came between two polls
    }
    if (job.status === 'claimed') claimedSince ||= Date.now();
    else if (job.status === 'pending') claimedSince = 0; // handed back to the queue: the next runner gets the full time
    if (timeoutMs && job.status === 'claimed' && Date.now() - claimedSince > timeoutMs) {
      // The runner sees its claim gone (409 on its next log flush) and stops the step's tree (runner.mjs ctx.kill).
      const { cancelled } = await call(config, `/jobs/${id}/cancel?running=1&${laneQuery}`, { method: 'POST', timeout: 3000 }).catch(() => ({ cancelled: false }));
      console.error(`[timeout] job ${id} ran past its ${Math.round(timeoutMs / 1000)} s timeout on ${job.claimedBy ?? 'its runner'}; `
        + `${cancelled ? 'cancelled, the runner stops its process tree' : 'cancel not confirmed by the broker'}; exit 124`);
      abort.abort();
      localRelease?.();
      cleanup();
      return 124;
    }
    // (The 30-min fallback below is for a job still pending only, as before --timeout existed.)
    if (job.status !== 'pending') abort.abort();
    else if ((!localOk || preferFarm) && Date.now() - pendingSince > 30 * 60_000) {
      const health = await call(config, '/health').catch(() => ({ runners: [] }));
      if (!health.runners.some(fits)) {
        const { cancelled } = await call(config, `/jobs/${id}/cancel?${laneQuery}`, { method: 'POST' }).catch(() => ({ cancelled: false }));
        cleanup();
        if (preferFarm && cancelled) {
          log('no matching runner for 30 min; running it on this PC (private desktop)');
          return local(await acquirePatiently(lockRoot, { launcher: LAUNCHER_VERSION }));
        }
        log('no matching runner for 30 min; giving up');
        return 1;
      }
      pendingSince = Date.now();
    }
    if (['done', 'failed', 'cancelled'].includes(job.status)) break;
  }
  abort.abort();
  localRelease?.();

  // Bring the results home, under the same test-results/ paths, plus the log and a machine/GPU record.
  const text = await call(config, `/jobs/${id}/log?from=${offset}`, { headers: { accept: 'text/plain' } }).catch(() => '');
  if (text) process.stdout.write(text);
  let copied = 0;
  for (const rel of job.files ?? []) {
    const safe = safeResultPath(rel, repo);
    if (!safe) continue;
    try {
      const response = await fetch(`${config.broker}/jobs/${id}/file?path=${encodeURIComponent(safe)}`,
        { headers: config.secret ? { 'x-farm-secret': config.secret } : {}, signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(String(response.status));
      const file = join(root, ...safe.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(await response.arrayBuffer()));
      copied += 1;
    } catch (error) { log(`could not copy ${safe}: ${error.message}`); }
  }
  const fullLog = await call(config, `/jobs/${id}/log?from=0`, { headers: { accept: 'text/plain' } }).catch(() => '');
  mkdirSync(join(root, records), { recursive: true });
  writeFileSync(join(root, records, `${id}.log`), fullLog);
  const code = job.status === 'done' ? 0 : job.exitCode ?? 1;
  // `gpu` is the runner's label; `renderers` is what Chrome reported, which is what a bench number actually measured.
  const renderers = renderersIn(fullLog);
  const mismatch = rendererMismatch(job.gpu, renderers);
  if (mismatch) log(`WARNING: ${job.ranOn} is labelled "${job.gpu}" but Chrome rendered on ${mismatch.join(' | ')}`);
  writeFileSync(join(root, records, `${id}.json`), JSON.stringify({ job: id, repo, machine: job.ranOn, gpu: job.gpu,
    renderers, rendererMismatch: Boolean(mismatch), driver: job.driver, where: 'farm', ref: pushed.ref, sha: pushed.sha, command,
    exitCode: code, error: job.error, durationMs: job.durationMs, vendor: job.vendor ?? null, files: job.files,
    finished: new Date().toISOString() }, null, 2));
  await call(config, `/jobs/${id}`, { method: 'DELETE' }).catch(() => {});
  cleanup();
  log(`job ${id} ran on ${job.ranOn} (${job.gpu}): exit ${code}${job.error ? ` (${job.error})` : ''}; ${copied} result files copied; ` +
    `record ${records}/${id}.json`);
  return code;
  } finally {
    finished = true;
    for (const signal of signals) process.off(signal, onSignal);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { options, command, unknown } = parseArgs(process.argv.slice(2));
  if (unknown.length) log(`WARNING: gpu-run does not read ${unknown.join(' ')} (options: ${KNOWN_OPTIONS.map(key => `--${key}`).join(' ')}); ignored`);
  if (!command.length) {
    console.error('usage: node scripts/gpu-run.mjs [--machine=X] [--gpu-class=X] [--same-machine-as=JOB] [--any-machine] [--local|--remote] [--allow-local-fallback] [--exclusive] [--timeout=<s|30m|2h>] -- <command>');
    exitWith(2);
  } else {
    // Run in the checkout of the current directory (so lanes in other worktrees can call the main checkout's copy).
    const root = checkoutTop(process.cwd()) ?? here; // from the file system: no git process before the launcher check
    const code = await gpuRun(command, { root: resolve(root), options });
    exitWith(process.exitCode === 130 ? 130 : code); // a signal's 130 wins over a local child's own code
  }
}
