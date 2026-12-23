// What scripts/farm-bevy.mjs asks of each machine (pure; tests/farm-bevy.test.js).
import { isWeb, PREPARES, STEPS } from './farm-rust.mjs';

export const MACHINES = {
  // Four slow threads: the first build takes longer than the farm's 15 minute step cap, so two prepare steps come first. They
  // cost seconds when the build is up to date.
  lenovo: { machine: 'Lenovo-HD620', steps: ['fmt', 'clippy', 'test'], prepare: 2, release: false },
  // 15 GB of RAM and little disk: one set of dependencies, the release build's.
  mint: { machine: 'Mint2026', steps: ['build', 'smoke'], prepare: 0, release: true },
};

/** The commit of a branch name or a full commit id; `lsRemote(branch)` returns what `git ls-remote` prints. */
export function resolveSha(ref, lsRemote) {
  if (/^[0-9a-f]{40}$/.test(ref ?? '')) return ref;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref ?? '') || ref.includes('..')) throw new Error('name a pushed branch or a full commit id');
  const sha = /^([0-9a-f]{40})\t/.exec(lsRemote(ref))?.[1];
  if (!sha) throw new Error(`no branch ${ref} on GitHub (push it first; a commit needs its full 40 characters)`);
  return sha;
}

/** One farm job per machine: [{ machine, label, folder, command }]. */
export function machineJobs(sha, argv = []) {
  const wanted = Object.fromEntries(Object.entries(MACHINES).map(([label, { steps }]) => [label, steps]));
  for (const arg of argv) {
    const [, label, value] = /^--(lenovo|mint)=(.+)$/.exec(arg) ?? [];
    if (!label) throw new Error(`unknown argument: ${arg}`);
    wanted[label] = value === 'none' ? [] : value.split(',');
    for (const step of wanted[label]) if (!STEPS.includes(step) || PREPARES.includes(step)) throw new Error(`unknown step: ${step}`);
  }
  const jobs = Object.entries(MACHINES).filter(([label]) => wanted[label].length).map(([label, { machine, prepare, release }]) => {
    const folder = `${sha.slice(0, 10)}-${label}`;
    const step = names => ['node', 'scripts/farm-bevy-job.mjs', `--sha=${sha}`, `--name=${folder}`, `--steps=${names}`, ...(release ? ['--release'] : [])];
    const compiles = wanted[label].some(name => name !== 'fmt' && name !== 'lock' && !isWeb(name));
    // The browser's program is one piece of work for the optimiser, on Lenovo's threads a long one.
    const web = wanted[label].some(name => name === 'web' || name === 'web-names') ? 2 : 0;
    const parts = [...Array(compiles ? prepare : 0).fill('prepare'), ...Array(web).fill('web-prepare'), wanted[label].join(',')].map(step);
    return { machine, label, folder, command: parts.flatMap((part, i) => (i ? ['&&', ...part] : part)) };
  });
  if (!jobs.length) throw new Error('nothing to do');
  return jobs;
}
