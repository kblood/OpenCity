// GameSystems anim-graph extension: quality tiers. One table decides what each character pays for:
//   HIGH     full layers, hand + foot IK on every contact, foot ground IK, look-at, fingers, inertialized blends, warping
//   MEDIUM   hand IK only (the contacts that read: handle, wheel, roof edge), no foot IK / look-at, inertialized blends
//   LOW      no hand/foot IK: baked poses + root warping only, short crossfades, no additive layers
//   MINIMAL  snap or very short crossfade, root warping only, pose updates at a reduced rate for distant characters
// Joint limits: HIGH / MEDIUM clamp every limited joint and solve IK inside the limits, LOW clamps the limbs only (arms,
// wrists, legs, ankles), MINIMAL only keeps knees and elbows bending the right way.
// limits: joint-limit mode (humanoid LIMIT_MODES: all / limbs / hinges / off) of the post-IK clamp pass; limitIK: the IK
// solvers pick bend directions inside the limits (limits.js).
// rateHz: pose re-evaluation cap (0 = every frame); farRateHz is applied by animators flagged `far`.
export const ANIM_TIERS = Object.freeze({
  HIGH: Object.freeze({ name: 'HIGH', ik: ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'], look: true, groundFeet: true, fingers: true,
    additive: true, overrides: true, blendMode: 'inertial', blendScale: 1, rateHz: 0, farRateHz: 30, limits: 'all', limitIK: true }),
  MEDIUM: Object.freeze({ name: 'MEDIUM', ik: ['leftHand', 'rightHand'], look: false, groundFeet: false, fingers: true,
    additive: true, overrides: true, blendMode: 'inertial', blendScale: 1, rateHz: 0, farRateHz: 20, limits: 'all', limitIK: true }),
  LOW: Object.freeze({ name: 'LOW', ik: [], look: false, groundFeet: false, fingers: false,
    additive: false, overrides: true, blendMode: 'crossfade', blendScale: 0.6, rateHz: 0, farRateHz: 15, limits: 'limbs', limitIK: false }),
  MINIMAL: Object.freeze({ name: 'MINIMAL', ik: [], look: false, groundFeet: false, fingers: false,
    additive: false, overrides: false, blendMode: 'crossfade', blendScale: 0.35, rateHz: 30, farRateHz: 8, limits: 'hinges', limitIK: false }),
});
export const TIER_NAMES = Object.freeze(Object.keys(ANIM_TIERS));
export const tierOf = t => (typeof t === 'string' ? ANIM_TIERS[t.toUpperCase()] : t) || ANIM_TIERS.HIGH;
export const tierAllowsIK = (tier, effector) => tier.ik.includes(effector);
