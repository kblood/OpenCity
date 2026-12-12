#!/usr/bin/env node
// Runs the steps of a local job one after another, each started straight from Node (no shell) and, on Windows, on a
// private desktop (private-desktop.ps1), and stops at the first step that fails. gpu-run --local, with-build-lock and
// the other lock wrappers run every local job through it (scripts/lib/launcher-version.mjs: LAUNCHER_VERSION 2).
//
// Why a private desktop for every step, not only for Unity players: whatever a step starts (OpenCity.exe, Chrome,
// Blender, a console) inherits that desktop, and a window on a desktop other than the input desktop is never drawn on
// the screen and can never take the foreground from the user. A hidden start (SW_HIDE) was not enough: cmd.exe does not
// hand SW_HIDE on to the programs it starts, a Unity player activated its window during start-up (7 of 7 launches,
// 2026-12-10), and an out-of-date checkout opened a 2560x1440 player window on the user's desktop (2026-12-11).
// A headless player renders there as windowed (OpenCityUnity's SmokeDesktop); headless Chrome renders on the GPU as usual.
//
// A window the user would see needs an explicit opt-in, OPENCITY_ALLOW_VISIBLE=1, and gets a loud warning: a step that
// asks for one (a --windowed player, --windowed or --headed anywhere in a step) or OPENCITY_PRIVATE_DESKTOP=0 (no private
// desktop at all). Without the opt-in such a job is refused (exit 2) before anything starts.
//
//   OPENCITY_HIDDEN_STEPS='[["C:/x/OpenCity.exe","--","--smoke","--offscreen"],["node","scripts/x.mjs"]]' node scripts/lib/hidden-steps.mjs
//
// Exit: the first failing step's code (127 when it cannot start, 2 when refused), else 0.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { playerDisplayMode, splitSteps } from '../gpu-farm/core.mjs';
import { checkPlayers, guardStepFolders, playerArgsProblem } from './player-network.mjs';
import { stopPid } from './job-hygiene.mjs';

/** The env var that carries the steps (JSON array of argv arrays): no shell quoting of paths or `&&` is involved. */
export const STEPS_ENV = 'OPENCITY_HIDDEN_STEPS';
/** The opt-in for a window on the user's desktop. */
export const VISIBLE_ENV = 'OPENCITY_ALLOW_VISIBLE';
/** The launcher that runs one program on a private desktop (argv in OPENCITY_DESKTOP_ARGV). */
export const PRIVATE_DESKTOP_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'private-desktop.ps1');

const baseName = word => String(word ?? '').split(/[\\/]/).pop().toLowerCase();
const isWindowsPlayer = word => baseName(word) === 'opencity.exe';
const isPlayer = word => ['opencity.exe', 'opencity.x86_64'].includes(baseName(word));

/** Does this step run a headless (--offscreen) Windows Unity player? */
export const headlessPlayerStep = step => isWindowsPlayer(step[0]) && playerDisplayMode(step.slice(1)) === 'headless';

/** Does this step ask for a window the user sees: a player without --offscreen, or --windowed / --headed anywhere? */
export const visibleStep = step => (isPlayer(step[0]) ? playerDisplayMode(step.slice(1)) === 'windowed'
  : step.slice(1).some(word => word === '--windowed' || word === '--headed'));

export const visibleAllowed = (env = process.env) => env[VISIBLE_ENV] === '1';

/** Why `steps` may not run on this machine's desktop, or null (Windows only; elsewhere nothing is checked). */
export function visibleProblem(steps, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32' || visibleAllowed(env)) return null;
  if (env.OPENCITY_PRIVATE_DESKTOP === '0') {
    return `OPENCITY_PRIVATE_DESKTOP=0 would start the job on the user's desktop; that needs ${VISIBLE_ENV}=1 as well (the user sees every window it opens)`;
  }
  const shown = steps.filter(visibleStep);
  if (!shown.length) return null;
  return `${shown.map(step => `"${[baseName(step[0]), ...step.slice(1)].join(' ').slice(0, 120)}"`).join(', ')} asks for a window on the user's desktop `
    + `(--windowed, --headed, or a player without --offscreen). Set ${VISIBLE_ENV}=1 to accept a visible window, or drop the flag (it then runs on a private desktop)`;
}

/** The loud banner a visible local run prints first. */
export const visibleWarning = steps => [
  '!'.repeat(100),
  `!! ${VISIBLE_ENV}=1: this job opens WINDOWS ON THE USER'S DESKTOP of this PC (they can take the mouse, keyboard and focus):`,
  ...steps.filter(visibleStep).map(step => `!!   ${step.join(' ').slice(0, 160)}`),
  '!'.repeat(100),
].join('\n');

/**
 * How to start `argv` on a private desktop: [file, args, env] for spawn (windowsHide still applies to the launcher's own
 * console). The program is started shown there (SW_SHOWNORMAL): its window is on no screen, and a shown window is what
 * Unity's render loop draws to. A program CreateProcess cannot start by itself (npx, npm: .cmd files) or a step with
 * shell redirections goes through cmd.exe, on that desktop too.
 */
export function privateDesktopLaunch(argv) {
  const direct = /\.(exe|com)$/i.test(baseName(argv[0])) || /^(node|git|blender|powershell|pwsh)$/.test(baseName(argv[0]));
  const shell = !direct || argv.slice(1).some(word => /^(\d?>>?|<|\||\d?>&\d)$/.test(word));
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PRIVATE_DESKTOP_SCRIPT],
    { OPENCITY_DESKTOP_ARGV: JSON.stringify(shell ? ['cmd.exe', '/d', '/c', ...argv] : argv), OPENCITY_DESKTOP_SHOW: 'normal' }];
}

/**
 * [file, args, extra env, visible] for one step. Windows: on a private desktop, unless the step asks for a window and
 * OPENCITY_ALLOW_VISIBLE=1 says yes (then as it is, shown); throws when it asks without the opt-in. Elsewhere: as it is.
 */
export function stepLaunch(step, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return [step[0], step.slice(1), {}, false];
  const problem = visibleProblem([step], { platform, env });
  if (problem) throw new Error(`refused: ${problem}`);
  if (env.OPENCITY_PRIVATE_DESKTOP === '0' || visibleStep(step)) return [step[0], step.slice(1), {}, true];
  return [...privateDesktopLaunch(step), false];
}

/**
 * The command and env that run `command`'s steps (argv with `&&` between steps) through this file:
 * [[node, hidden-steps.mjs], { ...env, OPENCITY_HIDDEN_STEPS: JSON of the steps }]. Spawn it with windowsHide and no shell.
 */
export function hiddenStepsCommand(command, env = {}) {
  return [[process.execPath, fileURLToPath(import.meta.url)], { ...env, [STEPS_ENV]: JSON.stringify(splitSteps(command)) }];
}

/** Runs `steps` in order; resolves the first non-zero exit code, else 0 (2 when a step is refused: nothing runs then). */
export async function runHiddenSteps(steps, { spawnImpl = spawn, platform = process.platform, env = process.env,
  log = message => console.error(`[hidden-steps] ${message}`), guardFolders = guardStepFolders, watchPlayers = checkPlayers,
  watchEveryMs = Number(env.OPENCITY_FOCUS_WATCH_MS ?? 3000), dirs = [process.cwd()] } = {}) {
  let launches;
  try {
    if (platform === 'win32' && !existsSync(PRIVATE_DESKTOP_SCRIPT)) throw new Error(`refused: ${PRIVATE_DESKTOP_SCRIPT} is missing`);
    launches = steps.map(step => stepLaunch(step, { platform, env }));
  } catch (error) { log(`ERROR: ${error.message}`); return 2; }
  if (launches.some(launch => launch[3])) log(`\n${visibleWarning(steps)}`);
  for (const [index, step] of steps.entries()) {
    // Focus guard rounds 7 and 8 (launcher v5, second line of defence): whatever the step is (cmd /c, start, powershell, node -e, a .bat,
    // a renamed player), a Unity player it names (an executable or folder of one, also inside a quoted -c string or a launcher script)
    // is held to loopback before it starts, and refused if it cannot be. The scan is narrow, takes at most ~200 ms and never walks a
    // tree (player-network.mjs); a failure of the scan itself is logged and never refuses the step.
    // 'cmd /c start x.exe' returns at once and the job object of private-desktop.ps1 ends what it started when cmd exits, so such a
    // player lives only as long as the step; it is covered by this pre-start check (the player it names), not by the process watch,
    // because its parent is gone and the watch only ever touches the step's own descendants.
    const argsProblem = playerArgsProblem(step.slice(1));
    let folders;
    try { folders = argsProblem ? { problems: [argsProblem] } : guardFolders([step], dirs, { log, env }); } catch (error) { log(`player scan skipped: ${error.message}`); folders = { problems: [] }; }
    if (folders.problems.length) { log(`ERROR: refused, a Unity player would listen on the network (Windows Firewall prompt on the user's desktop): ${folders.problems[0]}`); return 2; }
    const [file, args, extra, visible] = launches[index];
    const where = file !== step[0] ? 'private desktop' : visible ? 'USER DESKTOP, visible' : 'hidden';
    log(`step ${index + 1}/${steps.length} (${where}): ${step.join(' ')}`);
    const startedAt = Date.now();
    let offenders = [];
    const code = await new Promise(done => {
      // A visible step is started shown: a Unity player started with SW_HIDE draws nothing.
      const child = spawnImpl(file, args, { stdio: 'inherit', windowsHide: !visible, shell: false, env: { ...env, ...extra } });
      // The watch: a Unity player in this step's own process tree whose boot.config is not loopback is stopped (own descendants only).
      // One process query takes 2-4 s on a busy PC (asynchronous), so the next one is scheduled only after the last finished (a gap of watchEveryMs).
      let watch = null;
      let watching = watchEveryMs > 0 && Boolean(child.pid);
      const abort = new AbortController();
      const tick = async () => {
        if (!watching) return;
        try { offenders.push(...await watchPlayers(child.pid, startedAt, { signal: abort.signal, stop: pid => stopPid(pid, { platform }), log })); } catch { /* best effort */ }
        if (watching) watch = setTimeout(tick, watchEveryMs);
      };
      if (watching) watch = setTimeout(tick, 500);
      const stopWatch = () => { watching = false; clearTimeout(watch); abort.abort(); }; // an unfinished query must not hold this process open
      child.on('error', error => { stopWatch(); log(`${file}: ${error.message}`); done(127); });
      child.on('exit', (exitCode, signal) => { stopWatch(); done(exitCode ?? (signal ? 1 : 0)); });
    });
    if (offenders.length) { log(`ERROR: stopped ${offenders.length} Unity player(s) that would listen on the network`); return 137; }
    if (code !== 0) return code;
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let steps;
  try {
    steps = JSON.parse(process.env[STEPS_ENV] ?? '');
    if (!Array.isArray(steps) || !steps.length || !steps.every(step => Array.isArray(step) && step.length && step.every(word => typeof word === 'string'))) throw new Error('not a list of argv lists');
  } catch (error) { console.error(`[hidden-steps] ${STEPS_ENV}: ${error.message}`); process.exit(2); }
  process.exitCode = await runHiddenSteps(steps);
}
