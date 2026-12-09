// Farm scheduling, stage 1: may this job start on this machine now? One pure function, used by slot-batch today and by
// the broker and runner in stage 2. No I/O; tests/admission.test.js covers it.
//
//   no new admission while: draining | updatePending | paused (after a guard trip) | an exclusive job is running
//   exclusive: only when nothing runs, exclusiveOk, nothing foreign holds the GPU, and GPU utilisation < 10 % for 10 s
//   otherwise: a free slot of the right kind (cpu or gpu; blender uses a gpu slot; a cpu job may also take a free gpu slot)
//     used       = max(idleBaseline + Σ cost(running),  live − Σ actual(running) + Σ max(cost, actual)(running))
//     vramFree   = total − used.vram   − reserve.vram;   commitFree = limit − used.commit − reserve.commit
//     (live − Σ actual is the idle desktop plus whatever other programs took since the baseline; a running job counts as
//     its cost until it has grown past it)
//     the cost fits both
//     its ports do not overlap any running job's ports; unknown ports only start on an empty machine
//     the same script is not already running in this checkout
//     the last start was ≥ staggerMs ago, or the previous job's VRAM has plateaued (< plateauMb over the last 10 s);
//     a cpu job is not staggered (its cost is small and fixed; lastStartAt is the last start of a job that is not cpu)
// A job alone on the machine is admitted even when its (deliberately strict) seed cost does not fit, unless something
// foreign holds the GPU: that is today's one-at-a-time behaviour. Whoever runs the job must then run the guard's solo
// floors (job-hygiene runHygienic with `measure`, or the slot pool); the stage-2 runner has to do the same before it
// uses this.
// Backfill past a head job that does not fit is allowed for headWaitMs (5 min); after that the machine drains for it, so
// a big job (or an exclusive one behind it) is not starved by a stream of small ones.
import { classOf } from './job-class.mjs';
import { portsOverlap } from './job-ports.mjs';

export const DEFAULT_CAPACITY = {
  slots: { gpu: 1, cpu: 0 }, // = today
  reserve: { vramMb: 1500, commitMb: 24_000, ramMb: 3072 },
  exclusiveOk: true, staggerMs: 45_000, plateauMb: 200, quietMs: 10_000, quietUtil: 10, yieldVramMb: 1500, maxVramPercent: 85,
  headWaitMs: 300_000,
};

/** capacity merged over the defaults (one level deep for slots and reserve). */
export function capacityOf(capacity = {}) {
  return { ...DEFAULT_CAPACITY, ...capacity, slots: { ...DEFAULT_CAPACITY.slots, ...capacity.slots },
    reserve: { ...DEFAULT_CAPACITY.reserve, ...capacity.reserve } };
}

const known = value => typeof value === 'number' && Number.isFinite(value);
const costOf = job => ({ vramMb: job?.cost?.vramMb ?? 0, commitMb: job?.cost?.commitMb ?? 0 });
const usageOf = job => ({ vramMb: known(job?.usage?.vramMb) ? job.usage.vramMb : 0, commitMb: known(job?.usage?.commitMb) ? job.usage.commitMb : 0 });

/**
 * Free VRAM and commit on a machine, by the formula above. `machine`:
 *   { vramTotalMb, vramUsedMb, idleVramMb, commitLimitMb, commitUsedMb, idleCommitMb, running: [job + { usage? }] }
 * job.usage ({ vramMb, commitMb }) is what the job's tree uses now (0 when unknown). Unknown live values fall back to
 * baseline + Σ cost. Returns { vramFreeMb, commitFreeMb } (null when the total is unknown).
 */
export function freeMemory(machine, capacity = {}) {
  const cap = capacityOf(capacity);
  const running = machine.running ?? [];
  const sum = key => running.reduce((total, job) => total + costOf(job)[key], 0);
  const actual = key => running.reduce((total, job) => total + usageOf(job)[key], 0);
  const held = key => running.reduce((total, job) => total + Math.max(costOf(job)[key], usageOf(job)[key]), 0);
  // Live usage with each running job's actual share swapped for max(cost, actual): memory other programs took after the
  // baseline is counted, and a job that has not reached its cost yet still holds it.
  const liveHeld = (live, key) => (known(live) ? Math.max(0, live - actual(key)) + held(key) : 0);
  // The VRAM reserve is at least what the 85 % rule leaves free: the rest would spill into system RAM.
  const vramReserve = known(machine.vramTotalMb) && cap.maxVramPercent > 0 && cap.maxVramPercent < 100
    ? Math.max(cap.reserve.vramMb, machine.vramTotalMb * (1 - cap.maxVramPercent / 100)) : cap.reserve.vramMb;
  const vramFreeMb = known(machine.vramTotalMb)
    ? machine.vramTotalMb - Math.max(liveHeld(machine.vramUsedMb, 'vramMb'), (machine.idleVramMb ?? 0) + sum('vramMb')) - vramReserve
    : null;
  const commitFreeMb = known(machine.commitLimitMb)
    ? machine.commitLimitMb - Math.max(liveHeld(machine.commitUsedMb, 'commitMb'), (machine.idleCommitMb ?? 0) + sum('commitMb')) - cap.reserve.commitMb
    : null;
  return { vramFreeMb: vramFreeMb === null ? null : Math.round(vramFreeMb), commitFreeMb: commitFreeMb === null ? null : Math.round(commitFreeMb) };
}

/**
 * Whether `job` may start now. `job`: { id, class, cost: { vramMb, commitMb }, ports: [N] | null, script, checkout, solo }.
 * `machine`: { now, running: [job + { startedAt }], lastStartAt, vramRiseMb (VRAM growth over the last 10 s, or null),
 *   gpuUtil, gpuQuietMs (how long utilisation has been under quietUtil), foreignVramMb, draining, updatePending,
 *   pausedUntil, vramTotalMb, vramUsedMb, idleVramMb, commitLimitMb, commitUsedMb, idleCommitMb }.
 * Returns { ok: true, slot: 'gpu'|'cpu' } or { ok: false, reason }.
 */
export function fits(job, machine, capacity = {}) {
  const cap = capacityOf(capacity);
  const now = machine.now ?? Date.now();
  const running = machine.running ?? [];
  const cls = classOf(job);
  const no = reason => ({ ok: false, reason });
  if (machine.draining) return no('draining');
  if (machine.updatePending) return no('update pending');
  if (machine.pausedUntil && now < machine.pausedUntil) return no(`paused after a guard trip for ${Math.ceil((machine.pausedUntil - now) / 1000)} s`);
  if (running.some(other => classOf(other) === 'exclusive' || other.solo)) return no('an exclusive job is running');
  const foreign = machine.foreignVramMb ?? 0;
  if (cls === 'exclusive' || job.solo) {
    if (running.length) return no(`${job.solo ? 'solo' : 'exclusive'}: waits for an empty machine (${running.length} running)`);
    if (cls === 'exclusive' && !cap.exclusiveOk) return no('this machine does not take exclusive jobs');
    if (cls === 'exclusive' && foreign >= cap.yieldVramMb) return no(`exclusive: another process holds ${foreign} MB VRAM`);
    if (cls === 'exclusive' && known(machine.gpuUtil) && !((machine.gpuQuietMs ?? 0) >= cap.quietMs)) {
      return no(`exclusive: GPU not quiet (< ${cap.quietUtil} %) for ${cap.quietMs / 1000} s yet`);
    }
    return { ok: true, slot: 'gpu' };
  }
  // A slot of the right kind.
  const used = { gpu: 0, cpu: 0 };
  for (const other of running) used[other.slot ?? (classOf(other) === 'cpu' ? 'cpu' : 'gpu')] += 1;
  let slot = null;
  if (cls === 'cpu' && used.cpu < cap.slots.cpu) slot = 'cpu';
  else if (used.gpu < cap.slots.gpu) slot = 'gpu';
  if (!slot) return no(`no free ${cls === 'cpu' ? 'cpu or gpu' : 'gpu'} slot (${used.gpu}/${cap.slots.gpu} gpu, ${used.cpu}/${cap.slots.cpu} cpu)`);
  // Memory.
  const cost = costOf(job);
  const { vramFreeMb, commitFreeMb } = freeMemory(machine, cap);
  const vramOk = cost.vramMb <= 0 || (vramFreeMb !== null && cost.vramMb <= vramFreeMb);
  const commitOk = cost.commitMb <= 0 || (commitFreeMb !== null && cost.commitMb <= commitFreeMb);
  if (!vramOk || !commitOk) {
    const why = !vramOk ? `needs ${cost.vramMb} MB VRAM, ${vramFreeMb ?? 'unknown'} free` : `needs ${cost.commitMb} MB commit, ${commitFreeMb ?? 'unknown'} free`;
    // Alone on the machine: today's behaviour, unless something foreign holds the GPU (the old binary yield).
    if (running.length || (cost.vramMb > 0 && foreign >= cap.yieldVramMb)) return no(why);
  }
  if (running.length) {
    // Ports.
    if (job.ports === null || job.ports === undefined) return no('ports unknown: only starts on an empty machine');
    const clash = running.find(other => portsOverlap(job.ports, other.ports ?? null));
    if (clash) return no(`ports overlap with ${clash.id}`);
    // The same script twice in one checkout shares its out dir and dist.
    const twin = running.find(other => other.script && other.script === job.script && (other.checkout ?? null) === (job.checkout ?? null));
    if (twin) return no(`${job.script} already running (${twin.id})`);
    // Stagger: let the previous load reach its peak before judging free memory. A cpu job (no VRAM, a small fixed commit
    // cost) does not wait for it.
    const since = now - (machine.lastStartAt ?? 0);
    const plateaued = known(machine.vramRiseMb) && machine.vramRiseMb < cap.plateauMb && since >= cap.quietMs;
    if (cls !== 'cpu' && since < cap.staggerMs && !plateaued) return no(`stagger: last start ${Math.round(since / 1000)} s ago`);
  }
  return { ok: true, slot };
}

/**
 * The next job to start from `queue` (oldest first), or none. An exclusive or solo job at the head drains the machine:
 * nothing else starts until it has run. Otherwise the first job that fits starts (backfill), until the head has waited
 * `headWaitMs` (job.queuedAt; a job without one never ages): then the machine drains for the head.
 * Returns { job, slot } | { job: null, drain: bool, reason }.
 */
export function pickNext(queue, machine, capacity = {}) {
  if (!queue.length) return { job: null, drain: false, reason: 'queue empty' };
  const cap = capacityOf(capacity);
  const now = machine.now ?? Date.now();
  const head = queue[0];
  if ((classOf(head) === 'exclusive' || head.solo) && (machine.running ?? []).length) {
    return { job: null, drain: true, reason: `draining for ${classOf(head) === 'exclusive' ? 'exclusive' : 'solo'} job ${head.id}` };
  }
  let first = null;
  for (const job of queue) {
    const verdict = fits(job, machine, capacity);
    if (verdict.ok) return { job, slot: verdict.slot };
    first ??= verdict.reason;
    if (job === head && known(head.queuedAt) && cap.headWaitMs > 0 && now - head.queuedAt >= cap.headWaitMs) {
      return { job: null, drain: true, reason: `head job ${head.id} waited ${Math.round((now - head.queuedAt) / 1000)} s (${verdict.reason}); no backfill` };
    }
    // An exclusive job further back never jumps an earlier one, and is never started while others run.
  }
  return { job: null, drain: false, reason: first };
}

/** Learned cost from one measured peak (slot-batch's k decision): max(peak × 1.25, peak + 800). */
export const costFromPeak = peakMb => Math.round(Math.max(peakMb * 1.25, peakMb + 800));

/**
 * The largest set of jobs (at most `maxK`) whose costs fit the budgets together. `jobs`: [{ id, cost: { vramMb, commitMb } }].
 * Greedy over ascending VRAM, which is optimal for "how many fit" with one dominant resource. Returns the chosen jobs.
 */
export function chooseConcurrent(jobs, { vramBudgetMb, commitBudgetMb, maxK = 3 }) {
  const sorted = [...jobs].sort((a, b) => (a.cost.vramMb - b.cost.vramMb) || (a.cost.commitMb - b.cost.commitMb));
  const chosen = [];
  let vram = 0;
  let commit = 0;
  for (const job of sorted) {
    if (chosen.length >= maxK) break;
    if (vram + job.cost.vramMb > vramBudgetMb || commit + job.cost.commitMb > commitBudgetMb) continue;
    chosen.push(job);
    vram += job.cost.vramMb;
    commit += job.cost.commitMb;
  }
  return chosen;
}

export { SEEDS } from './job-class.mjs';
