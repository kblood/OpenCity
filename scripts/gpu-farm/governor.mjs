// Keeps GPU jobs from taking over a desktop PC. On Windows, the process that runs jobs (the farm runner, or a local
// with-build-lock / gpu-run --local wrapper) puts itself into a Job Object before it starts any job:
//   - CPU rate hard cap: everything in the job (node, vite, npm, Chrome and its GPU/renderer processes) shares
//     `cpuPercent` % of the machine's logical cores. Chrome's own sandbox jobs nest inside ours, so the cap holds for
//     every process the job starts; nothing can break away (no BREAKAWAY_OK).
//   - Priority: the wrapper itself becomes BelowNormal (one already at Idle stays Idle), which every child inherits (Windows hands a BelowNormal or Idle
//     parent's class down), and a small watcher turns every chrome.exe in the job to Idle.
// The watcher is a hidden PowerShell process with a few lines of C#. It exits when the governed process exits; the cap
// and priorities stay with the processes either way. Linux runners already run steps at `nice` (runner.mjs).
//   OPENCITY_CPU_PERCENT=100 (or config cpuPercent: 100) switches the cap off; 0 switches the whole governor off.
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';

export const DEFAULT_CPU_PERCENT = 50;

/** The CPU cap in percent of the whole machine (1..100), or 0 when the governor is off. */
export function cpuPercentFrom(value, fallback = DEFAULT_CPU_PERCENT) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(100, n);
}

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class FarmJob {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref CpuRate info, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, int size, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [StructLayout(LayoutKind.Sequential)] struct CpuRate { public uint ControlFlags; public uint Rate; }
  static IntPtr job;
  public static string Class = "";
  public static string Govern(int pid, int percent) {
    job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return "CreateJobObject failed " + Marshal.GetLastWin32Error();
    if (percent > 0 && percent < 100) {
      var info = new CpuRate { ControlFlags = 0x1 | 0x4, Rate = (uint)(percent * 100) }; // ENABLE | HARD_CAP
      if (!SetInformationJobObject(job, 15, ref info, Marshal.SizeOf(typeof(CpuRate)))) return "CPU rate failed " + Marshal.GetLastWin32Error();
    }
    IntPtr handle = OpenProcess(0x0100 | 0x0001 | 0x0200 | 0x1000, false, pid); // SET_QUOTA | TERMINATE | SET_INFORMATION | QUERY_LIMITED
    if (handle == IntPtr.Zero) return "OpenProcess failed " + Marshal.GetLastWin32Error();
    if (!AssignProcessToJobObject(job, handle)) return "AssignProcessToJobObject failed " + Marshal.GetLastWin32Error();
    // Only ever lower the class: a wrapper that already runs at Idle stays there.
    var self = Process.GetProcessById(pid);
    if (self.PriorityClass != ProcessPriorityClass.Idle) self.PriorityClass = ProcessPriorityClass.BelowNormal;
    self.Refresh();
    Class = self.PriorityClass.ToString();
    return null;
  }
  // Every chrome process in the job goes to Idle. Returns false once the governed process is gone.
  public static bool Sweep(int pid) {
    int size = 8 + 4096 * IntPtr.Size;
    IntPtr buffer = Marshal.AllocHGlobal(size);
    try {
      if (QueryInformationJobObject(job, 3, buffer, size, IntPtr.Zero)) {
        int count = Marshal.ReadInt32(buffer, 4);
        for (int i = 0; i < count; i++) {
          int each = (int)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64();
          try {
            var p = Process.GetProcessById(each);
            if (p.ProcessName.StartsWith("chrome", StringComparison.OrdinalIgnoreCase) && p.PriorityClass != ProcessPriorityClass.Idle)
              p.PriorityClass = ProcessPriorityClass.Idle;
          } catch { }
        }
      }
    } finally { Marshal.FreeHGlobal(buffer); }
    try { return !Process.GetProcessById(pid).HasExited; } catch { return false; }
  }
}
'@
$target = [int]$env:FARM_GOVERN_PID
$problem = [FarmJob]::Govern($target, [int]$env:FARM_GOVERN_CPU)
if ($problem) { [Console]::Out.WriteLine("error $problem"); [Console]::Out.Flush(); exit 1 }
[Console]::Out.WriteLine('ready ' + [FarmJob]::Class); [Console]::Out.Flush()
while ([FarmJob]::Sweep($target)) { Start-Sleep -Seconds 2 }
`;

/**
 * Puts this process (and so everything it starts from now on) under the CPU cap and low priority. Resolves to a line
 * for the log, or null when there is nothing to do (not Windows, or switched off). Never throws: a governor that
 * cannot start costs the cap, not the job.
 */
export function governSelf({ cpuPercent = cpuPercentFrom(process.env.OPENCITY_CPU_PERCENT), pid = process.pid, timeoutMs = 30_000 } = {}) {
  if (process.platform !== 'win32' || cpuPercent === 0) return Promise.resolve(null);
  return new Promise(done => {
    let text = '';
    let settled = false;
    const finish = line => { if (!settled) { settled = true; clearTimeout(timer); done(line); } };
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
        Buffer.from(SCRIPT, 'utf16le').toString('base64')], {
        stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, FARM_GOVERN_PID: String(pid), FARM_GOVERN_CPU: String(cpuPercent) },
      });
    } catch (error) { finish(`CPU governor not started (${error.message}); running uncapped`); return; }
    const timer = setTimeout(() => finish(`CPU governor did not answer in ${timeoutMs / 1000} s; running uncapped`), timeoutMs);
    child.on('error', error => finish(`CPU governor not started (${error.message}); running uncapped`));
    child.on('exit', code => finish(`CPU governor exited ${code} before it was ready${text.trim() ? `: ${text.trim()}` : ''}; running uncapped`));
    child.stdout.on('data', data => {
      text += data;
      const ready = /^ready ?(\w*)/m.exec(text);
      if (ready) {
        child.stdout.destroy();
        child.unref();
        const cores = cpus().length;
        finish(`CPU governor: job tree capped at ${cpuPercent < 100 ? `${cpuPercent} % of ${cores} logical cores` : 'no CPU cap'}; node ${ready[1] || 'BelowNormal'}, Chrome Idle`);
      } else if (/^error/m.test(text)) finish(`CPU governor failed: ${text.trim()}; running uncapped`);
    });
  });
}
