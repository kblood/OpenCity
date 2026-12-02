import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { createNPCAnimator, measureCharacter } from '../../vendor/extensions/avatar/index.js';
import { fkPositions } from '../../vendor/extensions/humanoid/index.js';
import { createPerceptionState, hear, PERCEPTION_DEFAULTS } from '../../vendor/extensions/ai/perception.js';
import { MOVE_DEFAULTS, pushToward } from '../../vendor/extensions/ai/steering.js';
import { createRng } from '../../vendor/extensions/ai/math.js';
import { createAIWorld, createGuardBrain, stepBody } from '../../vendor/extensions/ai/index.js';
import { createHitReactor } from '../../vendor/extensions/hitreact/index.js';
import { createPopulationSystem, createSidewalkGraph, escapePath, itinerary, pinnedPerson, recyclablePerson,
  selectPersonSpawn } from '../../systems/population/index.js';
import { approachCorner, pedestrianMotion, stepSidewalk } from '../../systems/population/motion.js';
import { simulationBand } from '../../systems/scheduler/index.js';
import { COLLISION } from '../physics.js';
import { PLAYER_AVATAR } from '../avatar-config.js';
import { centeredBox, nearestHit, traceBox } from './resolve.js';

const CORPSE_SECONDS = 7;
const AMBIENT_SLOTS = 8;
const RESERVED_SLOTS = 4;
const STALL_SECONDS = 3;
const PALETTE = ['#38575c', '#795354', '#74804d', '#636085', '#b08b65', '#847c87', '#335579', '#75916e'];
const TARGETS = [
  ['head', centeredBox([0, 1.61, 0], [0.29, 0.31, 0.30])],
  ['chest', centeredBox([0, 1.16, 0], [0.62, 0.62, 0.42])],
  ['pelvis', centeredBox([0, 0.79, 0], [0.47, 0.28, 0.36])],
  ['leftUpperLeg', centeredBox([-0.13, 0.34, 0], [0.25, 0.64, 0.43])],
  ['rightUpperLeg', centeredBox([0.13, 0.34, 0], [0.25, 0.64, 0.43])],
];
const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const makePoint = (x, y, z) => ({ x, y, z });
const asArray = ({ x, y, z }) => [x, y, z];
const bend = radians => [Math.sin(radians / 2), 0, 0, Math.cos(radians / 2)];
const COWER = {
  hips: bend(-0.2), chest: bend(0.7), head: bend(-0.24),
  leftUpperLeg: bend(-0.97), rightUpperLeg: bend(-0.97),
  leftLowerLeg: bend(1.37), rightLowerLeg: bend(1.37),
};
const CALL = { rightUpperArm: bend(-0.55), rightLowerArm: bend(-1.65) };

function lowGeometry() {
  const parts = [
    new THREE.BoxGeometry(0.39, 0.60, 0.23).translate(0, 1.16, 0),
    new THREE.BoxGeometry(0.21, 0.23, 0.21).translate(0, 1.60, 0),
  ];
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

export async function createPedestrians({ scene, city, assetsURL, signal, physics, blood, emit, wake,
  scheduler, visibleAt, canCross, onDamagePlayer, test }) {
  const graph = createSidewalkGraph(city.laneGraph, city.grid);
  const random = createRng(city.seed + 153).next;
  const population = createPopulationSystem({ graph, scheduler, random, emit });
  const provider = ccCharacters({ assetsURL, quality: 'low' });
  const origin = makePoint(...city.spawns.player.position);
  const initial = graph.nearest(origin);
  const loaded = await Promise.allSettled(Array.from({ length: AMBIENT_SLOTS + RESERVED_SLOTS }, (_, i) => provider.create({
    kind: 'npc', signal, options: {
      ...PLAYER_AVATAR, hair: null, body: { height: (i % 3 - 1) * 0.09, muscle: (i % 2) * 0.25 },
      skin: ['#b17f66', '#a97d63', '#86604b', '#c3937e'][i % 4],
      colors: { ...PLAYER_AVATAR.colors, jacket: { primary: PALETTE[i % PALETTE.length], secondary: '#353b39' } },
    },
  })));
  const failure = loaded.find(result => result.status === 'rejected');
  if (failure || signal.aborted) {
    for (const result of loaded) if (result.status === 'fulfilled') result.value.dispose();
    throw failure?.reason ?? signal.reason;
  }
  const geometry = lowGeometry();
  const legGeometry = new THREE.BoxGeometry(0.12, 1, 0.16);
  const up = new THREE.Vector3(0, 1, 0);
  const legDirection = new THREE.Vector3();
  const capGeometry = new THREE.BoxGeometry(0.23, 0.09, 0.26);
  const capMaterial = new THREE.MeshStandardMaterial({ color: '#243650' });
  const actors = loaded.map(({ value: character }, i) => {
    const id = `pedestrian-${i + 1}`;
    const root = new THREE.Group();
    root.name = id;
    root.visible = false;
    const proxy = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: PALETTE[i % PALETTE.length] }));
    const legs = [-0.105, 0.105].map(x => {
      const mesh = new THREE.Mesh(legGeometry, proxy.material);
      proxy.add(mesh);
      return { mesh, hip: new THREE.Vector3(x, 0.89, 0), foot: new THREE.Vector3(x, 0.085, 0) };
    });
    const cap = i >= AMBIENT_SLOTS ? new THREE.Mesh(capGeometry, capMaterial) : null;
    if (cap) {
      cap.position.y = 1.68;
      root.add(cap);
    }
    root.add(character.root, proxy);
    scene.add(root);
    const rig = measureCharacter(character, { skin: false });
    const animator = createNPCAnimator(rig, { id });
    const agent = {
      index: i, position: { ...initial.position }, moveConfig: MOVE_DEFAULTS, dead: false,
      intent: { velocity: { x: 0, z: 0 }, speed: 0, moving: false, face: 0 },
    };
    return {
      id, kind: 'pedestrian', root, proxy, legs, cap, character, rig, animator, agent, yaw: 0, health: 100, body: null, reactor: null,
      edge: initial.edge, visible: false, near: false, expired: true, reserved: i >= AMBIENT_SLOTS, deathAt: Infinity,
      fleeUntil: 0, reportUntil: 0, fightUntil: 0, nextHit: 0, crossing: null, fixture: null,
      perception: createPerceptionState(), rng: createRng((city.seed + i * 19) >>> 0), pose: { joints: {} },
    };
  });
  const byId = new Map(actors.map(actor => [actor.id, actor]));
  const ambient = actors.filter(actor => !actor.reserved);
  const visible = [], simulated = [], local = [];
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
  let heard = 0;
  let moving = false;
  let seededQuality;
  let needsTrim = false;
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

  function recycle(actor, position, edge, entry = null) {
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
      fleeUntil: 0, nextMove: 0, lastMove: null, idleUntil: 0, mode: 'wander', protected: false,
      crossing: null, fixture: null, reportUntil: 0, fightUntil: 0, nextHit: 0, panicSource: null,
      escape: [], pose: { joints: {} }, perception: createPerceptionState(),
      sample: null, lastPose: null, contacts: null, proxyDistance: 0, proxyLift: 0, scripted: null,
      groundSpeed: 0, renderSpeed: 0, clipSpeed: 0, distanceTravelled: 0, lackProgress: 0,
      generation: (actor.generation ?? 0) + 1 });
    plan(actor);
    actor.animator.reset();
    actor.character.resetPose();
    actor.root.position.set(...asArray(position));
    actor.root.rotation.y = yaw;
    scheduler.spatial.remove(actor.id);
  }

  function trimTier(now, observer) {
    const live = ambient.filter(actor => !actor.expired).sort((a, b) =>
      flatDistance(b.agent.position, observer) - flatDistance(a.agent.position, observer));
    let excess = live.length - quality.people;
    for (const actor of live) {
      if (excess <= 0) break;
      if (!actor.agent.dead && !pinnedPerson(actor, now)) {
        expire(actor);
        excess--;
      }
    }
    needsTrim = excess > 0;
  }

  function seedTier(observer) {
    const occupied = actors.filter(actor => !actor.expired);
    let remaining = quality.people - occupied.filter(actor => !actor.reserved).length;
    for (const slot of ambient) {
      if (remaining <= 0) break;
      if (!slot.expired) continue;
      const spawn = selectPersonSpawn(graph.walks, occupied, observer, {
        inner: 4.5, outer: quality.far - 2, preferred: quality.near * 0.58, visible: () => false, random,
      });
      if (!spawn) break;
      const edge = slot.agent.index % 2 ? spawn.edge.to.links.find(link => link.id === spawn.edge.id) : spawn.edge;
      recycle(slot, spawn.position, edge);
      occupied.push(slot);
      remaining--;
    }
  }

  function removeBody(actor) {
    if (!actor.body) return;
    physics.remove(actor.body);
    actor.body = null;
  }

  function expire(actor) {
    actor.expired = true;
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
  }

  function react(actor, physical) {
    return createHitReactor(THREE, {
      character: actor.character, physics,
      config: { ragdoll: { enabled: physical, recenter: false, mask: COLLISION.city } },
    });
  }

  function chooseLOD(observer) {
    const sorted = actors.filter(actor => !actor.expired).map(actor => ({
      actor, distance: flatDistance(actor.agent.position, observer),
    })).sort((a, b) => a.distance - b.distance);
    visible.length = 0;
    simulated.length = 0;
    let civilians = 0;
    let ragdolls = 0;
    for (const { actor, distance } of sorted) {
      const activeReaction = Boolean(actor.reactor && actor.reactor.state !== 'standing');
      actor.visible = distance < quality.far && (actor.protected || civilians < quality.people);
      if (actor.visible && !actor.protected) civilians++;
      const wasNear = actor.near;
      actor.near = actor.visible && (distance < quality.near || activeReaction);
      actor.hiddenSimulated = !actor.visible || !visibleAt(actor.agent.position);
      if (!actor.agent.dead) simulated.push(actor);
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
      actor.root.visible = actor.visible;
      actor.character.root.visible = actor.near;
      actor.proxy.visible = actor.visible && !actor.near;
      if (actor.cap) actor.cap.visible = Boolean((actor.guard || actor.scripted?.cap) && actor.near);
      if (!actor.agent.dead && (distance < quality.far || actor.crossing)) index(actor);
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
        actor.idleUntil = now + 0.6;
      }
      if (actor.idleUntil > now) return null;
    }
    actor.idleUntil = 0;
    plan(actor);
    return actor.route[0];
  }

  function move(actor, dt, now) {
    const { agent } = actor;
    const position = agent.position;
    if (actor.scripted?.goal) return scriptedMove(actor, dt);
    if (!actor.guard && !actor.edge.crossing && actor.reportUntil > now && actor.reportUntil - now < 0.55) {
      actor.mode = 'report';
      return false;
    }
    if (actor.guard || actor.fightUntil > now) {
      if (actor.guard) {
        Object.assign(agent.intent, actor.guard.intent);
        const { velocity } = agent.intent;
        if (!blocked({ ...position, y: position.y + 0.65 },
          { x: position.x + velocity.x * (dt + 0.14), y: position.y + 0.65, z: position.z + velocity.z * (dt + 0.14) })) {
          stepBody(position, agent.intent, dt);
        }
      } else {
        pushToward(agent, steer, context.observer, 2.45);
        if (flatDistance(position, context.observer) > 1.15) stepBody(position, agent.intent, dt);
        else if (now >= actor.nextHit) {
          actor.nextHit = now + 1.1;
          onDamagePlayer(7, 'fight');
        }
      }
      actor.mode = actor.guard ? actor.guard.intent.state : 'fight';
      return false;
    }
    const panic = actor.fleeUntil > now;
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
      if (!link || link.crossing && !canCross(link.crossing)) {
        actor.mode = link ? 'wait-crossing' : 'idle';
        return false;
      }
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
    const speed = panic ? 3.35 : actor.crossing ? 2.2 : 1.08 + 0.13 * (agent.index % 3);
    pushToward(agent, steer, goal, speed);
    const velocity = approachCorner(position, agent.intent.velocity, goal, dt, speed);
    const next = stepSidewalk(position, velocity, dt, edge);
    if (flatDistance(position, next) > 1e-6 &&
      !blocked({ ...position, y: position.y + 0.65 }, { ...next, y: next.y + 0.65 })) Object.assign(position, next);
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
    actor.body ??= physics.addBody({ type: 'cylinder', radius: 0.30, height: 1.63, segments: 8 }, 0, pose, {
      group: COLLISION.pedestrian, mask: COLLISION.vehicle, contacts: false,
      userData: { pedestrianId: actor.id, surface: 'pedestrian' },
    });
    physics.hold(actor.body, pose);
    actor.body.body.aabbNeedsUpdate = true;
    physics.world.broadphase.dirty = true;
  }

  function flee(actor, from, now) {
    if (actor.guard) return;
    if (actor.fleeUntil <= now) {
      const target = actor.goal;
      const { position } = actor.agent;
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
    actor.panicSource = from;
    actor.fleeUntil = now + 5.2;
  }

  function hit({ id, point, normal, direction, region = 'chest' }, damage, impulse, now, cause) {
    const actor = byId.get(id);
    if (!actor || actor.expired || actor.agent.dead) return false;
    actor.health = Math.max(0, actor.health - damage * (region === 'head' ? 1.6 : 1));
    if (actor.guard) guards.hit(actor.guard, { point, direction, region, impulse, damage, bullet: cause === 'shot' });
    if (actor.reactor?.state === 'standing') {
      actor.reactor.dispose();
      actor.reactor = null;
    }
    actor.reactor ??= react(actor, actors.filter(person => person.reactor?.ragdollEnabled).length < quality.ragdolls);
    actor.reactor.hit({ point, direction, region, impulse });
    reactions++;
    if (cause === 'car') trafficHits++;
    if (cause === 'shot') blood(point, direction, normal);
    if (!actor.health) {
      actor.agent.dead = true;
      actor.deathAt = now + CORPSE_SECONDS;
      actor.reactor.kill();
      removeBody(actor);
      scheduler.spatial.remove(actor.id);
    } else {
      flee(actor, makePoint(point[0] - direction[0], point[1], point[2] - direction[2]), now);
    }
    emit('combat:pedestrian-hit', { id, region, damage, health: actor.health, reaction: actor.reactor.state, cause,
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

  function proxyPose(actor, stride, dt, moving) {
    actor.proxyDistance += stride;
    actor.proxyLift = moving ? 1 : Math.max(0, actor.proxyLift - dt * 5);
    for (const [i, { mesh, hip, foot }] of actor.legs.entries()) {
      const cycle = 0.88;
      const u = (actor.proxyDistance / cycle + i * 0.5) % 1;
      const swing = Math.max(0, (u - 0.6) / 0.4);
      foot.y = 0.085 + Math.sin(swing * Math.PI) * 0.1 * actor.proxyLift;
      foot.z = (u < 0.6 ? 0.3 - u : -0.3 + 0.6 * swing * swing * (3 - 2 * swing)) * cycle;
      legDirection.subVectors(hip, foot);
      mesh.position.lerpVectors(hip, foot, 0.5);
      mesh.scale.y = legDirection.length();
      mesh.quaternion.setFromUnitVectors(up, legDirection.normalize());
    }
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

  function animate(actor, now, dt) {
    const position = actor.root.position;
    const last = actor.lastPose ?? { x: position.x, y: position.y, z: position.z, now: now - dt };
    const elapsed = Math.min(0.35, Math.max(0, now - last.now));
    const motion = pedestrianMotion(last, position, elapsed, actor.root.rotation.y);
    const yaw = actor.guard ? actor.yaw : motion.yaw;
    actor.root.rotation.y = yaw;
    actor.renderSpeed = motion.speed;
    actor.clipSpeed = motion.moving ? motion.speed : 0;
    actor.lastPose = { x: position.x, y: position.y, z: position.z, now };
    if (!actor.near) {
      proxyPose(actor, flatDistance(last, position), elapsed, motion.moving);
      return;
    }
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
    if (!actor.reactor) {
      if (actor.mode === 'report') Object.assign(actor.pose.joints, CALL);
      if (actor.mode === 'cower') Object.assign(actor.pose.joints, COWER);
      actor.character.root.position.y = actor.mode === 'cower' ? -0.29 : 0;
      actor.character.applyPose(actor.pose);
    }
  }

  const unregister = scheduler.register('pedestrians', {
    rate: ({ observer }) => context && (context.active || observer.distanceToSquared(prevObserver) > 0.16 || context.refresh)
      ? quality.hz : 0,
    update(dt, now) {
      prevObserver.copy(context.observer);
      chooseLOD(context.observer);
      context.refresh = false;
      moving = context.active && simulated.length > 0;
      if (context.active && guards.agents.length && dt) {
        guards.update(dt, { head: { ...context.observer, y: context.observer.y + 1.55 } });
        for (const actor of actors) {
          if (!actor.guard) continue;
          for (const action of actor.guard.intent.actions) {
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
        const attempted = elapsed > 0 && moving && actor.fixture !== 'hold' && !actor.scripted?.hold &&
          (!reaction || reaction === 'standing' || reaction === 'recovering') && move(actor, elapsed, now);
        const motion = pedestrianMotion(before, position, elapsed, actor.yaw);
        actor.yaw = actor.guard ? actor.guard.intent.face : motion.yaw;
        actor.groundSpeed = motion.speed;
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

  function occupant(point, now, kind, from = point) {
    let spare = actors.find(actor => actor.expired && actor.reserved);
    if (!spare && kind !== 'officer') {
      spare = ambient.find(actor => recyclablePerson(actor, context?.observer ?? origin, quality.far, now));
    }
    if (!spare) return null;
    const position = makePoint(...point);
    const sidewalk = graph.nearest(position);
    if (!sidewalk) return null;
    recycle(spare, position, sidewalk.edge, sidewalk.position);
    spare.protected = true;
    spare.near = spare.visible = spare.root.visible = true;
    if (kind === 'officer') {
      spare.cap.visible = true;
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
    spare.protected = true;
    spare.scripted = { role, cap: cap && Boolean(spare.cap), speed, reach, arrived: false, stuck: 0, hold: false,
      goal: goal && { x: goal.x, z: goal.z } };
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
    test.readPerson = id => {
      const actor = byId.get(id);
      if (!actor) return null;
      return { position: actor.root.position.toArray(), health: actor.health, mode: actor.mode,
        visible: actor.visible && !actor.expired, crossing: actor.crossing, destination: actor.destination?.id ?? null,
        route: actor.edge.id, generation: actor.generation, distanceTravelled: actor.distanceTravelled,
        speed: actor.renderSpeed, clipSpeed: actor.clipSpeed };
    };
  }

  return {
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
          moving: ['wander', 'cross', 'flee'].includes(state) || responding,
          crossing: Boolean(actor.crossing || actor.edge.crossing || actor.entry || actor.agent.dead),
          // Arrest and escape scripts can intentionally run across the road.
          intentionalRoadUse: responding && kind !== 'pedestrian' };
      }
    },
    get warmRoots() { return actors.map(actor => actor.root); },
    setQuality(next) { quality = next; if (context) context.refresh = true; scheduler.invalidate('pedestrians'); },
    prepare(now, observer, active) {
      context = { observer, active, refresh: context?.refresh || context?.active !== active };
      if (needsTrim || seededQuality !== quality) trimTier(now, observer);
      if (seededQuality !== quality) {
        if (!seededQuality || !active) seedTier(observer);
        seededQuality = quality;
      }
      return { actors: ambient, observer, config: quality, visible: visibleAt, recycle };
    },
    hit,
    occupant,
    crime: { script, walk, hold: holdActor, flee: (id, from, now) => fleeScripted(id, from, now), release, state: personState, candidates },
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
    tick(now, dt) {
      let dirty = changed;
      changed = false;
      for (const actor of actors) {
        if (actor.protected && !actor.guard && !actor.fixture && !actor.scripted && now > Math.max(actor.fleeUntil, actor.fightUntil) + 2 && !actor.reactor) {
          actor.protected = false;
          if (actor.reserved) actor.deathAt = now;
        }
        if (actor.expired || actor.deathAt > now) continue;
        expire(actor);
        dirty = true;
      }
      if (!context?.active) moving = false;
      for (const actor of visible) {
        if (actor.expired || actor.agent.dead) continue;
        if (moving || actor.reactor || !actor.lastPose) {
          present(actor, now);
          if (!actor.hiddenSimulated || actor.reactor) {
            animate(actor, now, dt);
          } else if (actor.lastPose) {
            actor.lastPose = actor.contacts = null;
            actor.renderSpeed = actor.clipSpeed = 0;
            if (actor.near) actor.animator.reset();
          }
          dirty ||= moving;
        } else {
          actor.renderSpeed = actor.clipSpeed = 0;
        }
      }
      for (const actor of actors) {
        if (!actor.reactor || actor.expired) continue;
        actor.character.root.position.set(0, 0, 0);
        const result = actor.reactor.update(dt, actor.pose);
        if (result.state === 'standing' && !result.active && !result.blend) {
          actor.reactor.dispose();
          actor.reactor = null;
          actor.animator.reset();
        }
        dirty ||= actor.visible;
      }
      return dirty;
    },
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
    get physical() { return visible.some(actor => actor.reactor?.ragdollActive); },
    get reacting() { return visible.some(actor => actor.reactor && actor.reactor.state !== 'standing'); },
    stats(now) {
      const active = ambient.filter(actor => !actor.expired && !actor.agent.dead && !actor.fixture);
      const drawn = active.filter(actor => actor.visible);
      const mean = (key, list) => list.reduce((sum, actor) => sum + actor[key], 0) / (list.length || 1);
      return { reactions, heard, trafficHits, population: { ...population.stats(), active: active.length,
        hiddenSimulated: moving ? active.filter(actor => actor.hiddenSimulated).length : 0,
        stalled: active.filter(actor => actor.lackProgress >= STALL_SECONDS).length,
        stallEvents, destinationsReached, hiddenDistance, routes: new Set(drawn.map(actor => actor.edge.id)).size,
        meanSpeed: mean('renderSpeed', drawn), meanClipSpeed: mean('clipSpeed', drawn), meanSimulationSpeed: mean('groundSpeed', active),
        footSlide: { samples: footSamples, meanMetersPerSecond: footTime ? footDistance / footTime : 0, maxMeters: maxFootSlide },
      }, guard: guards.stats(),
        bodies: actors.filter(actor => actor.body).length,
        ragdolls: actors.filter(actor => actor.reactor?.ragdollActive).length, visible: visible.length,
        detailed: visible.filter(actor => actor.near).length,
        actors: actors.map(actor => ({ id: actor.id, position: actor.root.position.toArray(),
          simPosition: asArray(actor.agent.position), health: actor.health, speed: actor.groundSpeed, clipSpeed: actor.clipSpeed,
          route: actor.edge.id, destination: actor.destination?.id ?? null, generation: actor.generation,
          distanceTravelled: actor.distanceTravelled, hiddenSimulated: moving && !actor.expired && !actor.agent.dead && actor.hiddenSimulated,
          visible: actor.visible && !actor.expired, near: actor.near, expired: actor.expired,
          fleeing: !actor.agent.dead && actor.fleeUntil > now, mode: actor.mode, police: Boolean(actor.guard),
          reaction: actor.reactor?.state ?? 'standing' })),
      };
    },
    dispose() {
      unregister();
      population.dispose();
      for (const actor of actors) {
        scheduler.paths.cancel(`sidewalk:${actor.id}`);
        scheduler.spatial.remove(actor.id);
        removeBody(actor);
        actor.reactor?.dispose();
        actor.character.dispose();
        actor.proxy.material.dispose();
        actor.root.removeFromParent();
      }
      geometry.dispose();
      legGeometry.dispose();
      capGeometry.dispose();
      capMaterial.dispose();
    },
  };
}
