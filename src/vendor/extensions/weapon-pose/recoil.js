// GameSystems weapon-pose extension: visual recoil as damped springs in weapon space. A shot is a velocity impulse on
// three channels (muzzle rise, sideways jitter, rearward kick) plus a body channel the layer spreads into the chest and
// shoulder. Every channel is an under-damped spring (damping ratio 0.7): the muzzle peaks about 40-60 ms after the shot and
// settles within `settle` seconds, with a small overshoot below the line of sight, as a held firearm returns. On top, each
// shot leaves a slow climb (the part of the rise the shooter has not pulled back yet) that recovers over `recover` seconds,
// so sustained automatic fire walks the muzzle up and settles once the trigger is released.
//
// Profile (per class in classes.js, overridable per weapon in the catalog `recoil` field):
//   rise    peak muzzle rise of one shot (degrees)
//   back    peak rearward travel along the bore (metres)
//   body    0..1 how much of the shot reaches the torso (rifle butt into the shoulder: high; pistol: low)
//   settle  seconds until the spring is back within 2 %
//   climb   0..1 share of the rise each shot leaves as slow climb (default 0.2)
//   recover seconds for the climb to fall to 1/e (default 0.35)
// The impulse is scaled so a single shot reaches exactly the peak. Seeded and allocation-free.

const DEG = Math.PI / 180;
const ZETA = 0.7;
const ZD = Math.sqrt(1 - ZETA * ZETA);
// impulse v0 on x'' = -w^2 x - 2 zeta w x' peaks at v0 / w * PEAK
const PEAK = Math.exp(-ZETA / ZD * Math.atan2(ZD, ZETA));
const SUB = 1 / 240;

/** Deterministic 0..1 sequence (mulberry32). */
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Create a recoil state. profile: { rise (deg), back (m), body (0..1), settle (s) }. Returns
 * { pitch (rad, muzzle up, spring + climb), yaw (rad, + = muzzle left), back (m), body (0..1), climb, kick(scale), update(dt),
 * reset(), peakPitch }.
 */
export function createRecoil(profile = {}, seed = 1) {
  const rise = (profile.rise ?? 4) * DEG, back = profile.back ?? 0.02, body = profile.body ?? 0.3;
  const settle = Math.max(0.06, profile.settle ?? 0.22);
  const climb = rise * (profile.climb ?? 0.2), recover = Math.max(0.05, profile.recover ?? 0.35);
  let drift = 0;
  const w = 4 / (ZETA * settle);
  const rnd = seeded(seed);
  // channel state: x, v for pitch, yaw, back
  const x = new Float64Array(3), v = new Float64Array(3);
  const r = {
    pitch: 0, yaw: 0, back: 0, body: 0, peakPitch: rise, peakBack: back, omega: w,
    /** Current slow climb (rad, part of pitch). */
    get climb() { return drift; },
    /** One shot (scale 0..n: a stronger load or a two-handed grip below 1). */
    kick(scale = 1) {
      const s = scale * (0.9 + 0.2 * rnd());
      v[0] += rise * w / PEAK * s;
      v[1] += rise * 0.28 * (rnd() * 2 - 1) * w / PEAK * s;
      v[2] += back * w / PEAK * s;
      drift += climb * s;
    },
    update(dt) {
      if (!(dt > 0)) return r;
      let left = Math.min(dt, 0.25);
      while (left > 1e-9) {
        const h = Math.min(SUB, left);
        left -= h;
        for (let i = 0; i < 3; i++) {
          v[i] += (-w * w * x[i] - 2 * ZETA * w * v[i]) * h;
          x[i] += v[i] * h;
        }
      }
      drift *= Math.exp(-Math.min(dt, 0.25) / recover);
      r.pitch = x[0] + drift; r.yaw = x[1]; r.back = x[2];
      r.body = body * Math.max(0, x[2] / (back || 1));
      return r;
    },
    reset() { x.fill(0); v.fill(0); drift = 0; r.pitch = r.yaw = r.back = r.body = 0; return r; },
    /** True while any channel is still moving visibly. */
    get active() { return Math.abs(x[0]) > 1e-4 || Math.abs(v[0]) > 1e-3 || Math.abs(x[2]) > 1e-5 || drift > 1e-4; },
  };
  return r;
}
