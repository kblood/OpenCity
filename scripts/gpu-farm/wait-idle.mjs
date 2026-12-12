#!/usr/bin/env node
// R3 GPU farm: wait until this machine's runner runs no job, then exit 0.
//   node scripts/gpu-farm/wait-idle.mjs [--timeout=30m] [--quiet]
// Reads the runner's status.json (<home>/status.json, default ~/.opencity/gpu-farm/status.json) once a second. Idle is
// a status with no running jobs, a runner whose pid is gone, or no status at all (no runner). Exit 124 when --timeout
// (s, m or h; default none) passes first. With reserve.mjs: reserve from now, then wait here before measuring.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { statusIdle } from './core.mjs';
import { loadConfig, runnerHome } from './config.mjs';

const argv = process.argv.slice(2);
const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const quiet = argv.includes('--quiet');
const home = runnerHome(loadConfig());
const file = join(home, 'status.json');
const say = message => { if (!quiet) console.log(`${new Date().toISOString()} wait-idle: ${message}`); };

/** "90", "90s", "30m", "2h" -> ms; null when absent or unreadable. */
function durationMs(text) {
  const match = /^(\d+(?:\.\d+)?)\s*(s|m|min|h)?$/i.exec(String(text ?? '').trim());
  if (!match) return null;
  return Number(match[1]) * ({ m: 60_000, min: 60_000, h: 3600_000 }[String(match[2] ?? 's').toLowerCase()] ?? 1000);
}

const alive = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
const read = () => {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; } // torn mid-write: read again
};

const timeoutText = option('timeout');
const timeout = timeoutText === undefined ? null : durationMs(timeoutText);
if (timeoutText !== undefined && timeout === null) { console.error(`wait-idle: --timeout=${timeoutText}: expected 90, 90s, 30m or 2h`); process.exit(2); }
const started = Date.now();
let last = '';
for (;;) {
  const status = read();
  if (status !== undefined) {
    const running = status && alive(status.pid);
    if (statusIdle(status, running)) {
      say(status ? (running ? `idle${status.idleSince ? ` since ${status.idleSince}` : ''}` : `runner pid ${status.pid} is not running`) : `no status at ${file}`);
      process.exit(0);
    }
    const jobs = Array.isArray(status.jobs) ? status.jobs : [status.job].filter(Boolean);
    const line = `waiting for ${jobs.join(', ') || 'the running job'} (${status.state})`;
    if (line !== last) { say(line); last = line; }
  }
  if (timeout !== null && Date.now() - started >= timeout) { say(`still busy after ${Math.round(timeout / 1000)} s; giving up`); process.exit(124); }
  await new Promise(done => setTimeout(done, 1000));
}
