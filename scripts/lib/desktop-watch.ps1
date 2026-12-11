# Default-desktop window and focus watcher (scripts/desktop-watch.mjs runs it and judges the result). Windows only.
# Two sources, both written as one JSON line per event to Out:
#  - WinEvent hooks (SetWinEventHook, out of context): EVENT_SYSTEM_FOREGROUND, EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW.
#    The system queues each event as it happens, so a window that flashes or a foreground change that lasts a few ms
#    (shorter than any poll) is still caught. Each event names the window's process and the thread's process (the one
#    that raised it, still known after a short-lived window is gone), each with its parent chain.
#  - A poll every IntervalMs (GetForegroundWindow, EnumWindows), the cross-check the hooks are judged against.
#   {"ev":"start", desktop, input, epoch, hooks}   the desktop this watcher runs on, the input desktop (the screen), start in Unix ms
#   {"ev":"hookfg", t, hwnd, pid, name, cls, visible, chain, tpid, tname, tchain}   the foreground changed (hook)
#   {"ev":"hookcreate", ...}                        a top-level window was created (hook; visible as it was when handled)
#   {"ev":"hookshow", ...}                          a top-level window was shown (hook): it was on screen, however briefly
#   {"ev":"fg", t, hwnd, pid, name, cls, chain}     the foreground changed between two polls; the first is the foreground at start
#   {"ev":"win", t, hwnd, pid, name, cls, visible, baseline, chain}   a top-level window that was not there at the start appeared
#   {"ev":"show", t, hwnd, ...}                     a window that appeared hidden became visible (poll)
#   any window event of a Windows Firewall prompt (rundll32 FirewallControlPanel.dll) also has "fw": the program it asks
#   about, and "fwCreated": when the prompt's process started (Unix ms)
#   {"ev":"fwprompt", t, pid, name, baseline, chain, fw, fwCreated}   a firewall prompt process (at the start: baseline;
#                                                   then every 10 s), whether or not a window event named it
#   {"ev":"tick", t, samples, hookEvents, refreshes, reusedPids}   every 10 s (reusedPids: entries found to be another
#                                                   process with the same pid, so the process table was read again)
# t is ms after the start; chain is ["pid:exe", parent, ...]; a parent whose pid now names a newer process (the real
# parent exited and Windows reused its pid) ends the chain as "pid:(exited)". Window titles are never read (the user's windows are
# theirs). Stops when StopFile exists or after MaxS seconds.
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

public static class OpenCityDesktopWatch
{
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll")] static extern uint MsgWaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint ms, uint mask);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint access, bool inherit, uint id);
    [DllImport("kernel32.dll")] static extern uint GetProcessIdOfThread(IntPtr thread);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder info, int length, out int needed);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    const uint EVENT_SYSTEM_FOREGROUND = 0x0003, EVENT_OBJECT_CREATE = 0x8000, EVENT_OBJECT_SHOW = 0x8002;
    const uint WINEVENT_OUTOFCONTEXT = 0x0000, WINEVENT_SKIPOWNPROCESS = 0x0002, GA_ROOT = 2, THREAD_QUERY_LIMITED_INFORMATION = 0x0800;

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

    // pid -> (parent pid, exe name, creation time), from Toolhelp snapshots. Dead processes stay: a window's owner chain is
    // still worth naming after a parent (or the process itself, for a window that flashed) exited. Windows reuses pids,
    // so an entry is checked against the live process's creation time before it is used (Fresh): a pid whose process
    // was created after the entry was recorded is another process, and the table is read again. A parent link is cut
    // where the parent pid's process was created after its child (the real parent exited and its pid was reused).
    class Proc { public uint Parent; public string Exe; public long Created; public long Seen; }
    static Dictionary<uint, Proc> procs = new Dictionary<uint, Proc>();
    static long lastRefresh = -1000;
    public static long refreshes, reused;
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern void GetSystemTimeAsFileTime(out long now);
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    /** The creation time (FILETIME) of the live process `pid`, or 0 when it cannot be opened (exited, or protected). */
    static long Created(uint pid)
    {
        if (pid == 0) return 0;
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return 0;
        long created, exited, kernel, user;
        bool ok = GetProcessTimes(h, out created, out exited, out kernel, out user);
        CloseHandle(h);
        return ok ? created : 0;
    }
    static void Refresh(bool force = false)
    {
        if (!force && clock != null && clock.ElapsedMilliseconds - lastRefresh < 50) return; // at most 20 snapshots a second
        if (clock != null) lastRefresh = clock.ElapsedMilliseconds;
        refreshes++;
        long now; GetSystemTimeAsFileTime(out now);
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        var e = new PROCESSENTRY32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
        if (Process32FirstW(snap, ref e)) do
        {
            Proc old;
            uint pid = e.th32ProcessID;
            if (procs.TryGetValue(pid, out old) && old.Parent == e.th32ParentProcessID && old.Exe == e.szExeFile) { old.Seen = now; continue; } // Fresh checks its creation time
            // New, or the pid now belongs to another process: record it with its creation time (cheap: only new pids).
            procs[pid] = new Proc { Parent = e.th32ParentProcessID, Exe = e.szExeFile, Created = Created(pid), Seen = now };
        } while (Process32NextW(snap, ref e));
        CloseHandle(snap);
    }
    /** Makes the entry for the live process `pid` describe that process, not an earlier one with the same pid. */
    static void Fresh(uint pid)
    {
        if (pid == 0) return;
        Proc p;
        if (!procs.TryGetValue(pid, out p)) { Refresh(); return; }
        long created = Created(pid);
        if (created == 0 || p.Created == created) return;
        // An entry recorded without a creation time (the process could not be opened then) is read again, throttled;
        // one with a different creation time is another process under the same pid: read again now.
        if (p.Created == 0) Refresh(); else { reused++; Refresh(true); }
        if (procs.TryGetValue(pid, out p)) p.Created = created; // the live process (a reused pid with the same parent and exe keeps its entry)
    }
    static string Name(uint pid) { Fresh(pid); Proc p; return procs.TryGetValue(pid, out p) ? p.Exe : "?"; }
    static string Chain(uint pid)
    {
        Fresh(pid);
        var b = new StringBuilder("[");
        var seen = new HashSet<uint>();
        long childCreated = 0;
        Proc p;
        for (int i = 0; i < 12 && pid != 0 && procs.TryGetValue(pid, out p) && seen.Add(pid); i++)
        {
            // A parent created after its child is not its parent: that pid was reused after the real parent exited.
            if (i > 0 && childCreated != 0 && p.Created != 0 && p.Created > childCreated) { b.Append(",").Append(Q(pid + ":(exited)")); break; }
            if (i > 0) b.Append(',');
            b.Append(Q(pid + ":" + p.Exe));
            childCreated = p.Created;
            pid = p.Parent;
        }
        return b.Append(']').ToString();
    }
    // Windows Firewall's "allow access" prompt is rundll32.exe FirewallControlPanel.dll,ShowNotificationDialog ... "<exe>",
    // started by the firewall service, so its chain never names who opened the socket; its command line does (launcher
    // v5). The command line is read (NtQueryInformationProcess, ProcessCommandLineInformation) for rundll32 only, once
    // per process.
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int cls, IntPtr buffer, int length, out int needed);
    static Dictionary<uint, string> prompts = new Dictionary<uint, string>();
    static string CommandLine(uint pid)
    {
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return null;
        IntPtr buffer = Marshal.AllocHGlobal(65536);
        try
        {
            int needed;
            if (NtQueryInformationProcess(h, 60, buffer, 65536, out needed) != 0) return null;
            int bytes = (ushort)Marshal.ReadInt16(buffer);
            IntPtr text = Marshal.ReadIntPtr(buffer, IntPtr.Size);
            return text == IntPtr.Zero ? null : Marshal.PtrToStringUni(text, bytes / 2);
        }
        finally { Marshal.FreeHGlobal(buffer); CloseHandle(h); }
    }
    /** For a firewall prompt's process: `,"fw":"<the program it asks about>"`; else "". */
    static string Firewall(uint pid)
    {
        if (pid == 0 || !string.Equals(Name(pid), "rundll32.exe", StringComparison.OrdinalIgnoreCase)) return "";
        string subject;
        if (!prompts.TryGetValue(pid, out subject))
        {
            string cmd = CommandLine(pid) ?? "";
            subject = null;
            if (cmd.IndexOf("FirewallControlPanel.dll", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                int end = cmd.LastIndexOf('"');
                int start = end > 0 ? cmd.LastIndexOf('"', end - 1) : -1;
                subject = start >= 0 ? cmd.Substring(start + 1, end - start - 1) : "?";
            }
            prompts[pid] = subject;
        }
        if (subject == null) return "";
        Proc p; long created = procs.TryGetValue(pid, out p) ? p.Created : 0; // FILETIME; written as Unix ms (fwCreated)
        return ",\"fw\":" + Q(subject) + ",\"fwCreated\":" + (created > 0 ? (created - 116444736000000000L) / 10000 : 0);
    }
    /** Firewall prompts not yet written (the processes, whether or not a window event named them): one "fwprompt" line each. */
    static void ScanPrompts(long now, bool atStart)
    {
        Refresh(true);
        var pids = new List<uint>();
        foreach (var entry in procs) if (string.Equals(entry.Value.Exe, "rundll32.exe", StringComparison.OrdinalIgnoreCase) && !prompts.ContainsKey(entry.Key)) pids.Add(entry.Key);
        foreach (uint pid in pids)
        {
            if (Created(pid) == 0) continue; // exited (or protected): not a prompt on screen now
            string fw = Firewall(pid);
            if (fw.Length == 0) continue;
            w.WriteLine("{\"ev\":\"fwprompt\",\"t\":" + now + ",\"pid\":" + pid + ",\"name\":\"rundll32.exe\",\"baseline\":" + (atStart ? "true" : "false")
                + ",\"chain\":" + Chain(pid) + fw + "}");
        }
    }
    static uint ThreadPid(uint thread)
    {
        IntPtr h = OpenThread(THREAD_QUERY_LIMITED_INFORMATION, false, thread);
        if (h == IntPtr.Zero) return 0;
        uint pid = GetProcessIdOfThread(h);
        CloseHandle(h);
        return pid;
    }

    static StreamWriter w;
    static Stopwatch clock;
    static long hookEvents;
    static WinEventProc callback; // kept referenced: the hooks call it for as long as they live
    static void OnEvent(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
    {
        try
        {
            if (ev != EVENT_SYSTEM_FOREGROUND && ev != EVENT_OBJECT_CREATE && ev != EVENT_OBJECT_SHOW) return; // EVENT_OBJECT_DESTROY is in the hooked range
            if (ev != EVENT_SYSTEM_FOREGROUND && (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero)) return; // windows themselves only
            IntPtr root = hwnd == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hwnd, GA_ROOT);
            bool gone = hwnd != IntPtr.Zero && root == IntPtr.Zero;
            if (ev != EVENT_SYSTEM_FOREGROUND && !gone && root != hwnd) return; // a child window: its top-level one is what shows
            string kind = ev == EVENT_SYSTEM_FOREGROUND ? "hookfg" : ev == EVENT_OBJECT_CREATE ? "hookcreate" : "hookshow";
            uint pid = 0;
            if (hwnd != IntPtr.Zero) GetWindowThreadProcessId(hwnd, out pid);
            uint tpid = ThreadPid(thread);
            if (pid == 0) pid = tpid;
            hookEvents++;
            w.WriteLine("{\"ev\":\"" + kind + "\",\"t\":" + clock.ElapsedMilliseconds + ",\"hwnd\":" + hwnd.ToInt64() + ",\"pid\":" + pid + ",\"name\":" + Q(pid == 0 ? "" : Name(pid))
                + ",\"cls\":" + Q(hwnd == IntPtr.Zero || gone ? "" : Class(hwnd)) + ",\"visible\":" + (hwnd != IntPtr.Zero && IsWindowVisible(hwnd) ? "true" : "false")
                + ",\"gone\":" + (gone ? "true" : "false") + ",\"chain\":" + (pid == 0 ? "[]" : Chain(pid))
                + ",\"tpid\":" + tpid + ",\"tname\":" + Q(tpid == 0 ? "" : Name(tpid)) + ",\"tchain\":" + (tpid == 0 || tpid == pid ? "[]" : Chain(tpid)) + Firewall(pid) + "}");
            w.Flush();
        }
        catch { }
    }

    public static int Run(string outPath, int intervalMs, int maxS, string stopFile)
    {
        clock = Stopwatch.StartNew();
        var known = new Dictionary<long, bool>(); // hwnd -> visible
        var baseline = new HashSet<long>();
        Refresh();
        EnumWindows((h, l) => { baseline.Add(h.ToInt64()); known[h.ToInt64()] = IsWindowVisible(h); return true; }, IntPtr.Zero);
        long lastFg = -1;
        int samples = 0;
        long lastTick = 0, nextPoll = 0;
        using (w = new StreamWriter(outPath, false, new UTF8Encoding(false)))
        {
            callback = OnEvent;
            uint flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
            IntPtr fgHook = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, callback, 0, 0, flags);
            IntPtr winHook = SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, IntPtr.Zero, callback, 0, 0, flags); // CREATE..SHOW (DESTROY between is skipped)
            IntPtr input = OpenInputDesktop(0, false, 0x0001);
            w.WriteLine("{\"ev\":\"start\",\"desktop\":" + Q(ObjName(GetThreadDesktop(GetCurrentThreadId()))) + ",\"input\":" + Q(ObjName(input))
                + ",\"intervalMs\":" + intervalMs + ",\"baselineWindows\":" + baseline.Count + ",\"pid\":" + Process.GetCurrentProcess().Id
                + ",\"hooks\":" + (fgHook != IntPtr.Zero && winHook != IntPtr.Zero ? "true" : "false") + ",\"epoch\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "}");
            if (input != IntPtr.Zero) CloseDesktop(input);
            ScanPrompts(0, true);
            w.Flush();
            while (true)
            {
                long now = clock.ElapsedMilliseconds;
                if (now > maxS * 1000L) break;
                // Hook events arrive as messages to this thread: wait for one (or 10 ms) and dispatch them all.
                MsgWaitForMultipleObjects(0, null, false, 10, 0x04FF);
                MSG msg;
                while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
                now = clock.ElapsedMilliseconds;
                if (now < nextPoll) continue;
                nextPoll = now + intervalMs;
                if (!string.IsNullOrEmpty(stopFile) && File.Exists(stopFile)) break;
                IntPtr fg = GetForegroundWindow();
                if (fg.ToInt64() != lastFg)
                {
                    uint pid; GetWindowThreadProcessId(fg, out pid);
                    w.WriteLine("{\"ev\":\"fg\",\"t\":" + now + ",\"hwnd\":" + fg.ToInt64() + ",\"pid\":" + pid + ",\"name\":" + Q(pid == 0 ? "" : Name(pid))
                        + ",\"cls\":" + Q(fg == IntPtr.Zero ? "" : Class(fg)) + ",\"chain\":" + (pid == 0 ? "[]" : Chain(pid)) + Firewall(pid) + "}");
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
                        + ",\"visible\":" + (vis ? "true" : "false") + ",\"baseline\":" + (baseline.Contains(key) ? "true" : "false") + ",\"chain\":" + Chain(pid) + Firewall(pid) + "}");
                    return true;
                }, IntPtr.Zero);
                samples++;
                if (now - lastTick >= 10000) { ScanPrompts(now, false); w.WriteLine("{\"ev\":\"tick\",\"t\":" + now + ",\"samples\":" + samples + ",\"hookEvents\":" + hookEvents + ",\"refreshes\":" + refreshes + ",\"reusedPids\":" + reused + "}"); lastTick = now; }
                w.Flush();
            }
            if (fgHook != IntPtr.Zero) UnhookWinEvent(fgHook);
            if (winHook != IntPtr.Zero) UnhookWinEvent(winHook);
            w.WriteLine("{\"ev\":\"stop\",\"t\":" + clock.ElapsedMilliseconds + ",\"samples\":" + samples + ",\"hookEvents\":" + hookEvents + "}");
        }
        return samples;
    }
}
'@
$n = [OpenCityDesktopWatch]::Run($Out, $IntervalMs, $MaxS, $StopFile)
Write-Output "desktop-watch: $n samples"
