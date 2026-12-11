# Default-desktop window and focus sampler (scripts/desktop-watch.mjs runs it and judges the result). Windows only.
# Every IntervalMs it reads the foreground window (GetForegroundWindow) and every top-level window of this desktop
# (EnumWindows), and writes one JSON line per event to Out:
#   {"ev":"start", desktop, input, epoch}      the desktop this sampler runs on, the input desktop (the screen), start in Unix ms (t is ms after it)
#   {"ev":"fg", t, hwnd, pid, name, chain}     the foreground window changed; the first one is the foreground at start (chain: ancestors, pid:name)
#   {"ev":"win", t, hwnd, pid, name, cls, visible, chain}   a top-level window that was not there at the start appeared
#   {"ev":"show", t, hwnd, ...}                a window that appeared hidden became visible
#   {"ev":"tick", t, samples}                  every 10 s
# Window titles are never read (the user's windows are theirs). Stops when StopFile exists or after MaxS seconds.
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$IntervalMs = 200,
  [int]$MaxS = 7200,
  [string]$StopFile = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class OpenCityDesktopWatch
{
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder info, int length, out int needed);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    static string Q(string s)
    {
        if (s == null) return "null";
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }
    static string Class(IntPtr hwnd) { var b = new StringBuilder(256); GetClassName(hwnd, b, 256); return b.ToString(); }
    static string ObjName(IntPtr h) { var b = new StringBuilder(256); int n; return h != IntPtr.Zero && GetUserObjectInformationW(h, 2, b, 512, out n) ? b.ToString() : "?"; }

    // pid -> (parent pid, exe name), refreshed when a pid is not known.
    static Dictionary<uint, KeyValuePair<uint, string>> procs = new Dictionary<uint, KeyValuePair<uint, string>>();
    static void Refresh()
    {
        var map = new Dictionary<uint, KeyValuePair<uint, string>>();
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        var e = new PROCESSENTRY32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
        if (Process32FirstW(snap, ref e)) do { map[e.th32ProcessID] = new KeyValuePair<uint, string>(e.th32ParentProcessID, e.szExeFile); } while (Process32NextW(snap, ref e));
        CloseHandle(snap);
        // Keep dead processes: a window's owner chain is still worth naming after a parent exited.
        foreach (var kv in map) procs[kv.Key] = kv.Value;
    }
    static string Name(uint pid) { if (!procs.ContainsKey(pid)) Refresh(); return procs.ContainsKey(pid) ? procs[pid].Value : "?"; }
    static string Chain(uint pid)
    {
        if (!procs.ContainsKey(pid)) Refresh();
        var b = new StringBuilder("[");
        var seen = new HashSet<uint>();
        for (int i = 0; i < 12 && pid != 0 && procs.ContainsKey(pid) && seen.Add(pid); i++)
        {
            if (i > 0) b.Append(',');
            b.Append(Q(pid + ":" + procs[pid].Value));
            pid = procs[pid].Key;
        }
        return b.Append(']').ToString();
    }

    public static int Run(string outPath, int intervalMs, int maxS, string stopFile)
    {
        var clock = Stopwatch.StartNew();
        var known = new Dictionary<long, bool>(); // hwnd -> visible
        var baseline = new HashSet<long>();
        Refresh();
        EnumWindows((h, l) => { baseline.Add(h.ToInt64()); known[h.ToInt64()] = IsWindowVisible(h); return true; }, IntPtr.Zero);
        long lastFg = -1;
        int samples = 0;
        long lastTick = 0;
        using (var w = new StreamWriter(outPath, false, new UTF8Encoding(false)))
        {
            IntPtr input = OpenInputDesktop(0, false, 0x0001);
            w.WriteLine("{\"ev\":\"start\",\"desktop\":" + Q(ObjName(GetThreadDesktop(GetCurrentThreadId()))) + ",\"input\":" + Q(ObjName(input))
                + ",\"intervalMs\":" + intervalMs + ",\"baselineWindows\":" + baseline.Count + ",\"pid\":" + Process.GetCurrentProcess().Id + ",\"epoch\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "}");
            if (input != IntPtr.Zero) CloseDesktop(input);
            w.Flush();
            while (true)
            {
                long now = clock.ElapsedMilliseconds;
                if (now > maxS * 1000L) break;
                if (!string.IsNullOrEmpty(stopFile) && File.Exists(stopFile)) break;
                IntPtr fg = GetForegroundWindow();
                if (fg.ToInt64() != lastFg)
                {
                    uint pid; GetWindowThreadProcessId(fg, out pid);
                    w.WriteLine("{\"ev\":\"fg\",\"t\":" + now + ",\"hwnd\":" + fg.ToInt64() + ",\"pid\":" + pid + ",\"name\":" + Q(pid == 0 ? "" : Name(pid))
                        + ",\"cls\":" + Q(fg == IntPtr.Zero ? "" : Class(fg)) + ",\"chain\":" + (pid == 0 ? "[]" : Chain(pid)) + "}");
                    lastFg = fg.ToInt64();
                }
                EnumWindows((h, l) =>
                {
                    long key = h.ToInt64();
                    bool vis = IsWindowVisible(h);
                    bool was;
                    if (known.TryGetValue(key, out was) && (was || !vis)) { known[key] = was || vis; return true; }
                    uint pid; GetWindowThreadProcessId(h, out pid);
                    string ev = known.ContainsKey(key) ? "show" : "win";
                    known[key] = vis;
                    w.WriteLine("{\"ev\":\"" + ev + "\",\"t\":" + now + ",\"hwnd\":" + key + ",\"pid\":" + pid + ",\"name\":" + Q(Name(pid)) + ",\"cls\":" + Q(Class(h))
                        + ",\"visible\":" + (vis ? "true" : "false") + ",\"baseline\":" + (baseline.Contains(key) ? "true" : "false") + ",\"chain\":" + Chain(pid) + "}");
                    return true;
                }, IntPtr.Zero);
                samples++;
                if (now - lastTick >= 10000) { w.WriteLine("{\"ev\":\"tick\",\"t\":" + now + ",\"samples\":" + samples + "}"); lastTick = now; }
                w.Flush();
                Thread.Sleep(intervalMs);
            }
            w.WriteLine("{\"ev\":\"stop\",\"t\":" + clock.ElapsedMilliseconds + ",\"samples\":" + samples + "}");
        }
        return samples;
    }
}
'@
$n = [OpenCityDesktopWatch]::Run($Out, $IntervalMs, $MaxS, $StopFile)
Write-Output "desktop-watch: $n samples"
