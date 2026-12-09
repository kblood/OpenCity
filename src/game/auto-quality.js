// Automatic quality (P1). The settings default is AUTO, which used to mean "MEDIUM, always". Now it means:
//   1. A start tier from what the browser says about the machine: a software renderer starts at MINIMAL, an integrated or
//      mobile GPU at LOW, everything else at MEDIUM (HIGH is never picked automatically). A tier the governor settled on in an
//      earlier session is remembered and used instead when it is lower.
//   2. A governor that watches the frame interval while the game is rendering continuously (walking, driving) and steps the
//      tier down when the game stays slow: the mean interval over the last ~2.5 s above 1000/40 ms, three checks in a row
//      (one per second), outside the few seconds after a tier change, a resume or a load. One step at a time, never below
//      MINIMAL. It never steps up on its own: at a 60 Hz cap a fast and a barely-fast machine both show 16.7 ms, so "room to
//      spare" cannot be read from intervals; the player can pick a higher tier in Settings or with Q.
// Pure logic, no DOM and no three.js, so the tests drive it with synthetic frames.

const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render|microsoft basic|software/i;
// Integrated and mobile GPUs: Intel HD/UHD/Iris/Arc-less iGPUs, AMD APUs ("Radeon(TM) Graphics", Vega N), Apple's base chips
// are fast enough for MEDIUM, ARM GPUs are not.
const INTEGRATED = /intel\(r\)?\s*(hd|uhd|iris)|intel.*(hd|uhd|iris) graphics|radeon\(tm\) graphics|radeon graphics|radeon vega \d|vega \d+ graphics|mali|adreno|powervr|videocore|apple gpu/i;

/** Start tier index (0 MINIMAL ... 3 HIGH) from the WebGL renderer string and the machine's hints. */
export function initialTier({ renderer = '', cores = 8, memoryGB = 8, remembered = null } = {}) {
  let tier = 2;
  if (SOFTWARE.test(renderer)) tier = 0;
  else if (INTEGRATED.test(renderer) || cores <= 4 || memoryGB <= 4) tier = 1;
  if (Number.isInteger(remembered) && remembered >= 0 && remembered < tier) tier = remembered;
  return tier;
}

export const GOVERNOR = Object.freeze({
  budgetMs: 1000 / 40,   // a mean frame interval above this is "too slow"
  windowMs: 2500,        // the mean is over the frames of the last 2.5 s
  checkMs: 1000,         // one verdict per second
  strikes: 3,            // three slow verdicts in a row step the tier down
  graceMs: 5000,         // no verdicts for 5 s after a tier change, a resume or the start
  gapMs: 250,            // a longer interval is an idle gap or a pause, not a slow frame
  minFrames: 20,         // a verdict needs at least this many frames in the window
});

export function createQualityGovernor({ tier, onStep, config = GOVERNOR }) {
  const times = [], intervals = [];
  let current = tier, strikes = 0, graceUntil = -Infinity, lastCheck = -Infinity, last;
  let enabled = true, steps = 0, lastVerdict = null;

  function reset(now) {
    times.length = intervals.length = 0;
    strikes = 0;
    last = undefined;
    graceUntil = now + config.graceMs;
  }

  return {
    get tier() { return current; },
    get enabled() { return enabled; },
    get steps() { return steps; },
    get lastVerdict() { return lastVerdict; },
    setEnabled(value, now = 0) { enabled = Boolean(value); reset(now); },
    /** The tier changed for another reason (the player picked one); start watching it afresh. */
    setTier(value, now = 0) { current = value; reset(now); },
    /** The clock stopped (pause, hidden tab, a menu): the next interval is not a frame. */
    pause(now = 0) { reset(now); },
    /** Call once per rendered frame with its timestamp (ms). Returns the new tier when it stepped down, else null. */
    frame(now) {
      if (!enabled) return null;
      if (last !== undefined) {
        const interval = now - last;
        if (interval <= config.gapMs) { times.push(now); intervals.push(interval); }
      }
      last = now;
      while (times.length && now - times[0] > config.windowMs) { times.shift(); intervals.shift(); }
      if (now < graceUntil || now - lastCheck < config.checkMs) return null;
      lastCheck = now;
      if (intervals.length < config.minFrames) { lastVerdict = null; return null; }
      let sum = 0;
      for (const value of intervals) sum += value;
      const mean = sum / intervals.length;
      lastVerdict = { meanMs: mean, frames: intervals.length, slow: mean > config.budgetMs };
      strikes = lastVerdict.slow ? strikes + 1 : 0;
      if (strikes < config.strikes || current <= 0) return null;
      current--;
      steps++;
      reset(now);
      onStep?.(current, lastVerdict);
      return current;
    },
  };
}

/** Pixel ratio for a canvas of `width` x `height` CSS pixels: the device ratio, capped by the tier's ratio and by a pixel budget
 *  (a 4K monitor at MEDIUM would otherwise shade 3-4 times the pixels of a 1080p one for the same picture). */
export function pixelRatioFor({ width, height, deviceRatio = 1, tierRatio = 1, budgetPixels = Infinity }) {
  const cap = Math.sqrt(budgetPixels / Math.max(1, width * height));
  return Math.max(0.5, Math.min(deviceRatio || 1, tierRatio, cap));
}
