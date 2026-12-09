// Build identity for the in-game version label (R5). vite.config.js injects the result as __OPENCITY_BUILD__.
//
//   milestone  "0.2" (a release line), or "dev" when the build does not belong to one
//   branch     the git branch, when known
//   sha        short commit, with "-dirty" when the working tree has local changes
//   date       commit date, YYYY-MM-DD
//   title      the heading of docs/milestones/<milestone>.md
//   whatsNew   [{ id, done, text }] from the bullets of that file (short, Danish, player-facing)
//
// Where each value comes from, first match wins:
//   milestone  OPENCITY_MILESTONE, then a `milestone/<ver>` branch name, then, on master, docs/milestones/master.txt
//   sha, date  OPENCITY_BUILD_SHA / OPENCITY_BUILD_DATE, then git. A clean export of a branch tip has no .git, so
//              scripts/milestone-deploy.mjs sets all three for it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MILESTONE_BRANCH = /^milestone\/(\d+\.\d+)$/;

/** Parses docs/milestones/<ver>.md. Bullets: `- [x] **P1** text` (landed), `- [ ] **P1** text` (planned) or `- text`. */
export function parseMilestoneDoc(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const heading = lines.find(line => /^#\s+\S/.test(line));
  const items = [];
  for (const line of lines) {
    const match = /^\s*[-*]\s+(?:\[([ xX])\]\s+)?(?:\*\*([A-Za-z0-9][A-Za-z0-9./+-]*)\*\*\s+)?(\S.*?)\s*$/.exec(line);
    if (!match) continue;
    items.push({ id: match[2] ?? null, done: match[1] === undefined ? null : match[1] !== ' ', text: match[3] });
  }
  return { title: heading ? heading.replace(/^#\s+/, '').trim() : '', items };
}

function git(root, args) {
  try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

function readIfExists(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

/** The milestone a branch belongs to. `masterMilestone` is what docs/milestones/master.txt says. */
export function milestoneFor({ env = {}, branch = '', masterMilestone = '' }) {
  if (env.OPENCITY_MILESTONE) return env.OPENCITY_MILESTONE;
  const match = MILESTONE_BRANCH.exec(branch);
  if (match) return match[1];
  if (branch === 'master' && masterMilestone) return masterMilestone;
  return 'dev';
}

export function resolveBuildInfo({ root, env = process.env } = {}) {
  const branch = env.OPENCITY_BRANCH || git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).replace(/^HEAD$/, '');
  const masterFile = readIfExists(join(root, 'docs', 'milestones', 'master.txt'));
  const milestone = milestoneFor({ env, branch, masterMilestone: masterFile?.trim() ?? '' });
  let sha = env.OPENCITY_BUILD_SHA || git(root, ['rev-parse', '--short=7', 'HEAD']) || 'unknown';
  if (!env.OPENCITY_BUILD_SHA && git(root, ['status', '--porcelain', '--untracked-files=no'])) sha += '-dirty';
  const date = env.OPENCITY_BUILD_DATE || git(root, ['show', '-s', '--format=%cs', 'HEAD']) || new Date().toISOString().slice(0, 10);
  const doc = /^\d+\.\d+$/.test(milestone) ? readIfExists(join(root, 'docs', 'milestones', `${milestone}.md`)) : null;
  const { title, items } = parseMilestoneDoc(doc);
  return { milestone, branch, sha, date, title, whatsNew: items };
}
