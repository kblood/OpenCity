// Farm scheduling, stage 1: what kind of job a command is, which world it loads, and what it is expected to cost.
// Pure apart from the optional file reads in `jobScripts` (wrapper recursion); tests/job-class.test.js covers it.
//
// Classes, lightest to strictest:
//   cpu        no browser, no GPU (vite build, farm probes)
//   blender    a GameSystems Blender render (uses a GPU slot, small VRAM)
//   gpu        a functional smoke: opens Chrome, may share the machine with other jobs
//   exclusive  a bench, an A/B pair, a perf or memory probe: runs alone on an empty machine, or its numbers are worthless
// A job's class is the strictest over every script it runs. A client may raise it (`--exclusive`), never lower it, and a
// job that carries no class counts as exclusive.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobTier } from '../gpu-farm/core.mjs';

export const CLASSES = ['cpu', 'blender', 'gpu', 'exclusive'];
const rank = name => CLASSES.indexOf(name);

/** The stricter of two classes; an unknown or missing class is exclusive. */
export const stricter = (a, b) => CLASSES[Math.max(rank(a) < 0 ? 3 : rank(a), rank(b) < 0 ? 3 : rank(b))];

/** A job's effective class: its own when valid, otherwise exclusive (a job from an old client carries none). */
export const classOf = job => (rank(job?.class) >= 0 ? job.class : 'exclusive');

/** The class a client asked for applied to the computed one: it may only raise it. */
export const raiseClass = (computed, requested) => (requested ? stricter(computed, requested) : computed);

// gpu-run's bench pattern (benches are pinned to this PC there); anything it matches is exclusive here too.
export const BENCH = /bench|soak|scratch-ab|[-_]ab[-_.]|profile/i;
// Timing-sensitive scripts the BENCH pattern does not catch, or catches only by accident of their name. Every name is a
// file in scripts/ (tests/job-class.test.js checks that).
export const EXCLUSIVE_SCRIPTS = new Set(['r4-5-hitch', 'p1-player-lag', 'p1-ab', 'r7-7b-player', 'r7-5-bench', 'b9-capture-smoke',
  'scratch-smoke', 'b11-moving-car-smoke', 'bus1-bench', 'opencity-gpu-bench', 'r4-1-perf-ab',
  'a7g-hitch', 'l1-perf-probe', 'l1-boot-time', 't1-transit-scale']);
// Name shapes of timing scripts (frame-interval hitches, frame-cost probes, boot timing, scale benches).
export const TIMING = /hitch|perf-probe|boot-time|-scale$/i;
// Memory probes measure the whole machine: alone on a small machine (they would read the neighbours' memory).
export const MEMORY_PROBES = new Set(['load-memory-probe']);
// Functional smokes that also report frame numbers: they may share a machine, but those numbers are then flagged.
export const HYBRID_SCRIPTS = /^(c13-|c14-|c15-|c16-|c9-|t1-|opencity-smoke$|v2-social)/;
// Scripts that never open a browser.
export const CPU_SCRIPTS = new Set(['r3-farm-probe', 'r3-farm-linger-smoke', 'farm-sleep-job', 'tools/fetch-vendor', 'tools/ci', 'farm-capacity-check']);
// Flags that turn any job into a measurement.
const EXCLUSIVE_FLAG = /^--(bench|ab|perf|abba)(=|$)/i;

const scriptName = path => String(path).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\.mjs$/, '').replace(/^scripts\//, '');
const argvOf = step => (Array.isArray(step) ? step.map(String) : (step?.argv ?? []).map(String));
const kindOf = step => {
  if (!Array.isArray(step)) return step?.kind ?? 'node';
  const exe = String(step[0] ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase();
  if (/^blender(\.exe)?$/.test(exe)) return 'blender';
  if (/^npx(\.cmd)?$/.test(exe) && step[1] === 'vite') return 'vite';
  if (/^npm(\.cmd)?$/.test(exe)) return step[2] === 'build' ? 'vite' : 'npm';
  if (/^node(\.exe)?$/.test(exe) && /vite[\\/]bin[\\/]vite\.js$/.test(String(step[1] ?? ''))) return 'vite';
  return 'node';
};

/** The command `npm run <name>` runs, from root's package.json; null when it cannot be read. */
export function npmScriptCommand(step, root) {
  const words = argvOf(step);
  const at = words.findIndex(word => word === 'run' || word === 'run-script');
  const name = at >= 0 ? words[at + 1] : (words[1] === 'test' || words[1] === 'start' ? words[1] : null);
  if (!name || !root) return null;
  try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts?.[name] ?? null; } catch { return null; }
}

/**
 * The scripts/<x>.mjs a step names: its own script, any `scripts/<y>.mjs` argument, world-matrix's --scripts= list, and
 * for `npm run <name>` the scripts that package.json entry names (with `root`).
 */
function stepScripts(step, root = null) {
  const words = argvOf(step);
  const kind = kindOf(step);
  if (kind === 'npm') {
    const text = npmScriptCommand(step, root);
    return text ? [...new Set([...String(text).matchAll(/scripts\/[\w.-]+\.mjs/g)].map(match => match[0]))] : [];
  }
  if (kind !== 'node') return [];
  const found = [];
  const [first, ...rest] = Array.isArray(step) ? words.slice(1) : words;
  if (first && /\.m?js$/.test(first)) found.push(String(first).replace(/\\/g, '/').replace(/^\.\//, ''));
  for (const word of rest) {
    for (const match of String(word).matchAll(/scripts\/[\w.-]+\.mjs/g)) found.push(match[0]);
    const list = /^--scripts=(.+)$/.exec(word);
    if (list) for (const name of list[1].split(',').filter(Boolean)) found.push(`scripts/${name.replace(/\.mjs$/, '')}.mjs`);
  }
  return found;
}

/**
 * Every script a job runs, following `scripts/<x>.mjs` references inside the scripts themselves (wrappers such as
 * farm-gate and world-matrix) to `depth` levels when `root` is given.
 */
export function jobScripts(steps = [], { root = null, depth = 2 } = {}) {
  const seen = new Set();
  const visit = (path, level) => {
    const rel = String(path).replace(/\\/g, '/');
    if (seen.has(rel)) return;
    seen.add(rel);
    if (!root || level >= depth) return;
    const file = join(root, ...rel.split('/'));
    if (!existsSync(file)) return;
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { return; }
    for (const match of text.matchAll(/scripts\/([\w.-]+)\.mjs/g)) {
      if (/^(gpu-run|with-build-lock|build-lock|a7f-lock|lock-guard|gpu-guard|slot-batch)$/.test(match[1])) continue;
      visit(`scripts/${match[1]}.mjs`, level + 1);
    }
  };
  for (const step of steps) for (const script of stepScripts(step, root)) visit(script, 0);
  return [...seen];
}

/** One script's class. `machine` ({ vramMb, ramMb }) decides whether a memory probe has to run alone. */
export function scriptClass(path, machine = {}) {
  const name = scriptName(path);
  if (EXCLUSIVE_SCRIPTS.has(name) || BENCH.test(name) || TIMING.test(name)) return 'exclusive';
  if (MEMORY_PROBES.has(name)) {
    const small = !(machine.vramMb >= 16_000) || !(machine.ramMb >= 24_000);
    return small ? 'exclusive' : 'gpu';
  }
  if (CPU_SCRIPTS.has(name)) return 'cpu';
  return 'gpu';
}

/**
 * The class of a job from its steps (argv arrays or normalised { kind, argv } steps), and why.
 *   flags.exclusive  the client asked for exclusive (raise only)
 *   root             a checkout to follow wrapper scripts in
 *   machine          { vramMb, ramMb } of the machine deciding (memory probes)
 * Returns { class, reasons: [text], hybrid: bool, scripts: [path] }.
 */
export function classifyJob(steps = [], { exclusive = false, root = null, machine = {} } = {}) {
  let cls = 'cpu';
  const reasons = [];
  const raise = (to, why) => { if (stricter(cls, to) !== cls) { cls = to; reasons.push(why); } else if (to === cls && to === 'exclusive') reasons.push(why); };
  if (!steps.length) return { class: 'exclusive', reasons: ['no steps'], hybrid: false, scripts: [] };
  for (const step of steps) {
    const kind = kindOf(step);
    const words = argvOf(step);
    if (kind === 'blender') raise('blender', 'blender step');
    else if (kind === 'npm') raise('gpu', `npm step ${words.join(' ')}`);
    else if (kind === 'node' && !stepScripts(step).length) raise('gpu', `node step without a script: ${words.join(' ')}`);
    if (words.some(word => EXCLUSIVE_FLAG.test(word))) raise('exclusive', `flag in ${words.join(' ')}`);
    if ((kind === 'node' || kind === 'npm') && BENCH.test(words.join(' '))) raise('exclusive', `bench pattern in ${words.join(' ')}`);
    if (kind === 'npm') {
      const text = npmScriptCommand(step, root);
      if (text && (BENCH.test(text) || text.split(/\s+/).some(word => EXCLUSIVE_FLAG.test(word)))) raise('exclusive', `npm script runs ${text}`);
    }
  }
  const scripts = jobScripts(steps, { root });
  for (const script of scripts) {
    const each = scriptClass(script, machine);
    raise(each, `${scriptName(script)} is ${each}`);
  }
  if (exclusive) raise('exclusive', 'client asked for --exclusive');
  const hybrid = scripts.some(script => HYBRID_SCRIPTS.test(scriptName(script)));
  return { class: cls, reasons, hybrid, scripts };
}

/** The world a job loads: --world= in any step, else OPENCITY_WORLD, else legacy (scripts/lib/world.mjs). */
export function jobWorld(steps = [], env = process.env) {
  let world = null;
  for (const step of steps) {
    for (const word of argvOf(step)) {
      const match = /^--worlds?=(.+)$/.exec(word);
      if (!match) continue;
      const names = match[1].split(',').map(name => name.trim().toLowerCase());
      if (names.includes('both') || (names.includes('real') && names.includes('legacy'))) world = 'both';
      else if (names.includes('real')) world = world === 'legacy' ? 'both' : world === 'both' ? 'both' : 'real';
      else if (names.includes('legacy')) world = world === 'real' ? 'both' : world ?? 'legacy';
    }
  }
  if (world) return world;
  const fromEnv = String(env?.OPENCITY_WORLD ?? '').toLowerCase();
  return ['real', 'legacy', 'both'].includes(fromEnv) ? fromEnv : 'legacy';
}

/** The script a job's cost is keyed by: the first script that is not a cpu helper, else the first one, else the step kind. */
export function primaryScript(steps = [], scripts = jobScripts(steps)) {
  const named = scripts.find(script => scriptClass(script) !== 'cpu') ?? scripts[0];
  if (named) return scriptName(named);
  const kinds = steps.map(kindOf);
  if (kinds.includes('blender')) return 'blender';
  if (kinds.includes('vite')) return 'vite-build';
  return 'unknown';
}

/** The cost key: script|world|tier|os. Tier is the job's heaviest tier (or `any`). */
export const costKey = ({ script, world = 'legacy', tier = null, os = process.platform }) =>
  `${script}|${world}|${String(tier ?? 'any').toUpperCase()}|${os === 'win32' ? 'win32' : os}`;

// Pre-MEM-1 seeds, deliberately strict: one real-world load is about 11 GB of the 3080 Ti's 12 GB. The legacy world has
// never been measured, so it uses the real-world seed until it has been.
export const SEEDS = {
  gpu: { win32: { vramMb: 11_500, commitMb: 20_000 }, linux: { vramMb: 11_500, commitMb: 6000 } },
  blender: { win32: { vramMb: 4000, commitMb: 4000 }, linux: { vramMb: 4000, commitMb: 4000 } },
  cpu: { win32: { vramMb: 0, commitMb: 2000 }, linux: { vramMb: 0, commitMb: 2000 } },
};
const B3_LINUX_COMMIT = 10_500; // b3's melee smoke peaked at 10.5 GB RSS on Mint

/** The seed cost of a job of `cls` running `script` on `os`. Exclusive jobs cost what a gpu job does (they run alone anyway). */
export function seedCost(cls, { script = '', os = process.platform } = {}) {
  const table = SEEDS[cls === 'exclusive' ? 'gpu' : cls] ?? SEEDS.gpu;
  const seed = { ...(table[os === 'win32' ? 'win32' : 'linux']) };
  if (os !== 'win32' && /^b3/.test(script) && (cls === 'gpu' || cls === 'exclusive')) seed.commitMb = B3_LINUX_COMMIT;
  return seed;
}

/** The p-th percentile (0..1) of numbers, nearest-rank. */
export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

/** A learned cost from measured peaks: max(p95 × 1.25, p95 + 800) MB, once there are at least 3 samples. */
export const MIN_SAMPLES = 3;
export const learnedValue = p95 => Math.round(Math.max(p95 * 1.25, p95 + 800));

/**
 * The cost of a job: learned from `learned` (a costs.json `keys` map: key -> { samples: [{ vramMb, commitMb, ranAlone }] })
 * when the key has at least 3 samples that ran alone (the last 20 count), else the seed. A sample taken while the job
 * shared the machine is left out: under VRAM oversubscription a process's dedicated usage moves to shared, so it reads low.
 * Returns { vramMb, commitMb, source: 'learned'|'seed', n }.
 */
export function costFor(key, learned = {}, { cls = 'gpu', script = String(key).split('|')[0], os = String(key).split('|')[3] ?? process.platform } = {}) {
  const samples = (learned?.[key]?.samples ?? []).filter(sample => sample?.ranAlone !== false).slice(-20);
  if (samples.length >= MIN_SAMPLES) {
    const vram = percentile(samples.map(sample => sample.vramMb), 0.95);
    const commit = percentile(samples.map(sample => sample.commitMb), 0.95);
    if (vram !== null && commit !== null) return { vramMb: learnedValue(vram), commitMb: learnedValue(commit), source: 'learned', n: samples.length };
  }
  return { ...seedCost(cls, { script, os }), source: 'seed', n: samples.length };
}

/** The whole picture gpu-run sends with a job and slot-batch schedules by. */
export function describeJob(steps, { env = process.env, tier = null, os = process.platform, exclusive = false, root = null, machine = {}, learned = {} } = {}) {
  const classified = classifyJob(steps, { exclusive, root, machine });
  const world = jobWorld(steps, env);
  const script = primaryScript(steps, classified.scripts);
  const key = costKey({ script, world, tier: jobTier(steps, tier), os });
  return { class: classified.class, reasons: classified.reasons, hybrid: classified.hybrid, scripts: classified.scripts, world, script, key,
    cost: costFor(key, learned, { cls: classified.class, script, os }) };
}
