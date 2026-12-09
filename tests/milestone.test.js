// R5: scripts/milestone.mjs on throwaway git repos (a bare "origin" and a clone that plays the shared checkout).
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  chainOf, close, compareVersions, cut, decideLock, formatConflict, formatForward, forward, git, listMilestones, makeRepo,
  nextVersion, parseArgs, parseVersion, run, statusOf, tag,
} from '../scripts/milestone.mjs';
import { deployTarget, normalizeRemoteBase, parseGateOutput, planWatch, recordPath } from '../scripts/milestone-deploy.mjs';

for (const [key, value] of Object.entries({ GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.invalid' })) process.env[key] = value;

const lock = (gs, extra = {}) => JSON.stringify({ sources: { GameSystems: { commit: gs } }, extensions: { host: {}, ...extra } }, null, 2) + '\n';

/** origin.git + work (the shared checkout). master: README, vendor.lock.json, docs/milestones/master.txt = 0.3. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'oc-milestone-test-'));
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  git(dir, 'init', '--quiet', '--bare', '-b', 'master', origin);
  git(dir, 'clone', '--quiet', origin, work);
  git(work, 'config', 'core.autocrlf', 'false');
  const repo = makeRepo({ root: work, log: () => {} });
  const api = {
    dir, origin, work, repo,
    write(file, text) { mkdirSync(join(work, file, '..'), { recursive: true }); writeFileSync(join(work, file), text); },
    commit(file, text, message) { api.write(file, text); git(work, 'add', file); git(work, 'commit', '--quiet', '-m', message); return git(work, 'rev-parse', 'HEAD'); },
    branch(name, from) { git(work, 'checkout', '--quiet', '-B', name, from ?? 'HEAD'); },
    push(name) { git(work, 'push', '--quiet', 'origin', name); },
    tip: ref => git(work, 'rev-parse', `origin/${ref}`),
    remoteTip: ref => git(origin, 'rev-parse', ref),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
  api.commit('README.md', 'hello\n', 'initial');
  api.commit('vendor.lock.json', lock('a'.repeat(40)), 'lock');
  api.commit('docs/milestones/master.txt', '0.3\n', 'master is 0.3');
  api.push('master');
  api.branch('milestone/0.2');
  api.push('milestone/0.2');
  git(work, 'checkout', '--quiet', 'master');
  return api;
}

test('versions parse, compare and increment', () => {
  assert.deepEqual(parseVersion('0.12'), [0, 12]);
  assert.throws(() => parseVersion('0.2.1'), /bad milestone version/);
  assert.throws(() => parseVersion('v0.2'), /bad milestone version/);
  assert.ok(compareVersions('0.10', '0.9') > 0);
  assert.ok(compareVersions('0.2', '1.0') < 0);
  assert.equal(nextVersion('0.9'), '0.10');
  assert.deepEqual(parseArgs(['forward', '--dry-run', '--from', 'abc', 'x']).flags, { 'dry-run': true, from: 'abc' });
});

test('decideLock: keep the later lock unless the earlier one pins a newer GameSystems commit that includes it', () => {
  const dst = { sources: { GameSystems: { commit: 'b'.repeat(40) } }, extensions: { host: {}, parking: {} } };
  const srcSame = { sources: { GameSystems: { commit: 'b'.repeat(40) } }, extensions: { host: {} } };
  const srcNewer = { sources: { GameSystems: { commit: 'c'.repeat(40) } }, extensions: { host: {}, parking: {} } };
  const srcNewerLacking = { sources: { GameSystems: { commit: 'c'.repeat(40) } }, extensions: { host: {} } };
  const srcOlder = { sources: { GameSystems: { commit: 'a'.repeat(40) } }, extensions: { host: {} } };
  const known = (older, newer) => (a, b) => (a === older[0] && b === older[1]) || (a === newer[0] && b === newer[1]) || null;
  const chain = (ancestor, descendant) => (a, b) => a === ancestor && b === descendant;
  assert.equal(decideLock({ srcLock: srcSame, dstLock: dst, isAncestorInGameSystems: () => { throw new Error('not needed'); } }).action, 'keep-dst');
  assert.equal(decideLock({ srcLock: srcNewer, dstLock: dst, isAncestorInGameSystems: chain('b'.repeat(40), 'c'.repeat(40)) }).action, 'take-src');
  assert.equal(decideLock({ srcLock: srcNewerLacking, dstLock: dst, isAncestorInGameSystems: chain('b'.repeat(40), 'c'.repeat(40)) }).action, 'conflict');
  assert.equal(decideLock({ srcLock: srcOlder, dstLock: dst, isAncestorInGameSystems: chain('a'.repeat(40), 'b'.repeat(40)) }).action, 'keep-dst');
  assert.equal(decideLock({ srcLock: srcNewer, dstLock: dst, isAncestorInGameSystems: () => false }).action, 'conflict');
  assert.equal(decideLock({ srcLock: srcNewer, dstLock: dst, isAncestorInGameSystems: () => null }).action, 'conflict');
  assert.equal(decideLock({ srcLock: {}, dstLock: dst, isAncestorInGameSystems: known([], []) }).action, 'conflict');
});

test('status lists the open milestones, master last, and the pending forward merges', () => {
  const f = fixture();
  try {
    let status = statusOf(f.repo);
    assert.deepEqual(status.chain.map(node => node.branch), ['milestone/0.2', 'master']);
    assert.equal(status.chain[1].ver, '0.3');
    assert.deepEqual(status.pending, []);
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('fix.txt', 'fix\n', 'P1: a fix');
    f.push('milestone/0.2');
    status = statusOf(f.repo);
    assert.deepEqual(status.pending, [{ src: 'milestone/0.2', dst: 'master', commits: 1 }]);
    assert.equal(status.matrix[0][1], 1);
    assert.equal(status.matrix[1][0], 0);
  } finally { f.cleanup(); }
});

test('forward --dry-run reports the merge and changes nothing on origin or in the checkout', () => {
  const f = fixture();
  try {
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('fix.txt', 'fix\n', 'P1: a fix');
    f.push('milestone/0.2');
    git(f.work, 'checkout', '--quiet', 'master');
    f.commit('feature.txt', 'feature\n', 'W2: a feature');
    f.push('master');
    const headBefore = git(f.work, 'rev-parse', 'HEAD');
    const originBefore = f.remoteTip('master');
    const result = forward(f.repo, { dryRun: true });
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].kind, 'merge');
    assert.equal(result.steps[0].commits, 1);
    assert.deepEqual(result.pushed, []);
    assert.equal(f.remoteTip('master'), originBefore);
    assert.equal(git(f.work, 'rev-parse', 'HEAD'), headBefore, 'the shared checkout must not move');
    assert.equal(git(f.work, 'status', '--porcelain'), '', 'the shared checkout must stay clean');
    assert.equal(git(f.work, 'worktree', 'list').split('\n').length, 1, 'the temporary worktree must be gone');
    assert.match(formatForward(result), /dry run/);
  } finally { f.cleanup(); }
});

test('forward merges 0.2 into 0.3 into master, in order, with merge commits and no force', () => {
  const f = fixture();
  try {
    // 0.3 exists as a branch (master moved on to 0.4 is not needed: master stays the last link).
    git(f.work, 'checkout', '--quiet', '-B', 'milestone/0.3', 'master');
    f.commit('m3.txt', 'three\n', 'B9: three');
    f.push('milestone/0.3');
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('fix.txt', 'fix\n', 'P1: a fix');
    f.push('milestone/0.2');
    git(f.work, 'checkout', '--quiet', 'master');
    f.commit('m4.txt', 'four\n', 'R4: four');
    f.push('master');
    const result = forward(f.repo);
    assert.equal(result.conflict, null);
    assert.deepEqual(result.steps.map(step => `${step.src}>${step.dst}:${step.kind}`), ['milestone/0.2>milestone/0.3:merge', 'milestone/0.3>master:merge']);
    assert.equal(result.pushed.length, 2);
    for (const branch of ['milestone/0.3', 'master']) {
      const contains = (a, b) => run(f.origin, ['merge-base', '--is-ancestor', a, b]).status === 0;
      assert.ok(contains(f.remoteTip('milestone/0.2'), f.remoteTip(branch)), `${branch} contains the 0.2 fix`);
    }
    assert.ok(run(f.origin, ['merge-base', '--is-ancestor', f.remoteTip('milestone/0.3'), f.remoteTip('master')]).status === 0);
    assert.equal(git(f.origin, 'rev-list', '--parents', '-n', '1', 'master').split(' ').length, 3, 'master tip is a merge commit');
    assert.deepEqual(statusOf(f.repo).pending, []);
    assert.equal(forward(f.repo).steps.every(step => step.kind === 'up-to-date'), true, 'a second run has nothing to do');
  } finally { f.cleanup(); }
});

test('forward fast-forwards when the later branch has nothing of its own', () => {
  const f = fixture();
  try {
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    const sha = f.commit('fix.txt', 'fix\n', 'P1: a fix');
    f.push('milestone/0.2');
    const result = forward(f.repo);
    assert.equal(result.steps[0].kind, 'fast-forward');
    assert.equal(f.remoteTip('master'), sha);
  } finally { f.cleanup(); }
});

test('a conflict stops the run, names files and authors, and leaves origin and the checkout untouched', () => {
  const f = fixture();
  try {
    git(f.work, 'checkout', '--quiet', '-B', 'milestone/0.3', 'master');
    f.commit('m3.txt', 'three\n', 'B9: three');
    f.push('milestone/0.3');
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('fix.txt', 'fix\n', 'P1: a fix'); // lands cleanly in 0.3
    f.commit('shared.txt', 'from 0.2\n', 'P1: shared, the 0.2 way');
    f.push('milestone/0.2');
    git(f.work, 'checkout', '--quiet', 'master');
    f.commit('shared.txt', 'from master\n', 'T2: shared, the master way');
    f.push('master');
    git(f.work, 'checkout', '--quiet', 'milestone/0.3');
    f.commit('shared.txt', 'from 0.3\n', 'B9: shared on 0.3'); // 0.3 conflicts with 0.2
    f.push('milestone/0.3');
    git(f.work, 'checkout', '--quiet', 'master');
    const before = { master: f.remoteTip('master'), m3: f.remoteTip('milestone/0.3'), m2: f.remoteTip('milestone/0.2') };
    const result = forward(f.repo);
    assert.ok(result.conflict);
    assert.equal(result.conflict.src, 'milestone/0.2');
    assert.equal(result.conflict.dst, 'milestone/0.3');
    assert.deepEqual(result.conflict.files.map(file => file.file), ['shared.txt']);
    const text = formatConflict(result.conflict);
    assert.match(text, /shared\.txt/);
    assert.match(text, /Test \(P1\)/);
    assert.match(text, /Test \(B9\)/);
    assert.match(text, /Route to lane\(s\): .*P1/);
    assert.deepEqual(result.pushed, []);
    assert.deepEqual({ master: f.remoteTip('master'), m3: f.remoteTip('milestone/0.3'), m2: f.remoteTip('milestone/0.2') }, before);
    assert.equal(git(f.work, 'status', '--porcelain'), '');
    assert.equal(git(f.work, 'worktree', 'list').split('\n').length, 1);
  } finally { f.cleanup(); }
});

test('steps before a conflict are pushed, the conflicting step is not', () => {
  const f = fixture();
  try {
    git(f.work, 'checkout', '--quiet', '-B', 'milestone/0.3', 'master');
    f.commit('m3.txt', 'three\n', 'B9: three');
    f.push('milestone/0.3');
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('fix.txt', 'fix\n', 'P1: a fix');
    f.push('milestone/0.2');
    git(f.work, 'checkout', '--quiet', 'milestone/0.3');
    f.commit('late.txt', 'x\n', 'B9: late');
    f.push('milestone/0.3');
    git(f.work, 'checkout', '--quiet', 'master');
    f.commit('late.txt', 'y\n', 'R4: late on master'); // conflicts on the 0.3 -> master step
    f.push('master');
    const masterBefore = f.remoteTip('master');
    const result = forward(f.repo);
    assert.equal(result.conflict.dst, 'master');
    assert.deepEqual(result.pushed.map(text => text.split(' ')[0]), ['milestone/0.3']);
    assert.equal(f.remoteTip('master'), masterBefore);
    assert.ok(run(f.origin, ['merge-base', '--is-ancestor', f.remoteTip('milestone/0.2'), f.remoteTip('milestone/0.3')]).status === 0);
  } finally { f.cleanup(); }
});

test('a vendor.lock.json-only conflict keeps the later lock when the earlier GameSystems commit is not newer', () => {
  const f = fixture();
  try {
    // A GameSystems stand-in with a linear history: gsA <- gsB <- gsC.
    const gs = join(f.dir, 'gs');
    git(f.dir, 'init', '--quiet', '-b', 'main', gs);
    const gsCommit = name => { writeFileSync(join(gs, name), name); git(gs, 'add', name); git(gs, 'commit', '--quiet', '-m', name); return git(gs, 'rev-parse', 'HEAD'); };
    const [gsA, gsB, gsC] = ['a', 'b', 'c'].map(gsCommit);
    const repo = makeRepo({ root: f.work, log: () => {}, gsDir: gs });
    // master pins gsB. 0.2 branched from gsA and now pins gsC (newer, includes B): the lock should come from 0.2.
    git(f.work, 'checkout', '--quiet', 'master');
    f.commit('vendor.lock.json', lock(gsB), 'T2: master pins B');
    f.push('master');
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('vendor.lock.json', lock(gsA), 'P1: 0.2 pins A');
    f.push('milestone/0.2');
    let result = forward(repo, { dryRun: true });
    assert.equal(result.conflict, null, 'older GameSystems on 0.2 keeps master\'s lock');
    assert.equal(result.steps[0].lock, 'keep-dst');
    f.commit('vendor.lock.json', lock(gsC), 'P1: 0.2 pins C');
    f.push('milestone/0.2');
    result = forward(repo);
    assert.equal(result.steps[0].lock, 'take-src');
    assert.equal(JSON.parse(git(f.origin, 'show', 'master:vendor.lock.json')).sources.GameSystems.commit, gsC);
  } finally { f.cleanup(); }
});

test('a vendor.lock.json conflict with diverged GameSystems commits is reported, not guessed', () => {
  const f = fixture();
  try {
    const gs = join(f.dir, 'gs');
    git(f.dir, 'init', '--quiet', '-b', 'main', gs);
    writeFileSync(join(gs, 'x'), '1'); git(gs, 'add', 'x'); git(gs, 'commit', '--quiet', '-m', 'one');
    git(gs, 'checkout', '--quiet', '-b', 'side');
    writeFileSync(join(gs, 'y'), '1'); git(gs, 'add', 'y'); git(gs, 'commit', '--quiet', '-m', 'side');
    const side = git(gs, 'rev-parse', 'HEAD');
    git(gs, 'checkout', '--quiet', 'main');
    writeFileSync(join(gs, 'z'), '1'); git(gs, 'add', 'z'); git(gs, 'commit', '--quiet', '-m', 'main');
    const mainSha = git(gs, 'rev-parse', 'HEAD');
    const repo = makeRepo({ root: f.work, log: () => {}, gsDir: gs });
    git(f.work, 'checkout', '--quiet', 'master');
    f.commit('vendor.lock.json', lock(mainSha), 'T2: master pins main');
    f.push('master');
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('vendor.lock.json', lock(side), 'P1: 0.2 pins side');
    f.push('milestone/0.2');
    const result = forward(repo, { dryRun: true });
    assert.ok(result.conflict);
    assert.deepEqual(result.conflict.files.map(file => file.file), ['vendor.lock.json']);
    assert.match(result.conflict.lockReason, /diverged/);
  } finally { f.cleanup(); }
});

test('cut creates the branch, refuses duplicates and a fourth open milestone, and hands master on', () => {
  const f = fixture();
  try {
    assert.throws(() => cut(f.repo, '0.2'), /already exists/);
    assert.throws(() => cut(f.repo, '0.4'), /cut 0\.3 first/);
    const masterSha = f.tip('master');
    cut(f.repo, '0.3');
    assert.equal(f.remoteTip('milestone/0.3'), masterSha);
    assert.equal(git(f.origin, 'show', 'master:docs/milestones/master.txt'), '0.4');
    assert.deepEqual(listMilestones(f.repo).map(m => m.ver), ['0.2', '0.3']);
    cut(f.repo, '0.1', { from: masterSha });
    assert.throws(() => cut(f.repo, '0.0'), /at most 3/);
    assert.equal(chainOf(f.repo).at(-1).ver, '0.4');
  } finally { f.cleanup(); }
});

test('tag makes an annotated tag, and waits for the earlier fixes to be merged forward', () => {
  const f = fixture();
  try {
    cut(f.repo, '0.3');
    git(f.work, 'checkout', '--quiet', 'milestone/0.2');
    f.commit('fix.txt', 'fix\n', 'P1: a fix');
    f.push('milestone/0.2');
    assert.throws(() => tag(f.repo, '0.3'), /Run `node scripts\/milestone\.mjs forward` first/);
    forward(f.repo);
    const made = tag(f.repo, '0.3');
    assert.equal(made.tag, 'v0.3');
    assert.equal(git(f.origin, 'cat-file', '-t', 'v0.3'), 'tag', 'annotated');
    assert.equal(git(f.origin, 'rev-parse', 'v0.3^{commit}'), f.remoteTip('milestone/0.3'));
    assert.throws(() => tag(f.repo, '0.3'), /already exists/);
    assert.throws(() => tag(f.repo, '0.9'), /no milestone 0\.9/);
  } finally { f.cleanup(); }
});

test('close: needs the tag, does the final forward merge, then the milestone is no longer in the chain', () => {
  const f = fixture();
  try {
    cut(f.repo, '0.3');
    assert.throws(() => close(f.repo, '0.3'), /not tagged yet/);
    git(f.work, 'checkout', '--quiet', 'milestone/0.3');
    f.commit('m3.txt', 'three\n', 'B9: three');
    f.push('milestone/0.3');
    forward(f.repo);
    tag(f.repo, '0.3');
    f.commit('late.txt', 'late\n', 'B9: after the tag');
    f.push('milestone/0.3');
    assert.throws(() => close(f.repo, '0.3'), /commits after v0\.3/);
    git(f.work, 'reset', '--quiet', '--hard', 'v0.3');
    git(f.work, 'push', '--quiet', '--force', 'origin', 'milestone/0.3'); // test-only: undo the late commit in the fixture
    const result = close(f.repo, '0.3');
    assert.equal(result.closed, true);
    assert.equal(git(f.origin, 'cat-file', '-t', 'milestone-closed/0.3'), 'tag');
    assert.deepEqual(chainOf(f.repo).map(node => node.branch), ['milestone/0.2', 'master']);
    assert.ok(run(f.origin, ['merge-base', '--is-ancestor', f.remoteTip('milestone/0.3'), f.remoteTip('master')]).status === 0);
    assert.throws(() => close(f.repo, '0.3'), /already closed/);
    f.commit('sneaky.txt', 'x\n', 'B9: sneaky');
    f.push('milestone/0.3');
    assert.ok(statusOf(f.repo).warnings.some(text => /commits after it was closed/.test(text)));
  } finally { f.cleanup(); }
});

test('the milestone tool exists as a script with a usage text', () => {
  assert.match(readFileSync(new URL('../scripts/milestone.mjs', import.meta.url), 'utf8'), /forward \[--dry-run\]/);
});

test('deploy: Git Bash rewrites DEPLOY_REMOTE_BASE, and the target is m/<ver> or the stable play folder', () => {
  assert.equal(normalizeRemoteBase('C:/Program Files/Git/var/www/html/webxr'), '/var/www/html/webxr');
  assert.equal(normalizeRemoteBase('/var/www/html/webxr/'), '/var/www/html/webxr');
  const preview = deployTarget({ ver: '0.2', base: 'C:/Program Files/Git/var/www/html/webxr', dir: 'OpenCity' });
  assert.deepEqual(preview, { remoteBase: '/var/www/html/webxr/OpenCity/m', name: '0.2', mkdir: '/var/www/html/webxr/OpenCity/m', urlPath: 'webxr/OpenCity/m/0.2/' });
  const stable = deployTarget({ ver: '0.2', base: '/var/www/html/webxr', stable: true, dir: 'OpenCity' });
  assert.deepEqual(stable, { remoteBase: '/var/www/html/webxr/OpenCity', name: 'play', mkdir: null, urlPath: 'webxr/OpenCity/play/' });
  assert.throws(() => deployTarget({ ver: '0.2', base: 'relative/path', dir: 'OpenCity' }), /absolute/);
  assert.throws(() => deployTarget({ ver: '../x', base: '/var/www', dir: 'OpenCity' }), /bad milestone version/);
  assert.throws(() => deployTarget({ ver: '0.2', base: '/var/www', dir: '../etc' }), /bad remote directory/);
});

test('deploy: the farm job line is parsed, and the record sits at test-results/milestones/<ver>/<sha>.json', () => {
  assert.deepEqual(parseGateOutput('[farm] job jmxabc ran on DESKTOP-N09QOSU (RTX 5090): exit 0; 9 result files copied'),
    { job: 'jmxabc', machine: 'DESKTOP-N09QOSU', gpu: 'RTX 5090', exit: 0 });
  assert.equal(parseGateOutput('nothing here'), null);
  assert.match(recordPath('/h/test-results/milestones', '0.2', '3f3d43c').replaceAll('\\', '/'), /milestones\/0\.2\/3f3d43c\.json$/);
});

test('watcher: a tip is built after two polls, a failure is retried later and not forever', () => {
  const minute = 60_000;
  const empty = { deployed: {}, pending: {}, failed: {} };
  let plan = planWatch({ tips: [{ ver: '0.2', sha: 'a' }, { ver: null, sha: 'z' }], state: empty, now: 0 });
  assert.deepEqual(plan.deploy, [], 'first sighting only waits');
  plan = planWatch({ tips: [{ ver: '0.2', sha: 'a' }], state: plan.state, now: 3 * minute });
  assert.deepEqual(plan.deploy, [{ ver: '0.2', sha: 'a' }]);
  const deployed = { deployed: { '0.2': 'a' }, pending: { '0.2': 'a' }, failed: {} };
  assert.deepEqual(planWatch({ tips: [{ ver: '0.2', sha: 'a' }], state: deployed, now: 6 * minute }).deploy, [], 'a deployed tip is left alone');
  plan = planWatch({ tips: [{ ver: '0.2', sha: 'b' }], state: deployed, now: 6 * minute });
  assert.deepEqual(plan.deploy, [], 'a new tip waits one poll (lanes push in bursts)');
  const failed = { deployed: { '0.2': 'a' }, pending: { '0.2': 'b' }, failed: { '0.2': { sha: 'b', count: 1, at: 6 * minute } } };
  assert.deepEqual(planWatch({ tips: [{ ver: '0.2', sha: 'b' }], state: failed, now: 9 * minute }).deploy, [], 'too soon to retry');
  assert.equal(planWatch({ tips: [{ ver: '0.2', sha: 'b' }], state: failed, now: 30 * minute }).deploy.length, 1, 'retried after 15 minutes');
  failed.failed['0.2'].count = 3;
  assert.deepEqual(planWatch({ tips: [{ ver: '0.2', sha: 'b' }], state: failed, now: 90 * minute }).deploy, [], 'gives up after 3 tries on one tip');
  assert.equal(planWatch({ tips: [{ ver: '0.2', sha: 'c' }], state: { ...failed, pending: { '0.2': 'c' } }, now: 90 * minute }).deploy.length, 1, 'a new tip starts fresh');
});
