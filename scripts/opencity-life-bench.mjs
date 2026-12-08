import { performance } from 'node:perf_hooks';
import { generateCity } from '../src/game/city/generate.js';
import { createPopulationSystem, createSidewalkGraph } from '../src/systems/population/index.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTrafficSystem } from '../src/systems/traffic/index.js';
import { createWantedSystem, WANTED_QUALITY } from '../src/systems/wanted/index.js';

const city = generateCity();
const sidewalk = createSidewalkGraph(city.laneGraph, city.grid);
const observer = { x: 7.225, y: 0.16, z: 20 };
const far = { HIGH: 58, MEDIUM: 44, LOW: 34, MINIMAL: 24 };
const people = { HIGH: 8, MEDIUM: 6, LOW: 4, MINIMAL: 2 };
const duration = 180, hz = 60;
const rows = [];

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

for (const quality of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
  const scheduler = createSimulationScheduler();
  scheduler.setQuality(quality);
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: random(1704), parallelSpacing: 2.65 });
  traffic.setQuality(quality);
  const population = createPopulationSystem({ graph: sidewalk, scheduler, random: random(93) });
  const wanted = createWantedSystem();
  wanted.crime('gunshot', observer, [{ id: 'witness', delay: 0.5 }], 0);
  scheduler.register('wanted', {
    rate: () => wanted.active ? WANTED_QUALITY[quality].hz : 0,
    update: (_, now) => wanted.tick(now, { position: observer, units: [{ position: observer }], visible: () => true }),
  });
  const actors = Array.from({ length: 8 }, (_, i) => ({
    id: i, kind: 'pedestrian', agent: { position: { x: observer.x + 160, y: observer.y, z: observer.z } },
  }));
  const config = { far: far[quality], people: people[quality] };
  const ctx = { active: true, observer, population: { actors, observer, config, visible: () => false,
    recycle(actor, at) { actor.agent.position = at; scheduler.spatial.set(actor.id, at.x, at.z, actor); } } };
  const start = performance.now();
  for (let frame = 0; frame < duration * hz; frame++) scheduler.tick(frame / hz, ctx);
  const end = performance.now();
  const stats = scheduler.stats();
  const running = traffic.stats();
  const decimals = value => Number(value.toFixed(5));
  const perFrame = value => decimals(value / (duration * hz));
  wanted.clear();
  ctx.active = false;
  const idleStart = performance.now();
  for (let frame = 0; frame < duration * hz; frame++) scheduler.tick(duration + frame / hz, ctx);
  const idle = performance.now() - idleStart;
  rows.push({ quality, cars: running.active, pedestrians: config.people, statistical: population.stats().statistical,
    crossings: running.completed, gridlockRecoveries: running.recoveries, laneChanges: running.laneChanges,
    traffic: perFrame(stats.tasks.traffic.ms), population: perFrame(stats.tasks.population.ms),
    wanted: perFrame(stats.tasks.wanted.ms), paths: perFrame(stats.pathMs), total: perFrame(end - start), idle: perFrame(idle) });
  traffic.dispose();
  population.dispose();
  scheduler.dispose();
}

console.log(JSON.stringify({ node: process.version, durationSeconds: duration, framesPerSecond: hz, units: 'ms per virtual frame', rows }, null, 2));
