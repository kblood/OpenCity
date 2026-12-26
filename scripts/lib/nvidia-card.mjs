// An NVIDIA card on Linux: amdgpu tells its memory in sysfs, NVIDIA only through nvidia-smi. One long-lived nvidia-smi prints a line a
// second, so reading costs nothing and never blocks; what each process holds (graphics included, which --query-compute-apps
// leaves out) comes from `nvidia-smi pmon` and only while somebody asks for it. A reading older than STALE_MS is none: a
// hung driver must not look like a card with room. Used by the runner, scripts/lib/peaks.mjs and scripts/farm-bevy-job.mjs.
import { execFile, spawn } from 'node:child_process';

export const STALE_MS = 10_000;
const RESTART_MS = 5_000;
const NONE = { vramUsedMb: null, vramTotalMb: null, gpuUtil: null };

/** One line of `--query-gpu=memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits`, or null. */
export function parseCardLine(line) {
  const cells = String(line ?? '').split(',').map(cell => cell.trim());
  if (!/^\d+$/.test(cells[0]) || !/^\d+$/.test(cells[1] ?? '') || Number(cells[1]) === 0) return null;
  return { vramUsedMb: Number(cells[0]), vramTotalMb: Number(cells[1]), gpuUtil: /^\d+$/.test(cells[2] ?? '') ? Number(cells[2]) : null };
}

/** `nvidia-smi pmon -c 1 -s m` (gpu pid type fb ...) -> Map pid -> MB of the first card. "-" is nothing. */
export function parsePmon(text) {
  const held = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const [gpu, pid, , mb] = line.trim().split(/\s+/);
    if (gpu === '0' && /^\d+$/.test(pid ?? '') && /^\d+$/.test(mb ?? '')) held.set(Number(pid), (held.get(Number(pid)) ?? 0) + Number(mb));
  }
  return held;
}

/**
 * Follows the first NVIDIA card. latest(): { vramUsedMb, vramTotalMb, gpuUtil }, all null when there is no fresh reading.
 * held(): Map pid -> MB as of the last look, and starts the next one. stop() ends it. Never throws.
 */
export function watchNvidia({ intervalMs = 1000, spawnImpl = spawn, execImpl = execFile, now = Date.now, restartMs = RESTART_MS } = {}) {
  let child = null, timer = null, stopped = false, last = null, at = -Infinity;
  let perProcess = new Map(), asking = false, askedAt = -Infinity;
  const start = () => {
    if (stopped) return;
    const again = () => { if (child !== mine) return; child = null; if (!stopped) { timer = setTimeout(start, restartMs); timer.unref?.(); } };
    let mine = null, rest = '';
    try {
      mine = child = spawnImpl('nvidia-smi', ['--id=0', '--query-gpu=memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits', `--loop-ms=${intervalMs}`],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch { again(); return; }
    mine.on('error', again);
    mine.on('close', again);
    mine.stdout.on('data', data => {
      const lines = (rest + data).split('\n');
      rest = lines.pop();
      for (const line of lines) { const reading = parseCardLine(line); if (reading) { last = reading; at = now(); } }
    });
    mine.unref?.();
    mine.stdout.unref?.();
  };
  start();
  return {
    latest: () => (now() - at < STALE_MS ? last : NONE),
    held() {
      if (!asking && now() - askedAt >= 2000) {
        [asking, askedAt] = [true, now()];
        try { execImpl('nvidia-smi', ['pmon', '-c', '1', '-s', 'm'], { encoding: 'utf8', timeout: 5000 }, (error, stdout) => { asking = false; perProcess = error ? new Map() : parsePmon(stdout); }); }
        catch { asking = false; }
      }
      return perProcess;
    },
    stop() { stopped = true; clearTimeout(timer); const mine = child; child = null; try { mine?.kill(); } catch { /* gone */ } },
  };
}
