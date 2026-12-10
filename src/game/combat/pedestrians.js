import { ARCHETYPES } from '../economy/model.js';
import * as THREE from 'three';
import { poseSeated } from '../vehicles/seated-pose.js';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { createNPCAnimator, measureCharacter } from '../../vendor/extensions/avatar/index.js';
import { markRig } from '../../vendor/extensions/lod/matrix-cache.js';
import { hideBones } from '../../vendor/extensions/lod/hide-bones.js';
import { fkPositions } from '../../vendor/extensions/humanoid/index.js';
import { createPerceptionState, hear, PERCEPTION_DEFAULTS } from '../../vendor/extensions/ai/perception.js';
import { MOVE_DEFAULTS, pushToward } from '../../vendor/extensions/ai/steering.js';
import { createRng } from '../../vendor/extensions/ai/math.js';
import { createAIWorld, createGuardBrain, stepBody } from '../../vendor/extensions/ai/index.js';
import { createHitReactor } from '../../vendor/extensions/hitreact/index.js';
import { createFightBrain, createMelee, createMeleePose, MELEE_REACTION, MELEE_TIERS } from '../../vendor/extensions/melee/index.js';
import { createPopulationSystem, createSidewalkGraph, escapePath, itinerary, pinnedPerson, recyclablePerson,
  selectPersonSpawn } from '../../systems/population/index.js';
import { approachCorner, keepWalkProgress, pedestrianMotion, stepSidewalk } from '../../systems/population/motion.js';
import { simulationBand } from '../../systems/scheduler/index.js';
import { plazaBenches } from '../city/generate.js';
import { DISTRICTS, districtAt } from '../city/districts.js';
import { COLLISION } from '../physics.js';
import { HAT_HAIR, PEDESTRIAN_CAST, adoptLook, castMatch, castOptions, lookRandom, lookSeed, rollLook } from '../people/appearance.js';
import { disposeRig, dressRig, hatWarmRoot, loadHats, prepareRig } from '../people/dress.js';
import { centeredBox, nearestHit, traceBox } from './resolve.js';
import { facing } from './melee.js';
import { createOfficerWeapons } from './officer-weapons.js';
import { BAKE_LEVEL, createFarPeople, PERSON_FADE_SECONDS, releaseFarPeopleBakes } from '../people/far-people.js';
import { createRigLODs, rigLevel } from '../people/rig-lod.js';
import { COMBAT_QUALITY } from './quality.js';

const CORPSE_SECONDS = 7;
const PED_WAKE = Object.freeze({ changed: 1, fight: 2, expired: 4, motion: 8, reaction: 16, far: 32 });
const AMBIENT_SLOTS = 8;
const RESERVED_SLOTS = 4;
// People are CharacterCreator rigs close up and yaw-ring impostors photographed from those rigs further out
// (people/far-people.js). Rigs are a pool handed to the nearest people: one per ambient cast plus `SPARE_RIGS` more of
// the same casts; the reserved slots (police, fares, suspects) keep their own. A tier's `spares` (COMBAT_QUALITY, lodDetail
// balanced: none) overrides it: every spare rig more is drawn as soon as eight people are within the rig distance.
const SPARE_RIGS = 8;
// Through start-up's first frames rigs reach only this share of the tier's rig distance (the pre-L1 distances, about).
const STARTUP_RIG_SHARE = 0.6;
const TOTAL_SLOTS = 60 + RESERVED_SLOTS;
/** Whether a person wants a rig (close, or doing something only a rig can show); holds a little past the distance. */
export function pedestrianUsesRig(distance, near, alreadyDetailed, interaction) {
  return interaction || distance < near + (alreadyDetailed ? 1.5 : 0);
}
const STALL_SECONDS = 3;
const TARGETS = [
  ['head', centeredBox([0, 1.61, 0], [0.29, 0.31, 0.30])],
  ['chest', centeredBox([0, 1.16, 0], [0.62, 0.62, 0.42])],
  ['pelvis', centeredBox([0, 0.79, 0], [0.47, 0.28, 0.36])],
  ['leftUpperLeg', centeredBox([-0.13, 0.34, 0], [0.25, 0.64, 0.43])],
  ['rightUpperLeg', centeredBox([0.13, 0.34, 0], [0.25, 0.64, 0.43])],
];
const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const fightRange = actor => actor.guard ? 38 : 16;
const makePoint = (x, y, z) => ({ x, y, z });
const asArray = ({ x, y, z }) => [x, y, z];
const bend = radians => [Math.sin(radians / 2), 0, 0, Math.cos(radians / 2)];
const HANDS_UP = {
  leftUpperArm: bend(-2.25), rightUpperArm: bend(-2.25),
  leftLowerArm: bend(-0.65), rightLowerArm: bend(-0.65),
};
const COWER = {
  hips: bend(-0.2), chest: bend(0.7), head: bend(-0.24),
  leftUpperLeg: bend(-0.97), rightUpperLeg: bend(-0.97),
  leftLowerLeg: bend(1.37), rightLowerLeg: bend(1.37),
};
const SIT = {
  leftUpperLeg: bend(-1.48), rightUpperLeg: bend(-1.48),
  leftLowerLeg: bend(1.48), rightLowerLeg: bend(1.48),
};
const HAIL = { rightUpperArm: bend(-2.2), rightLowerArm: bend(-0.25) };
const CALL = { rightUpperArm: bend(-0.55), rightLowerArm: bend(-1.65) };
// V2 social layer (src/game/social): head turn toward what the person looks at, a nod with their voice, a talking hand.
const HEAD_TURN = new THREE.Quaternion(), HEAD_NOD = new THREE.Quaternion(), HEAD = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0), RIGHT = new THREE.Vector3(1, 0, 0);
function socialPose(actor, now, dt) {
  const s = actor.social, joints = actor.pose.joints;
  let turn = 0;
  if (s.look && s.lookUntil > now) {
    const { x, z } = actor.root.position;
    const toward = Math.atan2(s.look.x - x, s.look.z - z) - actor.root.rotation.y;
    turn = THREE.MathUtils.clamp(Math.atan2(Math.sin(toward), Math.cos(toward)), -1.05, 1.05);
  }
  s.headYaw += (turn - s.headYaw) * Math.min(1, dt * 7);
  const talk = s.talkUntil > now ? s.talk : 0;
  if (Math.abs(s.headYaw) < 1e-3 && !talk) return;
  HEAD.fromArray(joints.head ?? [0, 0, 0, 1]).multiply(HEAD_TURN.setFromAxisAngle(UP, s.headYaw))
    .multiply(HEAD_NOD.setFromAxisAngle(RIGHT, -0.16 * talk));
  joints.head = HEAD.toArray();
  if (talk && actor.mode !== 'report' && actor.mode !== 'phone' && actor.mode !== 'cower') {
    joints.rightUpperArm = bend(-0.32 - 0.16 * talk);
    joints.rightLowerArm = bend(-1.05 - 0.35 * Math.sin(now * 3.1 + actor.agent.index));
  }
}

class PedestrianRoot extends THREE.Group {
  updateMatrixWorld(force) {
    if (this.visible) super.updateMatrixWorld(force);
  }
}

export async function createPedestrians({ scene, renderer, city, assetsURL, signal, physics, blood, emit, wake,
  scheduler, visibleAt, canCross, onDamagePlayer, meleeOpponent, policeMelee, meleeEnabled, test }) {
  const graph = createSidewalkGraph(city.laneGraph, city.grid, city.parkPaths);
  const random = createRng(city.seed + 153).next;
  const population = createPopulationSystem({ graph, scheduler, eligible: city.isLoaded, random, emit });
  const provider = ccCharacters({ assetsURL, quality: 'low' });
  const origin = makePoint(...city.spawns.player.position);
  const initial = graph.nearest(origin);
  const plaza = city.blocks.find(block => block.plaza);
  const plazaSpots = plaza ? [
    { ...plazaBenches(plaza)[0], mode: 'sit', yaw: 0 },
    { x: plaza.x - 3.5, z: plaza.z - 5, mode: 'talk', yaw: Math.PI / 2 },
    { x: plaza.x - 2.4, z: plaza.z - 5, mode: 'talk', yaw: -Math.PI / 2 },
  ] : [];
  // C12: each rig slot is one person of the cast (sex, body, hair, garments); every recycle gives it a new look.
  const lookFor = (id, generation, cast, role = null) =>
    rollLook(lookRandom(lookSeed(id, (city.seed ^ generation * 7919) >>> 0)), cast, role);
  const rigCast = i => (i < AMBIENT_SLOTS + RESERVED_SLOTS ? i : (i - AMBIENT_SLOTS - RESERVED_SLOTS) % AMBIENT_SLOTS);
  const createRig = i => provider.create({
    kind: 'npc', signal, options: castOptions(PEDESTRIAN_CAST[rigCast(i)], lookFor(`pedestrian-rig-${i + 1}`, 0, PEDESTRIAN_CAST[rigCast(i)])),
  });
  // The cast rigs load before the city opens; the spare rigs (more people drawn as rigs at once) follow in the background.
  const loaded = await Promise.allSettled([loadHats(), ...Array.from({ length: AMBIENT_SLOTS + RESERVED_SLOTS }, (_, i) => createRig(i))])
    .then(([hats, ...rigs]) => (hats.status === 'rejected' ? [hats, ...rigs] : rigs));
  const failure = loaded.find(result => result.status === 'rejected');
  if (failure || signal.aborted) {
    for (const result of loaded) if (result.status === 'fulfilled') result.value.dispose();
    throw failure?.reason ?? signal.reason;
  }
  // A rig: the character with its wardrobe, measured skeleton and gait. Ambient rigs move between people (`holder`).
  const makeRig = (character, castIndex, id, hat) => {
    const cast = PEDESTRIAN_CAST[castIndex];
    const wardrobe = prepareRig(character, { hat: hat || HAT_HAIR.has(cast.hair) });
    const rig = measureCharacter(character, { skin: false });
    character.root.visible = false;
    markRig(character.root); // held while its pose stands still (animation LOD, a person waiting)
    hideBones(character.root); // the render pass skips the bones (the hat's chain stays)
    return { character, castIndex, cast, wardrobe, cap: wardrobe?.hat ?? null, rig, animator: createNPCAnimator(rig, { id }),
      holder: null };
  };
  const rigs = loaded.map((result, i) => makeRig(result.value, rigCast(i), `pedestrian-rig-${i + 1}`, i >= AMBIENT_SLOTS));
  const pool = rigs.filter((_, i) => i < AMBIENT_SLOTS);
  let disposed = false;
  let startup = true, freshRigs = 0;
  // The spare rigs load after start-up's first frames (releaseBakes): a rig's first draw builds and uploads its morph
  // textures, and eight more of them in the first frame held it for seconds.
  let releaseSpares;
  const sparesReleased = new Promise(resolve => { releaseSpares = resolve; });
  (async () => {
    await sparesReleased;
    for (let i = AMBIENT_SLOTS + RESERVED_SLOTS; i < AMBIENT_SLOTS + RESERVED_SLOTS + (quality?.spares ?? SPARE_RIGS); i++) {
      const character = await createRig(i).catch(() => null);
      if (!character) return;
      if (disposed) { character.dispose(); return; }
      const entry = makeRig(character, rigCast(i), `pedestrian-rig-${i + 1}`, false);
      rigs.push(entry);
      pool.push(entry);
    }
  })();
  // Its bakes wait for start-up's first frames (releaseBakes): far people appear as their looks bake.
  const farPeople = createFarPeople({ renderer, scene, capacity: TOTAL_SLOTS, onLinked: () => { changed = true; wake(); } });
  // Rigs further off draw generated mesh LODs of themselves (same skeleton and skin weights), one rig's build per frame.
  // Their first draw at a level links new programs (no morphs): linked off the frame first, against the scene's lights.
  const linkCamera = new THREE.PerspectiveCamera();
  const rigLODs = createRigLODs({ budget: 1, link: renderer?.compileAsync ? root => renderer.compileAsync(root, linkCamera, scene) : null });
  const actors = Array.from({ length: TOTAL_SLOTS }, (_, i) => {
    const reserved = i >= AMBIENT_SLOTS && i < AMBIENT_SLOTS + RESERVED_SLOTS;
    const castIndex = reserved ? i : i % AMBIENT_SLOTS;
    const own = reserved ? rigs[i] : null;
    const id = `pedestrian-${i + 1}`;
    const root = new PedestrianRoot();
    root.name = id;
    root.visible = false;
    const cast = PEDESTRIAN_CAST[castIndex];
    const look = lookFor(id, 0, cast);
    if (own) {
      own.holder = true;
      root.add(own.character.root);
      dressRig(own.wardrobe, look);
    }
    scene.add(root);
    const agent = {
      index: i, position: { ...initial.position }, moveConfig: MOVE_DEFAULTS, dead: false,
      intent: { velocity: { x: 0, z: 0 }, speed: 0, moving: false, face: 0 },
    };
    return {
      id, kind: 'pedestrian', root, castIndex, cast, look, color: new THREE.Color(look.silhouette.top),
      skin: new THREE.Color(look.skin), rigEntry: own, character: own?.character ?? null, rig: own?.rig ?? null,
      animator: own?.animator ?? null, wardrobe: own?.wardrobe ?? null, cap: own?.cap ?? null, agent, yaw: 0, health: 100,
      body: null, reactor: null, farWalked: 0, farMoving: false, farFade: 0,
      edge: initial.edge, visible: false, near: false, expired: true, reserved, deathAt: Infinity,
      fleeUntil: 0, reportUntil: 0, fightUntil: 0, crossing: null, fixture: null,
      perception: createPerceptionState(), rng: createRng((city.seed + i * 19) >>> 0), pose: { joints: {} },
    };
  });
  const byId = new Map(actors.map(actor => [actor.id, actor]));
  const fighters = new Set();
  let meleeTier = 'MEDIUM';
  // W1: the police pistol, drawn, aimed, fired and reloaded by the weapon-pose layer the player uses
  const officerWeapons = createOfficerWeapons();
  const actorSlots = new Map(actors.map((actor, index) => [actor.id, index]));
  function archetype(actor) {
    return actor.fixtureArchetype ?? ARCHETYPES[(actorSlots.get(actor.id) + actor.generation) % ARCHETYPES.length];
  }
  const ambient = actors.filter(actor => !actor.reserved);
  const visible = [], simulated = [], local = [];
  let visibleMotion = false;
  let wokeBy = 0;
  const steer = { agents: [], player: { active: false }, nav: null, tickDt: 0.05 };
  const prevObserver = new THREE.Vector3(Infinity, Infinity, Infinity);
  const blocked = (a, b) => physics.raycast(asArray(a), asArray(b), { mask: COLLISION.city });
  const guards = createAIWorld({ raycast: blocked, seed: city.seed,
    config: { tickRate: 16, raysPerTick: 12, playerFootsteps: { radius: 0 } } });
  let quality;
  let context;
  let changed = false;
  let reactions = 0;
  let trafficHits = 0;
  let nextJaywalk = 45;
  let heard = 0;
  let moving = false;
  let seededQuality;
  let needsTrim = false;
  let heldPoses = 0; // animation LOD: poses skipped (poseDue)
  let stallEvents = 0, destinationsReached = 0, hiddenDistance = 0, footSamples = 0, footDistance = 0, footTime = 0, maxFootSlide = 0;

  function index(actor) {
    const { x, z } = actor.agent.position;
    scheduler.spatial.set(actor.id, x, z, actor);
  }

  function plan(actor) {
    actor.route = itinerary(actor.goal, actor.edge.from, actor.rng.next,
      { center: context?.observer, radius: quality.far - 3 });
    actor.destination = actor.route.at(-1)?.to ?? actor.goal;
  }

  // A new person in the slot: a fresh look (material colours on the rig it holds; a new far impostor key). No program or
  // upload changes.
  function dress(actor, role = null) {
    wear(actor, lookFor(actor.id, actor.generation ?? 0, actor.cast, role));
  }
  function wear(actor, look) {
    // The old look's impostor slot is free at once (it would otherwise wait to be the least recently used).
    if (actor.lookSerial !== undefined) farPeople.forget(lookKey(actor));
    actor.look = look;
    actor.lookSerial = (actor.lookSerial ?? 0) + 1;
    actor.color.set(look.silhouette.top);
    actor.skin.set(look.skin);
    if (actor.wardrobe) dressRig(actor.wardrobe, shownLook(actor, actor.rigEntry));
  }
  // The look a rig shows for this person: their own on a rig of their cast, else the same person adopted by the stand-in.
  function shownLook(actor, entry) {
    if (!entry || entry.castIndex === actor.castIndex) return actor.look;
    return adoptLook(entry.cast, actor.look, lookSeed(actor.id, actor.generation ?? 0));
  }
  const lookKey = actor => `${actor.id}#${actor.lookSerial ?? 0}`;

  // --- Rig hand-over: the nearest people who want a rig get one; a far person is their impostor. ---
  function attachRig(actor, entry) {
    if (entry.holder && entry.holder !== actor) detachRig(entry.holder);
    entry.holder = actor;
    Object.assign(actor, { rigEntry: entry, character: entry.character, rig: entry.rig, animator: entry.animator,
      wardrobe: entry.wardrobe, cap: entry.cap, meleePose: null, lastPose: null, contacts: null });
    actor.root.add(entry.character.root);
    entry.character.root.position.set(0, 0, 0);
    dressRig(entry.wardrobe, shownLook(actor, entry));
    entry.animator.reset();
    entry.character.resetPose();
    entry.character.root.visible = actor.visible;
  }
  function detachRig(actor) {
    const entry = actor.rigEntry;
    if (!entry || actor.reserved) return;
    actor.reactor?.dispose();
    actor.reactor = null;
    if (actor.cap) actor.cap.visible = false;
    entry.character.root.visible = false;
    entry.character.root.removeFromParent();
    entry.holder = null;
    Object.assign(actor, { rigEntry: null, character: null, rig: null, animator: null, wardrobe: null, cap: null,
      meleePose: null, near: false, lastPose: null, contacts: null });
  }
  // A held rig may move to someone else only while its person is calm (no reaction, fight, script or injury).
  const calm = actor => !actor.reserved && !actor.reactor && !actor.fighter && !actor.scripted && !actor.injury &&
    !actor.guard && !actor.riding && !actor.demandHeld && !actor.agent.dead && !actor.body;
  // A rig's first draw builds and uploads its morph textures (0.2-0.4 s). `paced` (the LOD pass) hands out at most one rig
  // not drawn before per pass, and waits rather than take a holder's while an undrawn one is free. Through start-up (until
  // releaseBakes) rigs go only to people within STARTUP_RIG_SHARE of the rig distance; those further are not drawn until
  // their look is baked, a second or two later.
  /** Gives `actor` a rig now (a free one of their cast, any free one, or the furthest calm holder's). */
  function ensureRig(actor, observer = context?.observer ?? origin, { paced = false } = {}) {
    if (actor.character) return true;
    const idle = pool.filter(entry => !entry.holder);
    const free = paced ? idle.filter(entry => entry.drawn || freshRigs < 1) : idle;
    let entry = free.find(item => item.castIndex === actor.castIndex) ?? free[0];
    if (!entry && idle.length) return false;
    if (!entry) {
      const mine = flatDistance(actor.agent.position, observer);
      let far = -1;
      for (const item of pool) {
        const holder = item.holder;
        if (!holder || !calm(holder) || !holder.expired && !farPeople.ready(lookKey(holder))) continue;
        const d = holder.expired ? Infinity : flatDistance(holder.agent.position, observer);
        if (d > far && (holder.expired || d > mine)) { far = d; entry = item; }
      }
      if (entry && entry.holder) {
        entry.holder.farFade = 1;
        detachRig(entry.holder);
      }
    }
    if (!entry) return false;
    if (!entry.drawn) freshRigs++;
    entry.drawn = true;
    attachRig(actor, entry);
    return true;
  }

  function recycle(actor, position, edge, entry = null) {
    endFight(actor);
    actor.reactor?.dispose();
    actor.reactor = null;
    removeBody(actor);
    if (actor.guard) guards.removeAgent(actor.guard);
    actor.guard = null;
    if (actor.cap) actor.cap.visible = false;
    scheduler.paths.cancel(`sidewalk:${actor.id}`);
    Object.assign(actor.agent, { position, dead: false });
    const yaw = Math.atan2(edge.to.x - edge.from.x, edge.to.z - edge.from.z);
    Object.assign(actor.agent.intent, { velocity: { x: 0, z: 0 }, moving: false, speed: 0, face: yaw });
    Object.assign(actor, { edge, goal: edge.to, entry, yaw, health: 100, expired: false, deathAt: Infinity,
      fleeUntil: 0, pace: 1.08 + 0.13 * (actor.agent.index % 3), social: null, activity: 'idle', activityUntil: 0, crossingWait: null, nextMove: 0, lastMove: null, idleUntil: 0, mode: 'wander', protected: false,
      crossing: null, fixture: null, reportUntil: 0, fightUntil: 0, panicSource: null,
      escape: [], pose: { joints: {} }, perception: createPerceptionState(),
      sample: null, lastPose: null, contacts: null, farWalked: 0, farMoving: false, scripted: null, riding: null,
      travelAttempted: false, groundSpeed: 0, renderSpeed: 0, clipSpeed: 0, distanceTravelled: 0, lackProgress: 0,
      walletClaimed: false, demandHeld: false, injury: null, fixtureArchetype: null, struckAt: -Infinity,
      meleeReportAt: -Infinity, generation: (actor.generation ?? 0) + 1 });
    dress(actor);
    plan(actor);
    actor.animator?.reset();
    actor.character?.resetPose();
    actor.farFade = 0;
    actor.root.position.set(...asArray(position));
    actor.root.rotation.set(0, yaw, 0);
    scheduler.spatial.remove(actor.id);
  }

  let density = 1, rain = 0;
  const peopleCap = () => Math.round(quality.people * density);

  function trimTier(now, observer) {
    const live = ambient.filter(actor => !actor.expired).sort((a, b) =>
      flatDistance(b.agent.position, observer) - flatDistance(a.agent.position, observer));
    let excess = live.length - peopleCap();
    for (const actor of live) {
      if (excess <= 0) break;
      if (!actor.agent.dead && !pinnedPerson(actor, now)) {
        expire(actor);
        excess--;
      }
    }
    needsTrim = excess > 0;
  }

  function seedTier(observer, now) {
    const occupied = actors.filter(actor => !actor.expired);
    let remaining = peopleCap() - occupied.filter(actor => !actor.reserved).length;
    let leader;
    for (const slot of ambient) {
      if (remaining <= 0) break;
      if (!slot.expired) continue;
      const activityIndex = slot.agent.index === AMBIENT_SLOTS - 1
        ? 0
        : slot.agent.index - AMBIENT_SLOTS - RESERVED_SLOTS + 1;
      const spot = quality.people >= 24 && plazaSpots[activityIndex];
      if (spot && flatDistance(spot, observer) < quality.near + 4) {
        const point = makePoint(spot.x, city.grid.curb, spot.z);
        const { edge, position } = graph.nearest(point);
        recycle(slot, point, edge, position);
        Object.assign(slot, { activity: spot.mode, mode: spot.mode, activityUntil: now + 18, yaw: spot.yaw });
        slot.root.rotation.y = spot.yaw;
        occupied.push(slot);
        remaining--;
        continue;
      }
      if (leader && slot.agent.index % 5 === 4 && quality.people >= 12) {
        const { edge, agent, goal } = leader;
        const t = 0.85 / edge.length;
        const point = makePoint(agent.position.x - (edge.to.x - edge.from.x) * t,
          agent.position.y, agent.position.z - (edge.to.z - edge.from.z) * t);
        if (flatDistance(agent.position, edge.from) > 1.75 && flatDistance(point, observer) < quality.far - 2 &&
            occupied.every(actor => actor === leader || flatDistance(actor.agent.position, point) > 1.4)) {
          recycle(slot, point, edge);
          Object.assign(slot, { goal, route: [...leader.route], destination: leader.destination });
          slot.pace = leader.pace;
          occupied.push(slot);
          remaining--;
          continue;
        }
      }
      const spawn = selectPersonSpawn(graph.walks, occupied, observer, {
        inner: 4.5, outer: quality.far - 2, preferred: quality.near * 0.58, visible: () => false, eligible: city.isLoaded, random,
      });
      if (!spawn) break;
      const edge = slot.agent.index % 2 ? spawn.edge.to.links.find(link => link.id === spawn.edge.id) : spawn.edge;
      recycle(slot, spawn.position, edge);
      occupied.push(slot);
      leader = slot;
      if (quality.people >= 12 && slot.agent.index % 7 === 5 && !slot.entry) {
        slot.activity = 'phone';
        slot.activityUntil = now + 5 + slot.rng.next() * 4;
      }
      remaining--;
    }
  }

  function removeBody(actor) {
    if (!actor.body) return;
    physics.remove(actor.body);
    actor.body = null;
  }

  function expire(actor) {
    endFight(actor);
    actor.expired = true;
    if (actor.riding) actor.character.root.position.y = 0;
    actor.riding = null;
    actor.concealed = false;
    actor.root.visible = actor.visible = actor.near = false;
    actor.reactor?.dispose();
    actor.reactor = null;
    if (actor.guard) guards.removeAgent(actor.guard);
    actor.guard = null;
    actor.protected = false;
    actor.crossing = null;
    scheduler.paths.cancel(`sidewalk:${actor.id}`);
    removeBody(actor);
    scheduler.spatial.remove(actor.id);
    detachRig(actor);
    actor.farFade = 0;
  }

  function react(actor, physical, meleeHit = false) {
    return createHitReactor(THREE, {
      character: actor.character, physics,
      config: { ragdoll: { enabled: physical, recenter: false, mask: COLLISION.city },
        ...(meleeHit && MELEE_REACTION) },
    });
  }

  function endFight(actor) {
    if (!fighters.delete(actor)) return;
    actor.fighter = null;
    actor.fightIntent = null;
  }

  function meleeTarget(actor) {
    if (!actor || actor.expired || actor.agent.dead || actor.riding || actor.injury) return null;
    return { id: actor.id, generation: actor.generation, position: actor.agent.position,
      downed: actor.reactor?.state === 'downed' };
  }

  function fight(actor, dt, now) {
    const position = actor.agent.position;
    const opponent = context.observer;
    const distance = flatDistance(position, opponent);
    if (distance > fightRange(actor) || Math.abs(position.y - opponent.y) > 1 || !meleeEnabled()) return;
    if (!actor.fighter) {
      if (fighters.size >= MELEE_TIERS[meleeTier].fighters) return;
      actor.fighter = createMelee({ contact: swing => {
        const hit = meleeOpponent.receive(actor, swing);
        if (hit && actor.guard) emit('police:melee', { id: actor.id, kind: swing.kind });
        return hit;
      } });
      actor.brain = createFightBrain(actor.rng.next, actor.guard ? { aggression: .9, guardChance: .62 } : undefined);
      fighters.add(actor);
    }
    const fighter = actor.fighter;
    actor.yaw = Math.atan2(opponent.x - position.x, opponent.z - position.z);
    const intent = actor.brain(now, {
      distance, stamina: fighter.stamina, busy: Boolean(fighter.action || fighter.staggered),
      opponent: meleeOpponent.opponent,
      canAttack: !meleeOpponent.downed && ![...fighters].some(other => other !== actor &&
        other.fighter.action && other.fighter.action.kind !== 'dodge'),
    });
    if (intent) {
      actor.fightIntent = intent;
      fighter.guard(intent.guard);
      if ((!actor.reactor || actor.reactor.state === 'standing') && intent.move && fighter.start(intent.move, intent.side)) {
        emit('combat:melee-swing', { source: 'pedestrian', id: actor.id, kind: intent.move, police: Boolean(actor.guard) });
      }
    }
    const dodge = fighter.action?.kind === 'dodge' && fighter.action.t < .265 ? fighter.action.side * 2.4 : 0;
    const { advance = 0, side = 0 } = actor.fightIntent ?? {};
    const forward = fighter.action || fighter.staggered ? 0 : advance;
    const lateral = fighter.action || fighter.staggered ? dodge : side;
    const sin = Math.sin(actor.yaw), cos = Math.cos(actor.yaw);
    if (!forward && !lateral) return;
    const dx = forward * sin + lateral * cos, dz = forward * cos - lateral * sin;
    const start = { ...position, y: position.y + .65 };
    for (const turn of actor.guard && distance > 3 ? [0, -.92, .92] : [0]) {
      const sine = Math.sin(turn), cosine = Math.cos(turn);
      const velocity = { x: dx * cosine + dz * sine, z: dz * cosine - dx * sine };
      const next = { x: position.x + velocity.x * (dt + .13), y: start.y, z: position.z + velocity.z * (dt + .13) };
      if (blocked(start, next)) continue;
      stepBody(position, { velocity }, dt);
      break;
    }
  }

  function chooseLOD(observer, now) {
    rigLODs.begin();
    freshRigs = 0;
    const rigDistance = quality.rig * (startup ? STARTUP_RIG_SHARE : 1);
    const sorted = actors.filter(actor => !actor.expired && !actor.riding).map(actor => ({
      actor, distance: flatDistance(actor.agent.position, observer),
    })).sort((a, b) => a.distance - b.distance);
    visible.length = 0;
    simulated.length = 0;
    let civilians = 0;
    let ragdolls = 0;
    const live = [];
    for (const { actor, distance } of sorted) {
      const loaded = city.isLoaded?.(actor.agent.position) !== false;
      if (!loaded && !pinnedPerson(actor, now) && !actor.reserved) { expire(actor); continue; }
      const activeReaction = Boolean(actor.reactor && actor.reactor.state !== 'standing');
      actor.visible = loaded && distance < quality.far && (actor.protected || civilians < peopleCap());
      if (actor.visible && !actor.protected) civilians++;
      // A body on the ground, a fight, a script or an injury only a rig can show: such a person keeps or takes one.
      const needsRig = Boolean(activeReaction || actor.fighter || actor.injury || actor.scripted || actor.demandHeld ||
        actor.guard || actor.agent.dead || actor.fixture && distance < quality.near);
      actor.wantsRig = actor.visible && pedestrianUsesRig(distance, rigDistance, Boolean(actor.character), needsRig);
      actor.needsRig = needsRig;
      live.push({ actor, distance, loaded });
    }
    // Rigs go to the nearest people who want one. A person leaving the rig distance keeps theirs until their impostor has
    // faded in over it (`farFade`), then gives it back; a person who needs a rig and finds none free takes the furthest
    // calm holder's.
    for (const { actor } of live) {
      if (actor.character && !actor.reserved && !actor.wantsRig && calm(actor) && actor.farFade >= 1) detachRig(actor);
    }
    for (const { actor } of live) if (actor.wantsRig && !actor.character) ensureRig(actor, observer, { paced: !actor.needsRig });
    for (const { actor, distance, loaded } of live) {
      const wasNear = actor.near;
      actor.near = Boolean(actor.character) && actor.visible;
      actor.hiddenSimulated = !actor.visible || !visibleAt(actor.agent.position);
      if (loaded && !actor.agent.dead && !actor.injury) simulated.push(actor);
      if (actor.near !== wasNear) {
        actor.lastPose = null;
        actor.contacts = null;
        if (actor.near && !actor.reactor) actor.animator.reset();
      }
      if (actor.reactor?.ragdollEnabled && (!actor.near || ++ragdolls > quality.ragdolls)) {
        actor.reactor.dispose();
        actor.reactor = react(actor, false);
        if (actor.agent.dead) actor.reactor.kill();
      }
      if (actor.visible) visible.push(actor);
      else removeBody(actor);
      // A dead person far away with no rig left is not drawn (an impostor stands).
      actor.root.visible = actor.visible && !actor.concealed && (Boolean(actor.character) || !actor.agent.dead);
      if (actor.character) {
        actor.character.root.visible = actor.near;
        if (actor.near) rigLODs.set(actor.character.root, rigLevel(distance, quality.rig, rigLODs.level(actor.character.root)));
      }
      if (actor.cap) actor.cap.visible = Boolean(actor.near && actor.look.hat && (actor.look.role !== 'police' || actor.guard || actor.scripted?.cap));
      if (loaded && !actor.agent.dead && !actor.injury && (distance < quality.far || actor.crossing)) index(actor);
      else scheduler.spatial.remove(actor.id);
    }
    steer.agents = simulated.map(actor => actor.agent);
  }

  function nextLink(actor, panic, now) {
    const corner = actor.goal;
    if (panic) {
      if (actor.escape[0]?.from === corner) return actor.escape[0];
      return corner.links.filter(link => !link.crossing).reduce((best, link) =>
        !best || flatDistance(link.to, actor.panicSource) > flatDistance(best.to, actor.panicSource) ? link : best, null);
    }
    if (actor.route[0]?.from === corner) return actor.route[0];
    if (actor.destination === corner) {
      if (!actor.idleUntil) {
        if (!actor.reserved && !actor.fixture) destinationsReached++;
        const roll = !actor.reserved && !actor.fixture ? actor.rng.next() : 1;
        actor.activity = quality.people >= 24 && roll < 0.08 ? 'hail' : roll < 0.38 ? 'phone' : 'idle';
        actor.idleUntil = now + (actor.activity === 'hail' ? 3 : actor.activity === 'phone' ? 4 + actor.rng.next() * 5 : 0.6);
      }
      if (actor.idleUntil > now) return null;
    }
    actor.idleUntil = 0;
    actor.activity = 'idle';
    plan(actor);
    return actor.route[0];
  }

  function move(actor, dt, now) {
    const { agent } = actor;
    const position = agent.position;
    if (actor.scripted?.goal) return scriptedMove(actor, dt);
    if (actor.demandHeld) {
      actor.mode = 'hands-up';
      return false;
    }
    if (!actor.guard && !actor.edge.crossing && actor.reportUntil > now && actor.reportUntil - now < 0.55) {
      actor.mode = 'report';
      return false;
    }
    if (actor.guard ? policeMelee() : actor.fightUntil > now) {
      actor.mode = actor.guard ? 'police-melee' : 'fight';
      fight(actor, dt, now);
      return false;
    }
    if (actor.guard) {
      Object.assign(agent.intent, actor.guard.intent);
      const { velocity } = agent.intent;
      if (!blocked({ ...position, y: position.y + 0.65 },
        { x: position.x + velocity.x * (dt + 0.14), y: position.y + 0.65, z: position.z + velocity.z * (dt + 0.14) })) {
        stepBody(position, agent.intent, dt);
      }
      actor.mode = actor.guard.intent.state;
      return false;
    }
    const panic = actor.fleeUntil > now;
    if (!panic && actor.activityUntil > now && actor.reportUntil <= now && !actor.scripted) {
      actor.mode = actor.activity;
      return false;
    }
    if (actor.entry) {
      if (flatDistance(position, actor.entry) > 0.06) {
        actor.mode = panic ? 'flee' : 'wander';
        pushToward(agent, steer, actor.entry, panic ? 3.35 : 1.2);
        stepBody(position, agent.intent, Math.min(dt, flatDistance(position, actor.entry) / Math.max(0.01, agent.intent.speed)));
        return true;
      }
      actor.entry = null;
    }
    if (flatDistance(position, actor.goal) < 0.04) {
      if (actor.crossing) {
        population.crossed();
        actor.crossing = null;
      }
      const link = nextLink(actor, panic, now);
      if (!link) {
        actor.mode = actor.activity ?? 'idle';
        return false;
      }
      if (link.crossing && !canCross(link.crossing)) {
        actor.crossingWait ??= now;
        const jaywalk = quality.people >= 24 && now >= nextJaywalk && now - actor.crossingWait > 5 &&
          !actor.fixture && !actor.reserved && !actor.hiddenSimulated && canCross(link.crossing, true);
        if (!jaywalk) {
          actor.mode = 'wait-crossing';
          return false;
        }
        nextJaywalk = now + 55;
        emit('pedestrian:jaywalk', { id: actor.id, intersection: link.crossing });
      }
      actor.crossingWait = null;
      if (actor.route[0] === link) actor.route.shift();
      if (actor.escape[0] === link) actor.escape.shift();
      actor.edge = link;
      actor.crossing = link.crossing;
      actor.goal = link.to;
      if (actor.fixture === 'crossing' && link.crossing) test.crossingStarted?.(actor.id, link.crossing);
    }
    const { goal, edge } = actor;
    const hiding = panic && actor.fleeUntil - now < 1.4 && !actor.crossing;
    if (hiding) {
      actor.mode = 'cower';
      return false;
    }
    actor.mode = panic ? 'flee' : actor.crossing ? 'cross' : actor.reportUntil > now ? 'report' : 'wander';
    const hurry = actor.social?.hurryUntil > now ? actor.social.hurry : 1;
    const speed = panic ? 3.35 : actor.crossing ? 2.2 : actor.pace * hurry * (1 + 0.18 * rain);
    pushToward(agent, steer, goal, speed);
    const velocity = approachCorner(position, agent.intent.velocity, goal, dt, speed);
    const next = stepSidewalk(position, keepWalkProgress(position, velocity, edge, speed), dt, edge);
    if (flatDistance(position, next) > 1e-6) {
      const knee = { ...position, y: position.y + 0.65 };
      if (!blocked(knee, { ...next, y: next.y + 0.65 })) Object.assign(position, next);
      else {
        // SMOKE-FIX: avoidance pushed the walker off its walk line into a solid beside it (a bus shelter's end wall stands 0.3 m
        // off the line, transit/structures.js). Step back toward the line, at walking pace, and walk on from there; a solid on
        // the line itself still stops the walker (and counts as a stall).
        const ux = (edge.to.x - edge.from.x) / edge.length, uz = (edge.to.z - edge.from.z) / edge.length;
        const lateral = (position.z - edge.from.z) * ux - (position.x - edge.from.x) * uz;
        const shift = Math.sign(lateral) * Math.min(Math.abs(lateral), speed * dt);
        const back = { x: position.x + uz * shift, y: position.y, z: position.z - ux * shift };
        if (Math.abs(shift) > 1e-6 && !blocked(knee, { ...back, y: back.y + 0.65 })) Object.assign(position, back);
      }
    }
    return true;
  }

  // Ambient-crime actors (criminals and arresting officers) walk straight to a goal the crime system sets.
  function scriptedMove(actor, dt) {
    const { agent, scripted } = actor;
    const position = agent.position;
    const distance = flatDistance(position, scripted.goal);
    if (distance <= scripted.reach) {
      scripted.arrived = true;
      actor.mode = 'idle';
      return false;
    }
    scripted.arrived = false;
    actor.mode = scripted.speed > 3 ? 'flee' : 'wander';
    pushToward(agent, steer, scripted.goal, scripted.speed);
    const { velocity } = agent.intent;
    const ahead = { x: position.x + velocity.x * (dt + 0.14), y: position.y + 0.65, z: position.z + velocity.z * (dt + 0.14) };
    if (blocked({ ...position, y: position.y + 0.65 }, ahead)) {
      scripted.stuck += dt;
      return true;
    }
    scripted.stuck = 0;
    scripted.moved = true;
    stepBody(position, agent.intent, Math.min(dt, distance / Math.max(0.01, agent.intent.speed)));
    return true;
  }

  // After a scripted walk the actor is off the sidewalk graph it was spawned on. Rejoin the graph at the nearest
  // sidewalk point by walking there, so the normal steering never resumes from a stale edge (which snaps the body).
  function rejoinGraph(actor) {
    if (!actor.scripted?.moved) return;
    actor.scripted.moved = false;
    const { x, y, z } = actor.agent.position;
    const near = graph.nearest(makePoint(x, y, z));
    if (!near) return;
    Object.assign(actor, { edge: near.edge, goal: near.edge.to, route: [], escape: [], destination: null, idleUntil: 0, crossing: null,
      entry: flatDistance(near.position, actor.agent.position) > 0.06 ? near.position : null });
    scheduler.paths.cancel(`sidewalk:${actor.id}`);
  }

  function updateBody(actor) {
    const position = actor.agent.position;
    if (!scheduler.spatial.query(position.x, position.z, 14, value =>
      value.kind === 'traffic' && value.physics && value.speed > 0.85 || value.obstacle && value.speed > 0.85).length ||
        actor.agent.dead || actor.reactor?.state === 'downed') {
      removeBody(actor);
      return;
    }
    const pose = { position: [position.x, position.y + 0.86, position.z] };
    actor.body ??= physics.addBody({ type: 'cylinder', radius: 0.30, height: 1.63, segments: 8 }, 0, pose, { kinematic: true,
      group: COLLISION.pedestrian, mask: COLLISION.vehicle, contacts: false,
      userData: { pedestrianId: actor.id, surface: 'pedestrian' },
    });
    physics.hold(actor.body, pose);
  }

  function flee(actor, from, now) {
    if (actor.guard) return;
    if (actor.fleeUntil <= now) {
      const target = actor.goal;
      const { position } = actor.agent;
      emit('pedestrian:panic', { id: actor.id, position: asArray(position) });
      if (!actor.edge.crossing && (target.x - position.x) * (position.x - from.x) + (target.z - position.z) * (position.z - from.z) < 0) {
        actor.edge = actor.edge.to.links.find(link => link.id === actor.edge.id);
        actor.goal = actor.edge.to;
      }
      const start = actor.goal;
      const generation = actor.generation;
      actor.escape = [];
      actor.route = [];
      actor.destination = null;
      actor.idleUntil = 0;
      scheduler.paths.cancel(`sidewalk:${actor.id}`);
      scheduler.paths.request(`sidewalk:${actor.id}`, () => escapePath(start, from), path => {
        if (actor.goal === start && actor.generation === generation && !actor.expired) actor.escape = path;
      }, 2);
    }
    actor.activityUntil = 0;
    actor.panicSource = from;
    actor.fleeUntil = now + 5.2;
  }

  function dropWallet(actor) {
    if (actor.guard || actor.walletClaimed || actor.expired) return;
    emit('pedestrian:wallet-drop', { id: actor.id, generation: actor.generation, position: asArray(actor.agent.position) });
  }

  function hit({ id, point, normal, direction, region = 'chest' }, damage, impulse, now, cause, causedByPlayer = cause === 'shot') {
    const actor = byId.get(id);
    if (!actor || actor.expired || actor.agent.dead) return false;
    actor.health = Math.max(0, actor.health - damage * (region === 'head' ? 1.6 : 1));
    if (actor.guard) guards.hit(actor.guard, { point, direction, region, impulse, damage, bullet: cause === 'shot' });
    if (actor.reactor?.state === 'standing' && (cause !== 'melee' || !actor.meleeReactor)) {
      actor.reactor.dispose();
      actor.reactor = null;
    }
    // Only a rig can fall, bleed or lie dead: a far person who is hit takes one now.
    if (!actor.character && ensureRig(actor)) actor.near = actor.visible;
    if (actor.character && impulse > 0) {
      if (!actor.reactor) {
        actor.meleeReactor = cause === 'melee' && causedByPlayer;
        // A recoverable boxing fall keeps the contact root on its checked sidewalk position.
        actor.reactor = react(actor, !actor.meleeReactor &&
          actors.filter(person => person.reactor?.ragdollEnabled).length < quality.ragdolls, actor.meleeReactor);
      }
      const impact = actor.reactor.hit({ point, direction, region, impulse });
      if (actor.meleeReactor && impact.downed && !actor.fighter) actor.yaw = Math.atan2(-direction[0], -direction[2]);
      if (actor.reactor.state !== 'standing') actor.fighter?.interrupt(.24);
    }
    changed = true;
    reactions++;
    if (cause === 'car') trafficHits++;
    if (cause === 'shot') blood(point, direction, normal);
    if (!actor.health) {
      actor.agent.dead = true;
      actor.deathAt = now + CORPSE_SECONDS;
      actor.reactor?.kill();
      removeBody(actor);
      scheduler.spatial.remove(actor.id);
    } else if (cause === 'melee' && causedByPlayer) {
      actor.struckAt = now;
      actor.protected = true;
      const disposition = archetype(actor).unarmed;
      if (actor.guard || disposition === 'fight') {
        actor.fleeUntil = 0;
        actor.fightUntil = now + 13;
        actor.mode = actor.guard ? 'police-melee' : 'fight';
      } else if (disposition === 'pay') {
        actor.fleeUntil = 0;
        actor.activity = actor.mode = 'cower';
        actor.activityUntil = now + 5;
      } else flee(actor, makePoint(point[0] - direction[0], point[1], point[2] - direction[2]), now);
    } else {
      flee(actor, makePoint(point[0] - direction[0], point[1], point[2] - direction[2]), now);
    }
    if (!actor.health || (cause !== 'melee' || !causedByPlayer) && actor.reactor?.state === 'downed' || !actor.character && impulse >= 55) {
      dropWallet(actor);
    }
    const report = cause !== 'melee' || !actor.health || now >= actor.meleeReportAt;
    if (cause === 'melee' && causedByPlayer && report) actor.meleeReportAt = now + 10;
    emit('combat:pedestrian-hit', { id, region, damage, health: actor.health,
      reaction: actor.reactor?.state ?? 'standing', cause, causedByPlayer, report,
      police: Boolean(actor.guard), position: asArray(actor.agent.position) });
    wake();
    return true;
  }

  function present(actor, now) {
    const sample = actor.sample;
    if (!sample) return;
    const t = THREE.MathUtils.clamp((now - sample.start) / sample.duration, 0, 1);
    actor.root.position.lerpVectors(sample.from, actor.agent.position, t);
  }

  function measureFootSlide(actor, frame, position, yaw, dt) {
    const feet = fkPositions(actor.rig.H, frame.pose);
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const contacts = {};
    for (const side of ['left', 'right']) {
      if (!frame.contacts[side].planted) continue;
      const [x, , z] = feet[`${side}Foot`];
      const target = frame.contacts[side].position;
      const foot = { x: position[0] + x * cos + z * sin, z: position[2] + z * cos - x * sin, target };
      contacts[side] = foot;
      const previous = actor.contacts?.[side];
      // A new plant starts a new sample. Compare FK positions across the same physical contact.
      if (!previous || previous.target[0] !== target[0] || previous.target[2] !== target[2]) continue;
      const meters = flatDistance(foot, previous);
      footSamples++;
      footDistance += meters;
      footTime += dt;
      maxFootSlide = Math.max(maxFootSlide, meters);
    }
    actor.contacts = contacts;
  }

  /**
   * Animation LOD: a calm person on rig LOD 1 or 2 is posed at the tier's `poseHz`, not every frame; their root keeps
   * gliding (present) and the next pose covers the time since the last. The nearest level, anyone reacting, fighting,
   * armed, scripted or hurt, and a first pose run every frame.
   */
  function poseDue(actor, now) {
    if (!actor.near || !actor.character || !actor.lastPose || !calm(actor) || actor.officerWeapon || actor.meleeReactor) return true;
    const level = rigLODs.level(actor.character.root);
    const hz = level > 0 ? quality.poseHz?.[Math.min(level, 2) - 1] : 0;
    if (!hz || now - actor.lastPose.now >= 1 / hz - 1e-4) return true;
    heldPoses++;
    return false;
  }

  function animate(actor, now, dt) {
    const position = actor.root.position;
    const last = actor.lastPose ?? { x: position.x, y: position.y, z: position.z, now: now - dt };
    const elapsed = Math.min(0.35, Math.max(0, now - last.now));
    const motion = pedestrianMotion(last, position, elapsed, actor.root.rotation.y);
    const meleeFall = actor.meleeReactor && ['downed', 'recovering', 'inert'].includes(actor.reactor?.state);
    const yaw = actor.guard || actor.fighter || meleeFall ? actor.yaw : motion.yaw;
    actor.root.rotation.y = yaw;
    actor.renderSpeed = motion.speed;
    actor.clipSpeed = motion.moving ? motion.speed : 0;
    actor.lastPose = { x: position.x, y: position.y, z: position.z, now };
    if (!actor.near) {
      // A far person is their impostor: it steps through the baked walk frames by the distance walked.
      actor.farWalked += flatDistance(last, position);
      actor.farMoving = motion.moving;
      return;
    }
    actor.farWalked += flatDistance(last, position);
    actor.farMoving = motion.moving;
    const steps = Math.max(1, Math.ceil(elapsed / 0.1));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const at = [THREE.MathUtils.lerp(last.x, position.x, t), THREE.MathUtils.lerp(last.y, position.y, t),
        THREE.MathUtils.lerp(last.z, position.z, t)];
      const frame = actor.animator.update({ position: at, yaw, moving: motion.moving, speed: actor.clipSpeed }, elapsed / steps);
      actor.pose = frame.pose;
      if (test && !actor.reactor && actor.mode !== 'cower' && elapsed) measureFootSlide(actor, frame, at, yaw, elapsed / steps);
      else actor.contacts = null;
    }
    const covering = actor.mode === 'cower' && now - actor.struckAt < 5;
    const meleeLayer = (actor.fighter || covering) && !actor.reactor;
    if (meleeLayer) {
      actor.meleePose ??= createMeleePose(actor.rig);
      actor.pose = actor.meleePose(actor.pose, { action: actor.fighter?.action, blocking: actor.fighter?.blocking,
        staggered: actor.fighter?.staggered, ready: Boolean(actor.fighter), covering,
        moving: Math.min(1, actor.clipSpeed / .85) }, dt, meleeTier) ?? actor.pose;
    }
    if (actor.guard || actor.officerWeapon) actor.pose = officerWeapons.pose(actor, actor.pose, elapsed, now, !meleeLayer && !actor.reactor) ?? actor.pose;
    if (!actor.reactor || actor.reactor.state === 'standing') {
      if (actor.mode === 'cower' && !covering) Object.assign(actor.pose.joints, COWER);
      if (actor.mode === 'hands-up') Object.assign(actor.pose.joints, HANDS_UP);
    }
    if (!actor.reactor) {
      if (actor.mode === 'report' || actor.mode === 'phone') Object.assign(actor.pose.joints, CALL);
      if (actor.mode === 'sit') Object.assign(actor.pose.joints, SIT);
      if (actor.mode === 'hail') Object.assign(actor.pose.joints, HAIL);
      if (actor.social) socialPose(actor, now, dt);
      actor.character.root.position.set(0, actor.mode === 'cower' ? -.29 : actor.mode === 'sit' ? -.39 : 0, 0);
      if (meleeLayer) actor.character.root.position.fromArray(actor.pose.root ?? [0, 0, 0]);
      actor.character.applyPose(actor.pose);
    }
  }

  // Far people: each visible person without a rig, or whose rig is handing over, is their impostor. The impostor dithers
  // in over a rig before the rig is let go and out when a rig takes over. Looks are baked on demand, a few per frame.
  let farDrawn = -1, farSettling = false;
  function drawFar(dt) {
    const step = dt / PERSON_FADE_SECONDS;
    let fading = false, handBack = false;
    farPeople.begin();
    for (const actor of visible) {
      if (actor.expired || !actor.root.visible || actor.agent.dead) continue;
      const key = lookKey(actor);
      const target = actor.character && (actor.wantsRig || !calm(actor)) ? 0 : 1;
      if (target === 1 && !farPeople.ready(key)) {
        // The look is photographed from a rig of the person's cast, dressed as them: one whose mesh levels are built when there is
        // (their own, a free one, one held out of sight, then one held in sight: the bake restores its look and pose), else their
        // own or a free one. The bake poses the rig at BAKE_LEVEL, and a rig that never stood that far off builds and uploads its
        // levels for it (14 geometries a rig, kept for the rig's life): taking whichever rig of the cast was free, or the rig the
        // person still held, built them for one more rig after another at the tier switches' rebakes (the people near the player
        // hand their rigs back when a tier's rig distance shrinks, and were photographed on them).
        const ofCast = item => item.castIndex === actor.castIndex, built = item => rigLODs.built(item.character.root);
        const unseen = item => !item.holder || item.holder === true || !item.holder.near;
        const own = actor.rigEntry?.castIndex === actor.castIndex ? actor.rigEntry : null;
        const entry = (own && built(own) ? own : null) ?? pool.find(item => ofCast(item) && !item.holder && built(item)) ??
          rigs.find(item => ofCast(item) && built(item) && unseen(item)) ?? rigs.find(item => ofCast(item) && built(item)) ??
          own ?? pool.find(item => ofCast(item) && !item.holder) ?? pool.find(ofCast) ?? rigs.find(ofCast);
        const holder = entry?.holder && entry.holder !== true ? entry.holder : null;
        // Photographed at mesh LOD 1: a tile is at most 64 px tall, and every tile of the bake draws half the triangles.
        const level = entry ? rigLODs.level(entry.character.root) : 0;
        if (entry && level !== BAKE_LEVEL) rigLODs.set(entry.character.root, BAKE_LEVEL);
        farPeople.ensure(key, entry, actor.look, holder?.near ? holder.pose : null);
        if (entry && rigLODs.level(entry.character.root) !== level) rigLODs.set(entry.character.root, level);
      }
      if (!farPeople.ready(key)) { actor.farFade = 0; continue; }
      if (actor.farFade !== target) {
        actor.farFade = target ? Math.min(1, actor.farFade + step) : Math.max(0, actor.farFade - step);
        fading = true;
      }
      // Faded in over a rig it no longer wants: the rig goes back on the next LOD pass. In a still scene no pass was due, so
      // the person kept the rig under the impostor (both drawn) and, after a tier switch, held it into the next tier (the
      // smoke's 24 switches ended with eight people at MINIMAL holding rigs from HIGH).
      if (target === 1 && actor.character && actor.farFade >= 1) handBack = true;
      if (actor.farFade <= 0) continue;
      const { x, y, z } = actor.root.position;
      farPeople.add(key, x, y, z, actor.root.rotation.y, actor.farWalked, actor.farMoving, actor.farFade);
    }
    const count = farPeople.finish();
    const changedCount = count !== farDrawn;
    farDrawn = count;
    if (handBack && context) context.refresh = true;
    // A fade or a hand-back runs frame by frame (combat.continuous): returned only as a change, it drew one frame and the next
    // came with the idle wake 2.5 s on, so in a still scene a fade took seconds and the settle between two wakes saw rigs a
    // tier switch had left under their impostors (the smoke's leak compare: four people at MINIMAL holding HIGH rigs).
    farSettling = fading || (handBack && Boolean(context));
    return fading || handBack || changedCount || (moving && count > 0);
  }

  const unregister = scheduler.register('pedestrians', {
    rate: ({ observer }) => context && (context.active || observer.distanceToSquared(prevObserver) > 0.16 || context.refresh)
      ? quality.hz : 0,
    update(dt, now) {
      prevObserver.copy(context.observer);
      chooseLOD(context.observer, now);
      context.refresh = false;
      moving = context.active && simulated.length > 0;
      if (context.active && guards.agents.length && dt) {
        guards.update(dt, { head: { ...context.observer, y: context.observer.y + 1.55 } });
        for (const actor of actors) {
          if (!actor.guard || policeMelee()) continue;
          for (const action of actor.guard.intent.actions) {
            officerWeapons.action(actor, action, now);
            // S1: police gunfire is heard through the same layered gunshots as the player's (sound/city.js).
            if (action.type === 'fire' && action.origin) emit('npc:gunfire', { id: actor.id, source: 'police', sound: 'pistol',
              position: [action.origin.x, action.origin.y, action.origin.z] });
            if (action.type !== 'fire' || Math.hypot(action.aim.x - action.target.x, action.aim.y - action.target.y,
              action.aim.z - action.target.z) > 1.45) continue;
            if (!blocked(action.origin, { ...context.observer, y: context.observer.y + 1.2 })) onDamagePlayer(8, 'police');
          }
        }
      }
      for (const actor of simulated) {
        const distance = flatDistance(actor.agent.position, context.observer);
        const band = actor.hiddenSimulated ? 'far' : simulationBand(distance, true, [quality.near, quality.far]);
        const hz = band === 'near' ? quality.hz : band === 'visible' ? Math.min(quality.hz, 10) : 5;
        if (actor.nextMove > now + 1e-8 && !actor.guard && !actor.reactor) continue;
        const elapsed = dt ? Math.min(0.35, now - (actor.lastMove ?? now - dt)) : 0;
        actor.lastMove = now;
        actor.nextMove = now + 1 / hz - 0.002;
        steer.tickDt = Math.max(0.016, elapsed);
        const reaction = actor.reactor?.state;
        const position = actor.agent.position;
        const before = { ...position };
        present(actor, now);
        const attempted = elapsed > 0 && moving && (actor.fixture !== 'hold' || actor.fightUntil > now) && !actor.scripted?.hold &&
          (!reaction || reaction === 'standing' || reaction === 'recovering' && !actor.meleeReactor) && move(actor, elapsed, now);
        actor.travelAttempted = attempted;
        const motion = pedestrianMotion(before, position, elapsed, actor.yaw);
        if (!actor.fighter) actor.yaw = actor.guard ? actor.guard.intent.face : motion.yaw;
        actor.groundSpeed = motion.speed;
        const stride = motion.speed > 2.5 ? .96 : .72;
        actor.audioStride = (actor.audioStride ?? 0) + elapsed * motion.speed;
        if (actor.audioStride >= stride) {
          actor.audioStride %= stride;
          if (distance < 12 && !actor.agent.dead) emit('pedestrian:step', { id: actor.id, position: asArray(position) });
        }
        actor.distanceTravelled += elapsed * motion.speed;
        const civilian = !actor.reserved && !actor.fixture;
        if (civilian && actor.hiddenSimulated) hiddenDistance += elapsed * motion.speed;
        Object.assign(actor.agent.intent, { speed: motion.speed, moving: motion.moving, face: actor.yaw });
        if (attempted && motion.speed < 0.08) {
          if (civilian && actor.lackProgress < STALL_SECONDS && actor.lackProgress + elapsed >= STALL_SECONDS) stallEvents++;
          actor.lackProgress += elapsed;
        } else {
          actor.lackProgress = 0;
        }
        if (moving && elapsed) {
          actor.sample = { from: actor.root.position.clone(), start: now, duration: Math.min(elapsed, 1 / hz) };
        } else {
          actor.sample = null;
          actor.root.position.set(...asArray(position));
        }
        if (distance < quality.far || actor.crossing) index(actor);
        if (actor.visible) updateBody(actor);
        if (!actor.visible) {
          actor.lastPose = null;
          actor.renderSpeed = actor.clipSpeed = 0;
        }
      }
      changed = true;
    },
  });

  // `look`: the person a carjack puppet played (people/appearance.js); the best-matching free rig wears it.
  function occupant(point, now, kind, from = point, look = null) {
    let spare = actors.find(actor => actor.expired && actor.reserved);
    if (!spare && kind !== 'officer') {
      spare = ambient.find(actor => recyclablePerson(actor, context?.observer ?? origin, quality.far, now));
    }
    if (look && kind !== 'officer') {
      const observer = context?.observer ?? origin;
      const free = actors.filter(actor => (actor.expired && actor.reserved ||
        !actor.reserved && recyclablePerson(actor, observer, quality.far, now)));
      for (const actor of free) if (castMatch(actor.cast, look) > castMatch(spare?.cast, look)) spare = actor;
    }
    if (!spare) return null;
    const position = makePoint(...point);
    const sidewalk = graph.nearest(position);
    if (!sidewalk) return null;
    recycle(spare, position, sidewalk.edge, sidewalk.position);
    ensureRig(spare);
    if (look && kind !== 'officer') wear(spare, adoptLook(spare.cast, look, lookSeed(spare.id, spare.generation)));
    spare.protected = true;
    spare.visible = spare.root.visible = true;
    spare.near = Boolean(spare.character);
    if (kind === 'officer') {
      dress(spare, 'police');
      if (spare.cap) spare.cap.visible = true;
      spare.guard = guards.addAgent(createGuardBrain({ route: [sidewalk.position], sightRange: 47 }),
        { position, get yaw() { return spare.yaw; } }, { id: spare.id });
      guards.stimulus({ type: 'gunshot', position: makePoint(...from), radius: 65, occlude: false });
    } else {
      flee(spare, makePoint(...from), now);
      if (kind === 'fight') {
        spare.fightUntil = now + 13;
        spare.fleeUntil = 0;
      }
      if (kind === 'carjack' || kind === 'fight') {
        const [x, y, z] = point;
        const direct = new THREE.Vector3(x - from[0], 0.25, z - from[2]).normalize();
        hit({ id: spare.id, point: [x, y + 1, z], direction: direct.toArray() }, 0, 27, now, 'carjack');
        if (kind === 'fight') spare.fleeUntil = 0;
      }
    }
    scheduler.invalidate('pedestrians');
    return spare.id;
  }

  // --- Ambient crime API (additive): scripted actors for criminals and arresting officers. ---
  function script(point, now, { role = 'criminal', cap = false, speed = 2.6, goal = null, reach = 0.35 } = {}) {
    let spare = actors.find(actor => actor.expired && actor.reserved);
    if (!spare && !cap) spare = ambient.find(actor => recyclablePerson(actor, context?.observer ?? origin, quality.far, now));
    if (!spare) return null;
    const sidewalk = graph.nearest(makePoint(...point));
    if (!sidewalk) return null;
    const { x, y, z } = sidewalk.position;
    recycle(spare, makePoint(x, y, z), sidewalk.edge);
    ensureRig(spare);
    spare.protected = true;
    spare.scripted = { role, cap: cap && Boolean(spare.cap), speed, reach, arrived: false, stuck: 0, hold: false,
      goal: goal && { x: goal.x, z: goal.z } };
    if (role === 'officer') dress(spare, 'police');
    scheduler.invalidate('pedestrians');
    return spare.id;
  }

  function walk(id, goal, speed) {
    const actor = byId.get(id);
    if (!actor?.scripted || actor.expired || actor.agent.dead) return false;
    const s = actor.scripted;
    s.goal = { x: goal.x, z: goal.z };
    if (speed) s.speed = speed;
    s.hold = false;
    actor.fleeUntil = 0;
    return true;
  }

  function holdActor(id, hold, mode = 'idle') {
    const actor = byId.get(id);
    if (!actor || actor.expired || actor.agent.dead || actor.guard) return false;
    actor.scripted ??= { role: 'held', cap: false, speed: 0, reach: 0.35, arrived: false, stuck: 0, hold: false, goal: null };
    actor.scripted.hold = hold;
    actor.scripted.goal = null;
    actor.protected = true;
    if (!hold) rejoinGraph(actor);
    if (hold) {
      actor.mode = mode;
      actor.fleeUntil = 0;
    } else if (actor.scripted.role === 'held') {
      actor.scripted = null;
    }
    return true;
  }

  function fleeScripted(id, from, now) {
    const actor = byId.get(id);
    if (!actor || actor.expired || actor.agent.dead) return false;
    if (actor.scripted) { actor.scripted.goal = null; actor.scripted.hold = false; rejoinGraph(actor); }
    flee(actor, makePoint(from.x, actor.agent.position.y, from.z), now);
    return true;
  }

  function release(id, mode = 'expire') {
    const actor = byId.get(id);
    if (!actor) return false;
    if (mode !== 'expire') rejoinGraph(actor);
    actor.scripted = null;
    if (mode === 'expire') expire(actor);
    else {
      actor.protected = false;
      actor.mode = 'wander';
    }
    scheduler.invalidate('pedestrians');
    return true;
  }

  function personState(id) {
    const actor = byId.get(id);
    if (!actor || actor.expired) return null;
    const { x, y, z } = actor.agent.position;
    return { position: { x, y, z }, alive: !actor.agent.dead, speed: actor.groundSpeed, arrived: Boolean(actor.scripted?.arrived),
      stuck: actor.scripted?.stuck ?? 0, visible: actor.visible, mode: actor.mode, health: actor.health };
  }

  function showInjury(actor) {
    if (actor.reactor) return;
    actor.root.rotation.z = Math.PI / 2;
    actor.root.position.set(...asArray(actor.agent.position));
    actor.root.position.y += .28;
  }

  function holdInjury(id) {
    const actor = byId.get(id);
    if (!actor || actor.guard || actor.expired || actor.riding || actor.injury) return null;
    actor.injury = { protected: actor.protected, deathAt: actor.deathAt };
    actor.protected = true;
    actor.deathAt = Infinity;
    actor.mode = 'injured';
    removeBody(actor);
    scheduler.spatial.remove(id);
    const index = simulated.indexOf(actor);
    if (index >= 0) simulated.splice(index, 1);
    showInjury(actor);
    scheduler.invalidate('pedestrians');
    changed = true;
    wake();
    return actor.generation;
  }

  function releaseInjury(id, generation, treated) {
    const actor = byId.get(id);
    if (!actor?.injury || actor.generation !== generation || actor.expired) return false;
    const { protected: wasProtected, deathAt } = actor.injury;
    actor.injury = null;
    actor.protected = wasProtected;
    actor.deathAt = deathAt;
    if (treated || !actor.agent.dead) {
      actor.root.rotation.z = 0;
      actor.root.position.set(...asArray(actor.agent.position));
    }
    if (treated) {
      actor.reactor?.dispose();
      actor.reactor = null;
      actor.character?.resetPose();
      actor.character?.root.position.set(0, 0, 0);
      actor.animator?.reset();
      actor.agent.dead = false;
      actor.health = Math.max(55, actor.health);
      actor.deathAt = Infinity;
      actor.lastPose = null;
      actor.fleeUntil = 0;
    }
    actor.mode = actor.agent.dead ? 'dead' : 'wander';
    scheduler.invalidate('pedestrians');
    changed = true;
    wake();
    return true;
  }

  function ride(id, pose) {
    const actor = byId.get(id);
    if (!actor || actor.expired || actor.agent.dead || actor.reactor) return false;
    if (!actor.riding) {
      if (!actor.character && !ensureRig(actor)) return false;
      removeBody(actor);
      scheduler.spatial.remove(id);
      actor.visible = false;
      for (const list of [visible, simulated]) {
        const index = list.indexOf(actor);
        if (index >= 0) list.splice(index, 1);
      }
      actor.riding = poseSeated(actor.character);
      actor.root.visible = actor.character.root.visible = true;
      actor.character.root.position.copy(actor.riding);
      changed = true;
    }
    actor.mode = 'passenger';
    actor.root.position.fromArray(pose.position);
    actor.root.quaternion.fromArray(pose.quaternion);
    return true;
  }

  function leaveRide(id, exit, now) {
    const actor = byId.get(id);
    if (!actor?.riding) return;
    const at = makePoint(...exit.position);
    const [dx, , dz] = exit.facing;
    const sidewalk = graph.nearest(makePoint(at.x + 5 * dx, at.y, at.z + 5 * dz));
    if (!sidewalk) return expire(actor);
    const health = actor.health;
    actor.character.root.position.y = 0;
    actor.root.rotation.set(0, 0, 0);
    recycle(actor, at, sidewalk.edge, sidewalk.position);
    actor.health = health;
    if (actor.reserved) actor.deathAt = now + 8;
    scheduler.invalidate('pedestrians');
  }

  // Ambient pedestrians that a mugger may pick: alive, free, not police and not part of another scene.
  function candidates(x, z, radius) {
    return scheduler.spatial.query(x, z, radius, person => person.kind === 'pedestrian' && !person.agent.dead &&
      !person.expired && !person.guard && !person.protected && !person.fixture && !person.crossing && !person.scripted && !person.reserved);
  }

  if (test) {
    let fixtures = [];
    function place(positions, kind) {
      if (positions.length > actors.length) throw new RangeError(`At most ${actors.length} actors are available`);
      fixtures = actors.slice(0, positions.length);
      for (const [i, point] of positions.entries()) {
        const actor = fixtures[i];
        const position = makePoint(...point);
        recycle(actor, position, graph.nearest(position).edge);
        actor.fixture = kind;
        actor.protected = true;
      }
      scheduler.invalidate('pedestrians');
      return fixtures.map(actor => actor.id);
    }

    test.resetPeople = () => {
      if (fixtures.length) seededQuality = undefined;
      for (const actor of fixtures) expire(actor);
      fixtures = [];
      scheduler.invalidate('pedestrians');
    };
    test.placePeople = positions => place(positions, 'hold');
    test.placeWalletPerson = (position, type) => {
      const [id] = place([position], 'hold');
      for (const actor of actors) if (actor.id !== id && !actor.expired) expire(actor);
      fixtures[0].fixtureArchetype = ARCHETYPES[type];
      return id;
    };
    test.hitPeople = (positions, now) => {
      const ids = place(positions, 'hit');
      return positions.map(([x, y, z], i) => {
        const id = ids[i];
        hit({ id, point: [x, y + 1.1, z], direction: [0, -0.75, 0.66] }, 110, 18, now, 'shot');
        return id;
      });
    };
    test.placeCrossing = intersection => {
      const { from } = graph.edges.find(edge => edge.crossing === intersection);
      const edge = from.links.find(link => link.crossing === intersection);
      const position = asArray(edge.from);
      const [id] = place([position], 'crossing');
      const actor = byId.get(id);
      Object.assign(actor, { goal: edge.from, route: [edge], destination: edge.to });
      return { id, from: position, to: asArray(edge.to) };
    };
    test.farPeople = () => farPeople.stats();
    test.readPerson = id => {
      const actor = byId.get(id);
      if (!actor) return null;
      return { position: actor.root.position.toArray(), health: actor.health, mode: actor.mode,
        visible: actor.visible && !actor.expired, crossing: actor.crossing, destination: actor.destination?.id ?? null,
        route: actor.edge.id, generation: actor.generation, distanceTravelled: actor.distanceTravelled,
        speed: actor.renderSpeed, clipSpeed: actor.clipSpeed, rig: Boolean(actor.character), impostor: actor.farFade };
    };
  }

  return {
    /**
     * R7-7b-2: the chase camera must not sit inside a pedestrian. Called once a frame after the camera moves, it hides the rig
     * (and cap) of anyone whose body the camera stands in, and shows them again when it leaves. Cheap: near rigs only.
     */
    keepCameraClear(point, radius = 0.95) {
      for (const actor of visible) {
        if (!actor.character) continue;
        const at = actor.root.position;
        const inside = actor.near && Math.hypot(at.x - point.x, at.z - point.z) < radius && point.y > at.y - 0.1 && point.y < at.y + 2.2;
        if (inside) { actor.character.root.visible = false; if (actor.cap) actor.cap.visible = false; }
      }
    },
    replayPeople(visit) {
      for (const actor of visible) {
        if (!actor.expired && actor.root.visible) visit(actor.id, actor.generation, actor.root, actor.color, actor.skin,
          actor.renderSpeed, actor.agent.dead || actor.reactor?.state === 'downed' ? 'downed' : actor.mode,
          actor.near ? actor.distanceTravelled : actor.farWalked);
      }
    },
    *telemetryAgents() {
      for (const actor of actors) {
        if (actor.expired) continue;
        const reaction = actor.reactor?.state;
        const script = actor.scripted;
        const kind = actor.guard || script?.role === 'officer' ? 'police' :
          script?.role === 'criminal' ? 'criminal' : 'pedestrian';
        const state = actor.agent.dead ? 'dead' : reaction && reaction !== 'standing' ? reaction :
          script?.hold ? 'held' : script?.arrived ? 'arrived' : actor.mode;
        const responding = Boolean(script?.goal && !script.arrived && !script.hold);
        yield { id: actor.id, kind, state, generation: actor.generation, pos: asArray(actor.agent.position),
          rotation: [actor.yaw, ...actor.root.quaternion.toArray()], speed: actor.groundSpeed ?? 0,
          moving: Boolean(context?.active && actor.travelAttempted && (['wander', 'cross', 'flee'].includes(state) || responding)),
          crossing: Boolean(actor.crossing || actor.edge.crossing || actor.entry || actor.agent.dead),
          // Arrest scenes can hold a scripted officer or suspect where the stop occurred.
          intentionalRoadUse: (responding || state === 'held') && kind !== 'pedestrian' };
      }
    },
    get warmRoots() {
      return [farPeople.mesh, hatWarmRoot(), ...rigs.map(entry => entry.character.root)].filter(Boolean);
    },
    /** Every rig's root, held or free (debug: the smoke's leak check tells the rigs' programs from the rest). */
    get rigRoots() { return rigs.map(entry => entry.character.root); },
    /**
     * For the activation warm-up, one root a slice: a free rig of each cast, its mesh levels built and posed at BAKE_LEVEL, put
     * back when the next is asked for. Far people photograph a look on a built rig of its cast (drawFar), so a cast's first
     * bake built and uploaded a rig's 28 level geometries and linked their programs mid-play (the smoke's tier switches: one
     * rig at each of the first rebakes); they are now ready before play.
     */
    *warmLevels() {
      const casts = new Set();
      for (const entry of [...rigs]) {
        if (casts.has(entry.castIndex) || entry.holder || disposed) continue;
        const restore = rigLODs.warm(entry.character.root, BAKE_LEVEL);
        if (!restore) return;
        casts.add(entry.castIndex);
        try {
          yield entry.character.root;
        } finally {
          restore();
        }
      }
    },
    /** Lets far-people bakes start, walkers' and seated drivers' (held through start-up, off the first frames). */
    releaseBakes() {
      releaseFarPeopleBakes();
      releaseSpares();
      startup = false;
      scheduler.invalidate('pedestrians');
    },
    setQuality(next) {
      quality = next;
      farPeople.setTier(Object.keys(COMBAT_QUALITY).find(name => COMBAT_QUALITY[name] === next) ?? 'HIGH');
      if (context) context.refresh = true;
      scheduler.invalidate('pedestrians');
    },
    prepare(now, observer, active, nextDensity = 1, wetness = 0) {
      rain = wetness;
      nextDensity *= DISTRICTS[districtAt(city, observer)].people;
      const changed = Math.round(quality.people * nextDensity) !== peopleCap();
      density = nextDensity;
      context = { now, observer, active, refresh: context?.refresh || context?.active !== active };
      if (changed || needsTrim || seededQuality !== quality) trimTier(now, observer);
      if (seededQuality !== quality) {
        if (!seededQuality || !active) seedTier(observer, now);
        seededQuality = quality;
      }
      return { actors: ambient, observer, config: { ...quality, people: peopleCap() }, visible: visibleAt, recycle };
    },
    hit,
    emergency: {
      hold: holdInjury,
      release: releaseInjury,
      position(id, generation) {
        const actor = byId.get(id);
        return actor?.injury && actor.generation === generation && !actor.expired ? actor.agent.position : null;
      },
      patient(point, now) {
        const id = script(point, now, { role: 'patient' });
        if (!id) return null;
        const actor = byId.get(id);
        actor.health = 24;
        return { id, generation: holdInjury(id) };
      },
    },
    occupant,
    melee: {
      setQuality(tier) { meleeTier = tier; officerWeapons.setQuality(tier); },
      get active() {
        for (const actor of fighters) if (actor.fighter.action || actor.fighter.blocking) return true;
        return false;
      },
      nearby(point) {
        return scheduler.spatial.query(point.x, point.z, 4, actor => actor.kind === 'pedestrian')
          .map(meleeTarget).filter(Boolean);
      },
      target(id, generation) {
        const actor = byId.get(id);
        return actor?.generation === generation ? meleeTarget(actor) : null;
      },
      strike(target, swing, source, direction, now) {
        const actor = byId.get(target.id);
        if (!actor || actor.generation !== target.generation) return false;
        const result = actor.fighter?.receive(swing.move, facing(actor.agent.position, actor.yaw, source)) ?? swing.move;
        if (result.evaded) return true;
        const point = [target.position.x, target.position.y + swing.move.height, target.position.z];
        emit('combat:melee-contact', { position: point, surface: result.blocked ? 'guard' : 'body', kind: swing.kind });
        return hit({ id: actor.id, point, direction }, result.damage, result.impulse, now, 'melee', true);
      },
      reset() {
        for (const actor of fighters) {
          actor.fightUntil = 0;
          endFight(actor);
        }
      },
    },
    walletTarget(id, close = false) {
      const actor = byId.get(id);
      const struck = actor && (context?.now ?? 0) - actor.struckAt < 5;
      if (!actor || actor.guard || actor.expired || actor.agent.dead || actor.scripted || actor.walletClaimed ||
          !struck && (actor.fleeUntil > 0 && actor.mode === 'flee' || actor.mode === 'fight') ||
          actor.reactor && actor.reactor.state !== 'standing' || close && actor.crossing) return null;
      return { id, generation: actor.generation, archetype: archetype(actor), position: asArray(actor.agent.position), struck };
    },
    walletNearby(point) {
      return scheduler.spatial.query(point.x, point.z, 2.3, actor => actor.kind === 'pedestrian');
    },
    demand(id, generation, outcome, from, now) {
      const actor = byId.get(id);
      if (!actor || actor.generation !== generation) return;
      actor.demandHeld = outcome === 'hold';
      if (actor.demandHeld) {
        actor.fighter?.interrupt();
        const { x, z } = actor.agent.position;
        actor.yaw = actor.root.rotation.y = Math.atan2(from.x - x, from.z - z);
        actor.mode = 'hands-up';
      } else if (actor.fixtureArchetype) actor.fixture = 'wallet';
      if (outcome === 'fight') {
        actor.fleeUntil = 0;
        actor.fightUntil = now + 9;
      } else if (['pay', 'flee', 'report'].includes(outcome)) {
        flee(actor, from, now);
        if (outcome === 'report') actor.reportUntil = Math.max(actor.reportUntil, now + 1.65);
      }
      scheduler.invalidate('pedestrians');
    },
    claimWallet(id, generation) {
      const actor = byId.get(id);
      if (!actor || actor.guard || actor.expired || actor.walletClaimed || actor.generation !== generation) return 0;
      actor.walletClaimed = true;
      return archetype(actor).cash;
    },
    generation(id) { return byId.get(id)?.generation; },
    crime: { script, walk, hold: holdActor, flee: (id, from, now) => fleeScripted(id, from, now), release, state: personState, candidates },
    ride, leaveRide,
    /** Hide a person while an animated stand-in plays them (B1: the officer who drags the player out of a car). */
    conceal(id, hidden) {
      const actor = byId.get(id);
      if (!actor) return false;
      actor.concealed = Boolean(hidden);
      actor.root.visible = actor.visible && !actor.concealed;
      wake();
      return true;
    },
    get officers() { return actors.filter(actor => actor.guard && !actor.agent.dead)
      .map(actor => ({ id: actor.id, position: actor.agent.position, range: 48 })); },
    clearOfficers() {
      for (const actor of actors) {
        if (!actor.guard) continue;
        expire(actor);
      }
      scheduler.invalidate('pedestrians');
    },
    report(id, until) { const actor = byId.get(id); if (actor) actor.reportUntil = until; },
    /** V2 social layer (src/game/social): who is near, and small nudges. Ids are slot ids; `generation` tells people apart. */
    social: {
      near(x, z, radius, out = []) {
        return scheduler.spatial.query(x, z, radius, value => value.kind === 'pedestrian' && !value.agent.dead && !value.expired &&
          !value.concealed, out);
      },
      get(id) { const actor = byId.get(id); return actor && !actor.agent.dead && !actor.expired ? actor : null; },
      /** Stand still facing `face` for `seconds` (mode 'talk' gestures on the rig); 0 seconds lets them walk on. */
      hold(id, seconds, now, face = null, mode = 'talk') {
        const actor = byId.get(id);
        if (!actor || actor.guard || actor.scripted || actor.agent.dead || actor.fleeUntil > now || actor.fightUntil > now) return false;
        actor.activity = mode;
        actor.activityUntil = seconds > 0 ? now + seconds : 0;
        if (face) {
          const { x, z } = actor.agent.position;
          actor.yaw = actor.root.rotation.y = actor.agent.intent.face = Math.atan2(face.x - x, face.z - z);
        }
        scheduler.invalidate('pedestrians');
        return true;
      },
      look(id, point, until) {
        const actor = byId.get(id);
        if (!actor) return;
        actor.social ??= { look: null, lookUntil: 0, headYaw: 0, talk: 0, talkUntil: 0, hurry: 1, hurryUntil: 0 };
        actor.social.look = point && { x: point.x, z: point.z };
        actor.social.lookUntil = until;
      },
      talk(id, level, until) {
        const actor = byId.get(id);
        if (!actor) return;
        actor.social ??= { look: null, lookUntil: 0, headYaw: 0, talk: 0, talkUntil: 0, hurry: 1, hurryUntil: 0 };
        actor.social.talk = level;
        actor.social.talkUntil = until;
      },
      hurry(id, factor, until) {
        const actor = byId.get(id);
        if (!actor) return;
        actor.social ??= { look: null, lookUntil: 0, headYaw: 0, talk: 0, talkUntil: 0, hurry: 1, hurryUntil: 0 };
        actor.social.hurry = factor;
        actor.social.hurryUntil = until;
        actor.activityUntil = 0;
      },
      flee(id, from, now) {
        const actor = byId.get(id);
        if (!actor || actor.guard || actor.agent.dead) return false;
        actor.activityUntil = 0;
        flee(actor, makePoint(from.x, actor.agent.position.y, from.z), now);
        return true;
      },
      cower(id, now, seconds = 4) {
        const actor = byId.get(id);
        if (!actor || actor.guard || actor.scripted || actor.agent.dead) return false;
        actor.activity = actor.mode = 'cower';
        actor.activityUntil = now + seconds;
        actor.fleeUntil = 0;
        scheduler.invalidate('pedestrians');
        return true;
      },
      fight(id, now, seconds = 13) {
        const actor = byId.get(id);
        if (!actor || actor.guard || actor.scripted || actor.agent.dead) return false;
        actor.activityUntil = 0;
        actor.fleeUntil = 0;
        actor.fightUntil = now + seconds;
        actor.protected = true;
        scheduler.invalidate('pedestrians');
        return true;
      },
    },
    validWitness(id) { const actor = byId.get(id); return Boolean(actor && !actor.agent.dead && !actor.expired); },
    crossing(id) { return actors.some(actor => !actor.expired && !actor.agent.dead && actor.crossing === id); },
    hear(point, radius, now, type = 'gunshot') {
      const source = makePoint(...point);
      const direct = [];
      for (const actor of scheduler.spatial.query(source.x, source.z, radius, value => value.kind === 'pedestrian')) {
        if (actor.agent.dead) continue;
        const { x, y, z } = actor.agent.position;
        if (hear(actor.perception, PERCEPTION_DEFAULTS, { position: source, radius, type },
          makePoint(x, y + 1.54, z), blocked, actor.rng, now)) {
          heard++;
          flee(actor, actor.perception.heard, now);
          direct.push(actor);
        }
      }
      const visited = new Set(direct);
      let frontier = direct;
      for (let hop = 0; hop < 2 && visited.size < 12; hop++) {
        const next = [];
        for (const actor of frontier) {
          const { x, z } = actor.agent.position;
          local.length = 0;
          scheduler.spatial.query(x, z, 7, value => value.kind === 'pedestrian' && !visited.has(value), local);
          for (const other of local.slice(0, 3)) {
            if (visited.size >= 12) break;
            visited.add(other);
            next.push(other);
            flee(other, source, now);
          }
        }
        frontier = next;
      }
      return direct.map(actor => ({ id: actor.id, delay: 1.15 + actor.rng.next() * 0.9 }));
    },
    tick(now, dt, inView) {
      let woke = changed ? PED_WAKE.changed : 0;
      changed = false;
      for (const actor of fighters) {
        if (!meleeEnabled() || actor.agent.dead || actor.demandHeld ||
            (actor.guard ? !policeMelee() : actor.fightUntil <= now) ||
            flatDistance(actor.agent.position, context.observer) > fightRange(actor) || fighters.size > MELEE_TIERS[meleeTier].fighters) {
          endFight(actor);
          continue;
        }
        if (actor.fighter.update(dt)) woke |= PED_WAKE.fight;
      }
      for (const actor of actors) {
        if (actor.protected && !actor.guard && !actor.fixture && !actor.scripted && !actor.injury && now > Math.max(actor.fleeUntil, actor.fightUntil) + 2 && !actor.reactor) {
          actor.protected = false;
          if (actor.reserved) actor.deathAt = now;
        }
        if (actor.expired || actor.deathAt > now) continue;
        expire(actor);
        woke |= PED_WAKE.expired;
      }
      if (!context?.active) moving = false;
      visibleMotion = false;
      for (const actor of visible) {
        if (actor.expired || actor.agent.dead || actor.injury) continue;
        if (moving || actor.reactor || !actor.lastPose) {
          present(actor, now);
          if (!actor.hiddenSimulated || actor.reactor) {
            if (poseDue(actor, now)) animate(actor, now, dt);
            visibleMotion ||= moving && (inView?.(actor.root.position) ?? true);
          } else if (actor.lastPose) {
            actor.lastPose = actor.contacts = null;
            actor.renderSpeed = actor.clipSpeed = 0;
            if (actor.near) actor.animator.reset();
          }
          if (inView ? visibleMotion : moving) woke |= PED_WAKE.motion;
        } else {
          actor.renderSpeed = actor.clipSpeed = 0;
        }
      }
      for (const actor of actors) {
        if (!actor.reactor || actor.expired) continue;
        const wasDown = actor.reactor.state === 'downed';
        let result;
        if (actor.meleeReactor) {
          result = actor.reactor.reaction.update(dt);
          actor.meleePose ??= createMeleePose(actor.rig);
          const inert = result.state === 'inert';
          const pose = actor.meleePose(actor.pose, {
            action: actor.fighter?.action, blocking: actor.fighter?.blocking, ready: Boolean(actor.fighter),
            covering: actor.mode === 'cower' && now - actor.struckAt < 5,
            staggered: result.state === 'destabilized' || actor.fighter?.staggered,
            reaction: inert ? 'downed' : result.state, collapse: inert ? 1 : result.collapse, offsets: result.offsets,
            moving: Math.min(1, actor.clipSpeed / .85),
          }, dt, meleeTier);
          actor.character.root.position.fromArray(pose?.root ?? [0, 0, 0]);
          actor.character.applyPose(pose ?? actor.pose);
        } else {
          const crouching = actor.mode === 'cower' && actor.reactor.state === 'standing';
          actor.character.root.position.set(0, crouching ? -.29 : 0, 0);
          result = actor.reactor.update(dt, actor.pose);
        }
        if (!wasDown && result.state === 'downed') {
          if (!actor.meleeReactor) dropWallet(actor);
          if (!actor.guard && !actor.injury && actor.health < 100) emit('combat:pedestrian-downed', { id: actor.id });
        }
        if (result.state === 'standing' && !result.active && !result.blend) {
          actor.reactor.dispose();
          actor.reactor = null;
          actor.animator.reset();
          if (actor.injury) showInjury(actor);
        }
        if (actor.visible) woke |= PED_WAKE.reaction;
      }
      if (drawFar(dt)) woke |= PED_WAKE.far;
      if (woke) wokeBy = woke;
      return woke !== 0;
    },
    /** The parts that woke the last tick that asked for a frame, by name (a debug readout). */
    get wokeBy() { return Object.keys(PED_WAKE).filter(name => wokeBy & PED_WAKE[name]); },
    trace(from, to) {
      let hit = null;
      for (const actor of visible) {
        if (actor.expired || actor.agent.dead || actor.reactor?.state === 'downed') continue;
        for (const [region, box] of TARGETS) {
          const target = traceBox(from, to, actor.root.position, actor.root.quaternion, box);
          if (target) hit = nearestHit(hit, { ...target, id: actor.id, region, kind: 'pedestrian' });
        }
      }
      return hit;
    },
    get people() {
      return visible.filter(actor => !actor.expired && !actor.agent.dead)
        .map(actor => ({ id: actor.id, position: asArray(actor.agent.position) }));
    },
    get moving() { return moving; },
    get visualActivity() { return visibleMotion; },
    get physical() { return visible.some(actor => actor.reactor?.ragdollActive); },
    get reacting() { return visible.some(actor => actor.reactor && actor.reactor.state !== 'standing'); },
    /** An impostor fading in or out, or a rig waiting to be handed back under its impostor: draw the next frame too. */
    get farSettling() { return farSettling; },
    stats(now) {
      const active = ambient.filter(actor => !actor.expired && !actor.agent.dead && !actor.fixture);
      const drawn = active.filter(actor => actor.visible);
      const mean = (key, list) => list.reduce((sum, actor) => sum + actor[key], 0) / (list.length || 1);
      return { reactions, heard, trafficHits, population: { ...population.stats(), active: active.length, cap: peopleCap(),
        hiddenSimulated: moving ? active.filter(actor => actor.hiddenSimulated).length : 0,
        stalled: active.filter(actor => actor.lackProgress >= STALL_SECONDS).length,
        stallEvents, destinationsReached, hiddenDistance, routes: new Set(drawn.map(actor => actor.edge.id)).size,
        meanSpeed: mean('renderSpeed', drawn), meanClipSpeed: mean('clipSpeed', drawn), meanSimulationSpeed: mean('groundSpeed', active),
        heldPoses,
        footSlide: { samples: footSamples, meanMetersPerSecond: footTime ? footDistance / footTime : 0, maxMeters: maxFootSlide },
      }, guard: guards.stats(), officerWeapons: officerWeapons.stats(),
        bodies: actors.filter(actor => actor.body).length,
        ragdolls: actors.filter(actor => actor.reactor?.ragdollActive).length, visible: visible.length, farLinking: farPeople.linking,
        detailed: visible.filter(actor => actor.near).length,
        actors: actors.map(actor => ({ id: actor.id, position: actor.root.position.toArray(),
          simPosition: asArray(actor.agent.position), health: actor.health, speed: actor.groundSpeed, clipSpeed: actor.clipSpeed,
          route: actor.edge.id, destination: actor.destination?.id ?? null, generation: actor.generation,
          distanceTravelled: actor.distanceTravelled, hiddenSimulated: moving && !actor.expired && !actor.agent.dead && actor.hiddenSimulated,
          visible: actor.visible && !actor.expired, near: actor.near, expired: actor.expired,
          fleeing: !actor.agent.dead && actor.fleeUntil > now, mode: actor.mode, police: Boolean(actor.guard),
          reaction: actor.reactor?.state ?? 'standing', melee: actor.fighter?.action?.kind ?? null,
          blocking: actor.fighter?.blocking ?? false, rig: Boolean(actor.character), impostor: actor.farFade ?? 0,
          crossing: actor.crossing ?? null })),
      };
    },
    dispose() {
      disposed = true;
      unregister();
      population.dispose();
      for (const actor of actors) {
        scheduler.paths.cancel(`sidewalk:${actor.id}`);
        scheduler.spatial.remove(actor.id);
        removeBody(actor);
        actor.reactor?.dispose();
        actor.root.removeFromParent();
      }
      for (const entry of rigs) {
        rigLODs.set(entry.character.root, 0); // the character disposes its own (source) geometries
        disposeRig(entry.wardrobe);
        entry.character.dispose();
      }
      farPeople.dispose();
      officerWeapons.dispose();
    },
  };
}
