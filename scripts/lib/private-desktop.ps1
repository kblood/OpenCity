# Runs one program on a private desktop of this session's window station and returns its exit code.
#
#   $env:OPENCITY_DESKTOP_ARGV = '["C:/x/OpenCity.exe","--","--smoke"]'; powershell -File private-desktop.ps1
#
# A window on a desktop other than the input desktop is never drawn on the screen, and Windows keeps the foreground
# per desktop: nothing the program does (ShowWindow, SetForegroundWindow, SetActiveWindow) can deactivate the window the
# desktop's user is working in. That holds before the program runs any code of its own, so it covers what an in-process
# guard cannot (the Unity player activates its window during start-up). gpu-run starts headless Unity player steps this
# way (scripts/lib/hidden-steps.mjs). The program still gets the GPU (D3D12) and renders; only the screen never sees it.
#
# The desktop is named OpenCitySmoke-<this pid> (OpenCityUnity's SmokeDesktop looks for that prefix) and goes away with
# its last window. The program runs in a job object that kills it when this script exits or is stopped (taskkill /T
# also reaches it: it is this process's child).
# The program (and whatever it starts) gets OPENCITY_DESKTOP=<that name> in its environment.
# Its stdout/stderr are this script's. OPENCITY_DESKTOP_SHOW=hide starts it with SW_HIDE (default: SW_SHOWNORMAL).
# OPENCITY_DESKTOP_PREFIX replaces the "OpenCitySmoke" name prefix (OpenCityUnity's unity-run uses "OpenCityUnityRun").
# OPENCITY_DESKTOP_BREAKAWAY=1 puts only the program itself in the job object, not what it starts (a Unity editor starts
# Unity.Licensing.Client, which every editor on the PC shares and which must outlive this run); default: the whole tree.
# OPENCITY_DESKTOP_PIDFILE=<path> gets the program's pid once it is started.
# The same file is tools/private-desktop.ps1 in OpenCityUnity: keep the two identical.
# Exit: the program's exit code; 127 when it cannot start; 2 for a bad OPENCITY_DESKTOP_ARGV.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class OpenCityPrivateDesktop
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct BASIC_LIMIT
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)]
    struct EXTENDED_LIMIT
    {
        public BASIC_LIMIT Basic; public IO_COUNTERS Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr devmode, uint flags, uint access, IntPtr sa);
    [DllImport("user32.dll", SetLastError = true)] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder info, int length, out int needed);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd,
        ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXTENDED_LIMIT info, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    const uint GENERIC_ALL = 0x10000000, CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400, INFINITE = 0xFFFFFFFF;
    const int STARTF_USESHOWWINDOW = 0x1, STARTF_USESTDHANDLES = 0x100, SW_HIDE = 0, SW_SHOWNORMAL = 1;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x1000;

    /// <summary>One argument quoted for CommandLineToArgvW / the MSVC runtime.</summary>
    public static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
        var sb = new StringBuilder("\"");
        for (int i = 0; i < arg.Length; i++)
        {
            int slashes = 0;
            while (i < arg.Length && arg[i] == '\\') { slashes++; i++; }
            if (i == arg.Length) { sb.Append('\\', slashes * 2); break; }
            if (arg[i] == '"') sb.Append('\\', slashes * 2 + 1).Append('"');
            else sb.Append('\\', slashes).Append(arg[i]);
        }
        return sb.Append('"').ToString();
    }

    /// <summary>This process's window station (WinSta0 in a user's session): the new desktop is created in it.</summary>
    static string Station()
    {
        var buffer = new StringBuilder(256);
        int needed;
        return GetUserObjectInformationW(GetProcessWindowStation(), 2, buffer, buffer.Capacity * 2, out needed) ? buffer.ToString() : "WinSta0";
    }

    public static int Run(string[] argv, bool hide, string prefix, bool breakaway, string pidFile, Action<string> log)
    {
        string name = prefix + "-" + System.Diagnostics.Process.GetCurrentProcess().Id;
        IntPtr desktop = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
        if (desktop == IntPtr.Zero) { log("CreateDesktop failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message); return 127; }
        try
        {
            // What the program and its children see: chrome-args.mjs requireGpu refuses a Windows Chrome without it.
            Environment.SetEnvironmentVariable("OPENCITY_DESKTOP", name);
            var parts = new List<string>();
            foreach (var arg in argv) parts.Add(Quote(arg));
            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.lpDesktop = Station() + "\\" + name;
            si.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
            si.wShowWindow = (short)(hide ? SW_HIDE : SW_SHOWNORMAL);
            si.hStdInput = GetStdHandle(-10); si.hStdOutput = GetStdHandle(-11); si.hStdError = GetStdHandle(-12);
            // Inherited by the program and its children: no fault or critical-error dialog. A dotnet child of a Unity
            // editor on its private desktop crashed and its WerFault window was made on the user desktop (2026-12-11).
            SetErrorMode(0x0001 | 0x0002 | 0x8000); // SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX
            PROCESS_INFORMATION pi;
            if (!CreateProcessW(null, new StringBuilder(string.Join(" ", parts)), IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
                IntPtr.Zero, null, ref si, out pi))
            { log(argv[0] + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message); return 127; }
            // Killed with this script: a job object that ends its processes when its last handle (ours) closes.
            IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
            var limit = new EXTENDED_LIMIT();
            limit.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | (breakaway ? JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK : 0);
            bool jobbed = job != IntPtr.Zero && SetInformationJobObject(job, 9, ref limit, Marshal.SizeOf(typeof(EXTENDED_LIMIT)))
                && AssignProcessToJobObject(job, pi.hProcess);
            if (!jobbed) log("job object: " + new Win32Exception(Marshal.GetLastWin32Error()).Message + " (the program is not tied to this script)");
            log("desktop " + name + ": pid " + pi.dwProcessId + (hide ? " (SW_HIDE)" : "") + (breakaway ? " (its children leave the job)" : ""));
            if (!string.IsNullOrEmpty(pidFile)) { try { System.IO.File.WriteAllText(pidFile, pi.dwProcessId.ToString()); } catch (Exception e) { log("pid file: " + e.Message); } }
            ResumeThread(pi.hThread);
            CloseHandle(pi.hThread);
            WaitForSingleObject(pi.hProcess, INFINITE);
            uint code;
            GetExitCodeProcess(pi.hProcess, out code);
            CloseHandle(pi.hProcess);
            if (job != IntPtr.Zero) CloseHandle(job);
            return unchecked((int)code);
        }
        finally { CloseDesktop(desktop); }
    }
}
'@
$log = [Action[string]] { param($m) [Console]::Error.WriteLine("[private-desktop] $m") }
try {
  $parsed = ConvertFrom-Json $env:OPENCITY_DESKTOP_ARGV
  $argv = @($parsed | ForEach-Object { $_ }) # Windows PowerShell returns a JSON array as one object: enumerate it
  if (-not $argv.Count -or @($argv | Where-Object { $_ -isnot [string] }).Count) { throw 'not a list of strings' }
} catch { $log.Invoke("OPENCITY_DESKTOP_ARGV: $($_.Exception.Message)"); exit 2 }
$prefix = if ($env:OPENCITY_DESKTOP_PREFIX -match '^[A-Za-z][\w.-]{0,40}$') { $env:OPENCITY_DESKTOP_PREFIX } else { 'OpenCitySmoke' }
exit [OpenCityPrivateDesktop]::Run([string[]]$argv, $env:OPENCITY_DESKTOP_SHOW -eq 'hide', $prefix, $env:OPENCITY_DESKTOP_BREAKAWAY -eq '1', $env:OPENCITY_DESKTOP_PIDFILE, $log)
