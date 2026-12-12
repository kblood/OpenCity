#!/usr/bin/env node
// desktop-watch: proves that tests and the farm/deploy daemons stay off the user's desktop on this PC. A watcher
// (scripts/lib/desktop-watch.ps1) hooks the Default desktop's foreground, window-create and window-show events
// (SetWinEventHook, so a window that flashes for a few ms or a focus change shorter than any poll is still caught) and
// also polls the foreground window and every new top-level window every 200 ms; this script starts it, and judges
// what it saw.
//
//   node scripts/desktop-watch.mjs --out=<file.jsonl> [--interval-ms=200] [--max-s=7200] [--stop-file=<path>]
//   node scripts/desktop-watch.mjs --summarize=<file.jsonl> [--roots=<pid,pid,...>] [--ancestors=node,claude,codex|none]
//                                  [--from=<ms>] [--to=<ms>]
//
// A window or foreground change is ours (a test's, a daemon's, an agent's) when its process is a Unity editor or
// player, when its process chain (or the chain of the thread that raised the event) holds one of --roots (the gpu-run /
// unity-run clients of the runs being proved, the broker, the milestone watcher), or when a process in that chain
// above the window's own was started by one of --ancestors (default node.exe, claude.exe, codex.exe: every lane, tool
// and daemon of ours runs under one of them; the user's own programs run under explorer.exe). A Git Bash shell
// (bash.exe, sh.exe, sleep.exe, cygwin-console-helper.exe) in the chain counts as ours too unless the chain runs
// through mintty.exe (the user's own Git Bash): an agent's orphaned background loop has no agent host left above it.
// A Windows Firewall "allow access" prompt (rundll32 FirewallControlPanel.dll, started by the firewall service, so its
// chain never names us) is ours when the program it names is ours (OUR_PLACES: ~/.opencity, an agent scratchpad, the
// projects folder; or a Unity program) or follows any process start of ours (a window, hook or scan event owned by us) within 120 s (focus guard round 6).
// Prompts already up when the watcher started are an earlier run's: counted apart, never a change made by us now.
// Exit (summarize): 0 when none of our windows was shown on the Default desktop, the foreground never went to one
// of our processes and no firewall prompt of ours appeared; 1 otherwise; 2 bad arguments. Hidden windows of ours are counted apart (they cannot take the focus
// or be seen), and so are the user's own windows and focus changes, never named by title.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const SAMPLER = join(here, 'lib', 'desktop-watch.ps1');
const TEST_PROGRAMS = /^(Unity|OpenCity|Unity\.Licensing\.Client|UnityShaderCompiler|bee_backend|UnityCrashHandler64|UnityPackageManager)\.exe$/i;
/** The processes ours run under (an ancestor of the window's process, never the window's process itself). */
export const AGENT_ANCESTORS = ['node.exe', 'claude.exe', 'codex.exe'];
/**
 * Git Bash (MSYS) shells and their helpers: an agent's shell, or an agent's orphaned background loop whose agent exited
 * (its chain then ends at a bash.exe with no live parent: no agent host left to name). The user's own Git Bash runs in
 * mintty.exe, so a chain through mintty is theirs.
 */
const AGENT_SHELLS = /^(bash|sh|sleep|cygwin-console-helper)\.exe$/i;

/**
 * Where our programs live (launcher v5): a Windows Firewall prompt names the program that opened a socket; one of these
 * places (a farm artifact under ~/.opencity, an agent's scratchpad, a checkout or worktree in the projects folder) or a
 * Unity program makes it ours. The prompt's own process chain (rundll32 < svchost) never names us.
 */
export const OUR_PLACES = [join(homedir(), '.opencity'), join(tmpdir(), 'claude'), dirname(resolve(here, '..').replace(/[\\/]test-results[\\/][^\\/]+$/, ''))];
const slashes = path => String(path ?? '').split('\\').join('/').toLowerCase().replace(/\/*$/, '/');
/** Is the program a firewall prompt asks about one of ours? */
export const ourProgram = (path, places = OUR_PLACES) => TEST_PROGRAMS.test(basename(String(path ?? '').split('\\').join('/')))
  || places.some(place => slashes(path).startsWith(slashes(place)));

const exeOf = link => String(link).split(':').slice(1).join(':').toLowerCase();
const pidOf = link => Number(String(link).split(':')[0]);

/**
 * Whose is this event: 'test' (ours: a Unity program, a chain through a root pid, a process started under one of
 * `ancestors`, or with `shells` (on whenever `ancestors` is) a Git Bash shell outside mintty) or 'other'. Hook events
 * also carry the chain of the thread that raised them (`tchain`).
 */
export function owner(event, roots = new Set(), { ancestors = [], shells = ancestors.length > 0, places = OUR_PLACES } = {}) {
  if (TEST_PROGRAMS.test(event.name ?? '') || TEST_PROGRAMS.test(event.tname ?? '')) return 'test';
  if (event.fw && ourProgram(event.fw, places)) return 'test'; // a firewall prompt about one of our programs
  const wanted = new Set(ancestors.map(name => name.toLowerCase()));
  for (const chain of [event.chain ?? [], event.tchain ?? []]) {
    for (const [i, link] of chain.entries()) {
      if (roots.has(pidOf(link))) return 'test';
      if (i > 0 && wanted.has(exeOf(link))) return 'test';
    }
    if (shells && chain.some(link => AGENT_SHELLS.test(exeOf(link))) && !chain.some(link => exeOf(link) === 'mintty.exe')) return 'test';
  }
  if (shells && !(event.chain?.length) && AGENT_SHELLS.test(event.name ?? '')) return 'test';
  return 'other';
}

/** Was the window on screen: shown by the hook (however briefly), or visible when the poll or hook looked. */
const shown = event => event.ev === 'hookshow' || event.visible === true;

/** Summary of one watcher file (events = parsed JSON lines), optionally within [from, to]: ms after the watcher
 * started, or Unix ms (anything past 1e12) when the start event carries its epoch. */
export function summarize(events, { roots = new Set(), ancestors = [], from = 0, to = Infinity, places = OUR_PLACES } = {}) {
  const start = events.find(event => event.ev === 'start') ?? {};
  if (start.epoch && from > 1e12) from -= start.epoch;
  if (start.epoch && to > 1e12 && Number.isFinite(to)) to -= start.epoch;
  const inRange = event => typeof event.t === 'number' && event.t >= from && event.t <= to;
  // A firewall prompt that was already up before the watcher started (or before `from`) is an earlier run's: it is
  // counted apart (earlierFirewallPrompts), and the user's own clicks on it are not changes made by us now.
  const earlier = event => Boolean(event.fw) && (event.baseline === true || (start.epoch && event.fwCreated && event.fwCreated < start.epoch + from));
  // A prompt that follows one of our process starts (any window, hook or scan event owned by us) within 120 s is ours too,
  // whatever program it names (a node.exe or chrome.exe outside our places, a child of a child): focus guard round 6.
  const ourStarts = [];
  for (const event of events) if (!event.fw && typeof event.t === 'number' && event.ev !== 'tick' && event.ev !== 'start' && owner(event, roots, { ancestors, places }) === 'test') ourStarts.push(event.t);
  const followsOurs = event => {
    if (!event.fw || !start.epoch || !event.fwCreated) return false;
    const at = event.fwCreated - start.epoch;
    return ourStarts.some(seen => seen <= at && at - seen <= 120_000);
  };
  const ours = event => !earlier(event) && (owner(event, roots, { ancestors, places }) === 'test' || followsOurs(event));
  const windows = events.filter(event => ['win', 'show', 'hookcreate', 'hookshow'].includes(event.ev) && inRange(event));
  // Firewall prompts, one entry per prompt process (from fwprompt lines and from window events that named one).
  const prompts = new Map();
  for (const event of events) {
    if (!event.fw || !(inRange(event) || event.baseline === true)) continue;
    const seen = prompts.get(event.pid) ?? { pid: event.pid, program: event.fw, created: event.fwCreated ?? null, earlier: false, ours: false, shown: false, foreground: false };
    seen.earlier ||= earlier(event);
    seen.ours ||= !earlier(event) && ours(event);
    seen.shown ||= shown(event);
    seen.foreground ||= ['hookfg', 'fg'].includes(event.ev);
    prompts.set(event.pid, seen);
  }
  const firewallPrompts = [...prompts.values()];
  // The first poll fg line is the foreground the watcher found when it started (no change); later ones are changes.
  const initial = events.find(event => event.ev === 'fg');
  const pollFg = events.filter(event => event.ev === 'fg' && event !== initial && inRange(event));
  const hookFg = events.filter(event => event.ev === 'hookfg' && inRange(event));
  const fg = start.hooks ? hookFg : pollFg;
  const last = events.filter(event => typeof event.t === 'number').at(-1);
  const testWindows = windows.filter(ours);
  const testShown = testWindows.filter(shown);
  // A focus change to one of ours counts from either source (the poll is the hooks' cross-check).
  const testFg = [...hookFg, ...pollFg].filter(ours);
  const chainNames = event => (event.chain?.length ? event.chain : event.tchain ?? []).map(exeOf).join('<');
  const brief = event => ({ t: event.t, ev: event.ev, pid: event.pid, name: event.name, cls: event.cls, visible: event.visible, chain: event.chain,
    ...(event.tchain?.length ? { tchain: event.tchain } : {}) });
  const tally = list => {
    const out = {};
    for (const event of list) { const key = `${event.name || event.tname || '?'} ${event.cls || '-'} <${chainNames(event).split('<').slice(1, 4).join('<')}`; out[key] = (out[key] ?? 0) + 1; }
    return out;
  };
  const otherShown = windows.filter(event => !ours(event) && shown(event));
  const otherFg = fg.filter(event => !ours(event));
  return {
    desktop: start.desktop ?? null, input: start.input ?? null, intervalMs: start.intervalMs ?? null, hooks: Boolean(start.hooks),
    initialForeground: initial ? { pid: initial.pid, name: initial.name, owner: owner(initial, roots, { ancestors }) } : null,
    spanS: last ? Math.round((Math.min(last.t, to) - from) / 100) / 10 : 0,
    samples: events.filter(event => event.ev === 'tick' || event.ev === 'stop').at(-1)?.samples ?? null,
    hookEvents: events.filter(event => event.ev === 'tick' || event.ev === 'stop').at(-1)?.hookEvents ?? null,
    testWindows: testWindows.length, testWindowsVisible: testShown.length, testWindowsHidden: testWindows.length - testShown.length,
    testHiddenByProcess: tally(testWindows.filter(event => !shown(event))),
    testForegroundChanges: testFg.length,
    foregroundChanges: fg.length, pollForegroundChanges: pollFg.length, otherForegroundChanges: otherFg.length,
    otherForegroundByProcess: tally(otherFg),
    otherWindows: windows.length - testWindows.length, otherWindowsVisible: otherShown.length, otherVisibleByProcess: tally(otherShown),
    tests: [...testShown, ...testFg].map(brief),
    firewallPrompts: firewallPrompts.length, firewallPromptsOurs: firewallPrompts.filter(prompt => prompt.ours).length,
    earlierFirewallPrompts: firewallPrompts.filter(prompt => prompt.earlier).length,
    firewall: firewallPrompts,
    ok: testShown.length === 0 && testFg.length === 0 && !firewallPrompts.some(prompt => prompt.ours),
  };
}

const parse = text => text.split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = Object.fromEntries(process.argv.slice(2).map(arg => { const [k, v = 'true'] = arg.replace(/^--/, '').split(/=(.*)/s); return [k, v]; }));
  if (args.summarize) {
    const roots = new Set(String(args.roots ?? '').split(',').filter(Boolean).map(Number));
    const ancestors = args.ancestors === 'none' ? [] : args.ancestors ? String(args.ancestors).split(',').map(name => (/\.exe$/i.test(name) ? name : `${name}.exe`)) : AGENT_ANCESTORS;
    const summary = summarize(parse(readFileSync(resolve(args.summarize), 'utf8')), { roots, ancestors, from: Number(args.from ?? 0), to: Number(args.to ?? Infinity) });
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.ok ? 0 : 1;
  } else if (args.out && process.platform === 'win32') {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SAMPLER, '-Out', resolve(args.out),
      '-IntervalMs', String(args['interval-ms'] ?? 200), '-MaxS', String(args['max-s'] ?? 7200), ...(args['stop-file'] ? ['-StopFile', resolve(args['stop-file'])] : [])],
    { stdio: 'inherit', windowsHide: true });
    child.on('exit', code => { process.exitCode = code ?? 1; });
  } else {
    console.error('usage: node scripts/desktop-watch.mjs --out=<file.jsonl> [--stop-file=<path>] | --summarize=<file.jsonl> [--roots=<pids>] [--ancestors=<exe,...>|none] (Windows)');
    process.exitCode = 2;
  }
}
