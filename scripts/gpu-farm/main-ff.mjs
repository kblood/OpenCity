#!/usr/bin/env node
// Keeps the shared main checkout (C:/Devstuff/GameDev/OpenCity, the one every worktree of this repo hangs off) on
// origin/master, so a lane that still calls its scripts never runs an out-of-date launcher. The broker runs it every
// 5 min (OPENCITY_MAIN_FF=0 turns that off); by hand:
//
//   node scripts/gpu-farm/main-ff.mjs [--root=<checkout>] [--dry-run]
//
// Fast-forward only, and only when it is safe: the checkout is on master, no tracked file is modified or staged (another
// lane's work in the shared index stays untouched), no git operation is running there (index.lock, a merge or rebase),
// and HEAD is an ancestor of origin/master. Untracked files are fine; git refuses the merge itself if one would be
// overwritten. It never resets, stashes or checks out anything else. Every git call is hidden (windowsHide) and async.
// Exit (CLI): 0 up to date or fast-forwarded, 1 skipped (why is printed), 2 a git error.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runGit = (root, args, timeout = 60_000) => new Promise((done, fail) => {
  execFile('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, timeout }, (error, stdout, stderr) => {
    if (error) { error.stderr = stderr; fail(error); } else done(stdout.trim());
  });
});

/** The main checkout of the repo `dir` belongs to (the parent of its common .git directory). */
export async function mainCheckout(dir, git = runGit) {
  return resolve(await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']), '..');
}

/**
 * One fast-forward attempt. Returns { action: 'up-to-date' | 'fast-forwarded' | 'skipped', reason?, from?, to? }.
 * `git` is (root, args) => Promise<stdout> (tests pass a fake).
 */
export async function fastForwardMain(root, { git = runGit, exists = existsSync, dryRun = false, branch = 'master', remote = 'origin' } = {}) {
  const gitDir = resolve(root, await git(root, ['rev-parse', '--git-dir']));
  for (const busy of ['index.lock', 'MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (exists(join(gitDir, busy))) return { action: 'skipped', reason: `a git operation is in progress (${busy})` };
  }
  const current = await git(root, ['branch', '--show-current']);
  if (current !== branch) return { action: 'skipped', reason: `on ${current || 'a detached HEAD'}, not ${branch}` };
  const dirty = await git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty) return { action: 'skipped', reason: `${dirty.split('\n').length} tracked file(s) modified or staged` };
  await git(root, ['fetch', '--quiet', remote, branch], 120_000);
  const head = await git(root, ['rev-parse', 'HEAD']);
  const target = await git(root, ['rev-parse', `${remote}/${branch}`]);
  if (head === target) return { action: 'up-to-date', to: target };
  try { await git(root, ['merge-base', '--is-ancestor', 'HEAD', `${remote}/${branch}`]); }
  catch { return { action: 'skipped', reason: `HEAD ${head.slice(0, 10)} is not behind ${remote}/${branch} (local commits)` }; }
  if (dryRun) return { action: 'skipped', reason: `dry run: would fast-forward ${head.slice(0, 10)} -> ${target.slice(0, 10)}` };
  try { await git(root, ['merge', '--ff-only', '--quiet', `${remote}/${branch}`], 120_000); }
  catch (error) { return { action: 'skipped', reason: `merge --ff-only refused: ${String(error.stderr || error.message).trim().split('\n')[0]}` }; }
  return { action: 'fast-forwarded', from: head, to: target };
}

/** Every `intervalMs`, one attempt on `root` (resolved lazily from this checkout); logs only what changes. Returns the timer. */
export function keepMainFresh({ here, intervalMs = 5 * 60_000, log = console.log } = {}) {
  let root = null;
  let last = '';
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      root ??= await mainCheckout(here);
      const result = await fastForwardMain(root);
      const line = result.action === 'fast-forwarded' ? `fast-forwarded ${result.from.slice(0, 10)} -> ${result.to.slice(0, 10)}`
        : result.action === 'skipped' ? `not fast-forwarded: ${result.reason}` : 'up to date';
      if (result.action === 'fast-forwarded' || line !== last) log(`${new Date().toISOString()} main checkout ${root}: ${line}`);
      last = line;
    } catch (error) {
      const line = `main checkout fast-forward failed: ${String(error.stderr || error.message).trim().split('\n')[0]}`;
      if (line !== last) log(`${new Date().toISOString()} ${line}`);
      last = line;
    } finally { running = false; }
  };
  setTimeout(tick, 20_000).unref();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return timer;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = Object.fromEntries(process.argv.slice(2).map(arg => { const [k, v = 'true'] = arg.replace(/^--/, '').split(/=(.*)/s); return [k, v]; }));
  try {
    const root = args.root ? resolve(args.root) : await mainCheckout(resolve(fileURLToPath(new URL('../../', import.meta.url))));
    const result = await fastForwardMain(root, { dryRun: args['dry-run'] === 'true' });
    console.log(JSON.stringify({ root, ...result }));
    process.exitCode = result.action === 'skipped' ? 1 : 0;
  } catch (error) {
    console.error(`main-ff: ${String(error.stderr || error.message).trim()}`);
    process.exitCode = 2;
  }
}
