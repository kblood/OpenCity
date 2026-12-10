#!/usr/bin/env node
// Runs the steps of a headless Unity player job one after another, each started straight from Node (no shell) with its
// window hidden (windowsHide: STARTF_USESHOWWINDOW + SW_HIDE in its STARTUPINFO), and stops at the first step that fails.
// gpu-run --local uses it for a headless player job instead of `cmd.exe /c a && b`: cmd.exe does not hand SW_HIDE on to
// the programs it starts, so a player started through it opened a visible window. The farm runner already spawns each
// step without a shell (gpu-farm/step.mjs).
//
//   OPENCITY_HIDDEN_STEPS='[["C:/x/OpenCity.exe","--","--smoke","--offscreen"],[...]]' node scripts/lib/hidden-steps.mjs
//
// Exit: the first failing step's code (127 when it cannot start), else 0.
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The env var that carries the steps (JSON array of argv arrays): no shell quoting of paths or `&&` is involved. */
export const STEPS_ENV = 'OPENCITY_HIDDEN_STEPS';

/** Runs `steps` in order, hidden; resolves the first non-zero exit code, else 0. */
export async function runHiddenSteps(steps, { spawnImpl = spawn, log = message => console.error(`[hidden-steps] ${message}`) } = {}) {
  for (const [index, step] of steps.entries()) {
    log(`step ${index + 1}/${steps.length} (hidden): ${step.join(' ')}`);
    const code = await new Promise(done => {
      const child = spawnImpl(step[0], step.slice(1), { stdio: 'inherit', windowsHide: true, shell: false });
      child.on('error', error => { log(`${step[0]}: ${error.message}`); done(127); });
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
