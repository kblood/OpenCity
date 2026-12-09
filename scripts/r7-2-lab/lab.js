// R7-2 lane lab: the real-profile lane network drawn the way a street reads from a car (strips, kerbs, lane paint, stop lines,
// crosswalks, signal heads, stop and yield signs, parked cars from the parking strips), with the game's own traffic system
// driving AI cars over it and a keyboard-driven player car (a kinematic bicycle model: this lab has no physics engine; the AI
// brakes for the player through the same obstacle hook the game uses). Tiers apply the game's quality table (draw distance,
// shadows, pixel ratio) and the traffic tier (car count, update rates). Driven from scripts/r7-2-drive.mjs through window.__lab.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { analyseSection, buildStreet } from '../../src/vendor/extensions/world-layout/index.js';
import { createRealLaneGraph } from '../../src/game/city/real-graph.js';
import { REAL_SCALE } from '../../src/game/city/scale.js';
import { kerbSlots } from '../../src/game/parking/city-slots.js';
import { createSimulationScheduler } from '../../src/systems/scheduler/index.js';
import { createTrafficSystem, projectArc, sampleArc, signalOffset, signalPhase } from '../../src/systems/traffic/index.js';
import { QUALITY } from '../../src/game/quality.js';

const SKY = '#b7c9cd';
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.7;
scene.fog = new THREE.Fog(SKY, 60, 205);
const camera = new THREE.PerspectiveCamera(62, 1, 0.2, 260);
const hemisphere = new THREE.HemisphereLight('#e0eef0', '#8f7e68', 2.0);
const sun = new THREE.DirectionalLight('#fff0d6', 2.6);
sun.position.set(-60, 90, -40);
sun.shadow.mapSize.set(2048, 2048);
for (const k of ['left', 'right', 'top', 'bottom']) sun.shadow.camera[k] = k === 'left' || k === 'bottom' ? -70 : 70;
sun.shadow.camera.far = 260;
scene.add(hemisphere, sun, sun.target);

const city = createRealLaneGraph();
const { network } = city;
const dirOf = e => { const p = e.path, a = p.at(-2), b = p.at(-1), l = Math.hypot(b.x - a.x, b.z - a.z) || 1; return [(b.x - a.x) / l, (b.z - a.z) / l]; };
const hud = document.getElementById('hud');

// --- the road surface ------------------------------------------------------------------------------------------------
const HEIGHT = { sidewalk: 0.15, verge: 0.15, median: 0.15, bike: 0.002, parking: 0.002, lane: 0, turn: 0 };
const PAINT = { sidewalk: '#aaa69c', verge: '#5d7a47', median: '#6f8a52', bike: '#3f7d6e', parking: '#44474c', lane: '#37393d', turn: '#37393d' };
const positions = [], colors = [];
const color = new THREE.Color();
function flat(l, r, y, hex) {
  color.set(hex);
  for (let i = 0; i < l.length - 1; i++) {
    for (const [p] of [[l[i]], [l[i + 1]], [r[i + 1]], [l[i]], [r[i + 1]], [r[i]]]) { positions.push(p[0], y, p[1]); colors.push(color.r, color.g, color.b); }
  }
}
function wall(edge, y, hex) {
  color.set(hex);
  for (let i = 0; i < edge.length - 1; i++) {
    const a = edge[i], b = edge[i + 1];
    for (const [p, h] of [[a, 0], [b, 0], [b, y], [a, 0], [b, y], [a, y]]) { positions.push(p[0], h, p[1]); colors.push(color.r, color.g, color.b); }
  }
}
const sections = new Map();
const junctionById = new Map(city.laneGraph.intersections.map(i => [i.id, i]));
const halfKerb = new Map(Object.entries(REAL_SCALE.streets).map(([k, v]) => [k, analyseSection({ ...v, id: k }).kerbToKerb / 2]));
const RAISED = new Set(['sidewalk', 'verge', 'median', 'bike', 'parking']);
// Where a link's raised strips end at a junction: past the widest carriageway that crosses it, so they never cover that road.
function clearance(id) { const j = junctionById.get(id); return Math.max(0, ...(j?.classes ?? []).map(c => halfKerb.get(c) ?? 0)) + 0.4; }
for (const link of network.links) {
  if (!sections.has(link.class)) sections.set(link.class, { ...REAL_SCALE.streets[link.class], id: link.class });
  const full = buildStreet({ section: sections.get(link.class), line: link.line });
  const [a, b] = link.line, len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
  const c0 = Math.min(len / 2 - 0.5, Math.max(link.standStart, clearance(link.from))), c1 = Math.min(len / 2 - 0.5, Math.max(link.standEnd, clearance(link.to)));
  const trimmed = buildStreet({ section: sections.get(link.class), line: [[a[0] + ux * c0, a[1] + uz * c0], [b[0] - ux * c1, b[1] - uz * c1]] });
  full.strips.forEach((fs, i) => {
    const s = RAISED.has(fs.kind) ? trimmed.strips[i] : fs;
    const y = HEIGHT[s.kind] ?? 0;
    flat(s.edges.left, s.edges.right, y, PAINT[s.kind] ?? '#37393d');
    if (y > 0.05) for (const edge of [s.edges.left, s.edges.right]) wall(edge, y, '#b9b5ab');
  });
}
const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), new THREE.MeshStandardMaterial({ color: '#76865c', roughness: 1 }));
ground.rotation.x = -Math.PI / 2; ground.position.y = -0.03; ground.receiveShadow = true;
const roadGeometry = new THREE.BufferGeometry();
roadGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
roadGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
roadGeometry.computeVertexNormals();
const road = new THREE.Mesh(roadGeometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide }));
road.receiveShadow = true;
scene.add(ground, road);
for (const j of city.laneGraph.intersections) {
  const h = Math.max(2, ...j.classes.map(c => halfKerb.get(c) ?? 0));
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(h * 2, h * 2), new THREE.MeshStandardMaterial({ color: '#37393d', roughness: 0.92 }));
  pad.rotation.x = -Math.PI / 2; pad.position.set(j.x, 0.012, j.z); pad.receiveShadow = true; scene.add(pad);
}

// --- paint, crosswalks, signs ----------------------------------------------------------------------------------------
const unit = new THREE.BoxGeometry(1, 1, 1);
function instanced(list, hex, y = 0.03) {
  if (!list.length) return;
  const mesh = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.8 }), list.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  list.forEach(({ x, z, yaw, length, width, height = 0.025 }, i) => {
    q.setFromAxisAngle(up, yaw);
    m.compose(new THREE.Vector3(x, y + height / 2, z), q, new THREE.Vector3(width, height, length));
    mesh.setMatrixAt(i, m);
  });
  mesh.receiveShadow = true;
  scene.add(mesh);
}
const dashes = { white: [], yellow: [], edge: [] };
function paintLine(a, b, from, to, kind, dashed) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len, yaw = Math.atan2(ux, uz);
  const put = (s, e, k) => { const mid = (s + e) / 2; dashes[k].push({ x: a[0] + ux * mid, z: a[1] + uz * mid, yaw, length: e - s, width: 0.13 }); };
  if (!dashed) put(from, to, kind);
  else for (let s = from + 1; s < to - 3; s += 9) put(s, s + 3.2, kind);
}
for (const link of network.links) {
  if (link.line.length !== 2) continue;
  const info = analyseSection({ ...REAL_SCALE.streets[link.class], id: link.class });
  const street = buildStreet({ section: sections.get(link.class), line: link.line });
  const [a, b] = link.line;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
  const off = d => [[a[0] - uz * d, a[1] + ux * d], [b[0] - uz * d, b[1] + ux * d]];     // polylines go to the left at +d
  const from = link.standStart, to = len - link.standEnd;
  const strips = info.strips;
  for (let i = 0; i < strips.length; i++) {
    const s = strips[i], n = strips[i + 1];
    if (!n || s.kind === 'sidewalk' || s.kind === 'verge') continue;
    const shared = s.to;                                                    // the edge between strip i and i+1
    const [p, q] = off(-shared * -1 === shared ? shared : shared);
    const laneS = s.kind === 'lane' || s.kind === 'turn', laneN = n.kind === 'lane' || n.kind === 'turn';
    if (laneS && laneN) {
      const opposite = s.direction !== undefined && n.direction !== undefined && s.direction !== n.direction;
      if (opposite) { for (const d of [-0.1, 0.1]) { const [pp, qq] = off(shared + d); paintLine(pp, qq, from, to, 'yellow', false); } }
      else paintLine(p, q, from, to, s.kind === 'turn' || n.kind === 'turn' ? 'yellow' : 'white', true);
    } else if ((laneS && (n.kind === 'parking' || n.kind === 'bike')) || (s.kind === 'parking' && laneN) || (s.kind === 'bike' && laneN)) {
      paintLine(p, q, from, to, 'edge', n.kind === 'parking' || s.kind === 'parking');
    } else if (laneS && n.kind === 'median') {
      paintLine(p, q, from, to, 'yellow', false);
    } else if (s.kind === 'median' && laneN) {
      paintLine(p, q, from, to, 'yellow', false);
    }
  }
  void street;
}
instanced(dashes.white, '#e8e8e2'); instanced(dashes.edge, '#e8e8e2'); instanced(dashes.yellow, '#d9b52e');
const bars = [], zebra = [];
for (const e of city.laneGraph.edges) {
  if (e.kind !== 'lane') continue;
  const end = e.path.at(-1), [dx, dz] = dirOf(e);
  bars.push({ x: end.x - dx * 0.4, z: end.z - dz * 0.4, yaw: Math.atan2(dx, dz), length: 0.5, width: e.width * 0.92 });
}
const nodeOf = new Map(city.laneGraph.walk.nodes.map(n => [n.id, n]));
for (const e of city.laneGraph.walk.edges) {
  if (e.kind !== 'crossing') continue;
  const a = nodeOf.get(e.a), b = nodeOf.get(e.b);
  const len = Math.hypot(b.x - a.x, b.z - a.z), ux = (b.x - a.x) / len, uz = (b.z - a.z) / len;
  const span = Math.min(len, e.width), start = (len - span) / 2;
  for (let s = 0.5; s < span - 0.3; s += 1.0) {
    zebra.push({ x: a.x + ux * (start + s), z: a.z + uz * (start + s), yaw: Math.atan2(-uz, ux), length: 2.6, width: 0.5 });
  }
}
instanced(bars, '#e8e8e2', 0.03); instanced(zebra, '#e8e8e2', 0.03);

const poleMaterial = new THREE.MeshStandardMaterial({ color: '#3a3d42', roughness: 0.6 });
const lampMaterials = { red: new THREE.MeshStandardMaterial({ color: '#2a0505', emissive: '#ff2418', emissiveIntensity: 0 }),
  amber: new THREE.MeshStandardMaterial({ color: '#2a2005', emissive: '#ffb020', emissiveIntensity: 0 }),
  green: new THREE.MeshStandardMaterial({ color: '#052a0e', emissive: '#28ff60', emissiveIntensity: 0 }) };
const heads = [];
const byTo = new Map();
for (const e of city.laneGraph.edges) if (e.kind === 'lane') byTo.set(e.to, e);
const arms = new Map();        // intersection -> link -> approach lanes
for (const e of city.laneGraph.edges) {
  if (e.kind !== 'lane') continue;
  const toNode = city.laneGraph.nodes.find(n => n.id === e.to);
  const key = toNode.intersection;
  if (!arms.has(key)) arms.set(key, new Map());
  if (!arms.get(key).has(e.link)) arms.get(key).set(e.link, []);
  arms.get(key).get(e.link).push(e);
}
const inter = new Map(city.laneGraph.intersections.map(i => [i.id, i]));
for (const [id, links] of arms) {
  const j = inter.get(id);
  if (j.arms < 3) continue;
  for (const lanes of links.values()) {
    const outer = lanes.reduce((p, q) => q.laneIndex > p.laneIndex ? q : p);
    const end = outer.path.at(-1), [dx, dz] = dirOf(outer);
    const info = analyseSection({ ...REAL_SCALE.streets[outer.class], id: outer.class });
    const strips = info.strips.filter(s => s.kind === 'parking' || s.kind === 'bike');
    const edge = outer.width / 2 + strips.reduce((sum, s) => sum + s.width, 0) + 0.9;
    const px = end.x - dz * -edge * -1 * 1 + 0, pz = end.z + dx * edge;
    const group = new THREE.Group();
    group.position.set(end.x + (-dz) * edge, 0, end.z + dx * edge);
    void px; void pz;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, j.mode === 'signal' ? 4.6 : 2.3, 8), poleMaterial);
    pole.position.y = j.mode === 'signal' ? 2.3 : 1.15; pole.castShadow = true; group.add(pole);
    if (j.mode === 'signal') {
      const housing = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.15, 0.36), new THREE.MeshStandardMaterial({ color: '#16181b' }));
      housing.position.set(0, 4.35, 0); group.add(housing);
      const lamps = {};
      for (const [k, y] of [['red', 4.7], ['amber', 4.35], ['green', 4.0]]) {
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), lampMaterials.red);
        lamp.position.set(0, y, 0.19); group.add(lamp); lamps[k] = lamp;
      }
      heads.push({ intersection: j, axis: outer.axis, lamps });
    } else {
      const sign = j.mode === 'stop'
        ? new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.05, 8), new THREE.MeshStandardMaterial({ color: '#c4161c', roughness: 0.5 }))
        : new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.05, 3), new THREE.MeshStandardMaterial({ color: '#f1d13a', roughness: 0.5 }));
      sign.rotation.x = Math.PI / 2; if (j.mode === 'yield') sign.rotation.z = Math.PI;
      sign.position.y = 2.2; group.add(sign);
    }
    // face the oncoming driver: the head's front looks back along the lane
    group.rotation.y = Math.atan2(-dx, -dz);
    scene.add(group);
  }
}
function setLamp(head, state) {
  for (const k of ['red', 'amber', 'green']) head.lamps[k].material = state === k ? lampMaterials[k] : poleMaterial;
}
for (const k of ['red', 'amber', 'green']) lampMaterials[k].emissiveIntensity = 2.2;

// --- cars --------------------------------------------------------------------------------------------------------------
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const templates = [];
async function loadCars() {
  for (const name of ['aster_sedan', 'mote_hatch', 'halden_suv', 'vireo_coupe']) {
    try { templates.push((await loader.loadAsync(`/vehicle-assets/${name}.glb`)).scene); } catch (error) { console.warn('car model failed', name, error.message); }
  }
}
function carMesh(index, tint) {
  const group = new THREE.Group();
  if (templates.length) {
    const car = templates[index % templates.length].clone(true);
    car.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.add(car);
  } else {
    const paint = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.4, metalness: 0.4 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.75, 4.6), paint); body.position.y = 0.65;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 2.3), paint); cabin.position.set(0, 1.3, -0.2);
    for (const m of [body, cabin]) { m.castShadow = true; group.add(m); }
  }
  return group;
}
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
// parked cars from the parking strips (one in three slots)
function addParked() {
  const slots = kerbSlots(city).filter(s => hash(s.id) % 3 === 0);
  const tints = ['#7a8793', '#a33a30', '#2f4a6b', '#d0d0cc', '#46503f', '#8a6e3b'];
  const mesh = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.3 }), slots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  slots.forEach((s, i) => {
    q.setFromAxisAngle(up, s.yaw);
    m.compose(new THREE.Vector3(s.position[0], 0.72, s.position[2]), q, new THREE.Vector3(1.85, 1.35, 4.5));
    mesh.setMatrixAt(i, m); mesh.setColorAt(i, color.set(tints[hash(s.id + 'c') % tints.length]));
  });
  mesh.castShadow = true;
  scene.add(mesh);
  return slots.length;
}

// --- traffic, player ---------------------------------------------------------------------------------------------------
const view = new THREE.Frustum(), probe = new THREE.Vector3(), viewMatrix = new THREE.Matrix4();
const scheduler = createSimulationScheduler();
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }
const traffic = createTrafficSystem({ graph: city.laneGraph, scheduler, random: rng(Number(new URLSearchParams(location.search).get('seed') ?? 7)), parallelSpacing: 0,
  adapter: { visible: pose => view.containsPoint(probe.set(pose.x, 1, pose.z)) && Math.hypot(pose.x - player.x, pose.z - player.z) < scene.fog.far } });
const byId = traffic.network.byId;
const player = { x: 0, z: 40, yaw: Math.PI, speed: 0, steer: 0, mesh: null, id: 'player' };
const keys = new Set();
addEventListener('keydown', e => keys.add(e.code));
addEventListener('keyup', e => keys.delete(e.code));
const cars = new Map();
const state = { tier: 'HIGH', time: 0, frames: 0, parked: 0, lane: null, ready: false };

function stepPlayer(dt) {
  const throttle = keys.has('KeyW') || keys.has('ArrowUp'), brake = keys.has('KeyS') || keys.has('ArrowDown');
  const left = keys.has('KeyA') || keys.has('ArrowLeft'), right = keys.has('KeyD') || keys.has('ArrowRight');
  if (throttle) player.speed += (player.speed < 0 ? 14 : 6.5) * dt;
  else if (brake) player.speed -= (player.speed > 0.3 ? 15 : 5) * dt;
  else player.speed -= Math.sign(player.speed) * Math.min(Math.abs(player.speed), 2.2 * dt);
  if (keys.has('Space')) player.speed -= Math.sign(player.speed) * Math.min(Math.abs(player.speed), 20 * dt);
  player.speed = Math.max(-6, Math.min(26, player.speed));
  const target = ((left ? 1 : 0) - (right ? 1 : 0)) * 0.52 / (1 + Math.abs(player.speed) / 9);
  player.steer += (target - player.steer) * Math.min(1, dt * 9);
  player.yaw += player.speed * Math.tan(player.steer) / 2.8 * dt;
  player.x += Math.sin(player.yaw) * player.speed * dt;
  player.z += Math.cos(player.yaw) * player.speed * dt;
  scheduler.spatial.set('player', player.x, player.z, { kind: 'player', obstacle: true, id: 'player', pose: { x: player.x, z: player.z, yaw: player.yaw } });
}

function syncCars() {
  const alive = new Set();
  for (const car of traffic.cars) {
    alive.add(car.id);
    let mesh = cars.get(car.id);
    if (!mesh) { mesh = carMesh(hash(car.id), '#8a1f2b'); scene.add(mesh); cars.set(car.id, mesh); }
    mesh.position.set(car.pose.x, 0, car.pose.z);
    mesh.rotation.y = car.pose.yaw;
  }
  for (const [id, mesh] of cars) if (!alive.has(id)) { mesh.removeFromParent(); cars.delete(id); }
}

function lightState(head, now) {
  const phase = signalPhase(now, signalOffset(head.intersection));
  if (phase.green && (phase.green === head.axis || phase.green.startsWith(`${head.axis}:`))) return phase.green === head.axis ? 'green' : 'green';
  const before = signalPhase(now - 1.1, signalOffset(head.intersection));
  if (!phase.green && before.green && (before.green === head.axis || before.green.startsWith(`${head.axis}:`))) return 'amber';
  return 'red';
}


// Observations of the AI: lane and turn at every connector entry, and signal obedience (a car entering a signal junction on a group that is not green).
const seen = new Map(), entries = [], violations = [];
function track() {
  for (const car of traffic.cars) {
    const edge = byId.get(car.edge), before = seen.get(car.id);
    if (before === car.edge) continue;
    seen.set(car.id, car.edge);
    if (edge.kind !== 'connector') continue;
    const from = before ? byId.get(before) : null;
    const j = traffic.network.intersections.get(edge.intersection);
    const row = { car: car.id, t: +state.time.toFixed(1), junction: edge.intersection, mode: j.mode, turn: edge.turn, fromLane: from?.laneIndex ?? null, lanes: from?.lanes ?? null,
      cls: from?.class ?? null, speed: +car.speed.toFixed(1) };
    entries.push(row);
    if (j.mode === 'signal' && car.speed > 1) {
      const phase = signalPhase(state.time, signalOffset(j));
      if (phase.green !== edge.group && signalPhase(state.time - 1, signalOffset(j)).green !== edge.group) violations.push({ ...row, green: phase.green, group: edge.group });
    }
  }
}

let playerMesh = null;
function nearestLane() {
  const lane = traffic.nearestLane({ x: player.x, z: player.z });
  if (!lane) return null;
  const p = projectArc(lane, { x: player.x, z: player.z });
  return { d: p.distance, lane, t: p.s / lane.length };
}
function updateHud() {
  const near = nearestLane();
  const kmh = Math.round(Math.abs(player.speed) * 3.6);
  const next = near ? inter.get(city.laneGraph.nodes.find(n => n.id === near.lane.to)?.intersection) : null;
  state.lane = near && near.d < 9 ? { id: near.lane.id, laneIndex: near.lane.laneIndex, lanes: near.lane.lanes, cls: near.lane.class, next: next?.mode ?? null, distance: near.lane.length * (1 - near.t) } : null;
  hud.textContent = `${state.tier}  ${kmh} km/h\n${state.lane ? `${state.lane.cls} lane ${state.lane.laneIndex + 1} of ${state.lane.lanes}` : 'off the road'}\n${next && state.lane ? `next junction: ${next.mode} (${Math.round(state.lane.distance)} m)` : ''}`;
}

const chase = { x: 0, y: 3.4, z: 0, init: false };
function placeCamera(dt) {
  const fx = Math.sin(player.yaw), fz = Math.cos(player.yaw);
  const tx = player.x - fx * 8.6, tz = player.z - fz * 8.6;
  const k = chase.init ? Math.min(1, dt * 5) : 1;
  chase.x += (tx - chase.x) * k; chase.z += (tz - chase.z) * k; chase.init = true;
  camera.position.set(chase.x, 3.5, chase.z);
  camera.lookAt(player.x + fx * 7, 1.4, player.z + fz * 7);
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  state.time += dt;
  state.frames++;
  stepPlayer(dt);
  viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); view.setFromProjectionMatrix(viewMatrix);
  scheduler.tick(state.time, { active: true, observer: { x: player.x, z: player.z, y: 0 }, ambient: true, density: 1 });
  syncCars();
  track();
  for (const head of heads) setLamp(head, lightState(head, state.time));
  if (playerMesh) { playerMesh.position.set(player.x, 0, player.z); playerMesh.rotation.y = player.yaw; }
  placeCamera(dt);
  sun.target.position.set(player.x, 0, player.z); sun.position.set(player.x - 50, 80, player.z - 35);
  if (state.frames % 6 === 0) updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

function setTier(tier) {
  const q = QUALITY[tier];
  state.tier = tier;
  renderer.shadowMap.enabled = q.shadows;
  sun.castShadow = q.shadows;
  scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  renderer.setPixelRatio(Math.min(q.pixels, 1.6));
  scene.fog.far = q.distance; scene.fog.near = q.distance * 0.35;
  camera.far = q.distance + 30; camera.updateProjectionMatrix();
  traffic.setQuality(tier);
}

function plan(fromLane, toLane) {
  const route = traffic.network.route(fromLane, toLane);
  if (!route) return null;
  const points = [];
  for (const id of route) {
    const edge = byId.get(id);
    for (let s = 0; s < edge.length; s += 2) { const p = sampleArc(edge, s); points.push({ x: p.x, z: p.z, edge: id, kind: edge.kind }); }
  }
  return { route, points };
}
function signalFor(connectorId) {
  const edge = byId.get(connectorId);
  const j = traffic.network.intersections.get(edge.intersection);
  if (j.mode !== 'signal') return { mode: j.mode, green: true };
  const phase = signalPhase(state.time, signalOffset(j));
  return { mode: 'signal', green: phase.green === edge.group, phase: phase.green };
}

await loadCars();
state.parked = addParked();
playerMesh = carMesh(2, '#e8541c');
scene.add(playerMesh);
setTier('HIGH');
window.__lab = {
  state, init(w, h) { renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); requestAnimationFrame(frame); state.ready = true; },
  setTier,
  player: () => ({ x: player.x, z: player.z, yaw: player.yaw, speed: player.speed }),
  teleport({ x, z, yaw, speed = 0 }) { Object.assign(player, { x, z, yaw, speed, steer: 0 }); chase.init = false; },
  teleportToLane(laneId, s, speed = 0) {
    const lane = byId.get(laneId), p = sampleArc(lane, s);
    Object.assign(player, { x: p.x, z: p.z, yaw: p.yaw, speed, steer: 0 }); chase.init = false;
  },
  junctions: () => city.laneGraph.intersections.map(({ id, x, z, mode, classes, arms }) => ({ id, x, z, mode, classes, arms })),
  lanes: () => traffic.network.lanes.map(l => ({ id: l.id, street: l.street, link: l.link, class: l.class, laneIndex: l.laneIndex, lanes: l.lanes,
    length: l.length, dir: l.direction, a: [l.a.x, l.a.z], b: [l.b.x, l.b.z], to: l.to })),
  connectors: () => [...byId.values()].filter(e => e.kind === 'connector').map(e => ({ id: e.id, turn: e.turn, intersection: e.intersection, fromLane: e.fromLane, toLane: e.toLane,
    incoming: e.incoming, outgoing: e.outgoing, group: e.group })),
  cars: () => [...traffic.cars].map(c => { const e = byId.get(c.edge); return { id: c.id, edge: c.edge, kind: e.kind, laneIndex: e.laneIndex ?? null, lanes: e.lanes ?? null,
    turn: e.turn ?? null, speed: c.speed, x: c.pose.x, z: c.pose.z, yaw: c.pose.yaw, intersection: e.intersection ?? null }; }),
  plan, signalFor,
  scenarios() {
    const lanes = traffic.network.lanes;
    const nodeJ = new Map(city.laneGraph.nodes.map(n => [n.id, n.intersection]));
    const approach = (jid, axis) => lanes.filter(l => nodeJ.get(l.to) === jid && l.axis === axis);
    const leave = (jid, axis, sign) => lanes.filter(l => nodeJ.get(l.from) === jid && l.axis === axis && l.sign === sign);
    const out = [];
    // arterial/arterial signal at the origin: east along arterial.ew (axis x, sign +)
    const east = approach('j:0:0', 'x').filter(l => l.sign > 0);
    const outer = east.reduce((a, b) => (a.laneIndex > b.laneIndex ? a : b), east[0]);
    const inner = east.reduce((a, b) => (a.laneIndex < b.laneIndex ? a : b), east[0]);
    const pick = (list, outerMost) => list.reduce((a, b) => ((b.laneIndex > a.laneIndex) === outerMost ? b : a), list[0]);
    const onward = pick(leave('j:0:0', 'x', 1), false), south = pick(leave('j:0:0', 'z', 1), true), north = pick(leave('j:0:0', 'z', -1), false);
    if (outer && onward) out.push({ name: 'signal-straight', from: inner.id, to: onward.id });
    if (outer && south) out.push({ name: 'signal-right', from: outer.id, to: south.id });
    if (inner && north) out.push({ name: 'signal-left', from: inner.id, to: north.id });
    // an all-way stop and a yield: first junctions of those kinds with two or more arms
    for (const mode of ['stop', 'yield']) {
      const j = city.laneGraph.intersections.find(i => i.mode === mode && i.arms >= 3);
      if (!j) continue;
      const inc = lanes.filter(l => nodeJ.get(l.to) === j.id);
      for (const from of inc) {
        const goal = lanes.find(l => nodeJ.get(l.from) === j.id && traffic.network.route(from.id, l.id)?.length === 3);
        if (goal) { out.push({ name: `${mode}-straight`, from: from.id, to: goal.id }); break; }
      }
    }
    return out;
  },
  start(sc) {
    const lane = byId.get(sc.from);
    const s = Math.max(0, lane.length - 95);
    const p = sampleArc(lane, s);
    Object.assign(player, { x: p.x, z: p.z, yaw: p.yaw, speed: 0, steer: 0 }); chase.init = false;
  },
  entries: () => entries, violations: () => violations,

  hudState: () => state.lane,
  stats: () => ({ ...traffic.stats(), time: state.time, parked: state.parked, frames: state.frames }),
  renderInfo: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
};
