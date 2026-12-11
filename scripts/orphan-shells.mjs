#!/usr/bin/env node
// orphan-shells: finds (and with --kill ends) agents' Git Bash loops whose agent is gone. An agent's background shell
// (`until ...; do sleep 20; done`, `nohup bash x.sh &`) outlives the Claude or Codex session that started it when that
// session exits. Such a bash.exe has no console of its own left, so every console program it starts (sleep.exe, grep,
// a subshell) gets a NEW console from Windows: MSYS hides it through cygwin-console-helper.exe, but the console window
// is often shown for a moment first, and it takes the foreground from the user (focus-guard round 4, 2026-12-11: a
// u7b loop orphaned at 07:49 still forked `sleep 20` ten hours later, waiting for a log line that never came).
//
// Lane rule (docs/GPU_FARM.md "No long-lived shell loops"): no `&`, `nohup` or `until ...; do sleep` loops in agent
// shells; wait with the agent's own tracked background task (run_in_background, Monitor) or a node script.
//
// A shell counts as an orphan when all of these hold:
//   - it is bash.exe or sh.exe;
//   - its Windows parent has exited (no process with that pid, or one created after it: the pid was reused);
//   - its command line points into the Claude scratchpad (%TEMP%/claude/...), an agent shell snapshot (~/.claude/...)
//     or a worktree under the projects directory (--scope; default: the folder that holds this OpenCity checkout);
//   - it is older than --min-age-min (default 180).
// It is killed (--kill: taskkill /T /F on that pid, which ends its children) only when its whole process tree is Git's
// MSYS programs (bash, sleep, grep, ...) and their console hosts: a tree that runs node, Unity, Chrome or anything else
// is a job someone may still want, so it is reported and left alone.
//
//   node scripts/orphan-shells.mjs [--kill] [--min-age-min=180] [--scope=<dir>]... [--json]
//   node scripts/orphan-shells.mjs --install [--every-min=10] [--min-age-min=180]   a hidden scheduled task (wscript, no window)
//   node scripts/orphan-shells.mjs --uninstall
// Every kill (and every orphan left alone) is logged to ~/.opencity/orphan-shells/log.jsonl. Exit 0; 2 bad arguments.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TASK_NAME = 'OpenCity orphan shells';
export const HOME_DIR = join(homedir(), '.opencity', 'orphan-shells');
const SHELLS = /^(bash|sh)\.exe$/i;

/** A path or command line in one comparable form: forward slashes, MSYS `/c/...` as `c:/...`, lower case. */
export const norm = text => String(text ?? '').split('\\').join('/').replace(/(^|[\s"'=:;(])\/([a-z])\//gi, (m, pre, drive) => `${pre}${drive}:/`).toLowerCase();

/**
 * The places an agent's shell runs from: the Claude scratchpad root, the agent shell snapshots, and the projects
 * directory (the parent of the OpenCity checkout this script sits in, or of the main checkout for a worktree).
 */
export function defaultScopes({ here = dirname(dirname(fileURLToPath(import.meta.url))), tmp = tmpdir(), home = homedir() } = {}) {
  const repo = norm(here).replace(/\/test-results\/[^/]+\/?$/, '').replace(/\/+$/, '');
  return [join(tmp, 'claude'), join(home, '.claude'), join(home, '.codex'), dirname(repo)].map(norm).map(path => path.replace(/\/*$/, '/'));
}

/**
 * The orphaned agent shells in a process list ([{ pid, ppid, name, path, cmd, created (ms) }]): returns
 * [{ pid, ageMin, cmd, tree: [processes], killable, why }] for each orphan root in scope, oldest first.
 */
export function findOrphans(procs, { now = Date.now(), minAgeMin = 180, scopes = defaultScopes() } = {}) {
  const byPid = new Map(procs.map(proc => [proc.pid, proc]));
  const children = new Map();
  for (const proc of procs) {
    const parent = byPid.get(proc.ppid);
    if (parent && parent.created <= proc.created) (children.get(parent.pid) ?? children.set(parent.pid, []).get(parent.pid)).push(proc);
  }
  const tree = root => { const out = []; const walk = proc => { out.push(proc); for (const child of children.get(proc.pid) ?? []) walk(child); }; walk(root); return out; };
  const msys = proc => /\/git\/(usr\/)?bin\//.test(norm(proc.path)) || /^conhost\.exe$/i.test(proc.name);
  const found = [];
  for (const proc of procs) {
    if (!SHELLS.test(proc.name ?? '')) continue;
    const parent = byPid.get(proc.ppid);
    if (parent && parent.created <= proc.created) continue; // its parent lives
    const cmd = norm(proc.cmd);
    if (!scopes.some(scope => cmd.includes(scope))) continue;
    const ageMin = Math.round((now - proc.created) / 6000) / 10;
    const members = tree(proc);
    const foreign = members.filter(member => !msys(member));
    const old = ageMin >= minAgeMin;
    found.push({ pid: proc.pid, ppid: proc.ppid, ageMin, created: proc.created, cmd: String(proc.cmd ?? '').slice(0, 300), tree: members.map(m => `${m.pid}:${m.name}`),
      killable: old && foreign.length === 0,
      why: !old ? `younger than ${minAgeMin} min` : foreign.length ? `its tree runs ${[...new Set(foreign.map(m => m.name))].join(', ')} (a job: left alone)` : 'orphaned Git Bash loop' });
  }
  return found.sort((a, b) => a.created - b.created);
}

/** This machine's processes, from one hidden PowerShell CIM query. */
export function listProcesses() {
  const script = 'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; '
    + 'name = $_.Name; path = $_.ExecutablePath; cmd = $_.CommandLine; created = if ($_.CreationDate) { [long]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 } } } '
    + '| ConvertTo-Json -Compress -Depth 2';
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 26, timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out);
}

const log = record => {
  try { mkdirSync(HOME_DIR, { recursive: true }); appendFileSync(join(HOME_DIR, 'log.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`); } catch { /* best effort */ }
};

/** Ends one orphan's tree (taskkill /T /F): returns taskkill's exit code. */
export function killTree(pid) {
  return spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 60_000 }).status ?? 1;
}

/** One sweep: lists, judges, kills the killable ones when `kill`. Returns the orphans found (with `killed`). */
export function sweep({ kill = false, minAgeMin = 180, scopes = defaultScopes(), procs = listProcesses(), now = Date.now(), end = killTree, record = log } = {}) {
  const orphans = findOrphans(procs, { now, minAgeMin, scopes });
  for (const orphan of orphans) {
    if (kill && orphan.killable) orphan.killed = end(orphan.pid) === 0;
    record({ pid: orphan.pid, ageMin: orphan.ageMin, tree: orphan.tree, killable: orphan.killable, killed: orphan.killed ?? false, why: orphan.why, cmd: orphan.cmd });
  }
  return orphans;
}

/** The VBScript the scheduled task runs: wscript has no window, and it starts node hidden (window style 0). */
export const launcherVbs = (node, script, args) => `' OpenCity orphan-shells sweep (scripts/orphan-shells.mjs --install). Runs node hidden: no window, no focus change.\r\n`
  + `CreateObject("WScript.Shell").Run """${node}"" ""${script}"" ${args}", 0, True\r\n`;

function install({ everyMin = 10, minAgeMin = 180 } = {}) {
  mkdirSync(HOME_DIR, { recursive: true });
  // A copy outside any worktree (this file imports node built-ins only), so removing a worktree never breaks the task.
  const script = join(HOME_DIR, 'orphan-shells.mjs');
  copyFileSync(fileURLToPath(import.meta.url), script);
  const vbs = join(HOME_DIR, 'run.vbs');
  writeFileSync(vbs, launcherVbs(process.execPath, script, `--kill --min-age-min=${minAgeMin} ${defaultScopes().map(scope => `--scope=${scope}`).join(' ')}`));
  const result = spawnSync('schtasks.exe', ['/Create', '/F', '/TN', TASK_NAME, '/SC', 'MINUTE', '/MO', String(everyMin), '/TR', `wscript.exe //B //Nologo "${vbs}"`],
    { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  console.log((result.stdout || result.stderr || '').trim());
  return result.status ?? 1;
}

function uninstall() {
  const result = spawnSync('schtasks.exe', ['/Delete', '/F', '/TN', TASK_NAME], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  console.log((result.stdout || result.stderr || '').trim());
  rmSync(join(HOME_DIR, 'run.vbs'), { force: true });
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const flag = name => argv.includes(`--${name}`);
  const value = (name, fallback) => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const scopes = argv.filter(arg => arg.startsWith('--scope=')).map(arg => norm(resolve(arg.slice(8))).replace(/\/*$/, '/'));
  const minAgeMin = Number(value('min-age-min', 180));
  if (process.platform !== 'win32') { console.error('orphan-shells: Windows only'); process.exit(0); }
  if (!Number.isFinite(minAgeMin) || minAgeMin < 0) { console.error('orphan-shells: --min-age-min=<minutes>'); process.exit(2); }
  if (flag('install')) process.exit(install({ everyMin: Number(value('every-min', 10)), minAgeMin }));
  if (flag('uninstall')) process.exit(uninstall());
  const orphans = sweep({ kill: flag('kill'), minAgeMin, scopes: scopes.length ? scopes : defaultScopes() });
  if (flag('json')) console.log(JSON.stringify(orphans, null, 2));
  else if (!orphans.length) console.log('orphan-shells: no orphaned agent shell');
  else for (const orphan of orphans) {
    console.log(`orphan-shells: pid ${orphan.pid} (${orphan.ageMin} min, parent ${orphan.ppid} gone): ${orphan.killed ? 'KILLED' : orphan.killable ? 'would kill (--kill)' : 'left alone'}: ${orphan.why}; tree ${orphan.tree.join(' ')}\n  ${orphan.cmd}`);
  }
}
