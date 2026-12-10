// Far people as yaw-ring impostors (GameSystems extensions/impostors) photographed from the CharacterCreator rigs the game
// draws close up: each look (a cast's body, hair and outfit in one person's colours) is baked once into an atlas slot, from
// eight directions, at `phases` points of the walk cycle plus one standing frame. Past the rig distance a person is that
// card, turned to the camera, stepping through the frames by the distance walked, lit by the scene from baked normals.
// Replaces the instanced primitive figures. Slots are reused least-recently-used, so the atlas holds the looks on screen.
import { compileCapture, createYawRingAtlas, createYawRingImpostors } from '../../vendor/extensions/impostors/index.js';
import { createNPCAnimator } from '../../vendor/extensions/avatar/index.js';
import { dressRig, showHat } from './dress.js';

/** Atlas per tier: looks held, views around a person, walk frames (plus one standing frame), pixels per view. */
export const FAR_PEOPLE_TIERS = Object.freeze({
  HIGH: { slots: 56, yaws: 8, walk: 6, tile: [32, 64] },
  MEDIUM: { slots: 36, yaws: 8, walk: 6, tile: [28, 56] },
  LOW: { slots: 20, yaws: 8, walk: 4, tile: [24, 48] },
  MINIMAL: { slots: 12, yaws: 6, walk: 4, tile: [20, 40] },
});
/** Seated people (traffic drivers and passengers seen through the glass): one frame, the rig's seated pose. */
export const SEATED_PEOPLE_TIERS = Object.freeze({
  HIGH: { slots: 64, yaws: 8, walk: 0, tile: [28, 44] },
  MEDIUM: { slots: 40, yaws: 8, walk: 0, tile: [24, 38] },
  LOW: { slots: 24, yaws: 8, walk: 0, tile: [20, 32] },
  MINIMAL: { slots: 12, yaws: 6, walk: 0, tile: [18, 28] },
});
export const PERSON_FADE_SECONDS = 0.3;
/** The rig mesh level a look is photographed at (people/rig-lod.js). */
export const BAKE_LEVEL = 1;
// A look drawn in the last half second keeps its slot: with more people than slots the newcomer waits (keeps their rig or
// stays hidden) instead of evicting someone on screen, who would be re-baked next frame (a bake is 56 renders of a rig).
const HOLD_FRAMES = 30;
const FRAME = [1.1, 2.2, -0.05];
const SEATED_FRAME = [1.3, 1.8, 0];
const WALK_SPEED = 1.3;
// Start-up: every far-people atlas (walkers, seated drivers) holds its bakes until the game has drawn its first frames.
let startup = true;
/** Ends the start-up hold of every far-people atlas that has no `held` of its own. */
export function releaseFarPeopleBakes() { startup = false; }

/** Distance walked per full walk cycle (both feet) of the avatar extension's NPC gait at `speed` (npc-animation.js). */
export function walkCycleMetres(rig, speed = WALK_SPEED) {
  const k = rig.eyeHeight / 1.553;
  const stride = Math.min(rig.legLength * 0.23, Math.max(0.04 * k, speed * 0.15));
  return 2 * stride / 0.6;
}

// Poses for the bake: `walk` frames evenly spaced over one cycle of a steady walk, then a standing pose.
function bakePoses(rig, walk) {
  const animator = createNPCAnimator(rig, { id: 'impostor-bake' });
  const dt = 1 / 120, cycle = walkCycleMetres(rig);
  let z = 0;
  const step = moving => {
    if (moving) z += WALK_SPEED * dt;
    return animator.update({ position: [0, 0, z], yaw: 0, moving, speed: moving ? WALK_SPEED : 0 }, dt).pose;
  };
  for (let i = 0; i < 240; i++) step(true);
  const poses = [];
  const start = z;
  for (let frame = 0; frame < walk; frame++) {
    let pose;
    do pose = step(true); while (z - start < frame * cycle / walk);
    poses.push(structuredClone(pose));
  }
  for (let i = 0; i < 180; i++) step(false);
  poses.push(structuredClone(step(false)));
  return poses;
}

/**
 * @param rigFor(cast) a rig entry { character, rig, wardrobe, holder } of that cast (any, for a stand-in), or null
 */
export function createFarPeople({ renderer, scene, quality = 'HIGH', capacity = 96, seated = false,
  tiers = seated ? SEATED_PEOPLE_TIERS : FAR_PEOPLE_TIERS, name = seated ? 'Seated people' : 'Far people', held = null,
  onLinked = null }) {
  let tier = null, atlas = null, batch = null;
  const posesByRig = new WeakMap(), cycles = new Map();
  let bakesThisFrame = 0, frameBudget = 1;
  // Bakes wait for start-up (releaseFarPeopleBakes) or, given `held`, for `hold(false)`; and a look's capture programs link off the
  // main thread first (compileCapture): a bake that met an unlinked program waited on it, 0.1-0.5 s, inside the frame.
  const linking = new Set();
  const linked = new Set();
  // dressRig only recolours: a rig's programs are its garments' (fixed per rig), the hat, and whether it has morphs (LOD 0).
  const morphed = root => {
    let found = false;
    root.traverse(object => { if (!found && object.isSkinnedMesh && object.geometry?.morphAttributes?.position?.length) found = true; });
    return found;
  };
  const lookPrograms = (entry, look) => `${entry.character.root.uuid}|${look?.hat ? 1 : 0}|${morphed(entry.character.root) ? 1 : 0}`;

  function build(next) {
    batch?.dispose();
    atlas?.dispose();
    tier = next;
    const { slots, yaws, walk, tile } = tiers[tier];
    atlas = createYawRingAtlas(renderer, { slots, yaws, phases: walk + 1, tile, frame: seated ? SEATED_FRAME : FRAME, name, hold: HOLD_FRAMES });
    batch = createYawRingImpostors({ scene, atlas, capacity, name });
    cycles.clear();
  }
  build(tiers[quality] ? quality : 'HIGH');

  /**
   * Photographs `look` on rig `entry` into the atlas under `key`. The rig is dressed and posed for the bake and given back
   * as it was (its holder's look and pose), so a rig on screen does not change.
   */
  function bake(key, entry, look, holderPose, { compileOnly = false } = {}) {
    const { character, rig, wardrobe } = entry;
    const walk = tiers[tier].walk;
    let poses = seated || compileOnly ? null : posesByRig.get(rig);
    if (!seated && !compileOnly && (!poses || poses.length !== walk + 1)) posesByRig.set(rig, poses = bakePoses(rig, walk));
    const before = wardrobe.look, hatShown = wardrobe.hat?.visible ?? false;
    const offset = character.root.position.clone();
    dressRig(wardrobe, look);
    showHat(wardrobe, Boolean(look.hat && (seated || look.role !== 'police')));
    character.root.position.set(0, 0, 0);
    let linkedNow = null;
    try {
      if (compileOnly) linkedNow = compileCapture(renderer, character.root);
      else atlas.bake(key, character.root, phase => { if (poses) character.applyPose(poses[phase]); });
    } finally {
      if (before) dressRig(wardrobe, before);
      if (wardrobe.hat) wardrobe.hat.visible = hatShown;
      character.root.position.copy(offset);
      if (poses) {
        if (holderPose) character.applyPose(holderPose);
        else character.resetPose?.();
      }
    }
    if (compileOnly) return linkedNow;
    if (rig) cycles.set(key, walkCycleMetres(rig));
  }

  return {
    get tier() { return tier; },
    get mesh() { return batch.mesh; },
    setTier(next) { if (tiers[next] && next !== tier) build(next); },
    /** Looks baked per frame at most (the rest wait a frame; their person keeps the rig or stays hidden meanwhile). */
    set budget(value) { frameBudget = value; },
    ready: key => atlas.has(key),
    /** Holds (true) or releases (false) the bakes; a held look is not baked (its person keeps the rig or stays hidden). */
    hold(on = true) { held = Boolean(on); },
    get held() { return held ?? startup; },
    /** Bakes `key` now if the frame's budget allows; true when it is in the atlas. */
    ensure(key, entry, look, holderPose) {
      if (atlas.has(key)) return true;
      if ((held ?? startup) || !entry || bakesThisFrame >= frameBudget || !atlas.canBake(key)) return false;
      bakesThisFrame++;
      // A rig (or its hat) not linked yet links its capture programs first; the bake comes a frame later. `onLinked` asks for that
  // frame: the link ends between frames, and in a still scene none followed (the person kept their rig, unbaked).
      const programs = lookPrograms(entry, look);
      if (!linked.has(programs)) {
        if (!linking.has(programs)) {
          linking.add(programs);
          Promise.resolve(bake(key, entry, look, holderPose, { compileOnly: true }))
            .then(() => { linked.add(programs); onLinked?.(); }, error => console.warn('far people link', error))
            .finally(() => linking.delete(programs));
        }
        return false;
      }
      bake(key, entry, look, holderPose);
      return atlas.has(key);
    },
    begin() { bakesThisFrame = 0; atlas.tick(); batch.begin(); },
    /** One person: feet at (x, y, z) facing yaw; `walked` metres along their walk (frame), `moving`, fade 0..1. */
    add(key, x, y, z, yaw, walked, moving, fade = 1) {
      const slot = atlas.slotOf(key);
      if (slot < 0) return false;
      const { walk } = tiers[tier];
      const phases = walk + 1;
      const cycle = cycles.get(key) ?? 0.65;
      const frame = moving && walk ? Math.floor(((walked / cycle) % 1 + 1) % 1 * walk) % walk : walk;
      return batch.add(x, y, z, yaw, slot, frame / phases, fade);
    },
    finish: () => batch.finish(),
    forget: key => { atlas.forget(key); cycles.delete(key); },
    stats: () => ({ tier, slots: atlas.slots, baked: atlas.bakes, instances: batch.count, draws: batch.count ? 1 : 0,
      bytes: atlas.bytes, width: atlas.width, height: atlas.height, linking: linking.size }),
    /** Looks whose capture programs are linking (their bake waits for it). */
    get linking() { return linking.size; },
    dispose() { batch.dispose(); atlas.dispose(); },
  };
}
