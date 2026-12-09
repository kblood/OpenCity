// GameSystems weapon-pose extension: per-class defaults. Everything here is data: hand frames in WEAPON space, stance
// placements in TORSO space for the neutral body (eye height 1.553 m, scaled by the rig), timings, reload keys and tiers.
//
// Weapon frame (docs/weapon_pose.md, OpenCity docs/W1_WEAPON_ANIMATION_NOTES.md section 3): metres, +Y up, -Z forward
// (muzzle / striking tip), +X to the right of a right-handed user. Character frame (anim-graph): +X left, +Y up, +Z forward.
// Torso frame: the upperChest joint's position and world rotation (so placements follow twist, lean and walk sway).
// A hand frame is { F, D, palm }: F = wrist -> middle knuckle, D = back of the hand (dorsal), both weapon-frame directions;
// palm = [along, depth]: the socket sits `along` x (wrist -> middle knuckle length) along F from the wrist joint and
// `depth` metres toward the palm (-D) from it. The IK puts the wrist where that point lands on the socket.

const n = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const frame = (F, D, palm) => Object.freeze({ F: Object.freeze(n(F)), D: Object.freeze(n(D)), palm: Object.freeze(palm) });

/** Right-hand firing grip on a pistol grip (pistols, the rifle family): knuckles forward-down across the grip, back of the hand right. */
const FIRING = frame([0, -0.26, -0.97], [1, 0.05, 0], [0.78, 0.03]);
/** Firing hand on a long gun's pistol grip: the elbow is out to the side, so the hand comes in from the right. */
const FIRING_LONG = frame([-0.3, -0.25, -0.92], [0.95, 0, -0.31], [0.78, 0.03]);
/** Support hand on a pistol: wraps over the firing hand's fingers on the left side, thumb forward, canted down. */
const PISTOL_SUPPORT = frame([0.3, -0.45, -0.84], [-0.94, -0.2, -0.25], [0.66, 0.042]);
/** Support hand under a handguard: the handguard lies diagonally across the palm, fingers wrap up the right side. */
const HANDGUARD = frame([0.38, -0.17, -0.91], [-0.4, -0.92, 0], [0.82, 0.034]);
/** Hammer grip on a knife or sword handle: knuckles toward the edge (-Y), thumb toward the tip, back of the hand right. */
const HAMMER = frame([0, -1, 0.05], [1, 0, 0], [0.76, 0.026]);
/** Bat: both thumbs toward the barrel; the right (top) hand's palm faces the striking side (-Y), the left (bottom) hand's back does. */
const BAT_TOP = frame([1, 0, 0], [0, 1, 0], [0.76, 0.028]);
const BAT_BOTTOM = frame([1, 0, 0], [0, -1, 0], [0.76, 0.028]);
/** Support hand holding a magazine from below: index finger up its front edge, back of the hand to the left. */
const MAG_HOLD = frame([0, 0.9, -0.42], [-1, 0, 0.1], [0.55, 0.03]);
/** Support hand stripping a rifle magazine: palm on its left side, fingers round its front. */
const MAG_STRIP = frame([0.25, -0.2, -0.95], [-1, 0, 0.1], [0.6, 0.032]);
/** Overhand grip on a pistol slide (fingers over the top to the right side). */
const SLIDE = frame([1, -0.35, 0], [0, 1, 0.2], [0.62, 0.035]);
/** Pinch on a charging handle / bolt. */
const PINCH = frame([0.2, 0.2, -0.95], [-0.7, 0.7, 0], [0.92, 0.02]);
/** Reaching down into a belt pouch: fingers down, back of the hand outward (body-space frame). */
const POUCH = frame([0.1, -0.95, 0.25], [0.9, 0.05, 0.3], [0.62, 0.03]);

export const HAND_FRAMES = Object.freeze({ FIRING, FIRING_LONG, PISTOL_SUPPORT, HANDGUARD, HAMMER, BAT_TOP, BAT_BOTTOM, MAG_HOLD, MAG_STRIP, SLIDE, PINCH, POUCH });

// Finger curls 0..1 (thumb, index, middle, ring, little). The trigger finger lies straight along the frame unless firing.
export const CURLS = Object.freeze({
  firing: Object.freeze([0.5, 0.18, 0.92, 0.96, 0.96]),
  trigger: Object.freeze([0.5, 0.62, 0.92, 0.96, 0.96]),
  support: Object.freeze([0.3, 0.8, 0.86, 0.9, 0.92]),
  handguard: Object.freeze([0.55, 0.7, 0.76, 0.8, 0.84]),
  fist: Object.freeze([0.7, 0.95, 0.95, 0.95, 0.95]),
  hold: Object.freeze([0.62, 0.9, 0.92, 0.94, 0.95]),
  open: Object.freeze([0.12, 0.1, 0.1, 0.12, 0.14]),
  pinch: Object.freeze([0.62, 0.58, 0.7, 0.86, 0.9]),
  mag: Object.freeze([0.55, 0.15, 0.82, 0.9, 0.92]),
});

// Stance tables, one per mode. Placement:
//   place 'sight'  rear sight on the line from the eye to the target, `eye` metres ahead of the eye (pistol sight picture)
//   place 'stock'  butt in the shoulder pocket (dropped `drop` m), bore at the target (aim modes) or fixed (carry)
//   place 'grip'   grip at `at` (torso frame offset from upperChest, neutral body), bore at the target or fixed
//   place 'hand'   one-handed: the base pose's right wrist stays, only the hand turns (pistol sprint)
// Fixed orientations (carry / run): pitch = muzzle below the torso's horizon (+ down), yaw = muzzle left of the torso's
// forward (+ left), roll = cant (+ top to the right). Torso: twist = chest yaw (+ left) beyond the aim share, lean = forward
// pitch (rad), yawShare / pitchShare = part of the aim direction the spine takes, head = [pitch down, roll right] before
// the cheek weld, shrug = right clavicle lift, protract = both clavicles forward (rad), weld = the head solves the eye onto
// the sight line, relief = [min, max] eye-to-rear-sight distance for the weld (m), neck = most the weld turns the neck (rad;
// the joint limits clamp it on limit tiers). pocket (class level): shoulder-pocket offset from the right shoulder joint in
// the upper-chest frame (m).
// poles: elbow directions in torso space (right, left). offGuard (one-handed melee): the free left hand's guard in guard
// mode, palm point `at` (torso frame), knuckle direction F and back-of-hand direction D (torso frame).
// Melee weapons keep their fixed pitch / yaw / roll in guard mode (the torso turns toward the aim); firearms aim the bore.
export const CLASSES = Object.freeze({
  pistol: Object.freeze({
    hands: 2, long: false, frames: { primary: FIRING, support: PISTOL_SUPPORT }, supportCurl: 'support',
    ads: { place: 'sight', eye: 0.58, twist: 0, lean: 0.1, yawShare: 0.85, pitchShare: 0.45, head: [0.22, 0], shrug: 0.06, protract: 0.16, look: 1 },
    weaver: { place: 'sight', eye: 0.52, twist: -0.42, lean: 0.07, yawShare: 0.85, pitchShare: 0.45, head: [0.06, 0.04], shrug: 0.03, protract: 0.08, look: 1,
      poles: [[-0.25, -0.9, -0.2], [0.45, -0.85, 0.1]] },
    hip: { place: 'grip', at: [-0.02, 0.18, 0.46], twist: 0, lean: 0.06, yawShare: 0.85, pitchShare: 0.35, head: [0, 0], shrug: 0.02, protract: 0.12, look: 1 },
    carry: { place: 'grip', at: [-0.005, -0.2, 0.3], pitch: 0.65, yaw: 0.1, roll: 0, twist: 0, lean: 0.03, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0, protract: 0.08, look: 0 },
    run: { place: 'hand', pitch: 1.05, yaw: 0.1, roll: -0.25, twist: 0, lean: 0.05, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0, protract: 0, look: 0, oneHand: true },
    reloadSpace: { place: 'grip', at: [0.0, 0.16, 0.3], pitch: -0.28, yaw: 0.32, roll: 0.4 },
    poles: [[-0.35, -0.9, -0.15], [0.35, -0.9, -0.15]],
    holster: 'hip-right', draw: 0.48, stow: 0.55, massKg: 0.9,
    recoil: { rise: 7.5, back: 0.03, body: 0.08, settle: 0.2 },
  }),
  rifle: Object.freeze({
    hands: 2, long: true, frames: { primary: FIRING_LONG, support: HANDGUARD }, supportCurl: 'handguard', pocket: [0.05, 0.012, 0.06],
    // ADS: the stock rides 3 cm high in the pocket so the right eye meets the sights with the neck inside its range
    ads: { place: 'stock', drop: -0.03, weld: 1, relief: [0.07, 0.16], neck: 0.7, twist: -0.32, lean: 0.12, yawShare: 0.9, pitchShare: 0.75, head: [0.1, 0.25], shrug: 0.14, protract: 0.06, look: 1 },
    hip: { place: 'stock', drop: 0.06, twist: -0.28, lean: 0.09, yawShare: 0.9, pitchShare: 0.65, head: [0.04, 0.05], shrug: 0.08, protract: 0.04, look: 1 },
    carry: { place: 'stock', drop: 0.09, pitch: 0.5, yaw: 0.6, roll: 0.05, twist: -0.22, lean: 0.04, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0.05, protract: 0.03, look: 0 },
    run: { place: 'grip', at: [-0.06, 0.02, 0.26], pitch: 0.72, yaw: 0.95, roll: 0.3, twist: -0.06, lean: 0.1, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0, protract: 0.04, look: 0 },
    reloadSpace: { place: 'stock', drop: 0.1, pitch: 0.22, yaw: 0.3, roll: 0.45 },
    poles: [[-0.55, -0.8, -0.2], [0.2, -1, 0.05]],
    holster: 'back', draw: 0.66, stow: 0.72, massKg: 3.2,
    recoil: { rise: 3.2, back: 0.024, body: 0.45, settle: 0.26 },
  }),
  knife: Object.freeze({ hands: 1, melee: true, frames: { primary: HAMMER }, holster: 'belt-left', draw: 0.32, stow: 0.36, massKg: 0.25,
    offGuard: { at: [0.1, 0.2, 0.3], F: [-0.15, 0.9, 0.4], D: [0.25, -0.38, 0.89] },
    carry: { place: 'hand', pitch: 0.35, yaw: 0, roll: 0, twist: 0, lean: 0.02, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0, protract: 0, look: 0 },
    guard: { place: 'grip', at: [-0.12, 0, 0.36], pitch: -0.55, yaw: 0.25, roll: -0.2, twist: -0.25, lean: 0.12, yawShare: 0.7, pitchShare: 0.2, head: [0.06, 0], shrug: 0.04, protract: 0.06, look: 1 },
    block: { at: [-0.06, 0.2, 0.3], pitch: -1.1, yaw: 0.1, roll: -0.2, twist: -0.1, lean: 0.05 },
    swing: 'slash',
    swings: {
      // forehand slash, right to left across the target line: short wrist-and-elbow arc
      slash: { dur: 0.42, keys: [
        { u: 0.28, ev: 'windup', at: [-0.26, 0.07, 0.26], pitch: -0.3, yaw: -0.45, roll: -0.6, twist: -0.5, hips: -0.1, lean: 0.08 },
        { u: 0.45, ev: 'contact', at: [-0.08, 0.02, 0.5], pitch: -0.1, yaw: 0.4, roll: -0.9, twist: -0.05, hips: 0.1, lean: 0.2 },
        { u: 0.56, ev: 'contactEnd', at: [0.08, 0, 0.45], yaw: 1.1, twist: 0.15, hips: 0.15 },
        { u: 0.74, ev: 'follow', at: [0.18, -0.06, 0.3], pitch: 0.1, yaw: 1.7, roll: -1.1, twist: 0.3, hips: 0.15, lean: 0.15 },
      ] },
      // thrust: cock back, extend the arm with the hips behind it
      thrust: { dur: 0.45, keys: [
        { u: 0.26, ev: 'windup', at: [-0.18, -0.04, 0.16], pitch: -0.1, yaw: 0.05, twist: -0.4, hips: -0.15, lean: 0.04 },
        { u: 0.46, ev: 'contact', at: [-0.04, 0.02, 0.5], pitch: -0.22, yaw: -0.15, twist: 0.15, hips: 0.15, lean: 0.28 },
        { u: 0.58, ev: 'contactEnd', at: [-0.05, 0.02, 0.48] },
        { u: 0.76, ev: 'follow', at: [-0.1, 0, 0.42], twist: -0.1, hips: 0.05, lean: 0.15 },
      ] },
    },
    poles: [[-0.6, -0.8, -0.1], [0.5, -0.85, 0]] }),
  sword: Object.freeze({ hands: 1, melee: true, frames: { primary: HAMMER }, holster: 'back', draw: 0.58, stow: 0.62, massKg: 1.2,
    offGuard: { at: [0.14, 0.12, 0.24], F: [-0.15, 0.9, 0.4], D: [0.25, -0.38, 0.89] },
    carry: { place: 'hand', pitch: 0.55, yaw: 0, roll: 0, twist: 0, lean: 0.02, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0, protract: 0, look: 0 },
    guard: { place: 'grip', at: [-0.08, 0.06, 0.36], pitch: -0.75, yaw: 0.35, roll: 0, twist: -0.3, lean: 0.1, yawShare: 0.7, pitchShare: 0.2, head: [0.05, 0], shrug: 0.03, protract: 0.05, look: 1 },
    block: { at: [-0.12, 0.3, 0.32], pitch: -0.15, yaw: 1.35, roll: 1.5, twist: -0.15, lean: 0.05 },
    swing: 'cut',
    swings: {
      // diagonal cut: hand over the right shoulder with the torso coiled, hips lead, blade through the target line in
      // front of the body, follow-through down to the left hip
      cut: { dur: 0.78, keys: [
        { u: 0.3, ev: 'windup', at: [-0.22, 0.3, 0.08], pitch: -1.3, yaw: -2.2, roll: 0.5, twist: -0.7, hips: -0.2, lean: 0 },
        { u: 0.44, at: [-0.18, 0.22, 0.3], pitch: -0.9, yaw: -0.6, roll: 0.6, twist: -0.35, hips: 0.1, lean: 0.1 },
        { u: 0.5, ev: 'contact', at: [-0.04, 0.08, 0.48], pitch: -0.15, yaw: 0.35, roll: 0.8, twist: 0.05, hips: 0.25, lean: 0.2 },
        { u: 0.58, ev: 'contactEnd', at: [0.04, -0.02, 0.38], pitch: 0.35, yaw: 0.9, twist: 0.3, hips: 0.3 },
        { u: 0.73, ev: 'follow', at: [0.08, -0.1, 0.3], pitch: 0.75, yaw: 1.5, twist: 0.5, hips: 0.3, lean: 0.18 },
      ] },
      thrust: { dur: 0.62, keys: [
        { u: 0.28, ev: 'windup', at: [-0.2, 0.04, 0.12], pitch: -0.15, yaw: 0.05, twist: -0.45, hips: -0.2, lean: 0.02 },
        { u: 0.48, ev: 'contact', at: [-0.04, 0.06, 0.5], pitch: -0.32, yaw: -0.3, twist: 0.2, hips: 0.2, lean: 0.32 },
        { u: 0.6, ev: 'contactEnd', at: [-0.05, 0.06, 0.48] },
        { u: 0.78, ev: 'follow', at: [-0.08, 0.06, 0.45], twist: -0.15, hips: 0.05, lean: 0.15 },
      ] },
    },
    poles: [[-0.25, -0.95, 0], [0.5, -0.85, 0]] }),
  bat: Object.freeze({ hands: 2, melee: true, frames: { primary: BAT_TOP, support: BAT_BOTTOM }, supportCurl: 'fist', holster: 'back', draw: 0.58, stow: 0.62, massKg: 0.95,
    carry: { place: 'grip', at: [-0.12, 0.25, 0.12], pitch: -2.3, yaw: 0, roll: -1.5, twist: 0, lean: 0.02, yawShare: 0, pitchShare: 0, head: [0, 0], shrug: 0.03, protract: 0, look: 0, oneHand: true },
    guard: { place: 'grip', at: [-0.12, 0.2, 0.2], pitch: -0.9, yaw: -2.6, roll: -1.5, twist: -0.4, lean: 0.1, yawShare: 0.6, pitchShare: 0.15, head: [0.04, 0], shrug: 0.05, protract: 0.05, look: 1 },
    // across the face, barrel to the right (top hand right, knob hand left)
    block: { at: [-0.2, 0.22, 0.3], pitch: -0.1, yaw: -1.45, roll: -1.5, twist: 0, lean: 0.04 },
    swing: 'swing',
    swings: {
      // heavy flat swing: load onto the back foot (shoulders turned, hands back at shoulder height), the hips fire first,
      // the shoulders follow, arms extend at contact in front of the lead hip, the follow-through wraps around the lead
      // shoulder, and the bat comes back over the head to the guard (endYaw: one full turn on)
      swing: { dur: 1.05, endYaw: 2 * Math.PI, keys: [
        { u: 0.3, ev: 'windup', at: [-0.2, 0.16, 0.06], pitch: -0.75, yaw: -2.35, twist: -0.85, lean: 0, hips: -0.2 },
        { u: 0.42, at: [-0.24, 0.02, 0.18], pitch: -0.15, yaw: -1.75, twist: -0.55, lean: 0.08, hips: 0.15 },
        { u: 0.49, ev: 'contact', at: [-0.02, -0.04, 0.38], pitch: -0.18, yaw: 0.15, twist: 0.05, lean: 0.18, hips: 0.3 },
        { u: 0.55, ev: 'contactEnd', at: [0.12, -0.03, 0.35], pitch: -0.15, yaw: 0.95, twist: 0.4, hips: 0.35 },
        { u: 0.7, ev: 'follow', at: [0.22, 0.08, 0.2], pitch: -0.5, yaw: 2.1, twist: 0.75, lean: 0.12, hips: 0.35 },
        { u: 0.82, at: [0.15, 0.2, 0.12], pitch: -0.95, yaw: 2.8, twist: 0.6, hips: 0.25 },
      ] },
    },
    poles: [[-0.5, -0.85, 0], [0.4, -0.9, 0]] }),
});
// catalog animClass / class values -> pose class (a held throwable uses the knife's one-handed hammer grip)
export const CLASS_ALIASES = Object.freeze({
  smg: 'rifle', shotgun: 'rifle', carbine: 'rifle', 'assault-rifle': 'rifle', 'battle-rifle': 'rifle', marksman: 'rifle', sniper: 'rifle',
  lmg: 'rifle', revolver: 'pistol', machete: 'sword', crowbar: 'sword', club: 'bat', pipe: 'bat', throwable: 'knife', grenade: 'knife',
});
export const classOf = name => (CLASSES[CLASS_ALIASES[name] ?? name] ? CLASS_ALIASES[name] ?? name : null);

// Body mounts (holsters, slings) for the neutral body: `at` = where the weapon's `attach_holster` socket sits, as an offset
// from `bone`'s rest head (character frame); forward = the muzzle / tip direction, up = the weapon's +Y, both in the bone's
// rest frame.
export const MOUNTS = Object.freeze({
  'hip-right': Object.freeze({ bone: 'hips', at: [-0.2, 0.0, 0.0], forward: [0, -1, -0.12], up: [0, 0.12, 1] }),
  'thigh-right': Object.freeze({ bone: 'hips', at: [-0.19, -0.12, 0.03], forward: [0, -1, -0.05], up: [0, 0.05, 1] }),
  back: Object.freeze({ bone: 'upperChest', at: [-0.06, 0.04, -0.15], forward: [0.5, 0.85, -0.08], up: [-0.85, 0.5, 0] }),
  'belt-left': Object.freeze({ bone: 'hips', at: [0.17, 0.02, 0.06], forward: [0.1, -1, 0.15], up: [0, 0.15, 1] }),
});

// Reload keys for the support hand. u = normalised reload time. space: 'weapon' (weapon frame, follows the gun) or 'hips'
// (offset from the hips joint, character frame of the neutral body). mag: where the magazine is from this key on
// ('weapon' seated, 'hand' in the support hand, 'none' hidden: dropped or stowed). ev: event emitted when u passes the key.
// The gun moves into the class `reloadSpace` while 0.1 < u < 0.9.
const K = (u, space, at, hand, curl, mag, ev = null) => Object.freeze({ u, space, at: Object.freeze(at), hand, curl, mag, ev });
export const RELOADS = Object.freeze({
  pistol: Object.freeze({
    full: Object.freeze([
      K(0, 'support', null, null, 'support', 'weapon'),
      K(0.1, 'weapon', [-0.07, -0.06, 0.05], PISTOL_SUPPORT, 'open', 'none', 'magOut'),
      K(0.34, 'hips', [0.13, 0.05, 0.13], POUCH, 'hold', 'hand', 'magGrab'),
      K(0.54, 'mag', [0, 0, -0.07], MAG_HOLD, 'mag', 'hand'),
      K(0.64, 'mag', [0, 0, 0], MAG_HOLD, 'mag', 'weapon', 'magIn'),
      K(0.84, 'support', null, null, 'support', 'weapon'),
      K(1, 'support', null, null, 'support', 'weapon'),
    ]),
    empty: Object.freeze([
      K(0, 'support', null, null, 'support', 'weapon'),
      K(0.08, 'weapon', [-0.07, -0.06, 0.05], PISTOL_SUPPORT, 'open', 'none', 'magOut'),
      K(0.28, 'hips', [0.13, 0.05, 0.13], POUCH, 'hold', 'hand', 'magGrab'),
      K(0.45, 'mag', [0, 0, -0.07], MAG_HOLD, 'mag', 'hand'),
      K(0.54, 'mag', [0, 0, 0], MAG_HOLD, 'mag', 'weapon', 'magIn'),
      K(0.66, 'mechanism', [0, 0.012, 0.0], SLIDE, 'hold', 'weapon'),
      K(0.76, 'mechanism', [0, 0.012, 0.05], SLIDE, 'hold', 'weapon', 'rack'),
      K(0.88, 'support', null, null, 'support', 'weapon'),
      K(1, 'support', null, null, 'support', 'weapon'),
    ]),
  }),
  rifle: Object.freeze({
    full: Object.freeze([
      K(0, 'support', null, null, 'handguard', 'weapon'),
      K(0.13, 'mag', [-0.02, 0, -0.035], MAG_STRIP, 'hold', 'weapon'),
      K(0.22, 'mag', [-0.02, 0, -0.2], MAG_STRIP, 'hold', 'hand', 'magOut'),
      K(0.42, 'hips', [0.13, 0.06, 0.12], POUCH, 'hold', 'hand', 'magGrab'),
      K(0.6, 'mag', [-0.02, 0, -0.09], MAG_STRIP, 'hold', 'hand'),
      K(0.7, 'mag', [-0.02, 0, -0.035], MAG_STRIP, 'hold', 'weapon', 'magIn'),
      K(0.88, 'support', null, null, 'handguard', 'weapon'),
      K(1, 'support', null, null, 'handguard', 'weapon'),
    ]),
    empty: Object.freeze([
      K(0, 'support', null, null, 'handguard', 'weapon'),
      K(0.11, 'mag', [-0.02, 0, -0.035], MAG_STRIP, 'hold', 'weapon'),
      K(0.19, 'mag', [-0.02, 0, -0.2], MAG_STRIP, 'hold', 'hand', 'magOut'),
      K(0.36, 'hips', [0.13, 0.06, 0.12], POUCH, 'hold', 'hand', 'magGrab'),
      K(0.51, 'mag', [-0.02, 0, -0.09], MAG_STRIP, 'hold', 'hand'),
      K(0.59, 'mag', [-0.02, 0, -0.035], MAG_STRIP, 'hold', 'weapon', 'magIn'),
      K(0.69, 'mechanism', [0, 0, 0], PINCH, 'pinch', 'weapon'),
      K(0.79, 'mechanism', [0, 0, 0.075], PINCH, 'pinch', 'weapon', 'rack'),
      K(0.9, 'support', null, null, 'handguard', 'weapon'),
      K(1, 'support', null, null, 'handguard', 'weapon'),
    ]),
  }),
});

// Quality tiers. Arm IK always runs while a weapon is held (it is what keeps the hands on it).
//   limitIK: the arm IK picks elbow directions inside the joint limits; fingers: per-finger grip curls;
//   weld: rifle cheek weld (eye onto the sight line); look: head look-at; recoilBody: recoil reaches chest and shoulder
export const WEAPON_TIERS = Object.freeze({
  HIGH: Object.freeze({ name: 'HIGH', limitIK: true, fingers: true, weld: true, look: true, recoilBody: true, hipsLead: true }),
  MEDIUM: Object.freeze({ name: 'MEDIUM', limitIK: false, fingers: true, weld: true, look: true, recoilBody: true, hipsLead: true }),
  LOW: Object.freeze({ name: 'LOW', limitIK: false, fingers: false, weld: true, look: true, recoilBody: false, hipsLead: true }),
  MINIMAL: Object.freeze({ name: 'MINIMAL', limitIK: false, fingers: false, weld: false, look: false, recoilBody: false, hipsLead: false }),
});
export const weaponTier = t => (typeof t === 'string' ? WEAPON_TIERS[t.toUpperCase()] : t?.name ? WEAPON_TIERS[t.name] ?? t : t) || WEAPON_TIERS.HIGH;
