import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCity } from '../src/game/city/generate.js';
import { COMBAT_QUALITY } from '../src/game/combat/quality.js';
import { createRng } from '../src/vendor/extensions/ai/math.js';
import { createPopulationSystem, createSidewalkGraph, itinerary, recyclablePerson,
  selectPersonSpawn } from '../src/systems/population/index.js';
import { approachCorner, keepWalkProgress, pedestrianMotion, stepSidewalk } from '../src/systems/population/motion.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';

const city = generateCity();
const graph = createSidewalkGraph(city.laneGraph, city.grid);
const [x, y, z] = city.spawns.player.position;
const observer = { x, y, z };
const random = () => 0.41;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const actorAt = (position, state) => ({ agent: { position }, ...state });

test('population refills from a hidden walker in the old far-to-far-plus-nine gap', () => {
  const config = COMBAT_QUALITY.MEDIUM;
  const actor = actorAt({ x, y, z: z + config.far + 4 }, { id: 'hidden' });
  const scheduler = createSimulationScheduler({ clock: () => 0 });
  const population = createPopulationSystem({ graph, scheduler, random });
  const state = { active: true, observer, population: { actors: [actor], observer, config, visible: () => true,
    recycle(slot, position, edge) { slot.agent.position = position; slot.edge = edge; } } };
  scheduler.tick(0, state);
  assert.equal(population.stats().recycled, 0, 'defer while all suitable spawns are in view');
  state.population.visible = () => false;
  scheduler.tick(0.5, state);
  assert.equal(population.stats().recycled, 1);
  assert.ok(distance(actor.agent.position, observer) < config.far);
  assert.ok(graph.walks.includes(actor.edge));
});

test('hidden walkers inside the live ring and actors with unfinished interactions keep their slots', () => {
  const far = COMBAT_QUALITY.MEDIUM.far;
  const outside = { x, y, z: z + far + 4 };
  const canRecycle = actor => recyclablePerson(actor, observer, far, 20);
  assert.equal(canRecycle(actorAt({ x, y, z: z + far }, { visible: false })), false);
  assert.equal(canRecycle(actorAt(outside, { visible: false })), true);
  assert.equal(canRecycle(actorAt(observer, { expired: true })), true);
  for (const flags of [{ protected: true }, { reactor: {} }, { crossing: 'i:3:3' },
    { reportUntil: 21 }, { fleeUntil: 21 }, { fightUntil: 21 }]) {
    assert.equal(canRecycle(actorAt(outside, flags)), false);
  }
  assert.equal(canRecycle({ agent: { position: outside, dead: true } }), false);
});

test('each tier seeds separated pedestrians on multiple walk routes within its cap', () => {
  for (const seed of [1704, 3009]) {
    const city = generateCity({ seed });
    const graph = createSidewalkGraph(city.laneGraph, city.grid);
    const random = createRng(seed + 153).next;
    for (const { near, far, people } of Object.values(COMBAT_QUALITY)) {
      const actors = [];
      for (let i = 0; i < people; i++) {
        const { position, edge } = selectPersonSpawn(graph.walks, actors, observer, {
          inner: 4.5, outer: far - 2, preferred: near * 0.58, visible: () => false, random,
        });
        assert.ok(distance(observer, position) < far);
        assert.ok(actors.every(actor => distance(actor.agent.position, position) >= 2.4));
        actors.push(actorAt(position, { edge }));
      }
      assert.equal(actors.length, people);
      assert.ok(new Set(actors.map(actor => actor.edge.id)).size >= Math.min(people, 3));
    }
  }
});

test('walkers get connected multi-link destinations, including signal-controlled options', () => {
  const { edge } = graph.nearest(observer);
  let crossings = 0;
  for (const sample of [0, 0.23, 0.5, 0.9, 0.99]) {
    const route = itinerary(edge.to, edge.from, () => sample);
    assert.ok(route.length >= 2 && route.length <= 4);
    assert.equal(route[0].from, edge.to);
    assert.notEqual(route[0].to, edge.from);
    assert.notEqual(route.at(-1).to, edge.to);
    for (const [i, link] of route.entries()) {
      assert.ok(link.from.links.includes(link));
      if (i > 0) assert.equal(link.from, route[i - 1].to);
      if (link.crossing) crossings++;
    }
  }
  assert.ok(crossings > 0);
});

test('the gait uses resolved forward and lateral displacement and holds its heading when blocked', () => {
  const edge = { from: { x: 0, y: 0.16, z: 0 }, to: { x: 0, y: 0.16, z: 10 }, length: 10, width: 0.9 };
  const start = { x: 0.8, y: 0.16, z: 5 };
  const avoiding = stepSidewalk(start, { x: 1, z: 1 }, 0.5, edge);
  assert.deepEqual(avoiding, { x: 0.9, y: 0.16, z: 5.5 });
  const motion = pedestrianMotion(start, avoiding, 0.5, 0);
  assert.ok(motion.moving);
  assert.ok(motion.speed > 1 && motion.speed < Math.SQRT2);
  assert.ok(Math.abs(motion.yaw - Math.atan2(0.1, 0.5)) < 1e-8);
  const blocked = stepSidewalk(avoiding, { x: 2, z: 0 }, 0.5, edge);
  assert.deepEqual(pedestrianMotion(avoiding, blocked, 0.5, motion.yaw),
    { speed: 0, moving: false, yaw: motion.yaw });
  const running = stepSidewalk(start, { x: 0, z: -3.35 }, 0.2, edge);
  assert.ok(Math.abs(pedestrianMotion(start, running, 0.2, 0).speed - 3.35) < 1e-8);
  assert.equal(pedestrianMotion(start, running, 0.2, 0).yaw, Math.PI);
  assert.deepEqual(stepSidewalk({ x: 0.4, y: 0.16, z: 9.65 }, { x: -0.5, z: 1.1 }, 0.5, edge), edge.to);
});

test('a stopped neighbor cannot cancel the final approach to a shared corner', () => {
  const from = { x: 0, y: 0.16, z: 0 };
  const to = { x: 0, y: 0.16, z: 10 };
  const edge = { from, to, length: 10, width: 0.9 };
  let position = { x: 0.035, y: 0.16, z: 9.965 };
  for (let i = 0; i < 10; i++) {
    const velocity = approachCorner(position, { x: 0, z: 0 }, to, 0.125, 1.2);
    position = stepSidewalk(position, velocity, 0.125, edge);
  }
  assert.deepEqual(position, to);
});

test('a walker can leave a crowded corner while keeping lateral avoidance', () => {
  const from = { x: 0, y: 0.16, z: 0 };
  const to = { x: 0, y: 0.16, z: 10 };
  const edge = { from, to, length: 10, width: 0.9 };
  const blocked = { x: 0.4, z: -0.5 };
  const velocity = keepWalkProgress(from, blocked, edge, 1.2);
  assert.equal(velocity.x, blocked.x);
  assert.ok(stepSidewalk(from, velocity, 0.1, edge).z > 0);
  assert.equal(keepWalkProgress({ x: 0, z: 2 }, blocked, edge, 1.2), blocked);

  const crossing = { ...edge, crossing: 'junction' };
  const inCrossing = { x: 0.1, y: 0, z: 0.65 };
  const across = keepWalkProgress(inCrossing, blocked, crossing, 2.2);
  assert.equal(across.x, blocked.x);
  assert.ok(stepSidewalk(inCrossing, across, 0.1, crossing).z > inCrossing.z);
});
