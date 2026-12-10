#!/usr/bin/env node
// Runs the steps of a headless Unity player job one after another, each started straight from Node (no shell) with its
// window hidden (windowsHide: STARTF_USESHOWWINDOW + SW_HIDE in its STARTUPINFO), and stops at the first step that fails.
// gpu-run --local uses it for a headless player job instead of `cmd.exe /c a && b`: cmd.exe does not hand SW_HIDE on to
// the programs it starts, so a player started through it opened a visible window. The farm runner already spawns each
// step without a shell (gpu-farm/step.mjs).
//
// On Windows a headless player step (OpenCity.exe ... -- --smoke ... --offscreen) runs on a private desktop
// (private-desktop.ps1): hidden or not, a player on the user's desktop took the foreground from the user's window on an
// idle desktop (foreground lock timeout expired), leaving no foreground window until it quit (7 of 7 launches,
// 2026-12-10). A desktop of its own keeps every show and activation there, before any player code runs; the player then
// renders as windowed (OpenCityUnity's SmokeDesktop). OPENCITY_PRIVATE_DESKTOP=0 turns that off (the old hidden start).
//
//   OPENCITY_HIDDEN_STEPS='[["C:/x/OpenCity.exe","--","--smoke","--offscreen"],[...]]' node scripts/lib/hidden-steps.mjs
//
// Exit: the first failing step's code (127 when it cannot start), else 0.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { playerDisplayMode } from '../gpu-farm/core.mjs';

/** The env var that carries the steps (JSON array of argv arrays): no shell quoting of paths or `&&` is involved. */
export const STEPS_ENV = 'OPENCITY_HIDDEN_STEPS';
/** The launcher that runs one program on a private desktop (argv in OPENCITY_DESKTOP_ARGV). */
export const PRIVATE_DESKTOP_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'private-desktop.ps1');

const isWindowsPlayer = word => String(word ?? '').split(/[\\/]/).pop().toLowerCase() === 'opencity.exe';

/** Does this step run a headless (--offscreen) Windows Unity player? */
export const headlessPlayerStep = step => isWindowsPlayer(step[0]) && playerDisplayMode(step.slice(1)) === 'headless';

/**
 * How to start `argv` on a private desktop: [file, args, env] for spawn (windowsHide still applies to the launcher's own
 * console). The player is started shown there (SW_SHOWNORMAL): its window is on no screen, and a shown window is what
 * Unity's render loop draws to.
 */
export function privateDesktopLaunch(argv) {
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PRIVATE_DESKTOP_SCRIPT],
    { OPENCITY_DESKTOP_ARGV: JSON.stringify(argv), OPENCITY_DESKTOP_SHOW: 'normal' }];
}

/** [file, args, extra env] for one step: a headless Windows player on a private desktop, anything else as it is. */
export function stepLaunch(step, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32' && env.OPENCITY_PRIVATE_DESKTOP !== '0' && headlessPlayerStep(step)) return privateDesktopLaunch(step);
  return [step[0], step.slice(1), {}];
}

/** Runs `steps` in order, hidden; resolves the first non-zero exit code, else 0. */
export async function runHiddenSteps(steps, { spawnImpl = spawn, platform = process.platform, env = process.env,
  log = message => console.error(`[hidden-steps] ${message}`) } = {}) {
  for (const [index, step] of steps.entries()) {
    const [file, args, extra] = stepLaunch(step, { platform, env });
    log(`step ${index + 1}/${steps.length} (${file === step[0] ? 'hidden' : 'private desktop'}): ${step.join(' ')}`);
    const code = await new Promise(done => {
      const child = spawnImpl(file, args, { stdio: 'inherit', windowsHide: true, shell: false, env: { ...env, ...extra } });
      child.on('error', error => { log(`${file}: ${error.message}`); done(127); });
      child.on('exit', (exitCode, signal) => done(exitCode ?? (signal ? 1 : 0)));
    });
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
