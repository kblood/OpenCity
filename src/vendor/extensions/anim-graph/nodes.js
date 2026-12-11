// GameSystems anim-graph extension: pose source nodes the state machine plays - a single clip, 1D and 2D blend spaces
// (all samples share one normalised phase, so feet stay in sync while the blend moves), or a custom function.
// A node: { reset(phase), advance(dt, params), evaluate(out), phase, time, duration, fire(cb), clip? }.
import { createPose, blendPose } from './pose.js';
import { sampleClip, eventsBetween } from './clip.js';
import { clamp } from './math.js';

/** One clip. speed: playback rate (number or params => number). */
export function clipNode(clip, { speed = 1 } = {}) {
  let t = 0, t0 = 0;
  return {
    clip, get duration() { return clip.duration; },
    get time() { return t; }, get phase() { return clip.loop ? (t / clip.duration) % 1 : Math.min(1, t / clip.duration); },
    get done() { return !clip.loop && t >= clip.duration; },
    reset(phase = 0) { t = t0 = phase * clip.duration; },
    advance(dt, params) {
      t0 = t;
      t += dt * (typeof speed === 'function' ? speed(params) : speed);
      if (!clip.loop && t > clip.duration) t = clip.duration;
    },
    evaluate(out) { return sampleClip(clip, t, out); },
    fire(cb) { return eventsBetween(clip, t0, t, cb); },
  };
}

/**
 * 1D blend space. samples: [{ clip, at }] sorted by `at` (e.g. speed in m/s); param: params key. matchSpeed: playback
 * rate follows param / blended clip speed so in-place feet match the root speed (clip.speed from fromAvatarClip).
 */
export function blend1D({ samples, param, matchSpeed = false, minRate = 0.5, maxRate = 2 }) {
  const S = [...samples].sort((a, b) => a.at - b.at);
  const tmp = createPose();
  let phase = 0, phase0 = 0, ia = 0, ib = 0, w = 0, value = 0;
  const pick = v => {
    value = v;
    if (v <= S[0].at) { ia = ib = 0; w = 0; return; }
    if (v >= S[S.length - 1].at) { ia = ib = S.length - 1; w = 0; return; }
    let i = 0;
    while (i < S.length - 2 && v > S[i + 1].at) i++;
    ia = i; ib = i + 1; w = (v - S[i].at) / (S[i + 1].at - S[i].at);
  };
  const dur = () => S[ia].clip.duration + (S[ib].clip.duration - S[ia].clip.duration) * w;
  return {
    samples: S, get duration() { return dur(); }, get time() { return phase * dur(); }, get phase() { return phase; },
    get weights() { return { a: S[ia], b: S[ib], w }; }, done: false,
    reset(p = 0) { phase = phase0 = p; },
    advance(dt, params) {
      pick(Number(params[param]) || 0);
      let rate = 1;
      if (matchSpeed) {
        const sp = S[ia].clip.speed + (S[ib].clip.speed - S[ia].clip.speed) * w;
        if (sp > 0.05) rate = clamp(Math.abs(value) / sp, minRate, maxRate);
      }
      phase0 = phase;
      phase += (dt * rate) / dur();
      phase -= Math.floor(phase);
    },
    evaluate(out) {
      const a = S[ia].clip, b = S[ib].clip;
      sampleClip(a, phase * a.duration, out);
      if (ib !== ia && w > 0) { sampleClip(b, phase * b.duration, tmp); blendPose(out, out, tmp, w); }
      return out;
    },
    fire(cb) {
      // events of the dominant sample, by phase
      const c = (w < 0.5 ? S[ia] : S[ib]).clip;
      let p1 = phase; if (p1 < phase0) p1 += 1;
      return eventsBetween(c, phase0 * c.duration, p1 * c.duration, cb);
    },
  };
}

/**
 * 2D blend space (e.g. [strafe velocity x, forward velocity z]). samples: [{ clip, at: [x, y] }]. Weights by gradient
 * band interpolation (Johansen 2009), which is smooth, needs no triangulation and gives exact weights on the samples.
 */
export function blend2D({ samples, params: [px, py] }) {
  const S = samples, n = S.length, W = new Float32Array(n), tmp = createPose();
  let phase = 0, phase0 = 0;
  const weights = (x, y) => {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let wi = 1;
      const ax = S[i].at[0], ay = S[i].at[1];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const bx = S[j].at[0] - ax, by = S[j].at[1] - ay, l2 = bx * bx + by * by;
        if (l2 < 1e-9) continue;
        wi = Math.min(wi, 1 - ((x - ax) * bx + (y - ay) * by) / l2);
      }
      W[i] = Math.max(0, wi); sum += W[i];
    }
    if (sum > 0) for (let i = 0; i < n; i++) W[i] /= sum; else W[0] = 1;
  };
  const dur = () => { let d = 0; for (let i = 0; i < n; i++) d += W[i] * S[i].clip.duration; return d || S[0].clip.duration; };
  return {
    samples: S, weights: W, get duration() { return dur(); }, get phase() { return phase; }, get time() { return phase * dur(); }, done: false,
    reset(p = 0) { phase = phase0 = p; },
    advance(dt, params) {
      weights(Number(params[px]) || 0, Number(params[py]) || 0);
      phase0 = phase; phase += dt / dur(); phase -= Math.floor(phase);
    },
    evaluate(out) {
      let acc = 0, first = true;
      for (let i = 0; i < n; i++) {
        if (W[i] < 1e-3) continue;
        const c = S[i].clip;
        if (first) { sampleClip(c, phase * c.duration, out); acc = W[i]; first = false; continue; }
        sampleClip(c, phase * c.duration, tmp);
        acc += W[i];
        blendPose(out, out, tmp, W[i] / acc);
      }
      return out;
    },
    fire(cb) {
      let best = 0; for (let i = 1; i < n; i++) if (W[i] > W[best]) best = i;
      const c = S[best].clip; let p1 = phase; if (p1 < phase0) p1 += 1;
      return eventsBetween(c, phase0 * c.duration, p1 * c.duration, cb);
    },
  };
}

/** Custom node: evaluate(out, dt, params) writes a pose (procedural poses, an action runner, a ragdoll snapshot). */
export function fnNode({ evaluate, duration = 1, loop = true }) {
  let t = 0, dt0 = 0, p = null;
  return {
    get duration() { return duration; }, get time() { return t; }, get phase() { return loop ? (t / duration) % 1 : Math.min(1, t / duration); },
    get done() { return !loop && t >= duration; },
    reset(phase = 0) { t = phase * duration; },
    advance(dt, params) { t += dt; dt0 = dt; p = params; },
    evaluate(out) { return evaluate(out, dt0, p, t); },
    fire() { return 0; },
  };
}
