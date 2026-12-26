// Farm scheduling, stage 1: one long-lived memory sampler per host process, and the guard that reads it.
//   Windows: a PowerShell child prints one JSON line per tick: nvidia-smi used/total/utilisation, commit (Win32_OperatingSystem
//            TotalVirtualMemorySize/FreeVirtualMemory), every process (pid, ppid, start, PrivatePageCount, CPU time) and the
//            per-process GPU memory counters (GPUProcessMemory DedicatedUsage/SharedUsage per pid_N). The child exits on
//            its own when the process that started it is gone.
//   Linux:   in-process reads of /proc/meminfo, sysfs VRAM (amdgpu; an NVIDIA card through scripts/lib/nvidia-card.mjs),
//            /proc/<pid>/stat + status (VmRSS) and the drm-memory-vram lines of /proc/<pid>/fdinfo (NVIDIA: pmon) for the
//            processes in tracked job trees.
// A job's usage is the sum over its process tree (descendantPids from scripts/gpu-farm/core.mjs, start-time scoped).
// The sampler never throws: a dead sampler only means admission falls back to seed costs.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { cpus } from 'node:os';
import { descendantPids } from '../gpu-farm/core.mjs';
import { watchNvidia } from './nvidia-card.mjs';

const MB = 1024 * 1024;
const num = value => { const n = Number(value); return Number.isFinite(n) ? n : null; };

// ---------------------------------------------------------------- parsers (pure; tests/peaks.test.js)
/** `nvidia-smi --query-gpu=memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits` (first GPU). */
export function parseNvidiaSmi(text) {
  const line = String(text ?? '').split(/[\r\n;]+/).map(part => part.trim()).find(part => /^\d/.test(part));
  if (!line) return { vramUsedMb: null, vramTotalMb: null, gpuUtil: null };
  const [used, total, util] = line.split(',').map(cell => num(cell.trim()));
  return { vramUsedMb: used, vramTotalMb: total, gpuUtil: util };
}

/** Win32_OperatingSystem in KB -> commit and RAM in MB. */
export function parseOs({ commitTotalKb, commitFreeKb, ramTotalKb, ramFreeKb } = {}) {
  const mb = kb => (num(kb) === null ? null : Math.round(num(kb) / 1024));
  const limit = mb(commitTotalKb);
  const free = mb(commitFreeKb);
  return { commitLimitMb: limit, commitFreeMb: free, commitUsedMb: limit !== null && free !== null ? limit - free : null,
    ramTotalMb: mb(ramTotalKb), ramAvailableMb: mb(ramFreeKb) };
}

/** "pid,ppid,startMs,privateBytes,cpu100ns;..." -> [{ pid, ppid, started, privateMb, cpuMs }]. */
export function parseProcesses(text) {
  const out = [];
  for (const row of String(text ?? '').split(';')) {
    const [pid, ppid, started, privateBytes, cpu] = row.split(',').map(num);
    if (!pid) continue;
    out.push({ pid, ppid: ppid ?? 0, started: started ?? 0, privateMb: (privateBytes ?? 0) / MB, cpuMs: (cpu ?? 0) / 10_000 });
  }
  return out;
}

/** GPUProcessMemory rows "pid_1234_luid_0x..._phys_0,dedicated,shared;..." -> Map pid -> { dedicatedMb, sharedMb } (summed over adapters). */
export function parseGpuProcessMemory(text) {
  const map = new Map();
  for (const row of String(text ?? '').split(';')) {
    const [name, dedicated, shared] = row.split(',');
    const pid = Number(/^pid_(\d+)_/.exec(String(name ?? '').trim())?.[1]);
    if (!pid) continue;
    const entry = map.get(pid) ?? { dedicatedMb: 0, sharedMb: 0 };
    entry.dedicatedMb += (num(dedicated) ?? 0) / MB;
    entry.sharedMb += (num(shared) ?? 0) / MB;
    map.set(pid, entry);
  }
  return map;
}

/** /proc/meminfo -> { ramTotalMb, ramAvailableMb, commitLimitMb, commitUsedMb, swapUsedMb }. */
export function parseLinuxMeminfo(text) {
  const kb = name => { const match = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(String(text ?? '')); return match ? Number(match[1]) : null; };
  const mb = value => (value === null ? null : Math.round(value / 1024));
  const swapTotal = kb('SwapTotal');
  const swapFree = kb('SwapFree');
  return { ramTotalMb: mb(kb('MemTotal')), ramAvailableMb: mb(kb('MemAvailable')), commitLimitMb: mb(kb('CommitLimit')),
    commitUsedMb: mb(kb('Committed_AS')), swapUsedMb: swapTotal === null || swapFree === null ? null : mb(swapTotal - swapFree) };
}

/**
 * The VRAM of one process from the text of its /proc/<pid>/fdinfo/* files: drm-memory-vram per drm client, each client
 * counted once (several fds can share one client). Returns MB.
 */
export function parseFdinfo(texts) {
  const clients = new Map();
  for (const text of texts) {
    const body = String(text ?? '');
    const vram = /^drm-memory-vram:\s+(\d+)\s*(KiB|MiB|B)?/m.exec(body);
    if (!vram) continue;
    const client = /^drm-client-id:\s+(\d+)/m.exec(body)?.[1] ?? `fd${clients.size}`;
    const unit = vram[2] === 'MiB' ? 1 : vram[2] === 'B' ? 1 / MB : 1 / 1024;
    clients.set(client, Number(vram[1]) * unit);
  }
  return [...clients.values()].reduce((sum, mb) => sum + mb, 0);
}

/** One Windows sampler line -> a sample. */
export function windowsSample(line) {
  const raw = typeof line === 'string' ? JSON.parse(line) : line;
  const smi = parseNvidiaSmi(raw.smi);
  return { t: num(raw.t) ?? Date.now(), ...smi, ...parseOs(raw), procs: parseProcesses(raw.procs), gpu: parseGpuProcessMemory(raw.gpu) };
}

// ---------------------------------------------------------------- per-job usage and the guard
/**
 * A job's usage in one sample: the tree under `rootPid` (started at or after `sinceMs`). VRAM is the GPU process counters'
 * dedicated usage, shared is the GPU memory that spilled into system RAM, commit is the tree's private bytes.
 */
export function jobUsage(sample, rootPid, sinceMs = 0) {
  const procs = sample?.procs ?? [];
  const pids = [rootPid, ...descendantPids(procs, rootPid, sinceMs)];
  const byPid = new Map(procs.map(proc => [proc.pid, proc]));
  let vramMb = 0;
  let sharedMb = 0;
  let commitMb = 0;
  let cpuMs = 0;
  for (const pid of pids) {
    const gpu = sample?.gpu?.get?.(pid);
    if (gpu) { vramMb += gpu.dedicatedMb; sharedMb += gpu.sharedMb; }
    const proc = byPid.get(pid);
    if (proc) { commitMb += proc.privateMb ?? 0; cpuMs += proc.cpuMs ?? 0; }
  }
  return { vramMb: Math.round(vramMb), sharedMb: Math.round(sharedMb), commitMb: Math.round(commitMb), cpuMs, pids };
}

export const DEFAULT_GUARD = { commitFreeMinMb: 12_000, soloCommitFreeMinMb: 6000, gpuSharedMaxMb: 2048, vramHeadroomMb: 300,
  soloProcessPrivateMaxMb: 32_000, minAvailableMb: 3072, maxVramPercent: 85 };

/**
 * Whether the machine is in danger, and which job to stop. `jobs`: [{ id, class, startedAt, usage, stopping? }] running now.
 * Several jobs: the concurrent floors (commit, GPU spill, VRAM headroom) and the solo ones apply. One job: only the solo
 * floors (low commit, one process past 32 GB private, Linux MemAvailable and VRAM %) stop it.
 * The victim is the job that causes the breach when that can be told: the owner of a process past the private-bytes cap,
 * else the job with the most GPU shared usage for a spill; otherwise the youngest non-exclusive job. A job already being
 * stopped (`stopping`) is never chosen again, so a second offender is not shielded while the first one's exit is pending.
 * Returns null or { reason, victim }.
 */
export function guardCheck(sample, jobs, guard = {}, { platform = process.platform } = {}) {
  if (!sample || !jobs.length) return null;
  const g = { ...DEFAULT_GUARD, ...guard };
  const solo = jobs.length === 1;
  const reasons = [];
  let culprit = null;
  if (num(sample.commitFreeMb) !== null && platform === 'win32') {
    if (sample.commitFreeMb < g.soloCommitFreeMinMb) reasons.push(`free commit ${sample.commitFreeMb} MB < ${g.soloCommitFreeMinMb} MB`);
    else if (!solo && sample.commitFreeMb < g.commitFreeMinMb) reasons.push(`free commit ${sample.commitFreeMb} MB < ${g.commitFreeMinMb} MB`);
  }
  for (const proc of sample.procs ?? []) {
    if (!(proc.privateMb > g.soloProcessPrivateMaxMb)) continue;
    const owner = jobs.find(job => !job.stopping && job.usage?.pids?.includes(proc.pid)) ?? jobs.find(job => job.usage?.pids?.includes(proc.pid));
    if (!owner) continue;
    reasons.push(`process ${proc.pid} of ${owner.id} holds ${Math.round(proc.privateMb)} MB private`);
    if (!owner.stopping && (!culprit || proc.privateMb > culprit.mb)) culprit = { id: owner.id, mb: proc.privateMb };
  }
  if (platform !== 'win32' && num(sample.ramAvailableMb) !== null && sample.ramAvailableMb < g.minAvailableMb) {
    reasons.push(`MemAvailable ${sample.ramAvailableMb} MB < ${g.minAvailableMb} MB`);
  }
  if (platform !== 'win32' && num(sample.vramUsedMb) !== null && sample.vramTotalMb && sample.vramUsedMb > sample.vramTotalMb * g.maxVramPercent / 100) {
    reasons.push(`VRAM ${sample.vramUsedMb}/${sample.vramTotalMb} MB over ${g.maxVramPercent} %`);
  }
  if (!solo) {
    const shared = jobs.reduce((sum, job) => sum + (job.usage?.sharedMb ?? 0), 0);
    if (shared > g.gpuSharedMaxMb) {
      reasons.push(`job trees' GPU shared usage ${shared} MB > ${g.gpuSharedMaxMb} MB (VRAM spilling)`);
      // The biggest spiller, preferring a shareable job (an exclusive one should not be sharing, and is spared if it can be).
      const bySpill = list => list.filter(job => !job.stopping && (job.usage?.sharedMb ?? 0) > 0).sort((a, b) => b.usage.sharedMb - a.usage.sharedMb)[0];
      const spiller = bySpill(jobs.filter(job => job.class !== 'exclusive')) ?? bySpill(jobs);
      if (!culprit && spiller && (spiller.usage?.sharedMb ?? 0) > 0) culprit = { id: spiller.id };
    }
    if (num(sample.vramUsedMb) !== null && sample.vramTotalMb && sample.vramUsedMb > sample.vramTotalMb - g.vramHeadroomMb) {
      reasons.push(`VRAM ${sample.vramUsedMb}/${sample.vramTotalMb} MB inside the ${g.vramHeadroomMb} MB headroom`);
    }
  }
  if (!reasons.length) return null;
  if (culprit) return { reason: reasons.join('; '), victim: culprit.id };
  const live = jobs.filter(job => !job.stopping);
  if (!live.length) return null;
  const candidates = live.filter(job => live.length === 1 || job.class !== 'exclusive');
  const victim = [...(candidates.length ? candidates : live)].sort((a, b) => b.startedAt - a.startedAt)[0];
  return { reason: reasons.join('; '), victim: victim.id };
}

// ---------------------------------------------------------------- the sampler
const windowsScript = (parentPid, intervalMs) => `
$ErrorActionPreference = 'SilentlyContinue'
$parent = ${Number(parentPid)}; $ms = ${Number(intervalMs)}
$smiPath = (Get-Command nvidia-smi -ErrorAction SilentlyContinue).Source
while ($true) {
  if (-not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { exit 0 }
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $smi = ''
  if ($smiPath) { $smi = (& $smiPath --query-gpu=memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits) -join ';' }
  $os = Get-CimInstance Win32_OperatingSystem -Property TotalVirtualMemorySize,FreeVirtualMemory,TotalVisibleMemorySize,FreePhysicalMemory
  $procs = (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,PrivatePageCount,UserModeTime,KernelModeTime | ForEach-Object {
    $c = 0; if ($_.CreationDate) { $c = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }
    "$($_.ProcessId),$($_.ParentProcessId),$c,$($_.PrivatePageCount),$([int64]$_.UserModeTime + [int64]$_.KernelModeTime)" }) -join ';'
  $gpu = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -Property Name,DedicatedUsage,SharedUsage | ForEach-Object {
    "$($_.Name),$($_.DedicatedUsage),$($_.SharedUsage)" }) -join ';'
  $line = @{ t = $t; smi = $smi; commitTotalKb = $os.TotalVirtualMemorySize; commitFreeKb = $os.FreeVirtualMemory;
    ramTotalKb = $os.TotalVisibleMemorySize; ramFreeKb = $os.FreePhysicalMemory; procs = $procs; gpu = $gpu } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($line); [Console]::Out.Flush()
  $spent = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $t
  Start-Sleep -Milliseconds ([Math]::Max(100, $ms - $spent))
}`;

const CLK_TCK = 100;
function linuxBootMs() {
  try { return Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))[1]) * 1000; } catch { return 0; }
}
const read = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

/** One Linux sample, read in-process. `roots` name the trees whose VRAM is read; `nvidia` is a watchNvidia() where sysfs has no card. */
export function linuxSample(roots = [], nvidia = null) {
  const boot = linuxBootMs();
  const procs = [];
  let names = [];
  try { names = readdirSync('/proc').filter(name => /^\d+$/.test(name)); } catch { /* no /proc */ }
  for (const name of names) {
    const stat = read(`/proc/${name}/stat`);
    if (!stat) continue;
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const rss = /^VmRSS:\s+(\d+)/m.exec(read(`/proc/${name}/status`) ?? '');
    procs.push({ pid: Number(name), ppid: Number(fields[1]), started: boot + (Number(fields[19]) * 1000) / CLK_TCK,
      privateMb: rss ? Number(rss[1]) / 1024 : 0, cpuMs: ((Number(fields[11]) + Number(fields[12])) * 1000) / CLK_TCK });
  }
  const gpu = new Map();
  const tracked = new Set(roots.flatMap(({ pid, since }) => [pid, ...descendantPids(procs, pid, since)]));
  const held = nvidia && tracked.size ? nvidia.held() : null;
  for (const pid of tracked) {
    if (held?.get(pid)) { gpu.set(pid, { dedicatedMb: held.get(pid), sharedMb: 0 }); continue; }
    let fds = [];
    try { fds = readdirSync(`/proc/${pid}/fdinfo`); } catch { continue; }
    const texts = [];
    for (const fd of fds) {
      try { if (!readlinkSync(`/proc/${pid}/fd/${fd}`).startsWith('/dev/dri/')) continue; } catch { continue; }
      texts.push(read(`/proc/${pid}/fdinfo/${fd}`));
    }
    const vram = parseFdinfo(texts);
    if (vram) gpu.set(pid, { dedicatedMb: vram, sharedMb: 0 });
  }
  let vramUsedMb = null;
  let vramTotalMb = null;
  try {
    for (const card of readdirSync('/sys/class/drm').filter(name => /^card\d+$/.test(name))) {
      const used = num(read(`/sys/class/drm/${card}/device/mem_info_vram_used`)?.trim());
      const total = num(read(`/sys/class/drm/${card}/device/mem_info_vram_total`)?.trim());
      if (used !== null && total) { vramUsedMb = Math.round(used / MB); vramTotalMb = Math.round(total / MB); break; }
    }
  } catch { /* no sysfs */ }
  let util = num(read('/sys/class/drm/card0/device/gpu_busy_percent')?.trim() ?? read('/sys/class/drm/card1/device/gpu_busy_percent')?.trim());
  if (nvidia && vramTotalMb === null) ({ vramUsedMb, vramTotalMb, gpuUtil: util } = nvidia.latest());
  const mem = parseLinuxMeminfo(read('/proc/meminfo'));
  return { t: Date.now(), vramUsedMb, vramTotalMb, gpuUtil: util, ...mem,
    commitFreeMb: mem.commitLimitMb !== null && mem.commitUsedMb !== null ? mem.commitLimitMb - mem.commitUsedMb : null, procs, gpu };
}

/**
 * Starts sampling. `onSample(sample)` gets every tick. `track(pid, since)`/`untrack(pid)` name the job trees (Linux reads
 * fdinfo only for those). `stop()` ends the child. `latest()` is the last sample or null. Never throws.
 *   sampleOnce  a function returning a sample, for tests (replaces both platform paths)
 */
export function startSampler({ intervalMs = 1500, platform = process.platform, onSample = () => {}, onError = () => {}, sampleOnce = null,
  spawnImpl = spawn } = {}) {
  let latest = null;
  let child = null;
  let timer = null;
  let stopped = false;
  let nvidia = null;
  const roots = new Map();
  const deliver = sample => {
    latest = sample;
    try { onSample(sample); } catch (error) { onError(error); }
  };
  try {
    if (sampleOnce) {
      const tick = async () => {
        if (stopped) return;
        try { const sample = await sampleOnce([...roots.entries()].map(([pid, since]) => ({ pid, since }))); if (sample) deliver(sample); }
        catch (error) { onError(error); }
        if (!stopped) timer = setTimeout(tick, intervalMs);
      };
      timer = setTimeout(tick, 0);
    } else if (platform === 'win32') {
      const encoded = Buffer.from(windowsScript(process.pid, intervalMs), 'utf16le').toString('base64');
      child = spawnImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      child.on('error', error => { onError(error); child = null; });
      let buffer = '';
      child.stdout.on('data', data => {
        buffer += data.toString();
        let at;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (!line.startsWith('{')) continue;
          try { deliver(windowsSample(line)); } catch (error) { onError(error); }
        }
      });
      child.on('exit', () => { child = null; });
      child.unref?.();
      child.stdout.unref?.();
    } else if (platform === 'linux') {
      let sysfs = false;
      try { sysfs = readdirSync('/sys/class/drm').some(card => read(`/sys/class/drm/${card}/device/mem_info_vram_total`) !== null); } catch { /* no sysfs */ }
      if (!sysfs && read('/proc/driver/nvidia/version')) nvidia = watchNvidia();
      const tick = () => {
        if (stopped) return;
        try { deliver(linuxSample([...roots.entries()].map(([pid, since]) => ({ pid, since })), nvidia)); } catch (error) { onError(error); }
        timer = setTimeout(tick, intervalMs);
        timer.unref?.();
      };
      tick();
    }
  } catch (error) { onError(error); }
  return {
    get pid() { return child?.pid ?? null; },
    latest: () => latest,
    track: (pid, since = Date.now()) => roots.set(pid, since),
    untrack: pid => roots.delete(pid),
    stop() {
      stopped = true;
      clearTimeout(timer);
      nvidia?.stop();
      if (child?.pid) { try { child.kill(); } catch { /* gone */ } }
      child = null;
    },
  };
}

/**
 * Follows one job's peaks over samples: call `add(sample)` per tick, read `peaks` at the end.
 * peaks: { vramMb, sharedMb, commitMb, machineVramMb, minCommitFreeMb, cpuCoresPeak, cpuCoresMean }.
 */
export class PeakTracker {
  constructor(rootPid, sinceMs) {
    this.rootPid = rootPid;
    this.sinceMs = sinceMs;
    this.peaks = { vramMb: 0, sharedMb: 0, commitMb: 0, samples: 0 };
    this.cpu = null;
    this.last = null;
    this.seen = new Set(); // every pid seen in the tree while the root was alive (the leftover sweep's scope)
  }

  add(sample) {
    const usage = jobUsage(sample, this.rootPid, this.sinceMs);
    this.last = usage;
    // Only while the root is still the job's own process (a recycled pid starts well after the job did).
    const root = (sample?.procs ?? []).find(proc => proc.pid === this.rootPid);
    if (root && !(root.started > (this.sinceMs ?? 0) + 10_000)) for (const pid of usage.pids) this.seen.add(pid);
    this.peaks.samples += 1;
    this.peaks.vramMb = Math.max(this.peaks.vramMb, usage.vramMb);
    this.peaks.sharedMb = Math.max(this.peaks.sharedMb, usage.sharedMb);
    this.peaks.commitMb = Math.max(this.peaks.commitMb, usage.commitMb);
    return usage;
  }
}

/**
 * Machine-wide figures over a run: peak VRAM used, lowest free commit, CPU cores used by the tracked trees (peak and
 * mean, from CPU-time deltas), against `cap` cores. `add(sample, usages)` with every running job's usage.
 */
export class MachineTracker {
  constructor({ coreCount = cpus().length } = {}) {
    this.coreCount = coreCount;
    this.peakVramMb = null;
    this.minCommitFreeMb = null;
    this.peakSharedMb = 0;
    this.prev = null;
    this.cores = [];
  }

  add(sample, usages = []) {
    if (num(sample.vramUsedMb) !== null) this.peakVramMb = Math.max(this.peakVramMb ?? 0, sample.vramUsedMb);
    if (num(sample.commitFreeMb) !== null) this.minCommitFreeMb = Math.min(this.minCommitFreeMb ?? Infinity, sample.commitFreeMb);
    this.peakSharedMb = Math.max(this.peakSharedMb, usages.reduce((sum, usage) => sum + (usage.sharedMb ?? 0), 0));
    const cpuMs = usages.reduce((sum, usage) => sum + (usage.cpuMs ?? 0), 0);
    if (this.prev && sample.t > this.prev.t && cpuMs >= this.prev.cpuMs) this.cores.push((cpuMs - this.prev.cpuMs) / (sample.t - this.prev.t));
    this.prev = { t: sample.t, cpuMs };
  }

  get summary() {
    const mean = this.cores.length ? this.cores.reduce((a, b) => a + b, 0) / this.cores.length : null;
    return { peakVramMb: this.peakVramMb, minCommitFreeMb: this.minCommitFreeMb === Infinity ? null : this.minCommitFreeMb, peakSharedMb: this.peakSharedMb,
      cpuCoresPeak: this.cores.length ? Math.round(Math.max(...this.cores) * 100) / 100 : null, cpuCoresMean: mean === null ? null : Math.round(mean * 100) / 100,
      coreCount: this.coreCount };
  }
}
