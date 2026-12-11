// Farm scheduling, stage 1: several smokes side by side on this PC, inside ONE hold of the ordinary .build-lock ("host
// mode"). Other lanes only ever see one holder, and the whole tree stays under the governor's CPU cap. It measures
// whether concurrency pays here: serial, then concurrent, then serial again (warm-up drift control), with per-job peak
// VRAM / commit / GPU spill from scripts/lib/peaks.mjs, and the guard live in every phase.
//
//   node scripts/gpu-run.mjs --local --lane=farm-slots -- node scripts/slot-batch.mjs --manifest=test-results/slot-trial/manifest.json \
//     --phases=serial,concurrent,serial --slots=3 --out=test-results/slot-trial --max-hold-min=14
//
// It refuses to start outside this PC's lock (OPENCITY_LOCK_HELD must be 1) and inside a farm job (OPENCITY_FARM_JOB):
// a runner claims one job, and this would start several Chromes under it. Between starts it honours
// ~/.opencity/gpu-farm/PAUSE (no new job while it is there). Options:
//   --manifest=<json>        { env: {...}, jobs: [{ id, argv: [...], env?, class?, exclusive?, cost? }] }; {dist}, {out} and {phase}
//                            are replaced ({out} is <out>/<phase>, so every phase writes its own folders)
//   --phases=serial,concurrent,serial
//   --slots=3                at most this many jobs at once in a concurrent phase
//   --out=<dir>              slot-batch.json, samples.ndjson, per-job logs, the phases' out dirs, the shared dist
//   --max-hold-min=14        the whole hold, build included: no job starts once it has passed, a job's cap is cut to what
//                            is left of it, and a phase that cannot finish in time is skipped (the lock rule is 15 min per hold)
//   --stagger-ms=45000       the gap between starts unless the previous job's VRAM has plateaued
//   --reserve-vram=1500 --reserve-commit=24000   kept free on top of the jobs' costs (MB)
//   --guard-commit-free=16000                    the concurrent free-commit floor (C16 margin on this PC)
//   --dist=<dir>             serve this build instead of building one (--build=none: no build, {dist} = dist)
//   --baseline-ms=10000      idle sampling before the first phase
//   --job-cap-min=10         a job running longer is stopped (exit 124)
//   --costs=<file>           learned costs (default ~/.opencity/gpu-farm/costs.json); peaks are appended
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { jobTier } from './gpu-farm/core.mjs';
import { costFromPeak, chooseConcurrent, pickNext } from './lib/admission.mjs';
import { appendCosts, DEFAULT_COSTS, loadCosts } from './lib/costs.mjs';
import { classifyJob, costFor, costKey, jobWorld, primaryScript, raiseClass } from './lib/job-class.mjs';
import { excludedRanges, jobPorts, portExcluded, portsForSlot } from './lib/job-ports.mjs';
import { DEFAULT_GUARD, MachineTracker, startSampler } from './lib/peaks.mjs';
import { freeSlotIndex, logPath, SlotPool } from './lib/slot-pool.mjs';
import { portInSlot } from './lib/slot-port.mjs';
import { checkoutLockBase } from './build-lock.mjs';
import { farmHome } from './gpu-farm/config.mjs';

const here = resolve(fileURLToPath(new URL('../', import.meta.url)));

/** Why no job may start now: ~/.opencity/gpu-farm/PAUSE (as the runner reads it), else null. */
export function pauseReason(file = join(farmHome(), 'gpu-farm', 'PAUSE'), now = Date.now()) {
  if (!existsSync(file)) return null;
  let info = {};
  try { info = JSON.parse(readFileSync(file, 'utf8') || '{}'); } catch { info = {}; }
  let until = Date.parse(info.until ?? '');
  if (!until) { try { until = statSync(file).mtimeMs + 3 * 3600_000; } catch { return null; } }
  return now > until ? null : `paused${info.by ? ` by ${info.by}` : ''} until ${new Date(until).toISOString()}`;
}

/**
 * The cost of a job in the concurrent phase from its first serial run: that run's peaks only when it is a trustworthy
 * measure of a full load (exit 0, sampled, neither capped nor stopped by the guard); otherwise the seed / table cost.
 * A run that died early (a port in use, a crash) peaked low and would be admitted as nearly free.
 */
export function concurrentCost(job, serialResult) {
  const peaks = serialResult?.peaks;
  const trusted = serialResult && serialResult.code === 0 && peaks?.samples > 0 && !serialResult.guard && !serialResult.capped;
  if (!trusted) return { ...job.seedCost, source: `${job.seedCost?.source ?? 'seed'} (serial run ${serialResult ? `exit ${serialResult.code}` : 'missing'})` };
  return { vramMb: costFromPeak(peaks.vramMb), commitMb: costFromPeak(peaks.commitMb), source: 'serial peak' };
}

// ---------------------------------------------------------------- manifest
const fwd = path => path.split('\\').join('/');
const fill = (text, vars) => String(text).replace(/\{(dist|out|phase)\}/g, (_, name) => vars[name] ?? `{${name}}`);

/** Validates a manifest and returns its jobs with ids, scripts and out dirs checked. Throws on duplicates. */
export function checkManifest(manifest, { phaseOut = '{out}' } = {}) {
  if (!manifest || !Array.isArray(manifest.jobs) || !manifest.jobs.length) throw new Error('manifest: no jobs');
  const ids = new Set();
  const scripts = new Map();
  const outs = new Map();
  for (const job of manifest.jobs) {
    if (!job.id || !/^[\w.-]+$/.test(job.id)) throw new Error(`manifest: bad job id ${JSON.stringify(job.id)}`);
    if (ids.has(job.id)) throw new Error(`manifest: duplicate job id ${job.id}`);
    ids.add(job.id);
    if (!Array.isArray(job.argv) || !job.argv.length) throw new Error(`manifest: ${job.id} has no argv`);
    const script = job.argv.map(String).find(word => /(^|\/)scripts\/[\w.-]+\.mjs$/.test(fwd(word)));
    if (script) {
      if (scripts.has(fwd(script))) throw new Error(`manifest: ${job.id} and ${scripts.get(fwd(script))} run the same script ${script}; never the same script twice at once`);
      scripts.set(fwd(script), job.id);
    }
    for (const word of job.argv.map(String)) {
      const out = /^--out=(.+)$/.exec(word)?.[1];
      if (!out) continue;
      const key = fwd(fill(out, { out: phaseOut, dist: '{dist}', phase: '{phase}' })).replace(/\/+$/, '');
      if (outs.has(key)) throw new Error(`manifest: ${job.id} and ${outs.get(key)} write the same out dir ${out}`);
      outs.set(key, job.id);
    }
  }
  return manifest.jobs;
}

// ---------------------------------------------------------------- the report
const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const round = (value, digits = 2) => (value === null || value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/**
 * The trial's verdict from its phases (see docs/GPU_FARM.md "Slots, classes, admission"):
 *   GO          speedup ≥ 1.3, matching exit codes, no guard trip, peak VRAM ≤ 10.7 GB, spill ≤ 512 MB, free commit ≥ 30 GB
 *   CPU-BOUND   speedup < 1.15 and the job trees used ≥ 90 % of the CPU cap: repeat once with OPENCITY_CPU_PERCENT=75
 *   NO-GO       anything else; DOES-NOT-FIT when k < 2; INCOMPLETE without a serial and a concurrent phase
 */
export function decide(report, { goSpeedup = 1.3, cpuBoundSpeedup = 1.15, peakVramMaxMb = 10_700, spillMaxMb = 512, minCommitFreeMb = 30_000,
  cpuCapCores = null } = {}) {
  if (report.k !== null && report.k < 2) return { verdict: 'DOES-NOT-FIT', reasons: [`k = ${report.k}`] };
  const serial = report.phases.filter(phase => phase.kind === 'serial' && !phase.skipped);
  const conc = report.phases.find(phase => phase.kind === 'concurrent' && !phase.skipped);
  if (!serial.length || !conc) return { verdict: 'INCOMPLETE', reasons: ['needs a serial and a concurrent phase'] };
  const serialWall = mean(serial.map(phase => phase.makespanMs));
  const speedup = serialWall / conc.makespanMs;
  const byPhase = phase => Object.fromEntries(phase.jobs.map(job => [job.id, job]));
  const s1 = byPhase(serial[0]);
  const s2 = serial[1] ? byPhase(serial[1]) : null;
  const c = byPhase(conc);
  const flaky = s2 ? Object.keys(s1).filter(id => s2[id] && s1[id].code !== s2[id].code) : [];
  const mismatched = Object.keys(c).filter(id => !flaky.includes(id) && s1[id] && s1[id].code !== c[id].code);
  const soloShared = Math.max(0, ...serial.flatMap(phase => phase.jobs.map(job => job.peaks?.sharedMb ?? 0)));
  const spillMb = Math.max(0, (conc.machine.peakSharedMb ?? 0) - soloShared);
  const reasons = [];
  const facts = { speedup: round(speedup), serialWallMs: Math.round(serialWall), concurrentMakespanMs: conc.makespanMs, flaky, mismatched, spillMb,
    peakVramMb: conc.machine.peakVramMb, minCommitFreeMb: conc.machine.minCommitFreeMb, guardTrips: report.guard.length,
    cpuCoresMean: conc.machine.cpuCoresMean, cpuCapCores };
  if (speedup < goSpeedup) reasons.push(`speedup ${round(speedup)} < ${goSpeedup}`);
  if (mismatched.length) reasons.push(`exit codes differ from serial: ${mismatched.join(', ')}`);
  if (report.guard.length) reasons.push(`guard tripped ${report.guard.length}×`);
  if (conc.machine.peakVramMb !== null && conc.machine.peakVramMb > peakVramMaxMb) reasons.push(`peak VRAM ${conc.machine.peakVramMb} MB > ${peakVramMaxMb}`);
  if (spillMb > spillMaxMb) reasons.push(`GPU spill ${spillMb} MB > ${spillMaxMb}`);
  if (conc.machine.minCommitFreeMb !== null && conc.machine.minCommitFreeMb < minCommitFreeMb) reasons.push(`lowest free commit ${conc.machine.minCommitFreeMb} MB < ${minCommitFreeMb}`);
  if (!reasons.length) return { verdict: 'GO', reasons: [], ...facts };
  if (speedup < cpuBoundSpeedup && cpuCapCores && conc.machine.cpuCoresMean !== null && conc.machine.cpuCoresMean >= 0.9 * cpuCapCores) {
    return { verdict: 'CPU-BOUND', reasons, ...facts };
  }
  return { verdict: 'NO-GO', reasons, ...facts };
}

// ---------------------------------------------------------------- the batch
/**
 * Runs the batch. Returns the report (also written to <out>/slot-batch.json).
 * deps: { sampleOnce (a fake sampler for tests), log, build (async (distDir) => code), excluded (port ranges), platform, sweep, killTree }
 */
export async function runBatch(options, deps = {}) {
  const env = options.env ?? process.env;
  if (env.OPENCITY_LOCK_HELD !== '1') {
    throw new Error('slot-batch runs only under the lock: node scripts/gpu-run.mjs --local -- node scripts/slot-batch.mjs ...');
  }
  if (env.OPENCITY_FARM_JOB) throw new Error('slot-batch does not run as a farm job (a runner claims one job, not several Chromes); use gpu-run --local on this PC');
  const paused = deps.pauseReason ?? (() => pauseReason());
  const log = deps.log ?? (message => console.error(`[slot-batch] ${message}`));
  const root = resolve(options.root ?? here);
  const outRel = fwd(isAbsolute(options.out) ? relative(root, options.out) : options.out).replace(/\/+$/, '');
  const out = resolve(root, outRel);
  const phases = (options.phases ?? ['serial', 'concurrent', 'serial']).map(String);
  const slots = Math.max(1, Math.min(4, Number(options.slots ?? 3)));
  const holdMs = Number(options.maxHoldMin ?? 14) * 60_000;
  const platform = deps.platform ?? process.platform;
  const reserve = { vramMb: Number(options.reserveVram ?? 1500), commitMb: Number(options.reserveCommit ?? 24_000) };
  const guard = options.guard === null ? null : { ...DEFAULT_GUARD, commitFreeMinMb: Number(options.guardCommitFree ?? 16_000), ...(options.guard ?? {}) };
  const jobCapMs = Number(options.jobCapMin ?? 10) * 60_000;
  const costsFile = options.costs ?? DEFAULT_COSTS;
  const manifest = options.manifest;
  const jobs = checkManifest(manifest);
  if (existsSync(join(out, 'slot-batch.json')) && !options.overwrite) throw new Error(`${outRel}/slot-batch.json exists; use a new --out (or --overwrite)`);
  mkdirSync(out, { recursive: true });
  const started = Date.now();

  // One build, served read-only to every job.
  let dist = options.dist ?? null;
  if (!dist) {
    if (options.build === 'none') dist = 'dist';
    else {
      dist = `${outRel}/dist`;
      const code = await (deps.build ?? viteBuild)(root, dist, log);
      if (code !== 0) throw new Error(`build failed (exit ${code})`);
    }
  }
  dist = fwd(dist);

  // Jobs: class (raise-only), cost key, ports.
  const learned = loadCosts(costsFile).keys;
  const sharedEnv = Object.fromEntries(Object.entries(manifest.env ?? {}).map(([key, value]) => [key, fill(value, { dist, out: outRel })]));
  const planned = jobs.map((job, order) => {
    const argv = job.argv.map(String);
    const classified = classifyJob([argv], { root, exclusive: Boolean(job.exclusive) });
    const cls = raiseClass(classified.class, job.class);
    // A job without a scripts/<x>.mjs (an inline `node -e`) is keyed by its id, so two of them are not "the same script".
    const script = classified.scripts.length ? primaryScript([argv], classified.scripts) : `inline-${job.id}`;
    const world = jobWorld([argv], { ...process.env, ...sharedEnv, ...(job.env ?? {}) });
    const key = costKey({ script, world, tier: jobTier([argv]), os: platform });
    const ports = classified.scripts.length ? jobPorts(classified.scripts, { root }) : { ports: [], literal: [], unknown: false };
    // A manifest may state a job's cost ({ vramMb, commitMb }); otherwise the cost table or the seed decides.
    const seedCost = job.cost ? { vramMb: Number(job.cost.vramMb) || 0, commitMb: Number(job.cost.commitMb) || 0, source: 'manifest' }
      : costFor(key, learned, { cls, script, os: platform });
    return { ...job, order, argv, class: cls, hybrid: classified.hybrid, script, world, key, scan: ports, seedCost };
  });
  const ranges = deps.excluded ?? excludedRanges({ platform });
  const slotAllowed = job => slot => slot === 0 || !(job.scan.ports ?? []).some(port => !job.scan.literal.includes(port) && portExcluded(portInSlot(port, slot), ranges));

  // Sampling.
  const machine = new MachineTracker();
  const vramHistory = [];
  let gpuBusyAt = 0;
  let phaseTracker = null;
  const samplesFile = join(out, 'samples.ndjson');
  const pool = new SlotPool({ tempBase: checkoutLockBase(root, env), guard, platform, log, ...(deps.sweep ? { sweep: deps.sweep } : {}), ...(deps.killTree ? { killTree: deps.killTree } : {}),
    onSample: (sample, running) => {
      machine.add(sample, running.map(job => job.usage));
      phaseTracker?.add(sample, running.map(job => job.usage));
      try {
        appendFileSync(samplesFile, `${JSON.stringify({ t: sample.t, vramUsedMb: sample.vramUsedMb, vramTotalMb: sample.vramTotalMb, gpuUtil: sample.gpuUtil,
          commitUsedMb: sample.commitUsedMb, commitFreeMb: sample.commitFreeMb, ramAvailableMb: sample.ramAvailableMb,
          jobs: running.map(job => ({ id: job.id, vramMb: job.usage.vramMb, sharedMb: job.usage.sharedMb, commitMb: job.usage.commitMb })) })}\n`);
      } catch { /* reporting only */ }
    } });
  const sampler = startSampler({ intervalMs: Number(options.intervalMs ?? 1500), platform, sampleOnce: deps.sampleOnce ?? null,
    onError: error => log(`sampler: ${error.message}`),
    onSample: sample => {
      if (sample.vramUsedMb !== null && sample.vramUsedMb !== undefined) vramHistory.push({ t: sample.t, mb: sample.vramUsedMb });
      while (vramHistory.length && vramHistory[0].t < sample.t - 30_000) vramHistory.shift();
      if (!(sample.gpuUtil < 10)) gpuBusyAt = sample.t;
      pool.onSample(sample);
    } });
  pool.sampler = sampler;
  pool.install();
  let pausedUntil = 0;
  pool.onBreach = () => { pausedUntil = Date.now() + 60_000; };

  const report = { started: new Date(started).toISOString(), host: process.env.COMPUTERNAME ?? null, root: fwd(root), out: outRel, dist, slots, reserve, guardFloors: guard,
    jobs: planned.map(job => ({ id: job.id, argv: job.argv, class: job.class, hybrid: job.hybrid, key: job.key, ports: job.scan.ports, literalPorts: job.scan.literal,
      portsUnknown: job.scan.unknown, seedCost: job.seedCost })),
    baseline: null, phases: [], k: null, chosen: null, guard: pool.breaches, decision: null, costsFile: fwd(costsFile) };
  const save = () => { try { writeFileSync(join(out, 'slot-batch.json'), JSON.stringify(report, null, 2)); } catch { /* best effort */ } };

  try {
    // Idle baseline.
    const baselineMs = Number(options.baselineMs ?? 10_000);
    const idle = [];
    const until = Date.now() + baselineMs;
    while (Date.now() < until || (!idle.length && Date.now() < until + 10_000)) {
      await delay(Math.min(500, Math.max(50, baselineMs / 4)));
      const sample = sampler.latest();
      if (sample && !idle.includes(sample)) idle.push(sample);
    }
    const median = key => { const values = idle.map(sample => sample[key]).filter(Number.isFinite).sort((a, b) => a - b); return values.length ? values[Math.floor(values.length / 2)] : null; };
    report.baseline = { vramUsedMb: median('vramUsedMb'), vramTotalMb: median('vramTotalMb'), commitUsedMb: median('commitUsedMb'), commitLimitMb: median('commitLimitMb'),
      commitFreeMb: median('commitFreeMb'), samples: idle.length };
    log(`idle baseline: VRAM ${report.baseline.vramUsedMb}/${report.baseline.vramTotalMb} MB, free commit ${report.baseline.commitFreeMb} MB (${idle.length} samples)`);
    save();

    const counts = {};
    let stopAll = false;
    // The hold cap covers everything from the start of the batch (build and baseline included).
    const left = () => started + holdMs - Date.now();
    const MIN_START_MS = Number(options.minStartMs ?? 60_000); // no job starts with less of the hold left
    // Waits while ~/.opencity/gpu-farm/PAUSE asks the farm to keep off; false when the hold ran out meanwhile.
    const waitUnpaused = async () => {
      let said = false;
      for (let why = paused(); why; why = paused()) {
        if (left() < MIN_START_MS) return false;
        if (!said) { log(`${why}: no new job starts`); said = true; }
        await delay(Math.min(5000, Math.max(250, left() / 10)));
      }
      return left() >= MIN_START_MS;
    };
    for (const kind of phases) {
      counts[kind] = (counts[kind] ?? 0) + 1;
      const name = `${kind === 'serial' ? 's' : 'c'}${counts[kind]}`;
      const phase = { name, kind, skipped: null, jobs: [], makespanMs: null, machine: null };
      report.phases.push(phase);
      const elapsed = Date.now() - started;
      const lastSerial = report.phases.filter(each => each.kind === 'serial' && each.makespanMs !== null).at(-1);
      if (stopAll) { phase.skipped = 'stopped'; continue; }
      if (elapsed >= holdMs) { phase.skipped = `hold cap ${holdMs / 60_000} min reached`; continue; }
      if (kind === 'serial' && lastSerial && elapsed + lastSerial.makespanMs > holdMs) { phase.skipped = `would pass the ${holdMs / 60_000} min hold cap`; continue; }
      const phaseOut = `${outRel}/${name}`;
      const vars = { dist, out: phaseOut, phase: name };
      const spec = job => ({ id: job.id, argv: job.argv.map(word => fill(word, vars)), cwd: root, class: job.class, capMs: Math.max(1000, Math.min(jobCapMs, left())),
        env: { ...Object.fromEntries(Object.entries(manifest.env ?? {}).map(([key, value]) => [key, fill(value, vars)])),
          ...Object.fromEntries(Object.entries(job.env ?? {}).map(([key, value]) => [key, fill(value, vars)])) },
        logFile: logPath(join(out, 'logs', name), job.id), meta: { phase: name, key: job.key, hybrid: job.hybrid } });
      phaseTracker = new MachineTracker();
      const t0 = Date.now();
      if (kind === 'serial') {
        for (const job of planned) {
          if (!(await waitUnpaused())) {
            phase.jobs.push({ id: job.id, code: null, skipped: `hold cap ${holdMs / 60_000} min: under ${MIN_START_MS / 1000} s left` });
            continue;
          }
          const handle = pool.start({ ...spec(job), slot: 0 });
          phase.jobs.push(await handle.done);
          save();
        }
      } else {
        // k: how many fit together, from the serial peaks (learned) or from the cost table.
        const s1 = report.phases.find(each => each.kind === 'serial' && each.jobs.length);
        const costed = planned.map(job => ({ ...job, cost: concurrentCost(job, s1?.jobs.find(result => result.id === job.id)) }));
        // The longest serial run: a concurrent phase lasts at least that long.
        const longest = Math.max(0, ...(s1?.jobs ?? []).map(result => result.wallMs ?? 0));
        if (longest && left() < longest + MIN_START_MS) { phase.skipped = `would pass the ${holdMs / 60_000} min hold cap`; save(); continue; }
        // Budgets from the machine as it is now (other programs may have grown since the baseline), else the baseline.
        const now0 = sampler.latest() ?? {};
        const vramUsedNow = Number.isFinite(now0.vramUsedMb) ? Math.max(now0.vramUsedMb, report.baseline.vramUsedMb ?? 0) : report.baseline.vramUsedMb ?? 0;
        const commitFreeNow = Number.isFinite(now0.commitFreeMb) ? Math.min(now0.commitFreeMb, report.baseline.commitFreeMb ?? Infinity) : report.baseline.commitFreeMb ?? 0;
        const vramBudgetMb = (now0.vramTotalMb ?? report.baseline.vramTotalMb ?? 0) - vramUsedNow - reserve.vramMb;
        const commitBudgetMb = commitFreeNow - reserve.commitMb;
        const chosen = chooseConcurrent(costed.filter(job => job.class !== 'exclusive'), { vramBudgetMb, commitBudgetMb, maxK: slots });
        report.k = chosen.length;
        report.chosen = { ids: chosen.map(job => job.id), vramBudgetMb, commitBudgetMb, costs: Object.fromEntries(costed.map(job => [job.id, job.cost])) };
        log(`k = ${report.k} (VRAM budget ${vramBudgetMb} MB, commit budget ${commitBudgetMb} MB)`);
        if (report.k < 2) { phase.skipped = 'does not fit (k < 2)'; stopAll = true; save(); continue; }
        const queue = [...costed];
        const live = new Map();
        let lastStartAt = 0;
        let breachesAtStart = pool.breaches.length;
        while (queue.length || pool.running.size) {
          if (pool.breaches.length > breachesAtStart) {
            if (queue.length) log(`guard trip: concurrent phase ends; ${queue.length} job(s) not started`);
            for (const job of queue.splice(0)) phase.jobs.push({ id: job.id, code: null, skipped: 'guard trip ended the phase' });
            breachesAtStart = pool.breaches.length;
          }
          if (queue.length && left() < MIN_START_MS) {
            log(`hold cap: ${queue.length} job(s) not started`);
            for (const job of queue.splice(0)) phase.jobs.push({ id: job.id, code: null, skipped: `hold cap ${holdMs / 60_000} min` });
          }
          const pauseNow = queue.length ? paused() : null;
          if (pauseNow && !pool.running.size) { await waitUnpaused(); continue; }
          if (queue.length && !pauseNow) {
            const sample = sampler.latest() ?? {};
            const now = Date.now();
            const tenAgo = vramHistory.find(entry => entry.t >= now - 10_000);
            const runningJobs = [...pool.running.values()].map(handle => ({ ...live.get(handle.id), slot: 'gpu', startedAt: handle.startedAt,
              usage: handle.usage ? { vramMb: handle.usage.vramMb, commitMb: handle.usage.commitMb } : null }));
            const jobsVram = runningJobs.reduce((sum, job) => sum + (job.usage?.vramMb ?? 0), 0);
            const foreignVramMb = Number.isFinite(sample.vramUsedMb) ? Math.max(0, sample.vramUsedMb - (report.baseline.vramUsedMb ?? 0) - jobsVram) : 0;
            const state = { now, running: runningJobs, lastStartAt, pausedUntil,
              vramRiseMb: tenAgo && sample.vramUsedMb !== undefined && sample.vramUsedMb !== null ? sample.vramUsedMb - tenAgo.mb : null,
              gpuUtil: sample.gpuUtil ?? null, gpuQuietMs: now - gpuBusyAt, foreignVramMb,
              vramTotalMb: sample.vramTotalMb ?? report.baseline.vramTotalMb, vramUsedMb: sample.vramUsedMb ?? null, idleVramMb: report.baseline.vramUsedMb ?? 0,
              commitLimitMb: sample.commitLimitMb ?? report.baseline.commitLimitMb, commitUsedMb: sample.commitUsedMb ?? null, idleCommitMb: report.baseline.commitUsedMb ?? 0 };
            const candidates = queue.map(job => {
              const slot = freeSlotIndex(pool, report.k, slotAllowed(job));
              return { ...job, slotIndex: slot, ports: slot === null ? null : portsForSlot(job.scan, slot), checkout: root };
            }).filter(job => job.slotIndex !== null);
            const pick = candidates.length ? pickNext(candidates, state, { slots: { gpu: report.k, cpu: 0 }, reserve, staggerMs: Number(options.staggerMs ?? 45_000),
              exclusiveOk: true, maxVramPercent: 100 }) : { job: null };
            if (pick.job) {
              queue.splice(queue.findIndex(job => job.id === pick.job.id), 1);
              live.set(pick.job.id, pick.job);
              const handle = pool.start({ ...spec(pick.job), slot: pick.job.slotIndex });
              lastStartAt = handle.startedAt;
              handle.done.then(result => { phase.jobs.push(result); save(); });
            }
          }
          await delay(250);
        }
        await pool.drain();
        await delay(0);
      }
      phase.makespanMs = Date.now() - t0;
      phase.machine = phaseTracker.summary;
      phaseTracker = null;
      for (const result of phase.jobs) {
        const job = planned.find(each => each.id === result.id);
        if (result.code === null || result.code === undefined) continue;
        result.contaminated = Boolean(job?.hybrid && result.concurrentWith?.length);
        result.ranAlone = !result.concurrentWith?.length;
      }
      log(`${name}: ${phase.jobs.map(job => `${job.id}=${job.code}`).join(' ')} in ${Math.round(phase.makespanMs / 1000)} s`);
      save();
    }
  } finally {
    pool.killAllSync('batch ending');
    sampler.stop();
    pool.uninstall();
  }

  // Peaks into the cost table: every job that passed, flagged when it shared the machine (a failed run may have peaked low).
  appendCosts(costsFile, report.phases.flatMap(phase => phase.jobs.filter(job => job.peaks?.samples && job.code === 0).map(job => ({
    key: planned.find(each => each.id === job.id).key,
    sample: { vramMb: job.peaks.vramMb, commitMb: job.peaks.commitMb, sharedMb: job.peaks.sharedMb, at: new Date(job.endedAt).toISOString(), phase: phase.name,
      ranAlone: job.ranAlone, code: job.code, source: 'slot-batch' },
  }))));
  const cpuPercent = Number(env.OPENCITY_CPU_PERCENT ?? 50) || 100;
  report.decision = decide(report, { cpuCapCores: (machine.coreCount * Math.min(100, cpuPercent)) / 100 });
  report.machine = machine.summary;
  report.finished = new Date().toISOString();
  report.holdMs = Date.now() - started;
  save();
  return report;
}

/** `node node_modules/vite/bin/vite.js build --outDir <dist>`, finding node_modules up the tree (worktrees share it). */
async function viteBuild(root, dist, log) {
  let dir = root;
  let vite = null;
  for (let i = 0; i < 6 && !vite; i += 1) {
    const candidate = join(dir, 'node_modules', 'vite', 'bin', 'vite.js');
    if (existsSync(candidate)) vite = candidate;
    dir = dirname(dir);
  }
  if (!vite) throw new Error('vite not found in node_modules');
  log(`building ${dist}`);
  const child = spawn(process.execPath, [vite, 'build', '--outDir', dist, '--emptyOutDir'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  return new Promise(done => { child.on('exit', code => done(code ?? 1)); child.on('error', () => done(127)); });
}

/** The console table. */
export function table(report) {
  const lines = [];
  const ids = report.jobs.map(job => job.id);
  const phases = report.phases.filter(phase => !phase.skipped);
  lines.push(['job', ...phases.map(phase => phase.name)].map(cell => String(cell).padEnd(14)).join(''));
  for (const id of ids) {
    lines.push([id, ...phases.map(phase => {
      const job = phase.jobs.find(each => each.id === id);
      if (!job || job.code === null || job.code === undefined) return '-';
      return `${job.code} ${Math.round(job.wallMs / 1000)}s ${job.peaks?.vramMb ?? '?'}M`;
    })].map(cell => String(cell).padEnd(14)).join(''));
  }
  lines.push(['makespan', ...phases.map(phase => `${Math.round(phase.makespanMs / 1000)} s`)].map(cell => String(cell).padEnd(14)).join(''));
  for (const phase of report.phases.filter(each => each.skipped)) lines.push(`${phase.name}: skipped (${phase.skipped})`);
  const d = report.decision ?? {};
  lines.push(`verdict: ${d.verdict}${d.reasons?.length ? ` (${d.reasons.join('; ')})` : ''}`);
  if (d.speedup !== undefined) lines.push(`speedup ${d.speedup}, peak VRAM ${d.peakVramMb} MB, spill ${d.spillMb} MB, lowest free commit ${d.minCommitFreeMb} MB, CPU ${d.cpuCoresMean}/${d.cpuCapCores} cores`);
  return lines.join('\n');
}

function parse(argv) {
  const out = {};
  for (const arg of argv) {
    const match = /^--([\w-]+)(?:=(.*))?$/s.exec(arg);
    if (!match) throw new Error(`unexpected argument ${arg}`);
    out[match[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = match[2] ?? true;
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parse(process.argv.slice(2));
    if (!args.manifest || !args.out) throw new Error('usage: node scripts/slot-batch.mjs --manifest=<json> --out=<dir> [--phases=serial,concurrent,serial] [--slots=3] [--max-hold-min=14] ...');
    if (process.env.OPENCITY_LOCK_HELD !== '1') throw new Error('refusing to start outside the lock: run it as node scripts/gpu-run.mjs --local -- node scripts/slot-batch.mjs ...');
    const root = here;
    const manifest = JSON.parse(readFileSync(resolve(process.cwd(), args.manifest), 'utf8'));
    const report = await runBatch({ ...args, root, manifest, phases: String(args.phases ?? 'serial,concurrent,serial').split(','),
      reserveVram: args.reserveVram, reserveCommit: args.reserveCommit, guardCommitFree: args.guardCommitFree, overwrite: Boolean(args.overwrite) });
    console.log(table(report));
    console.log(`report: ${report.out}/slot-batch.json`);
    process.exitCode = report.phases.some(phase => phase.jobs.some(job => job.code && job.code !== 0)) ? 1 : 0;
  } catch (error) {
    console.error(`[slot-batch] ${error.message}`);
    process.exitCode = 2;
  }
}
