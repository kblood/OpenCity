// Master peak limiter for a Web Audio graph: a fast, hard compressor above `threshold` with its automatic make-up gain
// trimmed back out (so sound below the threshold passes at unity), then a soft clipper that keeps every sample under
// `ceiling` (dBFS). Cheap enough for every tier: one DynamicsCompressorNode, one GainNode, one WaveShaperNode.
//
//   const limiter = createMasterLimiter(context);   // connect everything to limiter.input; limiter.output -> destination
//   limiter.reduction()                              // current gain reduction (dB, <= 0)

const db = value => 10 ** (value / 20);

/**
 * The Web Audio make-up gain (spec: "makeup gain = (1 / full-range gain) ^ 0.6", the full-range gain being what the curve
 * does to a 0 dBFS input). Returned in dB so the trim can remove it.
 */
export function compressorMakeupDb(threshold, knee, ratio) {
  // Curve for a 0 dB input: above the knee it is threshold + knee + (0 - threshold - knee) / ratio (approximately,
  // the soft knee adds a little), which is accurate to a few tenths of a dB for knee <= 3 dB.
  const kneeEnd = threshold + knee;
  const out = kneeEnd >= 0 ? 0 : kneeEnd + (0 - kneeEnd) / ratio;
  return -0.6 * out;
}

/** A soft-clip transfer curve: linear to `knee` x ceiling, then a tanh shoulder that approaches the ceiling. */
export function clipCurve(ceiling = db(-0.3), knee = 0.85, points = 2048) {
  const curve = new Float32Array(points);
  const a = ceiling * knee, span = ceiling - a;
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    const m = Math.abs(x) * 2; // the curve covers input +/-2 (6 dB over full scale) before it saturates
    const y = m <= a ? m : a + span * Math.tanh((m - a) / span);
    curve[i] = Math.sign(x) * Math.min(y, ceiling);
  }
  return curve;
}

export function createMasterLimiter(context, { threshold = -3, knee = 1, ratio = 20, attack = 0.001, release = 0.12,
  ceiling = -0.3, oversample = 'none' } = {}) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = threshold;
  compressor.knee.value = knee;
  compressor.ratio.value = ratio;
  compressor.attack.value = attack;
  compressor.release.value = release;
  const trim = context.createGain();
  trim.gain.value = db(-compressorMakeupDb(threshold, knee, ratio));
  // The WaveShaper maps [-1, 1] to the curve, so the input is halved first and the curve spans +/-2 of the signal.
  const pre = context.createGain();
  pre.gain.value = 0.5;
  const clip = context.createWaveShaper();
  clip.curve = clipCurve(db(ceiling));
  clip.oversample = oversample;
  compressor.connect(trim);
  trim.connect(pre);
  pre.connect(clip);
  return {
    input: compressor,
    output: clip,
    reduction: () => compressor.reduction ?? 0,
    dispose() { for (const node of [compressor, trim, pre, clip]) { try { node.disconnect(); } catch { /* already */ } } },
  };
}
