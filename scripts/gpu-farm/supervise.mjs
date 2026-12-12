// R3 GPU farm: keeps one runner alive on this machine. Before each start it fast-forwards this clone to origin/master
// (runner code updates arrive by push), then restarts the runner whenever it exits. Output goes to
// ~/.opencity/gpu-farm/runner.log. Stop: create ~/.opencity/gpu-farm/STOP (the runner finishes its job first), or kill
// the pid in ~/.opencity/gpu-farm/supervisor.pid. Start it detached, see docs/GPU_FARM.md.
// Single instance: it exits at once when another supervisor is alive (its pid runs and it touched supervisor.alive in
// the last 90 s), so a scheduled task may start it every few minutes as a watchdog.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, createWriteStream } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { farmHome, loadConfig, runnerHome } from './config.mjs';

const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const home = join(farmHome(), 'gpu-farm');
const logFile = join(home, 'runner.log');
mkdirSync(home, { recursive: true });
const pidFile = join(home, 'supervisor.pid');
const aliveFile = join(home, 'supervisor.alive');
const running = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const other = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
if (other && other !== process.pid && running(other) && existsSync(aliveFile) && Date.now() - statSync(aliveFile).mtimeMs < 90_000) {
  process.exit(0); // the watchdog found it running: nothing to do
}
writeFileSync(pidFile, String(process.pid));
const beat = () => { try { writeFileSync(aliveFile, new Date().toISOString()); } catch { /* next time */ } };
beat();
setInterval(beat, 30_000);
const say = message => appendFileSync(logFile, `${new Date().toISOString()} supervisor: ${message}\n`);

// STOP: the runner reads it from its own home (`home` in its config, else ~/.opencity/gpu-farm), so the supervisor checks
// that one too; otherwise a runner with its own home exits 0 on STOP and is restarted every 10 s.
const stopFiles = () => {
  let own = home;
  try { own = runnerHome(loadConfig()); } catch { /* an unreadable config: the runner will not start either */ }
  return [...new Set([join(home, 'STOP'), join(own, 'STOP')])];
};
// A failed pull leaves the code that is here; the runner would see origin/master differ and exit 75 at once, for ever.
// So after a failed pull the runner skips its update check for UPDATE_HOLD_MS and runs jobs on this code meanwhile.
const UPDATE_HOLD_MS = 30 * 60_000;

for (;;) {
  const stop = stopFiles().find(file => existsSync(file));
  if (stop) { say(`STOP file present (${stop}), exiting`); process.exit(0); }
  if (existsSync(logFile) && statSync(logFile).size > 20 * 1024 * 1024) renameSync(logFile, `${logFile}.1`);
  const pull = spawnSync('git', ['-C', repo, 'pull', '--ff-only', '--quiet', 'origin', 'master'], { encoding: 'utf8', windowsHide: true });
  const env = { ...process.env };
  delete env.OPENCITY_GPU_FARM_UPDATE_AFTER;
  if (pull.status !== 0) {
    say(`git pull failed (running the code that is here; no update check for ${UPDATE_HOLD_MS / 60_000} min): ${pull.stderr.trim()}`);
    env.OPENCITY_GPU_FARM_UPDATE_AFTER = String(Date.now() + UPDATE_HOLD_MS);
  }
  const log = createWriteStream(logFile, { flags: 'a' });
  const child = spawn(process.execPath, [join(repo, 'scripts', 'gpu-farm', 'runner.mjs')], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const code = await new Promise(done => child.on('close', status => done(status)));
  log.end();
  say(`runner exited ${code}`);
  if (code !== 75) await delay(10_000);
}
