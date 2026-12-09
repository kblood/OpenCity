// The build lock's guard for one job (started by `release.adopt` in build-lock.mjs, detached, one per local job).
//   node scripts/lock-guard.mjs <lock dir> <entry name, PID for its own pid> <holder pid> <job pid> <job start ms>
// It owns a lock entry of its own, so the lock stays held while it lives. If the holder dies without releasing (a
// `Stop-Process` on it, as on 2026-12-05), the guard stops everything the job started, then exits and so lets the
// lock go. On Windows the holder's own children die with it (Node's job object) but their children do not (that job
// allows silent breakaway), so without the guard the real work ran on as orphans beside the next lane.
// If the holder released normally, its entry is gone and the guard just exits.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [lock, entryArg, holderArg, jobArg, sinceArg] = process.argv.slice(2);
const entry = entryArg?.replace('PID', String(process.pid)); // owner-<this guard's pid>-<time>-<uuid>.json
const holder = Number(holderArg);
const job = Number(jobArg);
const since = Number(sinceArg);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Every process as { pid, ppid, started } (started in ms), or null when it cannot be listed. */
function processes() {
  if (process.platform === 'win32') {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToUniversalTime().ToString('o') }"],
    { encoding: 'utf8', timeout: 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0) return null;
    return result.stdout.split(/\r?\n/).map((line) => line.trim().split(' ')).filter((parts) => parts.length === 3)
      .map(([pid, ppid, started]) => ({ pid: Number(pid), ppid: Number(ppid), started: Date.parse(started) }));
  }
  const ticks = 10; // ms per clock tick (CLK_TCK 100)
  let boot = 0;
  try { boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))[1]) * 1000; } catch { return null; }
  const list = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      list.push({ pid: Number(name), ppid: Number(fields[1]), started: boot + Number(fields[19]) * ticks });
    } catch { /* exited */ }
  }
  return list;
}

/** The job and everything descended from it that started after it (a reused pid is older than its parent's record). */
export function jobTree(procs, root, sinceMs) {
  const children = new Map();
  for (const proc of procs) {
    if (proc.pid === proc.ppid || !(proc.started >= sinceMs - 1000)) continue;
    if (!children.has(proc.ppid)) children.set(proc.ppid, []);
    children.get(proc.ppid).push(proc.pid);
  }
  const tree = [root];
  const seen = new Set(tree);
  for (let i = 0; i < tree.length; i += 1) {
    for (const pid of children.get(tree[i]) ?? []) if (!seen.has(pid)) { seen.add(pid); tree.push(pid); }
  }
  return tree;
}

function stop(pids) {
  if (process.platform === 'win32') {
    for (const pid of pids) spawnSync('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
  } else {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
}

if (lock && entry && holder && job) {
  await delay(2000); // the holder writes this guard's entry right after starting it
  for (;;) {
    if (!existsSync(join(lock, entry))) process.exit(0); // released normally
    if (!alive(holder)) break;
    await delay(1000);
  }
  // The holder died holding the lock. Stop the job's tree; this entry keeps the lock until that is done.
  for (let round = 0; round < 5; round += 1) {
    const procs = processes();
    const left = (procs ? jobTree(procs, job, since) : [job]).filter(alive);
    if (!left.length) break;
    console.error(`[lock-guard] holder ${holder} died; stopping ${left.length} process(es) its job left running: ${left.join(' ')}`);
    stop(left);
    await delay(1000);
  }
  process.exit(0);
}
