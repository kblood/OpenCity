// GameSystems weapon-pose extension: weapon descriptors. A descriptor is everything the pose layer needs to know about one
// weapon, built once from a catalog entry plus its GLB socket nodes (attach_* empties, OpenCity
// docs/W1_WEAPON_ANIMATION_NOTES.md section 3). Missing sockets fall back to class proportions, so a box placeholder with
// only a grip and a muzzle still poses believably; every fallback is listed in `descriptor.fallbacks`.
//
// Weapon frame: metres, +Y up, -Z forward (muzzle / tip), +X right. Socket values may be [x, y, z], or
// { position | translation: [x, y, z], quaternion | rotation: [x, y, z, w] } (rotation optional). A hand socket's rotation
// overrides the class hand frame: its -Z is the finger direction (wrist -> middle knuckle), +Y the back of the hand.
import { CLASSES, HAND_FRAMES, classOf } from './classes.js';

export const SOCKET_NAMES = Object.freeze({
  grip: 'attach_grip_primary', support: 'attach_grip_support', sightRear: 'attach_sight_rear', sightFront: 'attach_sight_front',
  muzzle: 'attach_muzzle', stock: 'attach_stock', magWell: 'attach_magazine_well', magInsert: 'attach_magazine_insert',
  mechanism: 'attach_mechanism', holster: 'attach_holster', base: 'attach_contact_base', edge: 'attach_contact_edge',
  tip: 'attach_contact_tip', reverse: 'attach_grip_reverse',
});

const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const rotate = (q, v) => {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};

function readSocket(sockets, key) {
  const s = sockets[SOCKET_NAMES[key]] ?? sockets[key];
  if (!s) return null;
  if (Array.isArray(s) || ArrayBuffer.isView(s)) return { at: [s[0], s[1], s[2]], q: null };
  const p = s.position ?? s.translation ?? s.at;
  if (!p) return null;
  const q = s.quaternion ?? s.rotation ?? null;
  return { at: [p[0], p[1], p[2]], q: q ? [q[0], q[1], q[2], q[3]] : null };
}

/** Hand frame from a socket rotation: -Z = fingers, +Y = back of the hand. */
const frameFromSocket = q => Object.freeze({ F: Object.freeze(norm(rotate(q, [0, 0, -1]))), D: Object.freeze(norm(rotate(q, [0, 1, 0]))) });

/**
 * Build a weapon descriptor.
 *   entry: catalog entry ({ id, animClass | class | kind, hands, massKg | dimensions.mass, recoilPose, reload | reloadTime |
 *          firearm.reload, mechanism_axis_local | firearm.mechanism_axis_local, magazine_insertion_axis_local |
 *          firearm.magazine_insertion_axis_local, holster, sockets }) - a GameSystems weapons catalog entry (extensions/weapons
 *          catalog.json) works as is; unknown fields are ignored. Its gameplay `firearm.recoil` (aim kick) is not the pose
 *          recoil: per-weapon pose recoil goes in `recoilPose` ({ rise, back, body, settle, climb, recover }).
 *   sockets: socket table (default entry.sockets), keyed by attach_* node name or the short keys of SOCKET_NAMES
 */
export function weaponDescriptor(entry = {}, sockets = entry.sockets || {}) {
  const cls = classOf(entry.animClass ?? entry.class ?? entry.kind ?? 'pistol') ?? 'pistol';
  const C = CLASSES[cls];
  const fallbacks = [];
  const get = (key, fallback) => {
    const s = readSocket(sockets, key);
    if (s) return s;
    const at = typeof fallback === 'function' ? fallback() : fallback;
    if (at) fallbacks.push(key);
    return at ? { at, q: null } : null;
  };
  const grip = get('grip', [0, -0.05, 0.015]);
  const g = grip.at;
  const melee = Boolean(C.melee);
  const muzzle = get('muzzle', () => (melee ? null : [0, g[1] + 0.1, g[2] - (C.long ? 0.55 : 0.2)]));
  const tip = get('tip', () => (melee ? [0, g[1], g[2] - (cls === 'knife' ? 0.2 : cls === 'bat' ? 0.62 : 0.75)] : null));
  const m = muzzle ? muzzle.at : tip.at;
  const bore = muzzle ? m[1] : g[1];
  const sightRear = melee ? null : get('sightRear', () => [0, bore + (C.long ? 0.065 : 0.03), g[2] + (C.long ? 0.03 : 0.02)]);
  const sightFront = melee ? null : get('sightFront', () => [0, sightRear.at[1], m[2] + 0.015]);
  const stock = C.long ? get('stock', () => [0, bore - 0.025, g[2] + 0.3]) : null;
  let support = get('support', () => {
    if (cls === 'pistol') return [-0.028, g[1] - 0.004, g[2] - 0.004];
    if (C.long) return [0, bore - 0.03, g[2] + (m[2] - g[2]) * 0.55];
    if (cls === 'bat') return [0, g[1], g[2] + 0.11];
    return null;
  });
  // pistols: the support hand wraps the grip's left side whatever side the socket was authored on
  if (support && cls === 'pistol') support = { at: [-Math.abs(support.at[0]) || -0.028, support.at[1], support.at[2]], q: support.q };
  const magWell = melee ? null : get('magWell', () => (C.long ? [0, g[1] + 0.03, g[2] - 0.11] : [0, g[1] - 0.05, g[2] + 0.005]));
  const magInsert = melee ? null : get('magInsert', () => [magWell.at[0], magWell.at[1], magWell.at[2]]);
  const mechanism = melee ? null : get('mechanism', () => (C.long ? [-0.04, bore + 0.01, g[2] - 0.06] : [0, bore + 0.012, g[2] + 0.01]));
  const holster = get('holster', () => (melee ? [0, g[1], g[2] - 0.08] : [0, bore - 0.005, (g[2] + m[2]) / 2]));
  const axis = (v, d) => (Array.isArray(v) && v.length >= 3 ? norm(v) : d);
  const frames = {
    primary: grip.q ? frameFromSocket(grip.q) : C.frames.primary,
    support: support ? (support.q ? frameFromSocket(support.q) : C.frames.support ?? HAND_FRAMES.HANDGUARD) : null,
  };
  const fa = entry.firearm || {};
  const recoil = { ...(C.recoil || {}), ...(entry.recoilPose || {}) };
  const rl = Number(entry.reload ?? entry.reloadTime ?? fa.reload);
  const reload = rl > 0 ? rl : (C.long ? 1.55 : 1.15);
  const at = s => (s ? Object.freeze(s.at.slice()) : null);
  return Object.freeze({
    id: entry.id ?? cls, cls, melee, long: Boolean(C.long), hands: entry.hands ?? C.hands,
    massKg: entry.massKg ?? entry.dimensions?.mass ?? C.massKg, recoil: Object.freeze(recoil), reload,
    mechanismAxis: Object.freeze(axis(entry.mechanism_axis_local ?? fa.mechanism_axis_local, [0, 0, 1])),
    magAxis: Object.freeze(axis(entry.magazine_insertion_axis_local ?? fa.magazine_insertion_axis_local, C.long ? [0, 1, -0.08] : [0, 0.96, -0.27])),
    holsterMount: entry.holster ?? C.holster,
    grip: at(grip), support: at(support), sightRear: at(sightRear), sightFront: at(sightFront), muzzle: at(muzzle), stock: at(stock),
    magWell: at(magWell), magInsert: at(magInsert), mechanism: at(mechanism), holster: at(holster), tip: at(tip),
    edge: at(readSocket(sockets, 'edge')), base: at(readSocket(sockets, 'base')),
    frames: Object.freeze(frames),
    length: Math.abs((stock ? stock.at[2] : g[2] + 0.05) - m[2]),
    fallbacks: Object.freeze(fallbacks),
  });
}
