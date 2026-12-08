#!/usr/bin/env node
// R5: the milestone release workflow (docs/MILESTONES.md). Everything works on origin's refs; it never touches the
// checkout it runs from (merges happen in a temporary worktree) and never forces a push.
//
//   node scripts/milestone.mjs status                       open milestones, ahead/behind, pending forward merges
//   node scripts/milestone.mjs cut <ver> [--from <ref>]     create milestone/<ver> (default from origin/master)
//   node scripts/milestone.mjs forward [--dry-run]          merge each open milestone into the next, then into master
//   node scripts/milestone.mjs tag <ver> [--promote]        annotated tag v<ver> on the milestone tip
//   node scripts/milestone.mjs promote <ver>                deploy tag v<ver> as the stable /play/ build (the user approves first)
//   node scripts/milestone.mjs close <ver>                  final forward merge, then no more commits on milestone/<ver>
//
// The chain is the open milestone branches by version, then master (the newest milestone).
// Options: --remote <name> (default origin), --gs <dir> (a GameSystems checkout, for the vendor.lock.json rule).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MILESTONE_BRANCH = /^milestone\/(\d+\.\d+)$/;
export const MAX_OPEN = 3;
export const LOCK_FILE = 'vendor.lock.json';
export const MASTER_FILE = 'docs/milestones/master.txt';
const CLOSED_TAG = ver => `milestone-closed/${ver}`;
const RELEASE_TAG = ver => `v${ver}`;
const here = resolve(fileURLToPath(new URL('../', import.meta.url)));

export function parseVersion(ver) {
  const match = /^(\d+)\.(\d+)$/.exec(String(ver));
  if (!match) throw new Error(`bad milestone version "${ver}": use X.Y, for example 0.3`);
  return [Number(match[1]), Number(match[2])];
}
export function compareVersions(a, b) {
  const [a1, a2] = parseVersion(a), [b1, b2] = parseVersion(b);
  return a1 - b1 || a2 - b2;
}
export const nextVersion = ver => { const [major, minor] = parseVersion(ver); return `${major}.${minor + 1}`; };

// ---- git -------------------------------------------------------------------------------------------------------

/** `git <args>` in `cwd`, no shell. Returns { status, stdout, stderr } and never throws on a non-zero exit. */
export function run(cwd, args, options = {}) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, input: options.input, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}
/** `git <args>`; throws with git's own message on a non-zero exit. */
export function git(cwd, ...args) {
  const result = run(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`);
  return result.stdout;
}
export const isAncestor = (cwd, ancestor, descendant) => run(cwd, ['merge-base', '--is-ancestor', ancestor, descendant]).status === 0;
/** [only in a, only in b] */
export function aheadBehind(cwd, a, b) {
  return git(cwd, 'rev-list', '--left-right', '--count', `${a}...${b}`).split(/\s+/).map(Number);
}
const short = sha => sha.slice(0, 7);

export function makeRepo({ root = here, remote = 'origin', gsDir, log = console.log } = {}) {
  return { root, remote, gsDir: gsDir ?? process.env.OPENCITY_GS_DIR, log };
}

/** Refreshes origin's milestone branches, master and the release tags. Never prunes tags. */
export function fetchRemote(repo) {
  const { root, remote } = repo;
  git(root, 'fetch', '--quiet', '--prune', remote,
    `+refs/heads/master:refs/remotes/${remote}/master`, `+refs/heads/milestone/*:refs/remotes/${remote}/milestone/*`);
  git(root, 'fetch', '--quiet', remote, '+refs/tags/v*:refs/tags/v*', `+refs/tags/${CLOSED_TAG('*')}:refs/tags/${CLOSED_TAG('*')}`);
}

export function masterVersion(repo) {
  const result = run(repo.root, ['show', `${repo.remote}/master:${MASTER_FILE}`]);
  const ver = result.status === 0 ? result.stdout.trim() : '';
  return /^\d+\.\d+$/.test(ver) ? ver : null;
}

export function closedVersions(repo) {
  const out = git(repo.root, 'for-each-ref', '--format=%(refname:strip=2) %(*objectname) %(objectname)', `refs/tags/milestone-closed`);
  const closed = new Map();
  for (const line of out.split('\n').filter(Boolean)) {
    const [name, peeled, direct] = line.split(' ');
    closed.set(name.replace(/^milestone-closed\//, ''), peeled || direct);
  }
  return closed;
}

/** Milestone branches on the remote, oldest first. `open` is false once milestone-closed/<ver> exists. */
export function listMilestones(repo) {
  const { root, remote } = repo;
  const closed = closedVersions(repo);
  const prefix = `refs/remotes/${remote}/`;
  const out = git(root, 'for-each-ref', '--format=%(refname) %(objectname)', `${prefix}milestone`);
  const milestones = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, sha] = line.split(' ');
    const match = MILESTONE_BRANCH.exec(ref.slice(prefix.length));
    if (match) milestones.push({ ver: match[1], branch: `milestone/${match[1]}`, ref, sha, open: !closed.has(match[1]), closedAt: closed.get(match[1]) ?? null });
  }
  return milestones.sort((a, b) => compareVersions(a.ver, b.ver));
}

/** Open milestones oldest first, then master. Each node: { ver, branch, ref, sha }. */
export function chainOf(repo) {
  const open = listMilestones(repo).filter(milestone => milestone.open);
  const master = { ver: masterVersion(repo), branch: 'master', ref: `refs/remotes/${repo.remote}/master`, sha: git(repo.root, 'rev-parse', `refs/remotes/${repo.remote}/master`), open: true };
  return [...open, master];
}

// ---- status ----------------------------------------------------------------------------------------------------

export function statusOf(repo) {
  fetchRemote(repo);
  const all = listMilestones(repo);
  const chain = chainOf(repo);
  const label = node => node.branch;
  const matrix = chain.map(row => chain.map(column => row === column ? null : aheadBehind(repo.root, row.ref, column.ref)[0]));
  const pending = [];
  for (let i = 0; i < chain.length - 1; i++) {
    const [ahead] = aheadBehind(repo.root, chain[i].ref, chain[i + 1].ref);
    if (ahead > 0) pending.push({ src: label(chain[i]), dst: label(chain[i + 1]), commits: ahead });
  }
  const warnings = [];
  for (const milestone of all.filter(m => !m.open)) {
    if (milestone.closedAt && milestone.closedAt !== milestone.sha) warnings.push(`closed milestone/${milestone.ver} has commits after it was closed (tip ${short(milestone.sha)}, closed at ${short(milestone.closedAt)})`);
  }
  const open = chain.filter(node => node.branch !== 'master');
  if (open.length > MAX_OPEN) warnings.push(`${open.length} milestone branches are open; the model allows at most ${MAX_OPEN}`);
  return { chain, closed: all.filter(m => !m.open), matrix, pending, warnings };
}

export function formatStatus(status) {
  const lines = ['Milestones, oldest first (the last one is master):'];
  for (const node of status.chain) lines.push(`  ${(node.ver ?? '?').padEnd(5)} ${node.branch.padEnd(16)} ${short(node.sha)}${node.branch === 'master' ? '  integration branch' : '  open'}`);
  for (const closed of status.closed) lines.push(`  ${closed.ver.padEnd(5)} ${closed.branch.padEnd(16)} ${short(closed.sha)}  closed`);
  const names = status.chain.map(node => node.branch);
  const width = Math.max(...names.map(name => name.length), 8);
  lines.push('', 'Commits in the row that the column does not have:');
  lines.push(`  ${''.padEnd(width)}  ${names.map(name => name.padStart(width)).join('  ')}`);
  status.chain.forEach((node, i) => lines.push(`  ${node.branch.padEnd(width)}  ${status.matrix[i].map(value => (value === null ? '-' : String(value)).padStart(width)).join('  ')}`));
  lines.push('', 'Pending forward merges:');
  if (!status.pending.length) lines.push('  none');
  for (const step of status.pending) lines.push(`  ${step.src} -> ${step.dst}: ${step.commits} commit(s) to merge`);
  for (const warning of status.warnings) lines.push('', `WARNING: ${warning}`);
  return lines.join('\n');
}

// ---- forward merges --------------------------------------------------------------------------------------------

/** The vendor.lock.json rule for a forward merge (earlier milestone `src` into later `dst`). */
export function decideLock({ srcLock, dstLock, isAncestorInGameSystems }) {
  const src = srcLock?.sources?.GameSystems?.commit, dst = dstLock?.sources?.GameSystems?.commit;
  if (!src || !dst) return { action: 'conflict', reason: 'a vendor.lock.json does not name a GameSystems commit' };
  if (src === dst) return { action: 'keep-dst', reason: 'both pin the same GameSystems commit' };
  const srcIncludesDst = isAncestorInGameSystems(dst, src);
  if (srcIncludesDst === null) return { action: 'conflict', reason: 'cannot compare the two GameSystems commits (no GameSystems checkout with both)' };
  if (srcIncludesDst) {
    const missing = Object.keys(dstLock.extensions ?? {}).filter(name => !(name in (srcLock.extensions ?? {})));
    if (missing.length) return { action: 'conflict', reason: `the earlier lock pins a newer GameSystems commit but lacks extensions the later one vendors: ${missing.join(', ')}` };
    return { action: 'take-src', reason: `the earlier milestone pins a newer GameSystems commit (${short(src)}) that includes the later one's (${short(dst)})` };
  }
  if (isAncestorInGameSystems(src, dst)) return { action: 'keep-dst', reason: `the later milestone's GameSystems commit (${short(dst)}) already includes the earlier one's (${short(src)})` };
  return { action: 'conflict', reason: `GameSystems ${short(src)} and ${short(dst)} have diverged` };
}

function gameSystemsCheck(repo) {
  const candidates = [repo.gsDir, resolve(repo.root, '..', 'temp', 'gs-main'), resolve(repo.root, '..', 'gs-main'), 'C:/Devstuff/GameDev/temp/gs-main']
    .filter(Boolean).filter(dir => existsSync(join(dir, '.git')));
  const dir = candidates[0];
  return (ancestor, descendant) => {
    if (!dir) return null;
    for (const sha of [ancestor, descendant]) {
      if (run(dir, ['cat-file', '-e', `${sha}^{commit}`]).status !== 0) run(dir, ['fetch', '--quiet', 'origin', sha]);
      if (run(dir, ['cat-file', '-e', `${sha}^{commit}`]).status !== 0) return null;
    }
    return isAncestor(dir, ancestor, descendant);
  };
}

const LANE = /^([A-Za-z]{1,3}\d+[A-Za-z0-9-]*)\b[:\s]/;
/** Who touched `file` on each side since the merge base, so the coordinator can route the conflict to the owning lane. */
export function conflictOwners(root, base, srcSha, dstSha, file) {
  const side = sha => {
    const owners = new Map();
    for (const line of git(root, 'log', '--format=%an%x09%s', `${base}..${sha}`, '--', file).split('\n').filter(Boolean)) {
      const [author, subject = ''] = line.split('\t');
      const entry = owners.get(author) ?? { author, lanes: new Set(), commits: 0 };
      entry.commits++;
      const lane = LANE.exec(subject)?.[1];
      if (lane) entry.lanes.add(lane);
      owners.set(author, entry);
    }
    return [...owners.values()].map(entry => ({ author: entry.author, commits: entry.commits, lanes: [...entry.lanes] }));
  };
  return { src: side(srcSha), dst: side(dstSha) };
}

export function formatConflict(conflict) {
  const lines = [`CONFLICT merging ${conflict.src} into ${conflict.dst}. Nothing was pushed for this step and nothing is half-merged.`];
  const lanes = new Set();
  for (const file of conflict.files) {
    lines.push(`  ${file.file}`);
    for (const [side, name] of [['src', conflict.src], ['dst', conflict.dst]]) {
      const text = file[side].map(o => `${o.author}${o.lanes.length ? ` (${o.lanes.join(', ')})` : ''} x${o.commits}`).join('; ');
      lines.push(`    ${name} side: ${text || 'no commits since the merge base'}`);
      for (const owner of file[side]) owner.lanes.forEach(lane => lanes.add(lane));
    }
  }
  if (conflict.lockReason) lines.push(`  vendor.lock.json was not resolved automatically: ${conflict.lockReason}`);
  lines.push(`  Route to lane(s): ${lanes.size ? [...lanes].join(', ') : 'see the authors above'}. They merge ${conflict.dst} into their branch or fix it on ${conflict.dst}, then run forward again.`);
  return lines.join('\n');
}

function tryResolveLock(repo, wt, step) {
  const read = stage => { const r = run(wt, ['show', `:${stage}:${LOCK_FILE}`]); return r.status === 0 ? JSON.parse(r.stdout) : null; };
  let dstLock, srcLock;
  try { dstLock = read(2); srcLock = read(3); } catch { return { resolved: false, reason: 'a vendor.lock.json is not valid JSON' }; }
  const decision = decideLock({ srcLock, dstLock, isAncestorInGameSystems: gameSystemsCheck(repo) });
  if (decision.action === 'conflict') return { resolved: false, reason: decision.reason };
  git(wt, 'checkout', decision.action === 'keep-dst' ? '--ours' : '--theirs', '--', LOCK_FILE);
  git(wt, 'add', LOCK_FILE);
  repo.log(`  ${step.src} -> ${step.dst}: vendor.lock.json conflict resolved (${decision.action === 'keep-dst' ? `kept ${step.dst}'s lock` : `took ${step.src}'s lock`}): ${decision.reason}`);
  return { resolved: true, action: decision.action };
}

/** Merges `srcSha` into the checked-out `dstSha` in worktree `wt`. Returns { merged, kind } or { conflict }. */
function mergeInto(repo, wt, step, srcSha, dstSha, base) {
  git(wt, 'checkout', '--quiet', '--detach', dstSha);
  const merge = run(wt, ['-c', 'core.autocrlf=false', 'merge', '--no-edit', '-m', `Merge ${step.src} into ${step.dst} (forward)`, srcSha]);
  if (merge.status === 0) {
    const sha = git(wt, 'rev-parse', 'HEAD');
    return { merged: sha, kind: sha === srcSha ? 'fast-forward' : 'merge' };
  }
  const unmerged = git(wt, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
  if (!unmerged.length) { run(wt, ['merge', '--abort']); throw new Error(`git merge ${step.src} into ${step.dst} failed: ${merge.stderr || merge.stdout}`); }
  let lockReason;
  if (unmerged.length === 1 && unmerged[0] === LOCK_FILE) {
    const lock = tryResolveLock(repo, wt, step);
    if (lock.resolved) {
      git(wt, '-c', 'core.autocrlf=false', 'commit', '--no-edit', '--quiet');
      return { merged: git(wt, 'rev-parse', 'HEAD'), kind: 'merge', lock: lock.action };
    }
    lockReason = lock.reason;
  }
  const files = unmerged.map(file => ({ file, ...conflictOwners(repo.root, base, srcSha, dstSha, file) }));
  run(wt, ['merge', '--abort']);
  return { conflict: { src: step.src, dst: step.dst, files, lockReason } };
}

function withTempWorktree(repo, startSha, fn) {
  const temp = mkdtempSync(join(tmpdir(), 'oc-milestone-'));
  const wt = join(temp, 'wt');
  git(repo.root, 'worktree', 'add', '--quiet', '--detach', wt, startSha);
  try { return fn(wt); }
  finally {
    run(repo.root, ['worktree', 'remove', '--force', wt]);
    rmSync(temp, { recursive: true, force: true });
    run(repo.root, ['worktree', 'prune']);
  }
}

/**
 * Merges every open milestone into the next one, ending in master, in a temporary worktree. Completed steps are pushed
 * together (atomic, never forced) unless `dryRun`. A conflict stops the run after the steps before it.
 * `limit`: stop after the step whose source is milestone/<limit> (used by `close`).
 */
export function forward(repo, { dryRun = false, limit = null } = {}) {
  fetchRemote(repo);
  const chain = chainOf(repo);
  const steps = [];
  for (let i = 0; i < chain.length - 1; i++) {
    steps.push({ src: chain[i].branch, dst: chain[i + 1].branch });
    if (limit && chain[i].branch === `milestone/${limit}`) break;
  }
  const result = { dryRun, steps: [], conflict: null, pushed: [] };
  if (!steps.length) return result;
  const tips = new Map(chain.map(node => [node.branch, node.sha]));
  withTempWorktree(repo, chain[1].sha, wt => {
    for (const step of steps) {
      const srcSha = tips.get(step.src), dstSha = tips.get(step.dst);
      if (isAncestor(repo.root, srcSha, dstSha)) { result.steps.push({ ...step, kind: 'up-to-date' }); continue; }
      const commits = aheadBehind(repo.root, srcSha, dstSha)[0];
      const base = git(repo.root, 'merge-base', srcSha, dstSha);
      const outcome = mergeInto(repo, wt, step, srcSha, dstSha, base);
      if (outcome.conflict) { result.conflict = outcome.conflict; result.steps.push({ ...step, kind: 'conflict', commits }); break; }
      tips.set(step.dst, outcome.merged);
      result.steps.push({ ...step, kind: outcome.kind, commits, sha: outcome.merged, lock: outcome.lock });
    }
  });
  const refs = result.steps.filter(step => step.sha).map(step => `${step.sha}:refs/heads/${step.dst}`);
  if (!dryRun && refs.length) {
    const push = run(repo.root, ['push', '--atomic', repo.remote, ...refs]);
    if (push.status !== 0) throw new Error(`push was rejected (${push.stderr}); origin moved while merging. Nothing was changed on origin. Run forward again.`);
    result.pushed = result.steps.filter(step => step.sha).map(step => `${step.dst} ${short(step.sha)}`);
  }
  return result;
}

export function formatForward(result) {
  const lines = [result.dryRun ? 'Forward merges (dry run, nothing pushed):' : 'Forward merges:'];
  if (!result.steps.length) lines.push('  no open milestone to merge forward (only master).');
  for (const step of result.steps) {
    const note = { 'up-to-date': 'already contains it', 'fast-forward': `fast-forward, ${step.commits} commit(s)`, merge: `merge commit ${step.sha ? short(step.sha) : ''}, ${step.commits} commit(s)`, conflict: 'CONFLICT' }[step.kind];
    lines.push(`  ${step.src} -> ${step.dst}: ${note}${step.lock ? ` (vendor.lock.json: ${step.lock})` : ''}`);
  }
  if (result.conflict) lines.push('', formatConflict(result.conflict));
  if (result.pushed.length) lines.push('', `Pushed (no force): ${result.pushed.join(', ')}`);
  return lines.join('\n');
}

// ---- cut, tag, close -------------------------------------------------------------------------------------------

const refExists = (repo, ref) => run(repo.root, ['rev-parse', '--verify', '--quiet', ref]).status === 0;

export function cut(repo, ver, { from } = {}) {
  parseVersion(ver);
  fetchRemote(repo);
  const branch = `milestone/${ver}`;
  if (refExists(repo, `refs/remotes/${repo.remote}/${branch}`)) throw new Error(`${branch} already exists on ${repo.remote}`);
  if (refExists(repo, `refs/tags/${RELEASE_TAG(ver)}`) || refExists(repo, `refs/tags/${CLOSED_TAG(ver)}`)) throw new Error(`${ver} was already released or closed (tag exists)`);
  const open = listMilestones(repo).filter(m => m.open);
  if (open.length >= MAX_OPEN) throw new Error(`${open.length} milestones are already open (${open.map(m => m.ver).join(', ')}); the model allows at most ${MAX_OPEN}. Close one first.`);
  const mv = masterVersion(repo);
  if (mv && compareVersions(ver, mv) > 0) throw new Error(`master is milestone ${mv}; cut ${mv} first (it hands master to ${nextVersion(mv)}), not ${ver}`);
  const sha = git(repo.root, 'rev-parse', '--verify', `${from ?? `${repo.remote}/master`}^{commit}`);
  git(repo.root, 'push', repo.remote, `${sha}:refs/heads/${branch}`);
  repo.log(`cut ${branch} at ${short(sha)}`);
  if (mv === ver) {
    const next = nextVersion(ver);
    fetchRemote(repo);
    withTempWorktree(repo, git(repo.root, 'rev-parse', `refs/remotes/${repo.remote}/master`), wt => {
      writeFileSync(join(wt, MASTER_FILE), `${next}\n`);
      git(wt, 'add', MASTER_FILE);
      git(wt, 'commit', '--quiet', '-m', `Milestone: master is now ${next} (${branch} cut at ${short(sha)})`);
      git(repo.root, 'push', repo.remote, `${git(wt, 'rev-parse', 'HEAD')}:refs/heads/master`);
    });
    repo.log(`master is now milestone ${next}`);
  }
  return { branch, sha };
}

/** The ref that carries milestone <ver>: its branch, or master while <ver> is master's own milestone. */
function milestoneRef(repo, ver) {
  const branch = `refs/remotes/${repo.remote}/milestone/${ver}`;
  if (refExists(repo, branch)) return { ref: branch, branch: `milestone/${ver}`, isMaster: false };
  if (masterVersion(repo) === ver) return { ref: `refs/remotes/${repo.remote}/master`, branch: 'master', isMaster: true };
  throw new Error(`no milestone ${ver}: there is no ${repo.remote}/milestone/${ver} branch and master is ${masterVersion(repo) ? `milestone ${masterVersion(repo)}` : 'not labelled (docs/milestones/master.txt)'}`);
}

export function tag(repo, ver, { force = false } = {}) {
  parseVersion(ver);
  fetchRemote(repo);
  const target = milestoneRef(repo, ver);
  const name = RELEASE_TAG(ver);
  if (refExists(repo, `refs/tags/${name}`)) throw new Error(`tag ${name} already exists`);
  const chain = chainOf(repo);
  const index = chain.findIndex(node => node.branch === target.branch);
  const earlier = chain[index - 1];
  const sha = git(repo.root, 'rev-parse', target.ref);
  if (earlier && !isAncestor(repo.root, earlier.ref, target.ref) && !force) {
    throw new Error(`${earlier.branch} has fixes that ${target.branch} does not contain yet. Run \`node scripts/milestone.mjs forward\` first (or pass --force).`);
  }
  const message = `OpenCity ${name}\n\nMilestone ${ver}, ${target.branch} at ${short(sha)}.`;
  git(repo.root, 'tag', '-a', name, sha, '-m', message);
  const push = run(repo.root, ['push', repo.remote, `refs/tags/${name}`]);
  if (push.status !== 0) { run(repo.root, ['tag', '-d', name]); throw new Error(`could not push ${name}: ${push.stderr}`); }
  repo.log(`tagged ${name} (annotated) at ${short(sha)} on ${target.branch}`);
  return { tag: name, sha, branch: target.branch };
}

export function close(repo, ver, { allowAfterTag = false } = {}) {
  parseVersion(ver);
  fetchRemote(repo);
  const branch = `milestone/${ver}`;
  if (masterVersion(repo) === ver && !refExists(repo, `refs/remotes/${repo.remote}/${branch}`)) {
    throw new Error(`milestone ${ver} is master's own milestone; cut it first (node scripts/milestone.mjs cut ${ver}), which hands master to ${nextVersion(ver)}`);
  }
  const target = milestoneRef(repo, ver);
  if (target.isMaster) throw new Error('master cannot be closed');
  if (refExists(repo, `refs/tags/${CLOSED_TAG(ver)}`)) throw new Error(`milestone ${ver} is already closed`);
  const name = RELEASE_TAG(ver);
  if (!refExists(repo, `refs/tags/${name}`)) throw new Error(`milestone ${ver} is not tagged yet; run \`tag ${ver}\` first (after the user approved it)`);
  const tagged = git(repo.root, 'rev-parse', `${name}^{commit}`);
  const tip = git(repo.root, 'rev-parse', target.ref);
  if (tip !== tagged && !allowAfterTag) throw new Error(`${branch} has commits after ${name} (${short(tagged)} -> ${short(tip)}). Tag a new release or pass --allow-after-tag.`);
  const result = forward(repo, { limit: ver });
  if (result.conflict) return { ...result, closed: false };
  fetchRemote(repo);
  const final = git(repo.root, 'rev-parse', target.ref);
  git(repo.root, 'tag', '-a', CLOSED_TAG(ver), final, '-m', `milestone/${ver} closed: final forward merge done, no more commits`);
  const push = run(repo.root, ['push', repo.remote, `refs/tags/${CLOSED_TAG(ver)}`]);
  if (push.status !== 0) { run(repo.root, ['tag', '-d', CLOSED_TAG(ver)]); throw new Error(`could not push ${CLOSED_TAG(ver)}: ${push.stderr}`); }
  repo.log(`closed ${branch} at ${short(final)}; no more commits go there. Protect it on GitHub if you want that enforced.`);
  return { ...result, closed: true };
}

// ---- command line ----------------------------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = { positional: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { args.positional.push(arg); continue; }
    const [key, inline] = arg.slice(2).split('=');
    if (['from', 'remote', 'gs'].includes(key)) args.flags[key] = inline ?? argv[++i];
    else args.flags[key] = inline ?? true;
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const { positional: [command, ver], flags } = parseArgs(argv);
  const repo = makeRepo({ remote: flags.remote ?? 'origin', gsDir: flags.gs });
  switch (command) {
    case 'status': console.log(formatStatus(statusOf(repo))); return 0;
    case 'cut': if (!ver) throw new Error('usage: cut <ver> [--from <ref>]'); cut(repo, ver, { from: flags.from }); return 0;
    case 'forward': {
      const result = forward(repo, { dryRun: Boolean(flags['dry-run']) });
      console.log(formatForward(result));
      return result.conflict ? 2 : 0;
    }
    case 'tag': {
      if (!ver) throw new Error('usage: tag <ver> [--promote]');
      tag(repo, ver, { force: Boolean(flags.force) });
      if (flags.promote) return promote(ver);
      console.log(`Next, once the user approved ${ver}: node scripts/milestone.mjs promote ${ver}  (makes it the stable /play/ build), then close ${ver} when no more commits are wanted.`);
      return 0;
    }
    case 'promote': if (!ver) throw new Error('usage: promote <ver>'); return promote(ver);
    case 'close': {
      if (!ver) throw new Error('usage: close <ver>');
      const result = close(repo, ver, { allowAfterTag: Boolean(flags['allow-after-tag']) });
      if (!result.closed) { console.log(formatForward(result)); return 2; }
      console.log(formatForward(result));
      return 0;
    }
    default:
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map(line => line.replace(/^\/\/ ?/, '')).join('\n'));
      return command ? 1 : 0;
  }
}

function promote(ver) {
  parseVersion(ver);
  const result = spawnSync(process.execPath, [join(here, 'scripts', 'milestone-deploy.mjs'), '--promote', ver], { stdio: 'inherit', cwd: here });
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main(); } catch (error) { console.error(`milestone: ${error.message}`); process.exitCode = 1; }
}
