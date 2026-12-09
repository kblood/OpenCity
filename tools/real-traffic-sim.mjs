// R7-2: headless traffic run on the real-profile lane graph. Cars spawn around an observer, drive their routes and obey the
// control kind of every junction; the run counts junction entries by kind, red-light and stop-sign violations, the lane each
// car held on approach for its turn, and the lanes used per class.
//   node tools/real-traffic-sim.mjs [--seconds 240] [--seed 7] [--observer 0,0] [--json]
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createRealLaneGraph } from '../src/game/city/real-graph.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTrafficSystem, signalOffset, signalPhase } from '../src/systems/traffic/index.js';

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }

export function runRealTraffic({ seconds = 240, seed = 7, observer = { x: 0, z: 0 }, city = createRealLaneGraph() } = {}) {
  const scheduler = createSimulationScheduler();
  const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: rng(seed), parallelSpacing: 0, groupedJunctions: true, adapter: { visible: pose => Math.hypot(pose.x - observer.x, pose.z - observer.z) < 60 } });
  const byId = traffic.network.byId;
  const report = { seconds, entries: { signal: 0, stop: 0, yield: 0 }, redLight: 0, rolledStop: 0, turnLane: { ok: 0, bad: 0 }, lanesUsed: {}, carsSeen: new Set(),
    stoppedAtStop: 0, minSpeedBeforeStop: [], maxCars: 0 };
  const context = { active: true, observer, ambient: true, density: 1 };
  const last = new Map(), approachSpeed = new Map();
  for (let step = 0; step <= seconds * 20; step++) {
    const now = step / 20;
    scheduler.tick(now, context);
    let live = 0;
    for (const car of traffic.cars) {
      live++;
      report.carsSeen.add(car.id);
      const edge = byId.get(car.edge);
      if (edge.kind === 'lane') {
        const room = edge.length - car.s;
        const slot = approachSpeed.get(car.id);
        if (room < 7) approachSpeed.set(car.id, Math.min(slot ?? Infinity, car.speed));
        const key = `${edge.class}:${edge.laneIndex}/${edge.lanes}`;
        if (car.s < 1 && last.get(car.id) !== edge.id) report.lanesUsed[key] = (report.lanesUsed[key] ?? 0) + 1;
      }
      const before = last.get(car.id);
      if (edge.kind === 'connector' && before !== edge.id && car.route[0] === edge.id) {
        const inter = traffic.network.intersections.get(edge.intersection);
        report.entries[inter.mode]++;
        if (inter.mode === 'signal') {
          const phase = signalPhase(now, signalOffset(inter, traffic.planOf(inter)), traffic.planOf(inter));
          // A car that was committed on green may clear the junction through the all-red interval: only an entry on a group that was not
          // green in the two seconds before counts as running the light.
          const was = [0.8, 1.6, 2.4].some(back => signalPhase(now - back, signalOffset(inter, traffic.planOf(inter)), traffic.planOf(inter)).green === edge.group);
          if (phase.green !== edge.group && !was && car.role === 'civilian') report.redLight++;
        } else if (inter.mode === 'stop') {
          const slow = approachSpeed.get(car.id) ?? 99;
          report.minSpeedBeforeStop.push(slow);
          if (slow > 1.5) report.rolledStop++; else report.stoppedAtStop++;
        }
        if ((edge.turn === 'left' && edge.fromLane !== 0) || (edge.turn === 'right' && edge.fromLane !== byId.get(edge.incoming).lanes - 1 && byId.get(edge.incoming).lanes > 1)) report.turnLane.bad++;
        else report.turnLane.ok++;
        approachSpeed.delete(car.id);
      }
      last.set(car.id, edge.id);
    }
    report.maxCars = Math.max(report.maxCars, live);
  }
  report.carsSeen = report.carsSeen.size;
  report.stats = traffic.stats();
  traffic.dispose();
  scheduler.dispose();
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { seconds: { type: 'string', default: '240' }, seed: { type: 'string', default: '7' }, observer: { type: 'string', default: '0,0' } } });
  const [x, z] = values.observer.split(',').map(Number);
  const out = runRealTraffic({ seconds: Number(values.seconds), seed: Number(values.seed), observer: { x, z } });
  delete out.minSpeedBeforeStop;
  console.log(JSON.stringify(out, null, 1));
}
