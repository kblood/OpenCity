// Unity players and the network (launcher v5). A DEVELOPMENT player's boot.config says player-connection-mode=Listen:
// the player listens for the editor and the profiler on every interface and multicasts its address. On this PC that
// made Windows Firewall show an "allow access" prompt (rundll32 FirewallControlPanel.dll,ShowNotificationDialog naming
// ~/.opencity/gpu-farm/artifacts/<sha256>/OpenCity.exe) on the user's desktop, where it takes the focus, once for every
// new build (2026-12-11, two prompts). Nothing a job starts may listen on a non-loopback interface, and the firewall is
// the user's to change, not ours.
//
// So before a player runs (gpu-run on this PC, a Windows runner), guardPlayer() rewrites the unpacked copy's
// boot.config (that copy is ours: ~/.opencity/gpu-farm/artifacts/<sha256>/) to keep the player connection on 127.0.0.1:
//   player-connection-listen-address=127.0.0.1, player-connection-multicast=false, player-connection-debug=0,
//   wait-for-managed-debugger=0, and no player-connection-ip lines.
// OpenCityUnity's PlayerConnectionGuard writes the same lines into every development build. The editor's Attach to
// player and the profiler still reach the player from this PC; a profile without a live connection is
// `-profiler-enable -profiler-log-file test-results/<x>/profile.raw [-profiler-capture-frame-count N]` on the player.
// A release build has no player connection (no player-connection-mode line) and is left alone. A step whose arguments
// set the player connection or a managed debugger itself is refused (playerArgsProblem).
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { descendantPids } from '../gpu-farm/core.mjs';

/** The lines a development player's boot.config ends with: the player connection on 127.0.0.1 only. */
export const LOOPBACK_LINES = Object.freeze(['player-connection-listen-address=127.0.0.1', 'player-connection-multicast=false',
  'player-connection-debug=0', 'wait-for-managed-debugger=0']);
const OWNED = new Set(['player-connection-ip', 'player-connection-listen-address', 'player-connection-multicast', 'player-connection-debug',
  'wait-for-managed-debugger']);
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i;

const keyOf = line => line.split('=')[0].trim();
const lines = text => String(text ?? '').split(/\r?\n/).filter(Boolean);

/** The boot.config of the player executable `exe`: <name>_Data/boot.config next to it. */
export const bootConfigOf = exe => join(dirname(exe), `${basename(exe).replace(/\.(exe|x86_64)$/i, '')}_Data`, 'boot.config');

/** boot.config as { key: [values] }. */
export function parseBoot(text) {
  const out = {};
  for (const line of lines(text)) {
    const at = line.indexOf('=');
    const key = (at < 0 ? line : line.slice(0, at)).trim();
    (out[key] ??= []).push(at < 0 ? '' : line.slice(at + 1).trim());
  }
  return out;
}

/** Is this a development player (it has a player connection)? */
export const isDevBoot = text => Boolean(parseBoot(text)['player-connection-mode']);

/**
 * Why a player with this boot.config would open a socket on a non-loopback interface (or wait for a debugger), or null.
 * A release build (no player connection) is fine.
 */
export function bootProblem(text) {
  const boot = parseBoot(text);
  if (!boot['player-connection-mode']) return null;
  const one = key => boot[key]?.at(-1);
  const problems = [];
  const address = one('player-connection-listen-address');
  if (!address || !LOOPBACK.test(address)) problems.push(`its player connection listens on ${address ? address : 'every interface'}`);
  if (String(one('player-connection-multicast') ?? 'true').toLowerCase() !== 'false') problems.push('it multicasts its address');
  if (one('player-connection-debug') === '1') problems.push('it starts a managed debugger (listens on 0.0.0.0)');
  if (one('wait-for-managed-debugger') === '1') problems.push('it waits for a managed debugger');
  return problems.length ? `development player (${one('player-connection-mode')} player connection): ${problems.join(', ')}` : null;
}

/** boot.config text with the player connection held to 127.0.0.1 (LOOPBACK_LINES); a release boot.config unchanged. */
export function loopbackOnly(text) {
  if (!isDevBoot(text)) return text;
  return `${[...lines(text).filter(line => !OWNED.has(keyOf(line))), ...LOOPBACK_LINES].join('\n')}\n`;
}

/**
 * Makes the player at `exe` safe to run on this machine: a development build's boot.config is rewritten to
 * loopbackOnly (when `patch`). Returns { dev, patched, problem }: problem is why it would still listen on the network
 * (no boot.config to read, a write that failed, or patch off), else null.
 */
export function guardPlayer(exe, opts = {}) {
  return guardBootFile(bootConfigOf(exe), opts);
}

/** guardPlayer for a boot.config path (a renamed player's <name>_Data/boot.config): { dev, patched, problem }. */
export function guardBootFile(file, { patch = true, read = file => readFileSync(file, 'utf8'), write = writeFileSync, exists = existsSync } = {}) {
  if (!exists(file)) return { dev: false, patched: false, problem: `no ${file}: cannot tell whether this player listens on the network` };
  let text;
  try { text = read(file); } catch (error) { return { dev: false, patched: false, problem: `cannot read ${file} (${error.message})` }; }
  const dev = isDevBoot(text);
  if (!bootProblem(text)) return { dev, patched: false, problem: null };
  if (patch) {
    try {
      write(file, loopbackOnly(text));
      const again = bootProblem(read(file));
      return { dev, patched: !again, problem: again };
    } catch (error) { return { dev, patched: false, problem: `${bootProblem(text)}; rewriting ${file} failed (${error.message})` }; }
  }
  return { dev, patched: false, problem: bootProblem(text) };
}

// Second line of defence (focus guard round 7): nothing below depends on parsing a command line for a player's name.
// A step may start a player through cmd.exe (which appends .exe), `cmd /c start`, powershell, node -e spawn(...), a .bat,
// or under another name; so every folder a step names is scanned for Unity players (<name>_Data/boot.config or
// UnityPlayer.dll) before it starts and their boot.config is held to loopback (each rewrite is logged), and while it
// runs, a watch refuses (kills, own descendants only) any Unity player process whose boot.config is not loopback.
const SCAN_SKIP = /^(node_modules|Library|\.git|\.vendor-cache|\.asset-sources|\.tools|test-results|__pycache__)$/i;
const SCRIPT_EXT = /\.(bat|cmd|ps1|sh|mjs|cjs|js|py|vbs)$/i;
const pathExt = (env = process.env) => ['', ...String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)];

/** Path-like tokens of a command word: the word itself and the quoted / space-separated pieces inside a -c or -e string. */
export function pathTokens(word) {
  const text = String(word ?? '');
  const out = new Set([text]);
  for (const piece of text.split(/["'`\s;&|(),=<>]+/)) if (piece && /[\\/]|^[A-Za-z]:|\./.test(piece)) out.add(piece);
  return [...out].filter(token => token.length > 0 && token.length < 520);
}

/**
 * Existing files and folders a token can name, resolved against `dirs` the way cmd would (the name as given, then each
 * PATHEXT extension appended: 'build/OpenCity' runs build/OpenCity.exe).
 */
export function resolveToken(token, dirs, { exists = existsSync, env = process.env } = {}) {
  const bases = isAbsolute(token) ? [token] : dirs.map(dir => resolve(dir, token));
  const hits = new Set();
  for (const base of bases) for (const ext of pathExt(env)) if (exists(base + ext)) hits.add(base + ext);
  return [...hits];
}

/** The boot.config files of the Unity players under `dir` (depth levels, at most maxDirs folders, never dependencies). */
export function findBootConfigs(dir, { depth = 3, maxDirs = 3000, deadlineMs = 4000, read = readdirSync } = {}) {
  const found = new Set();
  const deadline = Date.now() + deadlineMs;
  let seen = 0;
  const walk = (folder, level) => {
    if (seen++ >= maxDirs || Date.now() > deadline) return;
    let entries;
    try { entries = read(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (/_Data$/i.test(entry.name)) {
        const file = join(folder, entry.name, 'boot.config');
        if (existsSync(file)) found.add(file);
      }
      if (level < depth && !SCAN_SKIP.test(entry.name) && !/_Data$/i.test(entry.name)) walk(join(folder, entry.name), level + 1);
    }
  };
  walk(dir, 0);
  return [...found];
}

/**
 * Every folder the steps name: each path-like word (also inside a -c / -e string), resolved with PATHEXT against `dirs`,
 * as its folder (a file) or itself (a folder); a script (.bat, .ps1, .mjs ...) is read once and the paths inside it count too.
 */
export function stepFolders(steps, dirs, { exists = existsSync, env = process.env, readText = file => readFileSync(file, 'utf8') } = {}) {
  const folders = new Set();
  const take = (token, base, readScripts) => {
    for (const hit of resolveToken(token, base, { exists, env })) {
      let isDir = false;
      try { isDir = statSync(hit).isDirectory(); } catch { /* a stub in a test */ }
      folders.add(isDir ? hit : dirname(hit));
      if (readScripts && !isDir && SCRIPT_EXT.test(hit)) {
        let text = '';
        try { if (statSync(hit).size < 300_000) text = readText(hit); } catch { /* unreadable */ }
        for (const piece of text.split(/\r?\n/)) for (const inner of pathTokens(piece)) take(inner, [dirname(hit), ...base], false);
      }
    }
  };
  for (const step of steps) for (const word of step) for (const token of pathTokens(word)) take(token, dirs, true);
  return [...folders];
}

/**
 * Before a local step starts: holds every Unity player boot.config under the folders the steps name to loopback.
 * Returns { rewrites: [file], problems: [string] }; `log` is told about every rewrite.
 */
export function guardStepFolders(steps, dirs, { log = () => {}, guard = guardBootFile, ...rest } = {}) {
  const rewrites = [];
  const problems = [];
  for (const folder of stepFolders(steps, dirs, rest)) {
    for (const file of findBootConfigs(folder)) {
      const result = guard(file);
      if (result.patched) { rewrites.push(file); log(`development player: ${file} rewritten to 127.0.0.1 only (player connection, no multicast, no debugger)`); }
      else if (result.problem) problems.push(`${file}: ${result.problem}`);
    }
  }
  return { rewrites, problems };
}

/** Processes with their executable path: [{ pid, ppid, started, exe }] (Windows: one CIM query; Linux: /proc). [] when unknown. */
export function listProcessPaths({ platform = process.platform } = {}) {
  try {
    if (platform === 'win32') {
      const script = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath | ForEach-Object { $c = 0; if ($_.CreationDate) { $c = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; \"$($_.ProcessId)|$($_.ParentProcessId)|$c|$($_.ExecutablePath)\" }";
      const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
      return String(run.stdout ?? '').split(/\r?\n/).map(line => line.trim().split('|')).filter(parts => parts.length >= 4 && Number(parts[0]) > 0)
        .map(([pid, ppid, started, ...exe]) => ({ pid: Number(pid), ppid: Number(ppid), started: Number(started), exe: exe.join('|') }));
    }
    if (platform === 'linux') {
      const boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))[1]) * 1000;
      return readdirSync('/proc').filter(name => /^\d+$/.test(name)).flatMap(name => {
        try {
          const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
          const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
          return [{ pid: Number(name), ppid: Number(fields[1]), started: boot + Number(fields[19]) * 10, exe: readlinkSync(`/proc/${name}/exe`) }];
        } catch { return []; }
      });
    }
  } catch { /* unknown */ }
  return [];
}

/** listProcessPaths without blocking the caller's event loop (a Windows query takes 2-4 s on a busy PC). */
export function listProcessPathsAsync({ platform = process.platform, signal } = {}) {
  if (platform !== 'win32') return Promise.resolve(listProcessPaths({ platform }));
  const script = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath | ForEach-Object { $c = 0; if ($_.CreationDate) { $c = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; \"$($_.ProcessId)|$($_.ParentProcessId)|$c|$($_.ExecutablePath)\" }";
  return new Promise(done => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 << 20, signal }, (error, stdout) => {
      done(String(stdout ?? '').split(/\r?\n/).map(line => line.trim().split('|')).filter(parts => parts.length >= 4 && Number(parts[0]) > 0)
        .map(([pid, ppid, started, ...exe]) => ({ pid: Number(pid), ppid: Number(ppid), started: Number(started), exe: exe.join('|') })));
    });
  });
}

/** The boot.config of the Unity player whose executable is `exe` (a *_Data folder next to it with a boot.config), or null. */
export function playerBootOf(exe, { exists = existsSync, readNames = dir => readdirSync(dir) } = {}) {
  if (!exe) return null;
  const folder = dirname(exe);
  const own = join(folder, `${basename(exe).replace(/\.(exe|x86_64)$/i, '')}_Data`, 'boot.config');
  if (exists(own)) return own;
  try {
    if (!exists(join(folder, 'UnityPlayer.dll'))) return null;
    for (const name of readNames(folder)) if (/_Data$/i.test(name) && exists(join(folder, name, 'boot.config'))) return join(folder, name, 'boot.config');
  } catch { /* unreadable */ }
  return null;
}

/**
 * Process watch for one step's tree: `check()` lists the descendants of `rootPid` (started at or after `sinceMs`) and
 * stops each one that is a Unity player whose boot.config is not loopback (its boot.config is rewritten too, so the next
 * start is safe). Only the step's own descendants are ever stopped. Returns the offenders: [{ pid, exe, boot, problem }].
 */
export async function checkPlayers(rootPid, sinceMs, { signal, list = listProcessPathsAsync, stop = () => {}, guard = guardBootFile, bootOf = playerBootOf, log = () => {} } = {}) {
  const procs = await list({ signal });
  const offenders = [];
  for (const pid of descendantPids(procs, rootPid, sinceMs)) {
    const proc = procs.find(each => each.pid === pid);
    const boot = bootOf(proc?.exe);
    if (!boot) continue;
    let text = '';
    try { text = readFileSync(boot, 'utf8'); } catch { /* unreadable: treated as unsafe below */ }
    const problem = text ? bootProblem(text) : `cannot read ${boot}`;
    if (!problem) continue;
    stop(pid);
    const fixed = guard(boot);
    offenders.push({ pid, exe: proc.exe, boot, problem });
    log(`REFUSED: Unity player ${proc.exe} (pid ${pid}) was started with a boot.config that is not loopback (${problem}); stopped${fixed.patched ? ', boot.config rewritten to 127.0.0.1' : ''}`);
  }
  return offenders;
}

/**
 * Why a player step's arguments would open the player (or a debugger) to the network, or null: boot.config keys given
 * on the command line (-player-connection-*, -wait-for-managed-debugger) and debugger agents are refused.
 */
export function playerArgsProblem(argv = []) {
  const bad = argv.map(String).filter(word => /(^|[\s"'])-{1,2}(player-connection-|wait-for-managed-debugger|debugger-agent|monoProfiler)/i.test(word));
  return bad.length ? `player arguments ${bad.join(' ')} would open the player connection or a debugger to the network (not allowed here)` : null;
}
