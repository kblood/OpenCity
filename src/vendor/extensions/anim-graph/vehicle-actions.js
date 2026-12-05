// GameSystems anim-graph extension: vehicle interaction actions - original keyed poses (no mocap, no motion library),
// authored against the Aster sedan's driver-door anchors (extensions/vehicle anchors, export/vehicles/
// aster_sedan.anchors.json) and played on every other body through motion warping + contact IK (action.js):
//   vehicle_enter        reach + pull the handle (door follows the hand), step into the opening, left foot in, duck,
//                        sit, swing the right leg in, pull the door shut, hands to the wheel
//   vehicle_drive_idle   seated loop, hands on the wheel grips (anchors wheelL / wheelR turn with the steering)
//   vehicle_exit         open from inside, leg out, stand up between door and body, step back, push the door shut
//   vehicle_jack         attacker: yank the door, grab the occupant by the collar, pull and swing them out, let go
//   *_passenger          enter / exit / ride idle with the hands on the thighs instead of the wheel
//   vehicle_jacked       victim (driver or passenger): brace, dragged out by the attacker's hands, stumble, fall, get up
// Action space = car local, door on -X (driver); the baked `.mirrored` clip serves +X doors (front passenger).
// Heights that depend on the body (standing hip height, ankle height) come from the skeleton, so the keys bake for any
// CharacterCreator body. Timeline events: door_handle_grab, door_open, door_release, foot_in, seat_contact, door_close,
// door_latch, door_unlatch, stand, grab, release, fall_land, recovered, done.
import { bakeKeyed } from './keyed.js';
import { JOINT_INDEX } from './skeleton.js';

/** Reference anchors (Aster sedan, driver) the keys are authored against. */
export const REFERENCE_ANCHORS = Object.freeze({
  handle: [-0.93, 0.974, -0.021], innerHandle: [-0.805, 0.859, 0.524], sill: [-0.815, 0.479, 0.2], floor: [-0.45, 0.42, 0.65],
  seat: [-0.43, 0.73, 0.15], roofEdge: [-0.845, 1.481, 0.27], approach: [-1.295, 0, -0.421], exitPoint: [-1.155, 0, 0.22],
  pedals: [-0.43, 0.5, 0.93], hinge: [-0.895, 0.89, 0.974], openAngle: 1.18, wheel: { center: [-0.43, 0.99, 0.58], radius: 0.185, tilt: 0.42 },
});
const R = REFERENCE_ANCHORS;
const PI = Math.PI;

/** A door-mounted reference point at door fraction f (rotation about the hinge's +Y). */
function onDoor(p, f, extra = [0, 0, 0]) {
  const th = R.openAngle * f, c = Math.cos(th), s = Math.sin(th);
  const x = p[0] + extra[0] - R.hinge[0], z = p[2] + extra[2] - R.hinge[2];
  return [R.hinge[0] + x * c + z * s, p[1] + extra[1], R.hinge[2] - x * s + z * c];
}
/** Reference steering-wheel grip (same formula as vehicle/anchors.js wheelGrip, steer 0). */
function grip(hand) {
  const W = R.wheel, ang = (hand === 'left' ? PI : 0) + PI * 0.08 * (hand === 'left' ? -1 : 1);
  const lx = -Math.cos(ang) * W.radius, ly = Math.sin(ang) * W.radius;
  return [W.center[0] + lx, W.center[1] + ly * Math.cos(W.tilt), W.center[2] - ly * Math.sin(W.tilt)];
}
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
/** Point at character-local offset (lx = left, lz = forward) from (px, pz) facing yaw, height y. */
const at = (px, pz, yaw, lx, y, lz) => [px + lx * Math.cos(yaw) + lz * Math.sin(yaw), y, pz - lx * Math.sin(yaw) + lz * Math.cos(yaw)];

// hand orientations [fingers, back of hand] (action space)
const ROT = {
  handleOut: [[0.15, 0.25, 1], [-1, 0.15, -0.1]],
  roof: [[0.55, 0.45, 0.15], [-0.35, 0.9, 0]],
  roofR: [[-0.55, 0.45, 0.15], [0.35, 0.9, 0]],
  wheelL: [[0.15, 0.25, 1], [1, 0.35, -0.1]],
  wheelR: [[-0.15, 0.25, 1], [-1, 0.35, -0.1]],
  pullIn: [[-0.1, 0.1, 1], [-1, 0.25, 0]],
  collarR: [[0.9, 0.3, 0.1], [0, 1, -0.3]],
  collarL: [[0.8, 0.2, -0.3], [0, 1, 0.2]],
};
// wrist targets sit a palm's length short of the contact point
const WRIST = { handleOut: [-0.06, 0.012, -0.045], wheelL: [0.02, -0.025, -0.06], wheelR: [-0.02, -0.025, -0.06], roof: [-0.05, -0.065, -0.02],
  roofR: [0.05, -0.065, -0.02], pullIn: [0.06, 0.01, -0.03] };

/** Body measurements the keys scale with. */
function body(skel) {
  const H = skel.rig.heads;
  return { hs: H.hips[1] - 0.015, ah: H.leftFoot[1], sh: H.leftUpperArm[1], hand: H.leftUpperArm[1] - skel.armLength - 0.01 };
}

/** Seated driving pose (car frame); `role: 'passenger'` rests the hands on the thighs instead of the wheel. */
function seatedKey(b, t, role = 'driver', extra = {}) {
  const s = R.seat, onWheel = role === 'driver';
  return {
    t, pelvis: [...s], yaw: 0, ground: 0, hip: [-0.22, 0], spine: [0.12, 0, 0], head: [0.06, 0],
    lf: [-0.31, R.floor[1] + b.ah, 0.81], rf: [-0.52, R.floor[1] + b.ah, 0.86], lfPitch: -0.15, rfPitch: -0.25,
    lfPole: [0.1, 0.75, 0.65], rfPole: [-0.1, 0.75, 0.65],
    lh: onWheel ? add(grip('left'), WRIST.wheelL) : [s[0] + 0.12, s[1] + 0.12, s[2] + 0.36],
    rh: onWheel ? add(grip('right'), WRIST.wheelR) : [s[0] - 0.12, s[1] + 0.12, s[2] + 0.36],
    lhRot: onWheel ? ROT.wheelL : [[0.1, -0.3, 1], [0.2, 1, 0]], rhRot: onWheel ? ROT.wheelR : [[-0.1, -0.3, 1], [-0.2, 1, 0]],
    lhPole: [0.75, -0.65, -0.1], rhPole: [-0.75, -0.65, -0.1],
    gripL: onWheel ? 0.82 : 0.3, gripR: onWheel ? 0.82 : 0.3, shrug: [0, 0], ...extra,
  };
}
/** Standing pose at root (px, pz) facing yaw. */
function standKey(b, t, px, pz, yaw, extra = {}) {
  return {
    t, pelvis: [px, b.hs, pz], yaw, ground: 0, hip: [0, 0], spine: [0.04, 0, 0], head: [0.05, 0],
    lf: at(px, pz, yaw, 0.11, b.ah, 0.0), rf: at(px, pz, yaw, -0.11, b.ah, 0.0), lfPitch: 0, rfPitch: 0,
    lfPole: [0.08, 0, 1], rfPole: [-0.08, 0, 1],
    lh: at(px, pz, yaw, 0.21, b.hand + 0.02, 0.02), rh: at(px, pz, yaw, -0.21, b.hand + 0.02, 0.02), lhRot: null, rhRot: null,
    lhPole: [0.55, -0.35, -0.75], rhPole: [-0.55, -0.35, -0.75], gripL: 0.15, gripR: 0.15, shrug: [0, 0], ...extra,
  };
}

const wheelContacts = (t0, t1, t2, t3) => [
  { type: 'contact', effector: 'leftHand', anchor: 'wheelL', t0, t1, t2, t3, offset: WRIST.wheelL, rot: ROT.wheelL, grip: 0.82 },
  { type: 'contact', effector: 'rightHand', anchor: 'wheelR', t0, t1, t2, t3, offset: WRIST.wheelR, rot: ROT.wheelR, grip: 0.82 },
];
const seatFeet = (t0, t1, t2, t3) => [
  { type: 'contact', effector: 'leftFoot', anchor: 'pedals', t0, t1, t2, t3, offset: [0.12, 0.0, -0.12] },
  { type: 'contact', effector: 'rightFoot', anchor: 'pedals', t0, t1, t2, t3, offset: [-0.09, 0.0, -0.07] },
];

export function vehicleEnterSpec(skel, { role = 'driver' } = {}) {
  const b = body(skel), A = R.approach, hy = PI / 2, drv = role === 'driver', rest = seatedKey(b, 0, role);
  const h = f => add(onDoor(R.handle, f), onDoorDir(WRIST.handleOut, f));
  const pull = f => add(onDoor(R.innerHandle, f), onDoorDir(WRIST.pullIn, f));
  const keys = [
    standKey(b, 0, A[0], A[2], hy, { head: [0.2, -0.35] }),
    { t: 0.22, pelvis: [A[0] + 0.07, b.hs - 0.02, A[2] + 0.02], spine: [0.18, -0.05, 0], rf: [A[0] + 0.1, b.ah, A[2] + 0.13],
      rh: [-1.1, 1.0, -0.16], rhRot: ROT.handleOut, head: [0.28, -0.4] },
    { t: 0.45, pelvis: [A[0] + 0.09, b.hs - 0.03, A[2] + 0.03], spine: [0.3, -0.12, 0.04], rh: h(0), gripR: 0.8, head: [0.3, -0.35] },
    { t: 0.8, pelvis: [-1.39, b.hs - 0.03, -0.44], spine: [0.15, -0.15, 0.04], rf: [-1.37, b.ah, -0.28], rh: h(0.16) },
    { t: 1.1, pelvis: [-1.47, b.hs - 0.03, -0.47], yaw: 1.72, lf: [-1.5, b.ah, -0.62], rh: h(0.3), spine: [0.1, -0.2, 0.05], head: [0.15, -0.45] },
    { t: 1.3, rh: add(h(0.38), [-0.02, 0.0, 0.02]), gripR: 0.25, spine: [0.08, -0.1, 0] },
    { t: 1.55, pelvis: [-1.34, b.hs - 0.03, -0.12], yaw: 0.9, rf: [-1.3, b.ah, -0.06], rh: at(-1.34, -0.12, 0.9, -0.21, b.hand + 0.05, 0.05), rhRot: null,
      lh: [-1.12, 1.25, 0.02], spine: [0.12, 0.1, 0], head: [0.2, 0.25], gripR: 0.15 },
    { t: 1.9, pelvis: [-1.13, b.hs - 0.04, 0.16], yaw: 0.25, lf: [-1.02, b.ah, 0.3], rf: [-1.3, b.ah, 0.1], rfYaw: 0.3,
      lh: add(R.roofEdge, WRIST.roof), lhRot: ROT.roof, gripL: 0.75, spine: [0.25, 0.2, -0.05], head: [0.35, 0.3] },
    // duck by bending the knees and hips more than the back, so the head clears the roof without a hunch
    { t: 2.15, pelvis: [-1.06, b.hs - 0.12, 0.18], lf: [-0.84, 0.66, 0.42], lfPitch: 0.25, spine: [0.4, 0.3, -0.15], head: [0.4, 0.25] },
    { t: 2.4, pelvis: [-0.98, b.hs - 0.14, 0.18], lf: [-0.6, R.floor[1] + b.ah, 0.62], lfPitch: 0, lfPole: [0.1, 0.5, 0.85], spine: [0.38, 0.28, -0.18], head: [0.4, 0.2] },
    // the left hand lets go of the roof edge before the body passes under it and reaches for the wheel / dash
    { t: 2.75, pelvis: [-0.72, b.hs - 0.14, 0.16], yaw: 0.1, rf: [-1.22, b.ah, 0.18], rh: [-0.98, 0.84, 0.02], rhRot: null,
      lh: [-0.6, 1.02, 0.44], lhRot: null, gripL: 0.3, spine: [0.34, 0.2, -0.12], hip: [-0.05, 0] },
    { t: 3.05, pelvis: [...R.seat], yaw: 0, hip: [-0.2, 0], spine: [0.18, 0, 0], head: [0.2, 0], lf: [-0.52, R.floor[1] + b.ah, 0.7],
      rf: [-1.12, b.ah + 0.06, 0.3], rfPitch: 0.3, rfPole: [-0.3, 0.6, 0.7] },
    { t: 3.4, rf: [-0.86, 0.68, 0.5], rfPitch: 0.1, rh: [-0.68, 0.9, 0.3] },
    { t: 3.75, rf: [-0.52, R.floor[1] + b.ah, 0.86], rfPitch: -0.25, lf: [-0.31, R.floor[1] + b.ah, 0.81], lfPitch: -0.15,
      lfPole: [0.1, 0.75, 0.65], rfPole: [-0.1, 0.75, 0.65], lh: rest.lh, lhRot: rest.lhRot, gripL: rest.gripL, spine: [0.15, 0, 0.1] },
    { t: 4.15, rh: pull(0.62), rhRot: ROT.pullIn, gripR: 0.8, spine: [0.2, -0.15, 0.55], head: [0.15, -0.5], shrug: [0, 0.12] },
    { t: 4.6, rh: pull(0), spine: [0.14, -0.05, 0.12], head: [0.1, -0.2], shrug: [0, 0] },
    { t: 4.95, rh: rest.rh, rhRot: rest.rhRot, gripR: rest.gripR, spine: [0.12, 0, 0], head: [0.06, 0] },
    seatedKey(b, 5.25, role),
  ];
  const markers = [
    // warp: the handle reach lines the body up with the door; the seat contact puts the hips on the seat (any height)
    { type: 'align', t: 0.45, anchor: 'handle', effector: 'rightHand', axes: 'xz', offset: WRIST.handleOut, from: 0.0 },
    { type: 'align', t: 3.05, anchor: 'seat', effector: 'hips', axes: 'xyz', from: 1.85 },
    { type: 'contact', effector: 'rightHand', anchor: 'handle', t0: 0.15, t1: 0.45, t2: 1.12, t3: 1.35, offset: WRIST.handleOut, rot: ROT.handleOut, grip: 0.8 },
    { type: 'contact', effector: 'leftHand', anchor: 'grab', t0: 1.6, t1: 1.9, t2: 2.45, t3: 2.8, offset: WRIST.roof, rot: ROT.roof, grip: 0.75 },
    { type: 'plant', effector: 'leftFoot', t0: 0.0, t1: 0.01, t2: 1.0, t3: 1.05 },
    { type: 'plant', effector: 'rightFoot', t0: 1.55, t1: 1.6, t2: 2.9, t3: 3.15 },
    { type: 'contact', effector: 'leftFoot', anchor: 'step', t0: 2.0, t1: 2.18, t2: 2.2, t3: 2.35, offset: [0.02, 0.09, 0.0] },
    { type: 'contact', effector: 'leftFoot', anchor: 'floor', t0: 2.3, t1: 2.45, t2: 3.55, t3: 3.75, offset: [-0.15, 0.069, -0.03] },
    { type: 'contact', effector: 'rightHand', anchor: 'innerHandle', t0: 3.9, t1: 4.15, t2: 4.62, t3: 4.82, offset: WRIST.pullIn, rot: ROT.pullIn, grip: 0.8 },
    ...(drv ? [...wheelContacts(4.75, 5.15, 99, 100).slice(1), { ...wheelContacts(3.55, 3.85, 99, 100)[0] }] : []),
    ...seatFeet(3.6, 3.9, 99, 100),
    { type: 'look', anchor: 'handle', t0: 0.0, t1: 0.2, t2: 0.8, t3: 1.2 },
    { type: 'look', anchor: 'seat', t0: 1.6, t1: 1.9, t2: 2.6, t3: 3.0 },
  ];
  return {
    name: drv ? 'vehicle_enter' : 'vehicle_enter_passenger', keys, markers,
    events: [{ name: 'door_handle_grab', t: 0.45 }, { name: 'door_open', t: 0.47 }, { name: 'door_release', t: 1.15 },
      { name: 'foot_in', t: 2.4 }, { name: 'seat_contact', t: 3.05 }, { name: 'door_close', t: 4.15 }, { name: 'door_latch', t: 4.6 }, { name: 'done', t: 5.25 }],
    curves: { door: [[0, 0], [0.45, 0], [0.8, 0.16], [1.1, 0.3], [1.6, 0.62], [4.15, 0.62], [4.6, 0], [5.25, 0]] },
    meta: { seatContact: 3.05, doorOpenAt: 0.47, sitFrom: 1.5 },
  };
}
/** Door-local offset direction swung with the door (wrist offsets stay on the outside of a moving handle). */
function onDoorDir(v, f) {
  const th = R.openAngle * f, c = Math.cos(th), s = Math.sin(th);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}

export function vehicleDriveIdleSpec(skel, { role = 'driver' } = {}) {
  const b = body(skel);
  return {
    name: role === 'driver' ? 'vehicle_drive_idle' : 'vehicle_ride_idle', loop: true, duration: 4,
    keys: [seatedKey(b, 0, role), seatedKey(b, 1.6, role, { head: [0.04, 0.12] }), seatedKey(b, 2.6, role, { head: [0.07, -0.1] }), seatedKey(b, 4, role)],
    markers: [{ type: 'align', t: 0, anchor: 'seat', effector: 'hips', axes: 'xyz' }, ...(role === 'driver' ? wheelContacts(-1, 0, 99, 100) : []), ...seatFeet(-1, 0, 99, 100)],
    events: [],
  };
}

export function vehicleExitSpec(skel, { role = 'driver' } = {}) {
  const b = body(skel), drv = role === 'driver';
  const h = f => add(onDoor(R.handle, f), onDoorDir(WRIST.handleOut, f));
  const pull = f => add(onDoor(R.innerHandle, f), onDoorDir(WRIST.pullIn, f));
  const keys = [
    seatedKey(b, 0, role),
    { t: 0.35, rh: add(pull(0), [0.06, 0.04, -0.05]), rhRot: ROT.pullIn, gripR: 0.5, head: [0.1, -0.45] },
    { t: 0.6, rh: pull(0), gripR: 0.8, spine: [0.14, -0.05, 0.12] },
    { t: 1.0, rh: pull(0.25), spine: [0.16, -0.1, 0.3] },
    // the near (right) hand takes the roof edge / door frame to pull out; the left pushes off the wheel, then the knee
    { t: 1.3, rh: [-0.86, 1.12, 0.36], rhRot: null, gripR: 0.2, rf: [-0.86, 0.68, 0.5], rfPitch: 0.1,
      rfPole: [-0.3, 0.6, 0.7], spine: [0.15, -0.1, 0.12], head: [0.15, -0.4] },
    { t: 1.6, rf: [-1.15, b.ah, 0.28], rfPitch: 0, yaw: -0.1, rh: add(R.roofEdge, WRIST.roofR), rhRot: ROT.roofR, gripR: 0.75 },
    { t: 1.95, pelvis: [-0.72, b.hs - 0.13, 0.16], yaw: 0.1, hip: [-0.05, 0], spine: [0.36, 0.2, -0.12], head: [0.36, 0.15], rfPole: [-0.08, 0, 1],
      lh: at(-0.72, 0.16, 0.1, 0.1, b.hs - 0.17, 0.3), lhRot: null, gripL: 0.3,
      rh: at(-0.72, 0.16, 0.1, -0.34, b.sh - 0.12, 0.22), rhRot: null, gripR: 0.3 },
    { t: 2.2, pelvis: [-0.98, b.hs - 0.12, 0.18], lf: [-0.84, 0.66, 0.42], lfPitch: 0.25, lfPole: [0.1, 0.4, 0.9], spine: [0.38, 0.25, -0.12], hip: [0, 0],
      lh: at(-0.98, 0.18, 0.1, 0.12, b.hs - 0.2, 0.3), rh: at(-0.98, 0.18, 0.1, -0.24, b.hs - 0.08, 0.12), rhRot: null, gripR: 0.25 },
    { t: 2.5, pelvis: [-1.155, b.hs - 0.03, 0.2], yaw: 0.2, lf: [-1.02, b.ah, 0.34], lfPitch: 0, lfPole: [0.08, 0, 1], spine: [0.15, 0.1, 0], head: [0.1, 0.0],
      rh: at(-1.155, 0.2, 0.2, -0.21, b.hand + 0.03, 0.03) },
    // step back out of the door pocket (past the door's rear edge), turn to the door, push it shut by the handle
    { t: 2.75, pelvis: [-1.24, b.hs - 0.03, -0.05], yaw: 0.6, rf: [-1.36, b.ah, -0.14], lh: at(-1.24, -0.05, 0.6, 0.21, b.hand + 0.03, 0.03), lhRot: null, gripL: 0.2 },
    { t: 3.0, pelvis: [-1.55, b.hs - 0.03, -0.12], yaw: 0.85, lf: [-1.5, b.ah, 0.0], head: [0.15, -0.2] },
    { t: 3.25, pelvis: [-1.72, b.hs - 0.04, -0.07], yaw: 0.95, rf: [-1.84, b.ah, -0.12], rh: h(0.62), rhRot: ROT.handleOut, gripR: 0.5, spine: [0.15, -0.1, 0.02] },
    { t: 3.55, pelvis: [-1.62, b.hs - 0.05, -0.03], rh: h(0.3), spine: [0.28, -0.05, 0.0], head: [0.2, -0.1] },
    { t: 3.8, rh: at(-1.64, -0.04, 0.95, -0.21, b.hand + 0.08, 0.12), rhRot: null, gripR: 0.15, spine: [0.08, 0, 0], head: [0.1, 0] },
    standKey(b, 4.3, -1.68, -0.06, 0.95, { lf: at(-1.68, -0.06, 0.95, 0.11, b.ah, 0.06), rf: at(-1.68, -0.06, 0.95, -0.11, b.ah, -0.02) }),
  ];
  const markers = [
    { type: 'align', t: 0, anchor: 'seat', effector: 'hips', axes: 'xyz' },
    { type: 'align', t: 2.5, anchor: 'exitPoint', effector: 'root', axes: 'xyz', from: 1.6 },
    ...(drv ? [...wheelContacts(-1, 0, 0.15, 0.35).slice(1), { ...wheelContacts(-1, 0, 1.45, 1.8)[0] }] : []),
    ...seatFeet(-1, 0, 1.0, 1.15).slice(1), { ...seatFeet(-1, 0, 1.75, 1.95)[0] },
    { type: 'contact', effector: 'rightHand', anchor: 'innerHandle', t0: 0.3, t1: 0.6, t2: 1.0, t3: 1.2, offset: WRIST.pullIn, rot: ROT.pullIn, grip: 0.8 },
    { type: 'contact', effector: 'rightHand', anchor: 'grab', t0: 1.3, t1: 1.6, t2: 1.85, t3: 2.1, offset: WRIST.roofR, rot: ROT.roofR, grip: 0.75 },
    { type: 'contact', effector: 'leftFoot', anchor: 'step', t0: 2.1, t1: 2.25, t2: 2.27, t3: 2.4, offset: [0.02, 0.09, 0.0] },
    { type: 'plant', effector: 'rightFoot', t0: 1.5, t1: 1.6, t2: 2.6, t3: 2.7 },
    { type: 'contact', effector: 'rightHand', anchor: 'handle', t0: 3.05, t1: 3.25, t2: 3.55, t3: 3.72, offset: WRIST.handleOut, rot: ROT.handleOut, grip: 0.5 },
    { type: 'look', anchor: 'handle', t0: 2.9, t1: 3.15, t2: 3.6, t3: 3.95 },
  ];
  return {
    name: drv ? 'vehicle_exit' : 'vehicle_exit_passenger', keys, markers,
    events: [{ name: 'door_unlatch', t: 0.6 }, { name: 'door_open', t: 0.62 }, { name: 'foot_out', t: 1.6 }, { name: 'stand', t: 2.5 },
      { name: 'door_close', t: 3.25 }, { name: 'door_latch', t: 3.8 }, { name: 'done', t: 4.3 }],
    curves: { door: [[0, 0], [0.6, 0], [1.0, 0.25], [1.45, 0.62], [3.25, 0.62], [3.55, 0.3], [3.8, 0], [4.3, 0]] },
  };
}

/** Victim pelvis path while being dragged out (shared by the attacker's hand keys so LOW tier still lines up). */
function victimPath(b) {
  return [
    [1.3, [-0.48, 0.74, 0.14]], [1.7, [-0.76, 0.86, 0.12]], [2.05, [-1.02, 0.92, 0.04]], [2.35, [-1.16, 0.88, -0.28]], [2.6, [-1.26, 0.84, -0.6]],
  ];
}

export function vehicleJackSpec(skel) {
  const b = body(skel), A = R.approach, hy = PI / 2;
  const h = f => add(onDoor(R.handle, f), onDoorDir(WRIST.handleOut, f));
  const V = Object.fromEntries(victimPath(b).map(([t, p]) => [t, p]));
  const collar = (p, dy = 0.42) => [p[0] - 0.08, p[1] + dy, p[2]];
  const keys = [
    standKey(b, 0, A[0], A[2], hy, { spine: [0.12, 0, 0], head: [0.2, -0.3] }),
    { t: 0.18, pelvis: [A[0] + 0.08, b.hs - 0.03, A[2] + 0.02], spine: [0.22, -0.08, 0], rf: [A[0] + 0.12, b.ah, A[2] + 0.14], rh: [-1.08, 1.0, -0.14], rhRot: ROT.handleOut },
    { t: 0.32, rh: h(0), gripR: 0.85, spine: [0.3, -0.12, 0.04] },
    { t: 0.6, pelvis: [-1.36, b.hs - 0.05, -0.45], spine: [0.05, -0.2, 0.05], rh: h(0.32), rf: [-1.33, b.ah, -0.3] },
    { t: 0.85, pelvis: [-1.3, b.hs - 0.06, -0.12], yaw: 0.95, rf: [-1.33, b.ah, -0.02], rh: at(-1.3, -0.12, 0.95, -0.25, 1.0, 0.25), rhRot: null, gripR: 0.3,
      lh: at(-1.3, -0.12, 0.95, 0.25, 1.05, 0.25), spine: [0.2, 0.1, 0], head: [0.15, 0.2] },
    { t: 1.15, pelvis: [-1.06, b.hs - 0.12, 0.1], yaw: 0.85, lf: [-0.98, b.ah, 0.3], rf: [-1.3, b.ah, -0.02], spine: [0.5, 0.2, -0.1], head: [0.35, 0.2],
      rh: add(collar(V[1.3]), [-0.05, 0.02, -0.08]), lh: add(collar(V[1.3], 0.3), [-0.04, 0, 0.1]), rhRot: ROT.collarR, lhRot: ROT.collarL, gripR: 0.6, gripL: 0.6 },
    { t: 1.35, rh: add(collar(V[1.3]), [-0.07, 0.01, -0.06]), lh: add(collar(V[1.3], 0.3), [-0.06, 0, 0.08]), gripR: 0.92, gripL: 0.92 },
    { t: 1.7, pelvis: [-1.36, b.hs - 0.07, -0.04], yaw: 1.0, rf: [-1.56, b.ah, -0.2], spine: [0.15, 0.15, 0], hip: [-0.05, 0],
      rh: add(collar(V[1.7]), [-0.07, 0.01, -0.06]), lh: add(collar(V[1.7], 0.3), [-0.06, 0, 0.08]) },
    { t: 2.05, pelvis: [-1.52, b.hs - 0.06, -0.12], yaw: 1.35, lf: [-1.38, b.ah, 0.08], spine: [-0.05, 0.35, 0], hip: [-0.08, 0],
      rh: add(collar(V[2.05]), [-0.06, 0.01, -0.05]), lh: add(collar(V[2.05], 0.3), [-0.05, 0, 0.07]) },
    { t: 2.35, pelvis: [-1.5, b.hs - 0.05, -0.16], yaw: 1.9, rf: [-1.66, b.ah, -0.18], spine: [0.05, 0.55, 0.05],
      rh: add(collar(V[2.35]), [-0.04, 0.0, 0.03]), lh: add(collar(V[2.35], 0.3), [-0.04, 0, 0.06]) },
    { t: 2.6, yaw: 2.2, spine: [0.15, 0.5, 0.05], rh: add(collar(V[2.6]), [0.0, -0.02, 0.06]), lh: add(collar(V[2.6], 0.3), [0.02, -0.02, 0.06]), gripR: 0.4, gripL: 0.4 },
    { t: 2.85, rh: at(-1.5, -0.16, 2.2, -0.24, 1.0, 0.22), lh: at(-1.5, -0.16, 2.2, 0.24, 1.0, 0.25), rhRot: null, lhRot: null, gripR: 0.2, gripL: 0.2, spine: [0.1, 0.25, 0] },
    standKey(b, 3.2, -1.5, -0.17, 2.0, { spine: [0.08, 0, 0], head: [0.15, 0.2] }),
  ];
  const markers = [
    { type: 'align', t: 0.32, anchor: 'handle', effector: 'rightHand', axes: 'xz', offset: WRIST.handleOut, from: 0.0 },
    { type: 'contact', effector: 'rightHand', anchor: 'handle', t0: 0.05, t1: 0.32, t2: 0.62, t3: 0.8, offset: WRIST.handleOut, rot: ROT.handleOut, grip: 0.85 },
    { type: 'contact', effector: 'rightHand', anchor: '@grab', t0: 1.0, t1: 1.32, t2: 2.5, t3: 2.75, offset: [-0.07, 0.13, -0.06], grip: 0.92 },
    { type: 'contact', effector: 'leftHand', anchor: '@grab', t0: 1.05, t1: 1.35, t2: 2.5, t3: 2.75, offset: [-0.06, 0.02, 0.08], grip: 0.92 },
    { type: 'plant', effector: 'leftFoot', t0: 0, t1: 0.01, t2: 0.95, t3: 1.0 },
    { type: 'look', anchor: 'seat', t0: 0.6, t1: 0.9, t2: 2.2, t3: 2.6 },
  ];
  return {
    name: 'vehicle_jack', keys, markers,
    events: [{ name: 'door_handle_grab', t: 0.32 }, { name: 'door_open', t: 0.34 }, { name: 'grab', t: 1.35 }, { name: 'release', t: 2.6 }, { name: 'done', t: 3.2 }],
    curves: { door: [[0, 0], [0.34, 0], [0.6, 0.32], [0.9, 0.68], [3.2, 0.68]] },
    meta: { enterFrom: 1.5 },
  };
}

export function vehicleJackedSpec(skel, { role = 'driver' } = {}) {
  const b = body(skel), P = Object.fromEntries(victimPath(b).map(([t, p]) => [t, p]));
  const fy = 0.45;
  const keys = [
    seatedKey(b, 0, role),
    seatedKey(b, 0.5, role, { head: [0.05, -0.7] }),
    { t: 0.95, lh: [-0.3, 1.15, 0.4], rh: [-0.66, 1.22, 0.3], lhRot: null, rhRot: null, gripL: 0.35, gripR: 0.35, spine: [-0.08, -0.3, 0.05], head: [-0.1, -0.8], shrug: [0.08, 0.12] },
    { t: 1.3, pelvis: P[1.3], spine: [0.05, -0.4, 0.15], rh: [-0.74, 1.12, 0.22], lh: [-0.5, 1.12, 0.32], head: [0.0, -0.6] },
    { t: 1.7, pelvis: P[1.7], yaw: -0.55, hip: [-0.05, 0], spine: [0.2, -0.3, 0.1], rf: [-0.86, 0.62, 0.52], rfPitch: 0.2, rfPole: [-0.4, 0.4, 0.8],
      rh: at(P[1.7][0], P[1.7][2], -0.55, -0.15, 1.15, 0.25), lh: at(P[1.7][0], P[1.7][2], -0.55, 0.2, 1.05, 0.25), head: [0.1, -0.2] },
    { t: 2.05, pelvis: P[2.05], yaw: -0.9, hip: [0.1, 0], spine: [0.35, -0.1, 0.05], rf: [-1.24, b.ah, 0.26], rfPitch: 0, rfPole: [-0.1, 0, 1],
      lf: [-0.82, 0.64, 0.4], lfPitch: 0.25, lfPole: [0.2, 0.3, 0.9], head: [0.25, 0] },
    { t: 2.35, pelvis: P[2.35], yaw: -0.2, lf: [-1.05, b.ah, -0.05], lfPitch: 0, lfPole: [0.08, 0, 1], spine: [0.25, 0.1, 0] },
    { t: 2.6, pelvis: P[2.6], yaw: fy, rf: [-1.42, b.ah, -0.62], spine: [-0.05, 0.1, -0.1], lh: at(-1.26, -0.6, fy, 0.3, 1.1, -0.05), rh: at(-1.26, -0.6, fy, -0.3, 1.15, 0.0), head: [-0.15, 0.1] },
    { t: 2.85, pelvis: [-1.34, 0.76, -0.9], lf: [-1.22, b.ah, -0.98], spine: [-0.2, 0, 0.1], head: [-0.2, 0] },
    { t: 3.1, pelvis: [-1.44, 0.55, -1.12], rf: [-1.56, b.ah, -1.08], spine: [-0.3, 0, 0], lh: at(-1.44, -1.12, fy, 0.3, 0.45, -0.25), rh: at(-1.44, -1.12, fy, -0.3, 0.45, -0.25) },
    { t: 3.4, pelvis: [-1.5, 0.19, -1.32], lf: at(-1.5, -1.32, fy, 0.12, b.ah, 0.55), rf: at(-1.5, -1.32, fy, -0.14, b.ah, 0.5), lfPole: [0.15, 0.6, 0.8], rfPole: [-0.15, 0.6, 0.8],
      lh: at(-1.5, -1.32, fy, 0.24, 0.09, -0.3), rh: at(-1.5, -1.32, fy, -0.24, 0.09, -0.3), lhPole: [0.3, 0.2, -1], rhPole: [-0.3, 0.2, -1], hip: [-0.35, 0], spine: [-0.15, 0, 0], head: [0.1, 0] },
    { t: 4.1, pelvis: [-1.5, 0.2, -1.31], lf: at(-1.5, -1.32, fy, 0.12, b.ah, 0.42), rf: at(-1.5, -1.32, fy, -0.14, b.ah, 0.38), hip: [0.1, 0], spine: [0.45, 0, 0],
      lh: at(-1.5, -1.32, fy, 0.18, 0.4, 0.38), rh: at(-1.5, -1.32, fy, -0.18, 0.4, 0.35), lhPole: [0.55, -0.35, -0.75], rhPole: [-0.55, -0.35, -0.75], head: [0.2, -0.1] },
    { t: 4.6, pelvis: [-1.5, 0.5, -1.24], lf: at(-1.5, -1.32, fy, 0.12, b.ah, 0.3), rf: at(-1.5, -1.32, fy, -0.14, b.ah, 0.26), spine: [0.6, 0, 0], hip: [0.3, 0],
      lh: at(-1.5, -1.24, fy, 0.16, 0.5, 0.42), rh: at(-1.5, -1.24, fy, -0.16, 0.5, 0.4), lfPole: [0.1, 0, 1], rfPole: [-0.1, 0, 1] },
    standKey(b, 5.2, -1.48, -1.2, fy, { head: [0.1, 0.4], lf: at(-1.5, -1.32, fy, 0.12, b.ah, 0.3), rf: at(-1.5, -1.32, fy, -0.14, b.ah, 0.26) }),
  ];
  const onWheel = role === 'driver';
  const markers = [
    { type: 'align', t: 0, anchor: 'seat', effector: 'hips', axes: 'xyz' },
    ...(onWheel ? wheelContacts(-1, 0, 0.75, 0.95) : []),
    ...seatFeet(-1, 0, 1.4, 1.7),
    { type: 'look', anchor: 'handle', t0: 0.3, t1: 0.6, t2: 1.1, t3: 1.4 },
  ];
  return {
    name: role === 'driver' ? 'vehicle_jacked' : 'vehicle_jacked_passenger', keys, markers,
    events: [{ name: 'grabbed', t: 1.35 }, { name: 'release', t: 2.6 }, { name: 'fall_land', t: 3.4 }, { name: 'recovered', t: 5.2 }, { name: 'done', t: 5.2 }],
    meta: { follow: { t0: 1.25, t1: 1.45, t2: 2.45, t3: 2.7 }, grabJoint: 'upperChest' },
  };
}

/** Bake every vehicle action for one skeleton (each with .mirrored for +X doors); limits: see bakeKeyed (default on). */
export function bakeVehicleActions(skel, { fps = 30, limits = true } = {}) {
  const bake = spec => bakeKeyed(skel, { fps, limits, ...spec });
  return {
    enter: bake(vehicleEnterSpec(skel)),
    driveIdle: bake(vehicleDriveIdleSpec(skel)),
    rideIdle: bake(vehicleDriveIdleSpec(skel, { role: 'passenger' })),
    exit: bake(vehicleExitSpec(skel)),
    enterPassenger: bake(vehicleEnterSpec(skel, { role: 'passenger' })),
    exitPassenger: bake(vehicleExitSpec(skel, { role: 'passenger' })),
    jack: bake(vehicleJackSpec(skel)),
    jacked: bake(vehicleJackedSpec(skel)),
    jackedPassenger: bake(vehicleJackedSpec(skel, { role: 'passenger' })),
  };
}
export const VEHICLE_ACTION_JOINTS = Object.freeze({ grab: JOINT_INDEX.upperChest });
