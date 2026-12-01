import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { createNPCAnimator, measureCharacter } from '../../vendor/extensions/avatar/index.js';
import { createPerceptionState, hear, PERCEPTION_DEFAULTS } from '../../vendor/extensions/ai/perception.js';
import { faceVelocity, MOVE_DEFAULTS, pushToward } from '../../vendor/extensions/ai/steering.js';
import { createRng } from '../../vendor/extensions/ai/math.js';
import { createUtility } from '../../vendor/extensions/ai/utility.js';
import { createAIWorld, createGuardBrain, stepBody } from '../../vendor/extensions/ai/index.js';
import { createHitReactor } from '../../vendor/extensions/hitreact/index.js';
import { createPopulationSystem, createSidewalkGraph, escapePath } from '../../systems/population/index.js';
import { simulationBand } from '../../systems/scheduler/index.js';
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
    new THREE.BoxGeometry(0.29, 0.67, 0.20).translate(0, 0.51, 0),
    new THREE.BoxGeometry(0.21, 0.23, 0.21).translate(0, 1.60, 0),
  ];
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

export async function createPedestrians({ scene, city, assetsURL, signal, physics, blood, emit, wake,
  scheduler, visibleAt, canCross, onDamagePlayer, test }) {
  const graph = createSidewalkGraph(city.laneGraph, city.grid);
  const population = createPopulationSystem({ graph, scheduler, random: createRng(city.seed + 153).next, emit });
  const provider = ccCharacters({ assetsURL, quality: 'low' });
  const closest = [...city.spawns.sidewalks].sort((a, b) =>
    flatDistance(makePoint(...a.position), makePoint(...city.spawns.player.position)) -
    flatDistance(makePoint(...b.position), makePoint(...city.spawns.player.position)));
  const starts = [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8].map((location, i) => {
    const spawn = closest[location % closest.length];
    const [x, y, z] = spawn.position;
    return graph.nearest(makePoint(x, y, z + ([-7, 7, -13, 14][i] ?? 0)));
  });
  const loaded = await Promise.allSettled(starts.map((_, i) => provider.create({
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
  const capGeometry = new THREE.BoxGeometry(0.23, 0.09, 0.26);
  const capMaterial = new THREE.MeshStandardMaterial({ color: '#243650' });
  const actors = starts.map(({ edge, position }, i) => {
    const id = `pedestrian-${i + 1}`;
    const character = loaded[i].value;
    const root = new THREE.Group();
    root.name = id;
    root.position.set(...asArray(position));
    root.visible = false;
    const proxy = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: PALETTE[i % PALETTE.length] }));
    root.add(character.root, proxy);
    scene.add(root);
    const yaw = i % 2 ? 0 : Math.PI;
    const animator = createNPCAnimator(measureCharacter(character, { skin: false }), { id });
    const agent = {
      index: i, position: { ...position }, moveConfig: MOVE_DEFAULTS, dead: false,
      intent: { velocity: { x: 0, z: 0 }, speed: 0, moving: false, face: yaw },
    };
    const actor = {
      id, kind: 'pedestrian', root, proxy, character, animator, agent, yaw, health: 100, body: null, reactor: null,
      edge, goal: i % 2 ? edge.to : edge.from, previous: i % 2 ? edge.from : edge.to,
      visible: false, near: false, expired: i >= 8, reserved: i >= 8, deathAt: Infinity, fleeUntil: 0,
      nextMove: 0, goalAt: 0, mode: 'wander', panicSource: null, reportUntil: 0, fightUntil: 0, nextHit: 0,
      crossing: null, fixture: null,
      perception: createPerceptionState(), rng: createRng((city.seed + i * 19) >>> 0), pose: { joints: {} },
    };
    root.rotation.y = yaw;
    return actor;
  });
  const byId = new Map(actors.map(actor => [actor.id, actor]));
  const visible = [], local = [];
  const steer = { agents: [], player: { active: false }, nav: null, tickDt: 0.05 };
  const prevObserver = new THREE.Vector3(Infinity, Infinity, Infinity);
  const utility = createUtility([
    { id: 'report', score: context => context.report ? 1 : 0 },
    { id: 'cross', score: context => context.cross },
    { id: 'idle', score: context => context.rest },
    { id: 'wander', score: () => 0.45 },
  ]);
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

  function index(actor) {
    const { x, z } = actor.agent.position;
    scheduler.spatial.set(actor.id, x, z, actor);
  }

  function recycle(actor, position, edge) {
    actor.reactor?.dispose();
    actor.reactor = null;
    removeBody(actor);
    if (actor.guard) guards.removeAgent(actor.guard);
    actor.guard = null;
    if (actor.cap) actor.cap.visible = false;
    scheduler.paths.cancel(`sidewalk:${actor.id}`);
    Object.assign(actor.agent, { position, dead: false });
    actor.agent.intent.moving = false;
    Object.assign(actor, { edge, goal: edge.to, previous: edge.from, health: 100, expired: false, deathAt: Infinity,
      fleeUntil: 0, nextMove: 0, lastMove: null, goalAt: 0, mode: 'wander', protected: false,
      crossing: null, fixture: null, reportUntil: 0, fightUntil: 0, panicSource: null, escape: [], pose: { joints: {} } });
    actor.character.resetPose();
    actor.root.position.set(...asArray(position));
    index(actor);
  }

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
      actor.visible = distance < quality.far && (visible.length < quality.people || actor.protected);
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
      if (actor.cap) actor.cap.visible = Boolean(actor.guard && actor.near);
      if (actor.visible && !actor.agent.dead) index(actor);
      else scheduler.spatial.remove(actor.id);
    }
    steer.agents = visible.map(actor => actor.agent);
  }

  function move(actor, dt, now) {
    const { agent } = actor;
    const position = agent.position;
    if (!actor.guard && !actor.edge.crossing && actor.reportUntil > now && actor.reportUntil - now < 0.55) {
      actor.mode = 'report';
      agent.intent.moving = false;
      return;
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
        faceVelocity(agent);
        if (flatDistance(position, context.observer) > 1.15) stepBody(position, agent.intent, dt);
        else if (now >= actor.nextHit) {
          actor.nextHit = now + 1.1;
          onDamagePlayer(7, 'fight');
        }
      }
      actor.mode = actor.guard ? actor.guard.intent.state : 'fight';
      actor.yaw = agent.intent.face;
      actor.root.position.set(...asArray(position));
      actor.root.rotation.y = actor.yaw;
      index(actor);
      return;
    }
    const panic = actor.fleeUntil > now;
    if (flatDistance(position, actor.goal) < 0.24) {
      if (actor.crossing) {
        population.crossed();
        actor.crossing = null;
      }
      const corner = actor.goal;
      const onward = corner.links.filter(link => link.to !== actor.previous);
      const walks = onward.filter(link => !link.crossing);
      const crossing = onward.find(link => link.crossing);
      if (!panic && actor.goalAt <= now) {
        actor.mode = utility.choose({ report: actor.reportUntil > now, cross: crossing ? actor.rng.next() : 0,
          rest: actor.rng.next() * 0.58 }, actor.mode);
        actor.goalAt = now + 1.2 + actor.rng.next() * 2.6;
      }
      if (!panic && (actor.mode === 'idle' || actor.mode === 'report') && actor.goalAt > now) {
        agent.intent.moving = false;
        return;
      }
      const options = walks.length ? walks : corner.links.filter(link => !link.crossing);
      let link = actor.mode === 'cross' && !panic && crossing;
      if (panic && actor.escape?.[0]?.from === corner) link = actor.escape.shift();
      if (!link && options.length) {
        link = panic && actor.panicSource ? [...options].sort((a, b) =>
          flatDistance(b.to, actor.panicSource) - flatDistance(a.to, actor.panicSource))[0]
          : options[Math.floor(actor.rng.next() * options.length)];
      }
      if (link) {
        if (link.crossing && !canCross(link.crossing)) {
          agent.intent.moving = false;
          return;
        }
        actor.edge = link;
        actor.crossing = link.crossing;
        actor.previous = corner;
        actor.goal = link.to;
        if (actor.fixture === 'crossing' && link.crossing) test.crossingStarted?.(actor.id, link.crossing);
      }
    }
    const { goal, previous } = actor;
    const hiding = panic && actor.fleeUntil - now < 1.4 && !actor.edge.crossing;
    if (hiding) {
      actor.mode = 'cower';
      agent.intent.moving = false;
      return;
    }
    actor.mode = panic ? 'flee' : actor.reportUntil > now ? 'report' : actor.edge.crossing ? 'cross' : 'wander';
    pushToward(agent, steer, goal, panic ? 3.35 : actor.edge.crossing ? 2.2 : 1.08 + 0.13 * (agent.index % 3));
    faceVelocity(agent);
    actor.yaw = agent.intent.face;
    const { x, z } = agent.intent.velocity;
    const step = Math.min(dt, flatDistance(position, goal) / Math.max(0.01, agent.intent.speed));
    position.x += x * step;
    position.z += z * step;
    // Keep the intended route inside the two-metre sidewalk strip even after avoidance.
    if (actor.edge.crossing) position.y = flatDistance(position, goal) < 0.48 ? goal.y : 0;
    else position.y = goal.y;
    if (previous.x === goal.x) {
      position.x = goal.x;
      position.z = THREE.MathUtils.clamp(position.z, Math.min(previous.z, goal.z), Math.max(previous.z, goal.z));
    } else {
      position.z = goal.z;
      position.x = THREE.MathUtils.clamp(position.x, Math.min(previous.x, goal.x), Math.max(previous.x, goal.x));
    }
    actor.root.position.set(...asArray(position));
    actor.root.rotation.y = actor.yaw;
    index(actor);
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
        [actor.goal, actor.previous] = [actor.previous, actor.goal];
      }
      const start = actor.goal;
      actor.escape = [];
      scheduler.paths.request(`sidewalk:${actor.id}`, () => escapePath(start, from), path => {
        if (actor.goal === start && !actor.expired) actor.escape = path;
      }, 2);
    }
    actor.panicSource = from;
    actor.fleeUntil = now + 5.2;
  }

  function hit({ id, point, normal, direction, region = 'chest' }, damage, impulse, now, cause) {
    const actor = byId.get(id);
    if (!actor || actor.agent.dead) return false;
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

  const unregister = scheduler.register('pedestrians', {
    rate: ({ observer }) => context && (context.active || observer.distanceToSquared(prevObserver) > 0.16 || context.refresh)
      ? quality.hz : 0,
    update(dt, now) {
      prevObserver.copy(context.observer);
      chooseLOD(context.observer);
      context.refresh = false;
      moving = context.active && visible.some(actor => !actor.agent.dead);
      if (guards.agents.length && dt) {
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
      for (const actor of visible) {
        const distance = flatDistance(actor.agent.position, context.observer);
        const band = simulationBand(distance, visibleAt(actor.agent.position), [quality.near, quality.far]);
        const hz = band === 'near' ? quality.hz : band === 'visible' ? Math.min(quality.hz, 10) : 5;
        if (actor.nextMove > now + 1e-8 && !actor.reactor) continue;
        const elapsed = dt ? Math.min(0.35, now - (actor.lastMove ?? now - dt)) : 0;
        actor.lastMove = now;
        actor.nextMove = now + 1 / hz - 0.002;
        steer.tickDt = Math.max(0.016, elapsed);
        const reaction = actor.reactor?.state;
        if (moving && actor.fixture !== 'hold' && (!reaction || reaction === 'standing' || reaction === 'recovering')) {
          move(actor, elapsed, now);
        }
        updateBody(actor);
        if (actor.near && (context.active || actor.reactor || !Object.keys(actor.pose.joints).length)) {
          const intent = actor.agent.intent;
          actor.pose = actor.animator.update({
            position: asArray(actor.agent.position), yaw: actor.yaw, moving: moving && intent.moving,
            speed: intent.speed,
          }, Math.max(elapsed, 0.016)).pose;
          if (!actor.reactor) {
            if (actor.mode === 'report') Object.assign(actor.pose.joints, CALL);
            if (actor.mode === 'cower') Object.assign(actor.pose.joints, COWER);
            actor.character.root.position.y = actor.mode === 'cower' ? -0.29 : 0;
            actor.character.applyPose(actor.pose);
          }
        }
      }
      changed = true;
    },
  });

  function occupant(point, now, kind, from = point) {
    let spare = actors.find(actor => actor.expired && actor.reserved);
    if (!spare && kind !== 'officer') {
      spare = actors.find(actor => actor.expired || !actor.visible && !actor.reactor && !actor.protected);
    }
    if (!spare) return null;
    const position = makePoint(...point);
    const sidewalk = graph.nearest(position);
    if (!sidewalk) return null;
    recycle(spare, position, sidewalk.edge);
    spare.protected = true;
    spare.near = spare.visible = spare.root.visible = true;
    if (kind === 'officer') {
      if (!spare.cap) {
        spare.cap = new THREE.Mesh(capGeometry, capMaterial);
        spare.cap.position.y = 1.68;
        spare.root.add(spare.cap);
      }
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
      for (const actor of fixtures) {
        const { position, edge } = starts[actor.agent.index];
        recycle(actor, { ...position }, edge);
        actor.expired = actor.reserved;
        if (actor.expired) scheduler.spatial.remove(actor.id);
      }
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
      const walk = from.links.find(link => !link.crossing);
      const position = asArray(edge.from);
      const [id] = place([position], 'crossing');
      const actor = byId.get(id);
      Object.assign(actor, { edge: walk, goal: edge.from, previous: walk.to, mode: 'cross', goalAt: Infinity });
      return { id, from: position, to: asArray(edge.to) };
    };
    test.readPerson = id => {
      const actor = byId.get(id);
      if (!actor) return null;
      return { position: asArray(actor.agent.position), health: actor.health,
        mode: actor.mode, visible: actor.visible && !actor.expired, crossing: actor.crossing };
    };
  }

  return {
    setQuality(next) { quality = next; if (context) context.refresh = true; scheduler.invalidate('pedestrians'); },
    prepare(now, observer, active) {
      context = { observer, active, refresh: context?.refresh ?? true };
      return { actors: actors.filter(actor => !actor.reserved), observer, config: quality, visible: visibleAt, recycle };
    },
    hit,
    occupant,
    get officers() { return actors.filter(actor => actor.guard && !actor.agent.dead)
      .map(actor => ({ id: actor.id, position: actor.agent.position, range: 48 })); },
    clearOfficers() {
      for (const actor of actors) {
        if (!actor.guard) continue;
        guards.removeAgent(actor.guard);
        actor.guard = null;
        actor.protected = false;
        actor.expired = true;
        actor.root.visible = false;
        actor.reactor?.dispose();
        actor.reactor = null;
        removeBody(actor);
        scheduler.spatial.remove(actor.id);
      }
      scheduler.invalidate('pedestrians');
    },
    report(id, until) { const actor = byId.get(id); if (actor) actor.reportUntil = until; },
    validWitness(id) { const actor = byId.get(id); return Boolean(actor && !actor.agent.dead && !actor.expired); },
    crossing(id) { return visible.some(actor => !actor.agent.dead && actor.crossing === id); },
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
        if (actor.protected && !actor.guard && !actor.fixture && now > Math.max(actor.fleeUntil, actor.fightUntil) + 2 && !actor.reactor) {
          actor.protected = false;
          if (actor.reserved) actor.deathAt = now;
        }
        if (actor.expired || actor.deathAt > now) continue;
        actor.expired = true;
        actor.root.visible = actor.visible = false;
        actor.reactor?.dispose();
        actor.reactor = null;
        if (actor.guard) guards.removeAgent(actor.guard);
        actor.guard = null;
        actor.protected = false;
        removeBody(actor);
        scheduler.spatial.remove(actor.id);
        dirty = true;
      }
      if (!context?.active) moving = false;
      for (const actor of visible) {
        if (!actor.reactor || actor.expired) continue;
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
      return { reactions, heard, trafficHits, population: population.stats(), guard: guards.stats(),
        bodies: actors.filter(actor => actor.body).length,
        ragdolls: actors.filter(actor => actor.reactor?.ragdollActive).length, visible: visible.length,
        detailed: visible.filter(actor => actor.near).length,
        actors: actors.map(actor => ({ id: actor.id, position: asArray(actor.agent.position), health: actor.health,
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
      capGeometry.dispose();
      capMaterial.dispose();
    },
  };
}
