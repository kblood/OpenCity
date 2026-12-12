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
//   - it is older than --min-age-min (default 15; launcher v5: an orphan forks a console every few seconds, 180 min
//     of that was too long).
// It is killed (--kill: taskkill /T /F on that pid, which ends its children) only when its whole process tree is Git's
// MSYS programs (bash, sleep, grep, ...) and their console hosts: a tree that runs node, Unity, Chrome or anything else
// is a job someone may still want, so it is reported and left alone.
//
// With --kill each sweep also retires the pre-v5 GPU lock names (.build-lock, .build-lock-v4) in separate OpenCity
// clones and worktrees under the projects directory (any depth, bounded: findClones; launcher v6): launcher v5 queues in
// ~/.opencity/locks, and a never-fetched clone running old code would otherwise take its own old lock and start a job
// on the user's desktop. A name is turned into a plain file (old code then fails with ENOTDIR before it starts
// anything) only when it is absent or an abandoned lock (empty, or every owner pid gone); a held one is left for the
// next sweep.
//
//   node scripts/orphan-shells.mjs [--kill] [--min-age-min=15] [--scope=<dir>]... [--json]
//   node scripts/orphan-shells.mjs --install [--every-min=5] [--min-age-min=15]   a hidden scheduled task (wscript, no window)
//   node scripts/orphan-shells.mjs --uninstall
// Every kill (and every orphan left alone) is logged to ~/.opencity/orphan-shells/log.jsonl. Exit 0; 2 bad arguments.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TASK_NAME = 'OpenCity orphan shells';
export const HOME_DIR = join(homedir(), '.opencity', 'orphan-shells');
export const MIN_AGE_MIN = 15;
export const EVERY_MIN = 5;
const SHELLS = /^(bash|sh)\.exe$/i;
// Kept in step with scripts/build-lock.mjs RETIRED_LOCKS (this file imports node built-ins only: the task runs a copy).
export const OLD_LOCKS = ['.build-lock', '.build-lock-v4'];
const OLD_LOCK_TEXT = 'RETIRED (scripts/orphan-shells.mjs): this PC\'s GPU lock is ~/.opencity/locks (launcher v5+). This clone runs '
  + 'out-of-date code: git fetch and rebase it on origin/master, then use its own scripts/gpu-run.mjs (docs/GPU_FARM.md).\n';

/** A path or command line in one comparable form: forward slashes, MSYS `/c/...` as `c:/...`, lower case. */
export const norm = text => String(text ?? '').split('\\').join('/').replace(/(^|[\s"'=:;(])\/([a-z])\//gi, (m, pre, drive) => `${pre}${drive}:/`).toLowerCase();

/** The projects directory: the folder that holds the OpenCity checkout this script sits in (its main checkout for a worktree). */
export const projectsDir = (here = dirname(dirname(fileURLToPath(import.meta.url)))) => dirname(resolve(here).replace(/[\\/]test-results[\\/][^\\/]+[\\/]?$/, ''));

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
export function findOrphans(procs, { now = Date.now(), minAgeMin = MIN_AGE_MIN, scopes = defaultScopes() } = {}) {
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

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Folders a clone search never enters: dependencies, Unity caches, git internals, vendored copies, build output. */
const SKIP_DIRS = /^(node_modules|Library|Logs|obj|dist|build|Builds|\.git|\.vendor-cache|\.asset-sources|\.tools|__pycache__|renders?|screenshots?|shots|frames|captures|evidence)$/i;

/**
 * Every OpenCity clone and worktree under `projects` (a folder with scripts/build-lock.mjs and a `.git`, a directory or a
 * linked worktree's file), at any depth up to `depth`, bounded: at most `maxDirs` folders read and `budgetMs` spent, never
 * inside node_modules, Library, .git, .vendor-cache, build output, render / screenshot folders or a Unity project (ProjectSettings);
 * test-results/ IS searched (round 7: separate clones, not only worktrees, live there).
 * A clone is not entered (but its test-results/ is searched, three levels deep); its linked worktrees (also those under its test-results/) come from its .git/worktrees/<n>/gitdir
 * files, so no git process runs. Old code in any of them could still take its own lock and start a job on the user's desktop
 * (round 6: four clones deeper than two levels did; round 7: one at level 7, and clones under test-results/).
 */
export function findClones(projects, { depth = 10, maxDirs = 40_000, budgetMs = 15_000, now = () => Date.now() } = {}) {
  const found = new Set();
  const isClone = dir => existsSync(join(dir, '.git')) && existsSync(join(dir, 'scripts', 'build-lock.mjs'));
  const deadline = now() + budgetMs;
  let read = 0;
  const worktrees = clone => {
    const base = join(clone, '.git', 'worktrees');
    let names;
    try { names = readdirSync(base); } catch { return; }
    for (const name of names) {
      try {
        const gitFile = readFileSync(join(base, name, 'gitdir'), 'utf8').trim();
        const dir = resolve(dirname(gitFile.replace(/^﻿/, '')));
        if (isClone(dir)) found.add(dir);
      } catch { /* a pruned worktree */ }
    }
  };
  const walk = (dir, level, limit = depth) => {
    if (read >= maxDirs || now() > deadline) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); read++; } catch { return; }
    if (isClone(dir)) {
      found.add(dir);
      if (entries.some(entry => entry.name === '.git' && entry.isDirectory())) worktrees(dir);
      // A clone is not entered, except its test-results/: separate clones (not worktrees) live there too (round 7).
      if (level < depth && entries.some(entry => entry.name === 'test-results' && entry.isDirectory())) walk(join(dir, 'test-results'), level + 1, Math.min(depth, level + 3));
      return;
    }
    // Not entered: a Unity project, another repository (it has its own .git and no OpenCity launcher), and below `depth`.
    if (level >= limit || entries.some(entry => entry.name === 'ProjectSettings' || (level > 0 && entry.name === '.git'))) return;
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.test(entry.name)) continue;
      walk(join(dir, entry.name), level + 1, limit);
    }
  };
  walk(projects, 0);
  return [...found];
}

/**
 * Turns each old lock name in `base` into a plain file when it is absent or abandoned (an empty directory older than
 * a minute, or one whose owner files all name exited pids). Returns [{ name, state }]: state retired | file | held.
 */
export function retireCloneLocks(base, { names = OLD_LOCKS, isAlive = alive, now = Date.now() } = {}) {
  const out = [];
  for (const name of names) {
    const path = join(base, name);
    let stat = null;
    try { stat = statSync(path); } catch { /* absent */ }
    if (stat?.isFile()) { out.push({ name, state: 'file' }); continue; }
    if (stat) {
      let entries = [];
      try { entries = readdirSync(path); } catch { out.push({ name, state: 'held' }); continue; }
      const owners = entries.map(entry => /^owner-(\d+)-/.exec(entry));
      const abandoned = entries.length === 0 ? now - stat.mtimeMs > 60_000 : owners.every(Boolean) && owners.every(match => !isAlive(Number(match[1])));
      if (!abandoned) { out.push({ name, state: 'held' }); continue; }
      try { rmSync(path, { recursive: true, force: true }); } catch { out.push({ name, state: 'held' }); continue; }
    }
    try { writeFileSync(path, OLD_LOCK_TEXT, { flag: 'wx' }); out.push({ name, state: 'retired' }); }
    catch { out.push({ name, state: 'held' }); } // an old client took the name a moment ago: next sweep
  }
  return out;
}

/** One sweep: lists, judges, kills the killable ones when `kill`. Returns the orphans found (with `killed`). */
export function sweep({ kill = false, minAgeMin = MIN_AGE_MIN, scopes = defaultScopes(), procs = listProcesses(), now = Date.now(), end = killTree, record = log } = {}) {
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

function install({ everyMin = EVERY_MIN, minAgeMin = MIN_AGE_MIN, projects = projectsDir() } = {}) {
  mkdirSync(HOME_DIR, { recursive: true });
  // A copy outside any worktree (this file imports node built-ins only), so removing a worktree never breaks the task.
  const script = join(HOME_DIR, 'orphan-shells.mjs');
  copyFileSync(fileURLToPath(import.meta.url), script);
  const vbs = join(HOME_DIR, 'run.vbs');
  writeFileSync(vbs, launcherVbs(process.execPath, script, `--kill --min-age-min=${minAgeMin} --projects=""${projects}"" ${defaultScopes().map(scope => `--scope=${scope}`).join(' ')}`));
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
  const minAgeMin = Number(value('min-age-min', MIN_AGE_MIN));
  const projects = value('projects', projectsDir()).replace(/^"|"$/g, '');
  if (process.platform !== 'win32') { console.error('orphan-shells: Windows only'); process.exit(0); }
  if (!Number.isFinite(minAgeMin) || minAgeMin < 0) { console.error('orphan-shells: --min-age-min=<minutes>'); process.exit(2); }
  if (flag('install')) process.exit(install({ everyMin: Number(value('every-min', EVERY_MIN)), minAgeMin, projects }));
  if (flag('uninstall')) process.exit(uninstall());
  const orphans = sweep({ kill: flag('kill'), minAgeMin, scopes: scopes.length ? scopes : defaultScopes() });
  // Launcher v5: the old lock names in separate clones become files (a never-fetched clone cannot take them).
  const locks = flag('kill') ? findClones(projects).map(clone => ({ clone, names: retireCloneLocks(clone) })) : [];
  for (const { clone, names } of locks) for (const { name, state } of names) if (state !== 'file') log({ clone, lock: name, state });
  if (flag('json')) console.log(JSON.stringify({ orphans, locks }, null, 2));
  else if (!orphans.length) console.log('orphan-shells: no orphaned agent shell');
  else for (const orphan of orphans) {
    console.log(`orphan-shells: pid ${orphan.pid} (${orphan.ageMin} min, parent ${orphan.ppid} gone): ${orphan.killed ? 'KILLED' : orphan.killable ? 'would kill (--kill)' : 'left alone'}: ${orphan.why}; tree ${orphan.tree.join(' ')}\n  ${orphan.cmd}`);
  }
}
