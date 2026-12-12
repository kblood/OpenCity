import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { EVERY_MIN, MIN_AGE_MIN, defaultScopes, findClones, findOrphans, launcherVbs, norm, projectsDir, retireCloneLocks, sweep } from '../scripts/orphan-shells.mjs';
import { LAUNCHER_VERSION } from '../scripts/lib/launcher-version.mjs';

const MIN = 60_000;
const now = 1_800_000_000_000;
const GIT = 'C:\\Program Files\\Git\\usr\\bin\\';
const scopes = defaultScopes({ here: 'C:/Projects/OpenCity/test-results/lane', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp', home: 'C:\\Users\\u' });

const proc = (pid, ppid, name, created, extra = {}) => ({ pid, ppid, name, path: `${GIT}${name}`, cmd: `"${GIT}${name}"`, created, ...extra });

test('orphan-shells: scopes and command lines compare in one form (MSYS /c/ paths, backslashes, case)', () => {
  assert.deepEqual(scopes, ['c:/users/u/appdata/local/temp/claude/', 'c:/users/u/.claude/', 'c:/users/u/.codex/', 'c:/projects/']);
  assert.equal(norm('"C:\\Program Files\\Git\\usr\\bin\\bash.exe" /c/Users/U/AppData/Local/Temp/claude/x.sh'),
    '"c:/program files/git/usr/bin/bash.exe" c:/users/u/appdata/local/temp/claude/x.sh');
});

test('orphan-shells: an old Git Bash loop whose agent exited is killable; live, young, foreign and busy shells are not', () => {
  const loop = '/c/Users/u/AppData/Local/Temp/claude/s1/scratchpad/wait.sh';
  const procs = [
    proc(10, 1, 'claude.exe', now - 600 * MIN, { path: 'C:\\x\\claude.exe' }),
    // A tracked background task: its claude.exe parent lives.
    proc(20, 10, 'bash.exe', now - 300 * MIN, { cmd: `bash.exe -c "source /c/Users/u/.claude/shell-snapshots/s.sh && sleep 5"` }),
    // The orphan: parent 99 is gone, a sleep running under it.
    proc(30, 99, 'bash.exe', now - 600 * MIN, { cmd: `"${GIT}bash.exe" ${loop}` }),
    proc(31, 30, 'sleep.exe', now - 0.2 * MIN),
    // Parent pid 10 reused by a process created after this shell: an orphan too, but too young.
    proc(40, 10, 'bash.exe', now - 700 * MIN, { cmd: `"${GIT}bash.exe" ${loop}` }),
    // An orphan running a real job (node): reported, never killed.
    proc(50, 98, 'bash.exe', now - 900 * MIN, { cmd: `"${GIT}bash.exe" /c/Projects/OpenCity/test-results/lane/bench.sh` }),
    proc(51, 50, 'node.exe', now - 899 * MIN, { path: 'C:\\Program Files\\nodejs\\node.exe' }),
    // The user's own shell outside our scopes: ignored.
    proc(60, 97, 'bash.exe', now - 900 * MIN, { cmd: `"${GIT}bash.exe" --login -i` }),
  ];
  const found = findOrphans(procs, { now, minAgeMin: 180, scopes });
  assert.deepEqual(found.map(orphan => orphan.pid), [50, 40, 30], 'oldest first; 20 (live parent) and 60 (out of scope) are not orphans of ours');
  const byPid = Object.fromEntries(found.map(orphan => [orphan.pid, orphan]));
  assert.equal(byPid[30].killable, true);
  assert.deepEqual(byPid[30].tree, ['30:bash.exe', '31:sleep.exe']);
  assert.equal(byPid[40].killable, true, 'pid 10 belongs to a newer process: the shell is orphaned');
  assert.equal(byPid[50].killable, false);
  assert.match(byPid[50].why, /node\.exe \(a job: left alone\)/);
  assert.equal(findOrphans(procs, { now, minAgeMin: 650, scopes }).find(orphan => orphan.pid === 30).killable, false, 'younger than the limit');
  // sweep kills only the killable ones.
  const killed = [];
  const swept = sweep({ kill: true, minAgeMin: 180, scopes, procs, now, end: pid => { killed.push(pid); return 0; }, record: () => {} });
  assert.deepEqual(killed.sort(), [30, 40]);
  assert.equal(swept.find(orphan => orphan.pid === 30).killed, true);
  assert.deepEqual(sweep({ kill: false, minAgeMin: 180, scopes, procs, now, end: () => assert.fail('report only'), record: () => {} }).filter(o => o.killed).length, 0);
});

test('orphan-shells: the scheduled task runs node through wscript with a hidden window', () => {
  const vbs = launcherVbs('C:\\node\\node.exe', 'C:\\h\\orphan-shells.mjs', '--kill');
  assert.match(vbs, /\.Run """C:\\node\\node\.exe"" ""C:\\h\\orphan-shells\.mjs"" --kill", 0, True/);
});

test('orphan-shells (launcher v5): an orphan is ended after 15 min, swept every 5 min', () => {
  assert.equal(MIN_AGE_MIN, 15);
  assert.equal(EVERY_MIN, 5);
  const procs = [proc(30, 99, 'bash.exe', now - 16 * MIN, { cmd: `"${GIT}bash.exe" /c/Users/u/AppData/Local/Temp/claude/s1/scratchpad/wait.sh` }),
    proc(31, 30, 'sleep.exe', now - 0.1 * MIN)];
  assert.equal(findOrphans(procs, { now, scopes })[0].killable, true, '16 min: ended by default');
  assert.equal(findOrphans(procs, { now: now - 2 * MIN, scopes })[0].killable, false, '14 min: not yet');
  assert.equal(projectsDir('C:\\Projects\\OpenCity\\test-results\\lane'), 'C:\\Projects'.replace(/\\/g, sep));
});

test('orphan-shells (launcher v5): the old lock names in separate clones become files unless a live job holds one', () => {
  const projects = mkdtempSync(join(tmpdir(), 'orphan-clones-'));
  try {
    const clone = (path, gitFile = false) => {
      mkdirSync(join(path, 'scripts'), { recursive: true });
      writeFileSync(join(path, 'scripts', 'build-lock.mjs'), '');
      if (gitFile) writeFileSync(join(path, '.git'), 'gitdir: x\n'); else mkdirSync(join(path, '.git'));
      return path;
    };
    const a = clone(join(projects, 'OpenCity'));
    const b = clone(join(projects, 'temp', 'opencity-release'));
    const wt = clone(join(projects, 'temp', 'wt'), true); // a linked worktree: found too (old code may use its own folder)
    const deep = clone(join(projects, 'a', 'b', 'c', 'd', 'deep'));
    clone(join(projects, 'a', 'node_modules', 'x'));
    clone(join(projects, 'u', 'Library', 'x'));
    mkdirSync(join(projects, 'other-repo', '.git'), { recursive: true }); // another repository is not entered
    clone(join(projects, 'other-repo', 'sub'));
    clone(join(projects, 'v', '.vendor-cache', 'x'));
    mkdirSync(join(projects, 'node_modules', 'x', '.git'), { recursive: true });
    // a Unity project is not entered; a clone's worktree under its test-results comes from .git/worktrees
    mkdirSync(join(projects, 'unity', 'ProjectSettings'), { recursive: true });
    clone(join(projects, 'unity', 'inner'));
    const under = clone(join(a, 'test-results', 'wt-x'), true);
    mkdirSync(join(a, '.git', 'worktrees', 'wt-x'), { recursive: true });
    writeFileSync(join(a, '.git', 'worktrees', 'wt-x', 'gitdir'), `${join(under, '.git')}
`);
    // round 7: a level-7 clone, and a separate clone (not a worktree) under a clone's test-results/ (renders are not searched)
    const level7 = clone(join(projects, 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'deep7'));
    const sep1 = clone(join(a, 'test-results', 'standalone-clone'));
    clone(join(a, 'test-results', 'renders', 'x'));
    assert.deepEqual(findClones(projects).sort(), [a, b, wt, deep, under, level7, sep1].sort());
    assert.deepEqual(findClones(projects, { depth: 2 }).sort(), [a, b, wt, under].sort(), 'depth bounds the walk');
    assert.deepEqual(findClones(projects, { maxDirs: 1 }), [], 'bounded by folders read');
    assert.deepEqual(findClones(projects, { budgetMs: -1 }), [], 'bounded by time');
    // a: nothing there yet; b: a live v4 holder (this process) and an abandoned v3 lock (a dead pid).
    mkdirSync(join(b, '.build-lock-v4'));
    writeFileSync(join(b, '.build-lock-v4', `owner-${process.pid}-1-ab.json`), '{}');
    mkdirSync(join(b, '.build-lock'));
    writeFileSync(join(b, '.build-lock', 'owner-4000000-1-ab.json'), '{}');
    const isAlive = pid => pid === process.pid;
    assert.deepEqual(retireCloneLocks(a, { isAlive }), [{ name: '.build-lock', state: 'retired' }, { name: '.build-lock-v4', state: 'retired' }]);
    assert.deepEqual(retireCloneLocks(b, { isAlive }), [{ name: '.build-lock', state: 'retired' }, { name: '.build-lock-v4', state: 'held' }]);
    assert.equal(statSync(join(b, '.build-lock-v4')).isDirectory(), true, 'a live job keeps its lock until it ends');
    assert.throws(() => readdirSync(join(a, '.build-lock-v4')), { code: 'ENOTDIR' }, 'old code stops there before it starts anything');
    assert.match(readFileSync(join(a, '.build-lock-v4'), 'utf8'), /~\/\.opencity\/locks/);
    assert.deepEqual(retireCloneLocks(a, { isAlive }).map(entry => entry.state), ['file', 'file']);
    // An empty lock directory: a crash between mkdir and the owner write, or a client about to write; abandoned after a minute.
    rmSync(join(b, '.build-lock-v4'), { recursive: true });
    mkdirSync(join(b, '.build-lock-v4'));
    assert.equal(retireCloneLocks(b, { isAlive })[1].state, 'held');
    assert.equal(retireCloneLocks(b, { isAlive, now: Date.now() + 120_000 })[1].state, 'retired');
  } finally { rmSync(projects, { recursive: true, force: true }); }
});

test('focus guard round 7: a7g-locked and m1c-locked take the v5 lock and run their steps through hidden-steps', () => {
  for (const name of ['a7g-locked', 'm1c-locked']) {
    const source = readFileSync(new URL(`../scripts/${name}.mjs`, import.meta.url), 'utf8');
    assert.match(source, /acquirePatiently\(.*\{ launcher: LAUNCHER_VERSION \}\)/, `${name}: the launcher-versioned lock (v5 lockBase)`);
    assert.match(source, /hiddenStepsCommand/, `${name}: steps go through hidden-steps (loopback guard + watch)`);
    assert.doesNotMatch(source, /build-lock-v4|\.build-lock['"]/, `${name}: no old lock name`);
  }
  assert.equal(LAUNCHER_VERSION, 5);
});
