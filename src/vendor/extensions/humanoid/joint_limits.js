// GameSystems humanoid extension: the default anatomical joint-limit profile of the canonical humanoid. Pure data (degrees,
// character frame +X = the character's LEFT, +Y up, +Z forward), engine-free and rig-free: a runtime (anim-graph limits.js)
// resolves it against one body's rest geometry (restGeometry(): bone directions, elbow/knee hinge axes, rest bends), so the
// same profile fits every rig the humanoid bone maps retarget onto. Per-rig overrides merge over it.
//
// Each entry describes the LEFT side (or a centre joint); right-side joints mirror it (directions x -> -x, twist range
// negated). A joint's rotation (canonical pose delta, parent-relative, character frame at rest) is split by swing-twist
// about the bone's rest direction:
//   swing  where the bone points, measured from a reference direction `ref` ('rest' = the bone's rest direction) as an
//          angle toward `flexDir` (+ = flexion, - = extension) and toward `sideDir` (+ = that way). A 'cone' clamps the
//          (flex, side) angle pair to a per-quadrant ellipse; a 'hinge' (knee, elbow) clamps them independently: the bend
//          about the rig's hinge axis to [flex] (absolute anatomical angle; the rest bend is subtracted per rig) and the
//          off-hinge wobble to the small [side] range, so the joint bends one way only.
//   twist  rotation about the bone's rest direction, clamped to [twist]. `twistToParent` (wrists) hands twist beyond the
//          range to the parent (forearm pronation) before clamping, so a turned hand rolls the forearm instead of stopping.
// Groups decide which joints a quality tier limits (LIMIT_MODES).
//
// The ragdoll's physics cones (hitreact ragdoll.js RAGDOLL_JOINTS, from the Nightfall NPC profile) are tuned symmetric
// cones for stability and stay separate data: their centres and twist ranges lie inside this profile
// (webxr-demo/tests/anim-graph-limits.test.js checks it), but the symmetric cones are wider than a hinge on its blocked side.

/** Joint-limit groups each mode applies. */
export const LIMIT_MODES = Object.freeze({
  all: Object.freeze(['spine', 'neck', 'clavicle', 'shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle']),
  limbs: Object.freeze(['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle']),
  hinges: Object.freeze(['elbow', 'knee']),
  off: Object.freeze([]),
});

const spineSeg = (flex, ext, side, twist) => ({ type: 'cone', group: 'spine', ref: 'rest', flexDir: [0, 0, 1], sideDir: [1, 0, 0],
  flex: [-ext, flex], side: [-side, side], twist: [-twist, twist] });

/** Default profile (degrees). Generous where game poses need room (car entry, steering, carjacks), tight where a wrong pose shows. */
export const JOINT_LIMIT_PROFILE = Object.freeze({
  spine: spineSeg(30, 20, 20, 20),
  chest: spineSeg(28, 18, 18, 20),
  upperChest: spineSeg(24, 15, 15, 18),
  neck: { type: 'cone', group: 'neck', ref: 'rest', flexDir: [0, 0, 1], sideDir: [1, 0, 0], flex: [-40, 45], side: [-35, 35], twist: [-60, 60] },
  head: { type: 'cone', group: 'neck', ref: 'rest', flexDir: [0, 0, 1], sideDir: [1, 0, 0], flex: [-35, 30], side: [-25, 25], twist: [-50, 50] },
  // clavicle: elevation (+Y) / depression and protraction (+Z) / retraction
  leftShoulder: { type: 'cone', group: 'clavicle', ref: 'rest', flexDir: [0, 0, 1], sideDir: [0, 1, 0], flex: [-15, 20], side: [-10, 30], twist: [-15, 15] },
  // glenohumeral: measured from straight out to the side; forward (flexion) to across the chest, back, up, down past the hip
  leftUpperArm: { type: 'cone', group: 'shoulder', ref: [1, 0, 0], flexDir: [0, 0, 1], sideDir: [0, 1, 0], flex: [-80, 135], side: [-112, 100], twist: [-95, 95] },
  // elbow: absolute flexion 0..150 (5 deg hyperextension), almost no varus/valgus, forearm pronation/supination as twist
  leftLowerArm: { type: 'hinge', group: 'elbow', hinge: 'rig', flex: [-5, 150], side: [-5, 5], twist: [-100, 100] },
  // wrist: palm flexion / extension, radial (+, thumb side) / ulnar deviation; twist beyond +-20 goes to the forearm
  leftHand: { type: 'cone', group: 'wrist', ref: 'rest', flexDir: 'palm', sideDir: 'thumb', flex: [-70, 80], side: [-35, 22], twist: [-20, 20], twistToParent: true },
  // hip: measured from straight down; flexion forward, abduction (+X, outward) / adduction
  leftUpperLeg: { type: 'cone', group: 'hip', ref: [0, -1, 0], flexDir: [0, 0, 1], sideDir: [1, 0, 0], flex: [-30, 130], side: [-30, 60], twist: [-45, 45] },
  // knee: absolute flexion 0..150 (5 deg hyperextension), bends backward only
  leftLowerLeg: { type: 'hinge', group: 'knee', hinge: 'rig', flex: [-5, 150], side: [-10, 10], twist: [-30, 30] },
  // ankle: dorsiflexion (+, toes up) / plantarflexion, toe-in/out, inversion/eversion as twist
  leftFoot: { type: 'cone', group: 'ankle', ref: 'rest', flexDir: [0, 1, 0], sideDir: [1, 0, 0], flex: [-50, 42], side: [-20, 20], twist: [-25, 25] },
});

/** Profile entry for any canonical joint name (right side mirrored from the left), or null when unlimited. */
export function limitFor(name, profile = JOINT_LIMIT_PROFILE) {
  const right = name.startsWith('right'), key = right ? 'left' + name.slice(5) : name;
  const e = profile[name] ?? profile[key];
  if (!e) return null;
  if (!right || profile[name]) return e;
  const m = v => (Array.isArray(v) ? [-v[0], v[1], v[2]] : v);
  return { ...e, ref: m(e.ref), flexDir: m(e.flexDir), sideDir: m(e.sideDir), twist: [-e.twist[1], -e.twist[0]] };
}

/** Merge per-rig overrides ({ joint: { flex: [..], twist: [..], ... } | null to unlimit }) over a profile. */
export function mergeLimitProfile(base = JOINT_LIMIT_PROFILE, overrides = {}) {
  const out = { ...base };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (v === null) out[k] = null;
    else out[k] = { ...(limitFor(k, base) || {}), ...v };
  }
  return out;
}
