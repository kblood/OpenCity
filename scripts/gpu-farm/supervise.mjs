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
import { farmHome } from './config.mjs';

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

for (;;) {
  if (existsSync(join(home, 'STOP'))) { say('STOP file present, exiting'); process.exit(0); }
  if (existsSync(logFile) && statSync(logFile).size > 20 * 1024 * 1024) renameSync(logFile, `${logFile}.1`);
  const pull = spawnSync('git', ['-C', repo, 'pull', '--ff-only', '--quiet', 'origin', 'master'], { encoding: 'utf8' });
  if (pull.status !== 0) say(`git pull failed (running the code that is here): ${pull.stderr.trim()}`);
  const log = createWriteStream(logFile, { flags: 'a' });
  const child = spawn(process.execPath, [join(repo, 'scripts', 'gpu-farm', 'runner.mjs')], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const code = await new Promise(done => child.on('close', status => done(status)));
  log.end();
  say(`runner exited ${code}`);
  if (code !== 75) await delay(10_000);
}
