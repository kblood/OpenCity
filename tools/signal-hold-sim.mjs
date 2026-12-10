// SIG-1: offline measure of how long a player is held at signals in ?world=real. The player is an ambient car that ignores signals
// (a reckless car in the traffic system: it still queues behind other cars), put on the nearest long lane to a district centre after
// 60 s of ambient traffic, with the stopped cars within 15 m ahead cleared (traffic.clearAhead, as when the player takes a car).
// Held = speed under 1 m/s, the fraction of the first `seconds` of the drive (the browser script's measure).
//   node tools/signal-hold-sim.mjs [--control actuated|fixed] [--district downtown] [--seconds 45] [--seeds 12] [--json]
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { REAL_FRAME, generateRealCity } from '../src/game/city/real-city.js';
import { createSimulationScheduler } from '../src/systems/scheduler/index.js';
import { createTrafficSystem, greenWave } from '../src/systems/traffic/index.js';
import { REAL_TRAFFIC_WEIGHTS } from '../src/game/city/scale.js';

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }

export const realGraph = () => generateRealCity({ buildings: false, world: false, water: false });

/** The district's centre, and the sidewalk spawn nearest it: where the browser script teleports the player (scripts/r7-7a-player.mjs `spotFor`). */
export function districtSpot(city, id) {
  // 'x,z' or 'x,z,class': an arbitrary start (the arterials have no district), optionally the lane class to start on
  if (/^-?\d/.test(id)) { const [x, z, lane] = id.split(','); return { x: +x, z: +z, px: +x, pz: +z, laneClass: lane }; }
  const d = REAL_FRAME.districts.find(item => item.id === id);
  const xs = d.polygon.map(p => p[0]), zs = d.polygon.map(p => p[1]);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, z = (Math.min(...zs) + Math.max(...zs)) / 2;
  const best = city.spawns.sidewalks.reduce((a, b) => Math.hypot(a.position[0] - x, a.position[2] - z) < Math.hypot(b.position[0] - x, b.position[2] - z) ? a : b);
  return { x, z, px: best.position[0], pz: best.position[2] };
}

/** The player's start lanes. The first is the lane the browser script drives (nearest long lane to the spot, 30% along); the rest are the next nearest. */
export function startLanes(city, spot, count = 4) {
  return city.laneGraph.edges.filter(e => e.kind === 'lane' && e.path?.length >= 2 && (!spot.laneClass || e.class === spot.laneClass)).map(e => {
    const a = e.path[0], z = e.path.at(-1), length = Math.hypot(z.x - a.x, z.z - a.z);
    const x = a.x + (z.x - a.x) * 0.3, y = a.z + (z.z - a.z) * 0.3;
    return { id: e.id, length, d: Math.hypot(x - spot.px, y - spot.pz) };
  }).filter(e => e.length >= 90).sort((a, b) => a.d - b.d).slice(0, count);
}

function routeFrom(network, laneId, metres = 900) {
  const out = [laneId];
  let edge = network.byId.get(laneId), length = edge.length;
  while (length < metres) {
    const options = edge.next.map(id => network.byId.get(id)).filter(item => !item.uTurn);
    const pick = options.find(item => item.turn === 'straight') ?? options.find(item => item.turn === 'right') ?? options[0];
    if (!pick) break;
    out.push(pick.id);
    const lane = network.byId.get(pick.next[0]);
    if (!lane) break;
    out.push(lane.id);
    length += pick.length + lane.length;
    edge = lane;
  }
  return out;
}

export function runHold({ control = 'actuated', district = 'downtown', seconds = 45, warm = 60, seed = 1, lane = 0, quality = 'MEDIUM', graph = realGraph(), signals, grouped } = {}) {
  const spot = districtSpot(graph, district);
  const start = startLanes(graph, spot)[lane];
  const scheduler = createSimulationScheduler({ clock: () => 0 });
  const observer = { x: spot.px, z: spot.pz, y: 0 };
  const traffic = createTrafficSystem({ graph: graph.laneGraph, scheduler, random: rng(seed), parallelSpacing: 0, groupedJunctions: true, classWeights: REAL_TRAFFIC_WEIGHTS,
    signalControl: control, signals, ...(grouped === undefined ? {} : { unsignalledGroups: grouped }), adapter: { visible: pose => Math.hypot(pose.x - observer.x, pose.z - observer.z) < 60 } });
  traffic.setQuality(quality);
  const context = { active: true, observer, ambient: true, density: 1 };
  const total = warm + seconds;
  let player = null, held = 0, samples = 0, travelled = 0, last = null, stopped = 0;
  const speeds = [];
  for (let step = 0; step <= total * 20; step++) {
    const now = step / 20;
    if (now >= warm && !player) {
      const lane0 = traffic.network.byId.get(start.id);
      const route = routeFrom(traffic.network, start.id);
      player = traffic.spawn(start.id, lane0.length * 0.3, { speed: 0, route });
      if (!player) throw new Error(`no player car on ${start.id}`);
      traffic.setCriminal(player.id, { pace: 0.95 });
      player.criminal.reckless = true;
      traffic.clearAhead({ x: player.pose.x, z: player.pose.z }, player.pose.yaw, 15);
      observer.x = player.pose.x; observer.z = player.pose.z;
    }
    if (player && cars(traffic).has(player.id)) {
      observer.x = player.pose.x; observer.z = player.pose.z;
    }
    scheduler.tick(now, context);
    if (player && now >= warm) {
      if (!traffic.get(player.id)) break;
      samples++;
      if (player.speed < 1) held++;
      speeds.push(player.speed);
      if (last) travelled += Math.hypot(player.pose.x - last.x, player.pose.z - last.z);
      last = { x: player.pose.x, z: player.pose.z };
    }
  }
  const stats = traffic.stats();
  traffic.dispose();
  scheduler.dispose();
  return { control, district, seed, lane, held: samples ? held / samples : null, travelled: +travelled.toFixed(0), mean: +(speeds.reduce((a, b) => a + b, 0) / Math.max(1, speeds.length)).toFixed(2), completed: stats.completed };
}
const cars = traffic => new Set([...traffic.cars].map(car => car.id));

export function holdTable({ control, district, seconds, seeds, lanes = 4, warm, quality, graph = realGraph(), signals, grouped }) {
  const runs = [];
  for (let seed = 1; seed <= seeds; seed++) for (let lane = 0; lane < lanes; lane++) {
    runs.push(runHold({ control, district, seconds, seed: seed * 7 + lane, lane, warm, quality, graph, signals, grouped }));
  }
  const valid = runs.filter(run => run.held !== null);
  const mean = valid.reduce((sum, run) => sum + run.held, 0) / Math.max(1, valid.length);
  const sorted = valid.map(run => run.held).sort((a, b) => a - b);
  return { control, district, seconds, runs: valid.length, mean: +mean.toFixed(3), median: +(sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(3),
    p90: +(sorted[Math.floor(sorted.length * 0.9)] ?? 0).toFixed(3), mph: +(valid.reduce((s, r) => s + r.mean, 0) / Math.max(1, valid.length)).toFixed(2), detail: runs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { control: { type: 'string', default: 'actuated' }, district: { type: 'string', default: 'downtown' },
    seconds: { type: 'string', default: '45' }, seeds: { type: 'string', default: '12' }, lanes: { type: 'string', default: '4' }, warm: { type: 'string', default: '10' }, quality: { type: 'string', default: 'MEDIUM' }, wave: { type: 'boolean' }, 'no-grouped': { type: 'boolean' }, json: { type: 'boolean' } } });
  const table = holdTable({ control: values.control, district: values.district, seconds: Number(values.seconds), seeds: Number(values.seeds), lanes: Number(values.lanes), warm: Number(values.warm), quality: values.quality.toUpperCase(), signals: values.wave ? { coordination: greenWave() } : undefined, grouped: values['no-grouped'] ? false : undefined });
  if (!values.json) delete table.detail;
  console.log(JSON.stringify(table, null, values.json ? 1 : 0));
}
