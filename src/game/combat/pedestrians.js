import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { createNPCAnimator, measureCharacter } from '../../vendor/extensions/avatar/index.js';
import { createPerceptionState, hear, PERCEPTION_DEFAULTS } from '../../vendor/extensions/ai/perception.js';
import { faceVelocity, MOVE_DEFAULTS, pushToward } from '../../vendor/extensions/ai/steering.js';
import { createRng } from '../../vendor/extensions/ai/math.js';
import { createHitReactor } from '../../vendor/extensions/hitreact/index.js';
import { COLLISION } from '../physics.js';
import { PLAYER_AVATAR } from '../avatar-config.js';
import { centeredBox, nearestHit, traceBox } from './resolve.js';

const CORPSE_SECONDS = 7;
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

function sidewalk(city, spawn) {
  const [x, y, z] = spawn.position;
  const start = z - 20 + city.grid.roadWidth / 2 + city.grid.sidewalk / 2;
  const width = city.grid.pitch - city.grid.roadWidth - city.grid.sidewalk;
  return [
    makePoint(x, y, start), makePoint(x, y, start + width),
    makePoint(x + width, y, start + width), makePoint(x + width, y, start),
  ];
}

function lowGeometry() {
  const parts = [
    new THREE.BoxGeometry(0.39, 0.60, 0.23).translate(0, 1.16, 0),
    new THREE.BoxGeometry(0.29, 0.67, 0.20).translate(0, 0.51, 0),
    new THREE.BoxGeometry(0.21, 0.23, 0.21).translate(0, 1.60, 0),
  ];
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

export async function createPedestrians({ scene, city, assetsURL, signal, physics, blood, emit, wake }) {
  const provider = ccCharacters({ assetsURL, quality: 'low' });
  const closest = [...city.spawns.sidewalks].sort((a, b) =>
    flatDistance(makePoint(...a.position), makePoint(...city.spawns.player.position)) -
    flatDistance(makePoint(...b.position), makePoint(...city.spawns.player.position)));
  const starts = [0, 0, 0, 0, 1, 2, 3, 4].map((location, i) => {
    const spawn = closest[location];
    const route = sidewalk(city, spawn);
    const [x, y, z] = spawn.position;
    return { route, position: makePoint(x, y, z + ([-7, 7, -13, 14][i] ?? 0)) };
  });
  const loaded = await Promise.allSettled(starts.map((_, i) => provider.create({
    kind: 'npc', signal, options: {
      ...PLAYER_AVATAR, hair: null, body: { height: (i % 3 - 1) * 0.09, muscle: (i % 2) * 0.25 },
      skin: ['#b17f66', '#a97d63', '#86604b', '#c3937e'][i % 4],
      colors: { ...PLAYER_AVATAR.colors, jacket: { primary: PALETTE[i], secondary: '#353b39' } },
    },
  })));
  const failure = loaded.find(result => result.status === 'rejected');
  if (failure || signal.aborted) {
    for (const result of loaded) if (result.status === 'fulfilled') result.value.dispose();
    throw failure?.reason ?? signal.reason;
  }
  const geometry = lowGeometry();
  const actors = starts.map(({ route, position }, i) => {
    const id = `pedestrian-${i + 1}`;
    const character = loaded[i].value;
    const root = new THREE.Group();
    root.name = id;
    root.position.set(...asArray(position));
    root.visible = false;
    const proxy = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: PALETTE[i] }));
    root.add(character.root, proxy);
    scene.add(root);
    const yaw = i % 2 ? 0 : Math.PI;
    const animator = createNPCAnimator(measureCharacter(character, { skin: false }), { id });
    const agent = {
      index: i, position, moveConfig: MOVE_DEFAULTS, dead: false,
      intent: { velocity: { x: 0, z: 0 }, speed: 0, moving: false, face: yaw },
    };
    const actor = {
      id, root, proxy, character, animator, route, agent, yaw, health: 100, body: null, reactor: null,
      target: i % 2 ? 1 : 0, walkingDirection: i % 2 ? 1 : -1,
      visible: false, near: false, expired: false, deathAt: Infinity, fleeUntil: 0,
      perception: createPerceptionState(), rng: createRng((city.seed + i * 19) >>> 0), pose: { joints: {} },
    };
    root.rotation.y = yaw;
    return actor;
  });
  const byId = new Map(actors.map(actor => [actor.id, actor]));
  const visible = [];
  const steer = { agents: [], player: { active: false }, nav: null, tickDt: 0.05 };
  const prevObserver = new THREE.Vector3(Infinity, Infinity, Infinity);
  let quality;
  let nextAmbient = 0;
  let lastAmbient = 0;
  let reactions = 0;
  let trafficHits = 0;
  let heard = 0;
  let moving = false;

  function removeBody(actor) {
    if (!actor.body) return;
    physics.remove(actor.body);
    actor.body = null;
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
    let ragdolls = 0;
    for (const { actor, distance } of sorted) {
      const activeReaction = actor.reactor && actor.reactor.state !== 'standing';
      actor.visible = distance < quality.far && visible.length < quality.people;
      actor.near = actor.visible && (distance < quality.near || activeReaction);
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
    }
    steer.agents = visible.map(actor => actor.agent);
  }

  function move(actor, dt, now) {
    const { route, agent } = actor;
    const position = agent.position;
    if (flatDistance(position, route[actor.target]) < 0.18) {
      actor.target = (actor.target + actor.walkingDirection + route.length) % route.length;
    }
    const goal = route[actor.target];
    pushToward(agent, steer, goal, actor.fleeUntil > now ? 3.35 : 1.08 + 0.13 * (agent.index % 3));
    faceVelocity(agent);
    actor.yaw = agent.intent.face;
    const { x, z } = agent.intent.velocity;
    const step = Math.min(dt, flatDistance(position, goal) / Math.max(0.01, agent.intent.speed));
    position.x += x * step;
    position.z += z * step;
    // Keep the intended route inside the two-metre sidewalk strip even after avoidance.
    const previous = route[(actor.target - actor.walkingDirection + route.length) % route.length];
    if (previous.x === goal.x) {
      position.x = goal.x;
      position.z = THREE.MathUtils.clamp(position.z, Math.min(previous.z, goal.z), Math.max(previous.z, goal.z));
    } else {
      position.z = goal.z;
      position.x = THREE.MathUtils.clamp(position.x, Math.min(previous.x, goal.x), Math.max(previous.x, goal.x));
    }
    actor.root.position.set(...asArray(position));
    actor.root.rotation.y = actor.yaw;
  }

  function updateBody(actor, movingCars) {
    const position = actor.agent.position;
    if (!movingCars.some(car => flatDistance(makePoint(...car.position), position) < 14) ||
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
    if (actor.fleeUntil <= now) {
      const target = actor.route[actor.target];
      const { position } = actor.agent;
      if ((target.x - position.x) * (position.x - from.x) + (target.z - position.z) * (position.z - from.z) < 0) {
        actor.target = (actor.target - actor.walkingDirection + actor.route.length) % actor.route.length;
        actor.walkingDirection *= -1;
      }
    }
    actor.fleeUntil = now + 5.2;
  }

  function hit({ id, point, normal, direction, region = 'chest' }, damage, impulse, now, cause) {
    const actor = byId.get(id);
    if (!actor || actor.agent.dead) return false;
    actor.health = Math.max(0, actor.health - damage * (region === 'head' ? 1.6 : 1));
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
    } else {
      flee(actor, makePoint(point[0] - direction[0], point[1], point[2] - direction[2]), now);
    }
    emit('combat:pedestrian-hit', { id, region, damage, health: actor.health, reaction: actor.reactor.state, cause });
    wake();
    return true;
  }

  return {
    setQuality(next) { quality = next; nextAmbient = 0; },
    hit,
    hear(point, radius, now) {
      const source = makePoint(...point);
      for (const actor of visible) {
        if (actor.agent.dead) continue;
        const { x, y, z } = actor.agent.position;
        const occlusion = (a, b) => physics.raycast(asArray(a), asArray(b), { mask: COLLISION.city });
        if (hear(actor.perception, PERCEPTION_DEFAULTS, { position: source, radius, type: 'gunshot' },
          makePoint(x, y + 1.54, z), occlusion, actor.rng, now)) {
          heard++;
          flee(actor, actor.perception.heard, now);
        }
      }
    },
    tick(now, observer, active, cars, dt) {
      let dirty = false;
      for (const actor of actors) {
        if (actor.expired || actor.deathAt > now) continue;
        actor.expired = true;
        actor.root.visible = false;
        actor.reactor.dispose();
        actor.reactor = null;
        removeBody(actor);
        dirty = true;
      }
      const observed = observer.distanceToSquared(prevObserver) > 0.16;
      if (dirty || nextAmbient === 0 || now >= nextAmbient && (active || moving || observed)) {
        prevObserver.copy(observer);
        chooseLOD(observer);
        const elapsed = Math.min(0.15, now - lastAmbient);
        steer.tickDt = Math.max(elapsed, 0.016);
        nextAmbient = now + 1 / quality.hz;
        lastAmbient = now;
        moving = active && visible.some(actor => !actor.agent.dead);
        const movingCars = cars.filter(car => Math.hypot(car.linear[0], car.linear[2]) > 0.85);
        for (const actor of visible) {
          const reaction = actor.reactor?.state;
          if (moving && (!reaction || reaction === 'standing' || reaction === 'recovering')) move(actor, elapsed, now);
          updateBody(actor, movingCars);
          if (actor.near && (active || actor.reactor || !Object.keys(actor.pose.joints).length)) {
            const intent = actor.agent.intent;
            actor.pose = actor.animator.update({
              position: asArray(actor.agent.position), yaw: actor.yaw, moving: moving && intent.moving,
              speed: intent.speed,
            }, Math.max(elapsed, 0.016)).pose;
            if (!actor.reactor) actor.character.applyPose(actor.pose);
          }
        }
        dirty = true;
      }
      for (const actor of visible) {
        if (!actor.reactor) continue;
        actor.character.root.position.set(0, 0, 0);
        const result = actor.reactor.update(dt, actor.pose);
        if (result.state === 'standing' && !result.active && !result.blend) {
          actor.reactor.dispose();
          actor.reactor = null;
        }
        dirty = true;
      }
      return dirty;
    },
    trace(from, to) {
      let hit = null;
      for (const actor of visible) {
        if (actor.agent.dead || actor.reactor?.state === 'downed') continue;
        for (const [region, box] of TARGETS) {
          const target = traceBox(from, to, actor.root.position, actor.root.quaternion, box);
          if (target) hit = nearestHit(hit, { ...target, id: actor.id, region, kind: 'pedestrian' });
        }
      }
      return hit;
    },
    get people() { return visible.filter(actor => !actor.agent.dead).map(actor => ({ id: actor.id, position: asArray(actor.agent.position) })); },
    get moving() { return moving; },
    get physical() { return visible.some(actor => actor.reactor?.ragdollActive); },
    get reacting() { return visible.some(actor => actor.reactor && actor.reactor.state !== 'standing'); },
    stats(now) {
      return { reactions, heard, trafficHits, bodies: actors.filter(actor => actor.body).length,
        ragdolls: actors.filter(actor => actor.reactor?.ragdollActive).length, visible: visible.length,
        detailed: visible.filter(actor => actor.near).length,
        actors: actors.map(actor => ({ id: actor.id, position: asArray(actor.agent.position), health: actor.health,
          visible: actor.visible && !actor.expired, near: actor.near, expired: actor.expired,
          fleeing: !actor.agent.dead && actor.fleeUntil > now, reaction: actor.reactor?.state ?? 'standing' })),
      };
    },
    dispose() {
      for (const actor of actors) {
        removeBody(actor);
        actor.reactor?.dispose();
        actor.character.dispose();
        actor.proxy.material.dispose();
        actor.root.removeFromParent();
      }
      geometry.dispose();
    },
  };
}
