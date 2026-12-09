// R6 target A/B: the workload in three.js (WebGL2) + rapier.js (Rapier 0.36 compiled to WASM), the OpenCity stack.
// URL params: seconds (sim seconds, default 60), warm (sim seconds before measuring, default 3), report (POST url),
// label. Posts first-frame, warm and done events; window.__r6 holds live state for puppeteer polling.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import * as W from './workload.js';

const params = new URLSearchParams(location.search);
const simSeconds = Number(params.get('seconds') ?? 60);
const warmSeconds = Number(params.get('warm') ?? 3);
const reportUrl = params.get('report');
const label = params.get('label') ?? 'web';
const epoch = () => performance.timeOrigin + performance.now();
const state = { label, phase: 'boot', simTime: 0, frames: 0, done: false, results: null };
window.__r6 = state;

function post(event, data = {}) {
  if (!reportUrl) return Promise.resolve();
  return fetch(reportUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, label, epochMs: epoch(), ...data }) }).catch(() => {});
}

function stats(values) {
  if (!values.length) return null;
  const s = Float64Array.from(values).sort();
  const q = p => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
  return { n: s.length, mean: s.reduce((a, b) => a + b, 0) / s.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: s[s.length - 1] };
}

function geometryOf(builder) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(builder.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(builder.nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(builder.col, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(builder.idx), 1));
  return g;
}

async function main() {
  const bootStart = epoch();
  await RAPIER.init();
  const world0 = W.generate(W.SEED);

  // ------------------------------------------------------------------ renderer and scene
  const canvas = document.getElementById('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(W.WIDTH, W.HEIGHT, false);
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const glRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');

  const scene = new THREE.Scene();
  scene.background = new THREE.Color().setRGB(...W.SKY, THREE.LinearSRGBColorSpace);
  // three's Lambert divides by pi (physically based lights), so pi intensity matches the native shader's plain N.L.
  scene.add(new THREE.AmbientLight(new THREE.Color().setRGB(...W.AMBIENT, THREE.LinearSRGBColorSpace), Math.PI));
  const sun = new THREE.DirectionalLight(new THREE.Color().setRGB(...W.SUN, THREE.LinearSRGBColorSpace), Math.PI);
  sun.position.set(...W.SUN_DIR);
  scene.add(sun);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const camera = new THREE.PerspectiveCamera(60, W.WIDTH / W.HEIGHT, 0.5, 2000);

  const statics = [];
  const addStatic = object => { object.frustumCulled = false; object.matrixAutoUpdate = false; object.updateMatrix(); scene.add(object); statics.push(object); };
  const archetypes = Array.from({ length: W.ARCHETYPES }, (_, k) => geometryOf(W.archetypeMesh(k)));
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  const color = new THREE.Color();
  for (let c = 0; c < W.CHUNKS * W.CHUNKS; c += 1) {
    for (let k = 0; k < W.ARCHETYPES; k += 1) {
      const list = world0.buildings.filter(b => b.chunk === c && b.arche === k);
      const mesh = new THREE.InstancedMesh(archetypes[k], material, list.length);
      list.forEach((b, i) => {
        mesh.setMatrixAt(i, m4.compose(v.set(b.x, 0, b.z), q.identity(), sc.set(b.w, b.h, b.d)));
        mesh.setColorAt(i, color.setRGB(...b.color, THREE.LinearSRGBColorSpace));
      });
      addStatic(mesh);
    }
    addStatic(new THREE.Mesh(geometryOf(W.roadMesh(c)), material));
    addStatic(new THREE.Mesh(geometryOf(W.pavementMesh(c)), material));
  }
  addStatic(new THREE.Mesh(geometryOf(W.groundMesh()), material));
  const dynamic = (builder, count) => {
    const mesh = new THREE.InstancedMesh(geometryOf(builder), material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  };
  const chassisMesh = dynamic(W.chassisMesh(), W.N_PHYS);
  const wheelMesh = dynamic(W.wheelMesh(), W.N_PHYS * 4);
  const trafficBody = dynamic(W.trafficBodyMesh(), W.N_TRAFFIC);
  const trafficCabin = dynamic(W.trafficCabinMesh(), W.N_TRAFFIC);
  const walkerBody = dynamic(W.walkerBodyMesh(), W.N_WALKERS);
  const walkerHead = dynamic(W.walkerHeadMesh(), W.N_WALKERS);
  world0.cars.forEach((car, i) => chassisMesh.setColorAt(i, color.setRGB(...car.color, THREE.LinearSRGBColorSpace)));
  for (let i = 0; i < W.N_PHYS * 4; i += 1) wheelMesh.setColorAt(i, color.setRGB(1, 1, 1));
  world0.traffic.forEach((car, i) => { trafficBody.setColorAt(i, color.setRGB(...car.color, THREE.LinearSRGBColorSpace)); trafficCabin.setColorAt(i, color.setRGB(1, 1, 1)); });
  for (let i = 0; i < W.N_WALKERS; i += 1) {
    walkerBody.setColorAt(i, color.setRGB(...W.CAR_COLORS[i % 6], THREE.LinearSRGBColorSpace));
    walkerHead.setColorAt(i, color.setRGB(1, 1, 1));
  }

  // ------------------------------------------------------------------ physics
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = W.STEP;
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(400, 0.5, 400).setTranslation(0, -0.5, 0), ground);
  for (let c = 0; c < W.CHUNKS * W.CHUNKS; c += 1) {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const b of world0.buildings) {
      if (b.chunk !== c) continue;
      world.createCollider(RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2).setTranslation(b.x, b.h / 2, b.z), body);
    }
  }
  const yawQuat = yaw => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
  const side3 = W.BLOCK + 6;
  const cars = world0.cars.map(car => {
    const [x, z, dx, dz] = W.loopPoint(car.block, 3, car.s0);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 1.0, z).setRotation(yawQuat(Math.atan2(-dz, dx))));
    world.createCollider(RAPIER.ColliderDesc.cuboid(...W.CHASSIS_HALF).setDensity(200), body);
    const vc = world.createVehicleController(body);
    for (const [wx, wz] of [[1.3, -0.8], [1.3, 0.8], [-1.3, -0.8], [-1.3, 0.8]]) {
      vc.addWheel({ x: wx, y: -0.15, z: wz }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, 0.3, W.WHEEL_RADIUS);
    }
    for (let i = 0; i < 4; i += 1) {
      vc.setWheelSuspensionStiffness(i, 30);
      vc.setWheelSuspensionCompression(i, 4.4);
      vc.setWheelSuspensionRelaxation(i, 2.3);
      vc.setWheelMaxSuspensionForce(i, 100000);
      vc.setWheelFrictionSlip(i, 2.5);
    }
    return { ...car, body, vc, corner: Math.floor((car.s0 % (4 * side3)) / side3), distance: 0 };
  });
  const traffic = world0.traffic.map(car => {
    const [x, z, dx, dz] = W.loopPoint(car.block, 3, car.s0);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, 0.75, z).setRotation(yawQuat(Math.atan2(-dz, dx))));
    world.createCollider(RAPIER.ColliderDesc.cuboid(2.0, 0.6, 0.9), body);
    return { ...car, body, s: car.s0 };
  });
  const walkers = W.createWalkers(world0.walkers);

  function driveCar(car) {
    const p = car.body.translation();
    const r = car.body.rotation();
    // Forward is chassis +x: rotate (1,0,0) by r.
    const fx = 1 - 2 * (r.y * r.y + r.z * r.z);
    const fz = 2 * (r.x * r.z - r.w * r.y);
    const [cx, cz] = W.loopCorner(car.block, 3, car.corner);
    let tx = cx - p.x;
    let tz = cz - p.z;
    const dist = Math.hypot(tx, tz);
    if (dist < 7) car.corner = (car.corner + 1) % 4;
    const cross = fz * tx - fx * tz;
    const dot = fx * tx + fz * tz;
    const steer = Math.max(-0.5, Math.min(0.5, Math.atan2(cross, dot)));
    const lv = car.body.linvel();
    const speed = lv.x * fx + lv.z * fz;
    const target = dist < 15 ? Math.min(car.cruise, 5) : car.cruise;
    const force = Math.max(-1500, Math.min(2500, 600 * (target - speed)));
    car.vc.setWheelSteering(0, steer);
    car.vc.setWheelSteering(1, steer);
    car.vc.setWheelEngineForce(2, force / 2);
    car.vc.setWheelEngineForce(3, force / 2);
    car.vc.updateVehicle(W.STEP);
    car.distance += Math.abs(speed) * W.STEP;
  }

  let simTime = 0;
  let steps = 0;
  function simStep() {
    for (const car of cars) driveCar(car);
    for (const car of traffic) {
      car.s += car.speed * W.STEP;
      const [x, z, dx, dz] = W.loopPoint(car.block, 3, car.s);
      car.body.setNextKinematicTranslation({ x, y: 0.75, z });
      car.body.setNextKinematicRotation(yawQuat(Math.atan2(-dz, dx)));
    }
    walkers.step(W.STEP);
    world.step();
    simTime += W.STEP;
    steps += 1;
  }

  // ------------------------------------------------------------------ transform sync (counted as render work)
  const wq = new THREE.Quaternion();
  const steerQ = new THREE.Quaternion();
  const spinQ = new THREE.Quaternion();
  const chassisM = new THREE.Matrix4();
  const localM = new THREE.Matrix4();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);
  const one = new THREE.Vector3(1, 1, 1);
  function syncInstances() {
    cars.forEach((car, i) => {
      const t = car.body.translation();
      const r = car.body.rotation();
      chassisM.compose(v.set(t.x, t.y, t.z), wq.set(r.x, r.y, r.z, r.w), one);
      chassisMesh.setMatrixAt(i, chassisM);
      for (let w = 0; w < 4; w += 1) {
        const c = car.vc.wheelChassisConnectionPointCs(w);
        const len = car.vc.wheelSuspensionLength(w) ?? 0.3;
        steerQ.setFromAxisAngle(yAxis, car.vc.wheelSteering(w) ?? 0);
        spinQ.setFromAxisAngle(zAxis, -(car.vc.wheelRotation(w) ?? 0));
        localM.compose(v.set(c.x, c.y - len, c.z), steerQ.multiply(spinQ), one);
        wheelMesh.setMatrixAt(i * 4 + w, m4.multiplyMatrices(chassisM, localM));
      }
    });
    traffic.forEach((car, i) => {
      const t = car.body.translation();
      const r = car.body.rotation();
      m4.compose(v.set(t.x, t.y, t.z), wq.set(r.x, r.y, r.z, r.w), one);
      trafficBody.setMatrixAt(i, m4);
      trafficCabin.setMatrixAt(i, m4);
    });
    for (let i = 0; i < W.N_WALKERS; i += 1) {
      const yaw = Math.atan2(walkers.vx[i], walkers.vz[i]);
      m4.compose(v.set(walkers.px[i], 0.15, walkers.pz[i]), wq.setFromAxisAngle(yAxis, yaw), one);
      walkerBody.setMatrixAt(i, m4);
      walkerHead.setMatrixAt(i, m4);
    }
    for (const mesh of [chassisMesh, wheelMesh, trafficBody, trafficCabin, walkerBody, walkerHead]) mesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ GPU timer queries
  const pendingQueries = [];
  const gpuMs = [];
  function pollQueries(record) {
    if (!timerExt) return;
    if (gl.getParameter(timerExt.GPU_DISJOINT_EXT)) { for (const q0 of pendingQueries.splice(0)) gl.deleteQuery(q0.query); return; }
    while (pendingQueries.length && gl.getQueryParameter(pendingQueries[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      const { query, measured } = pendingQueries.shift();
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT);
      gl.deleteQuery(query);
      if (measured && record) gpuMs.push(ns / 1e6);
    }
  }

  // ------------------------------------------------------------------ frame loop
  const simMs = [];
  const renderMs = [];
  const intervalMs = [];
  const stepsPerFrame = [];
  let acc = 0;
  let last = performance.now();
  let measuring = false;
  let warmInfo = null;
  let firstFrameSent = false;
  let lastFrameStart = 0;
  let frames = 0;
  state.phase = 'running';
  const bootMs = epoch() - bootStart;

  function frame(now) {
    if (state.done) { requestAnimationFrame(frame); return; }
    requestAnimationFrame(frame);
    const frameStart = performance.now();
    acc += Math.min((now - last) / 1000, 0.25);
    last = now;
    const t0 = performance.now();
    let n = 0;
    while (acc >= W.STEP && n < W.MAX_STEPS_PER_FRAME) { simStep(); acc -= W.STEP; n += 1; }
    if (n === W.MAX_STEPS_PER_FRAME) acc = 0;
    const t1 = performance.now();
    syncInstances();
    const cam = W.cameraAt(simTime);
    camera.position.set(...cam.eye);
    camera.lookAt(...cam.target);
    let query = null;
    if (timerExt) { query = gl.createQuery(); gl.beginQuery(timerExt.TIME_ELAPSED_EXT, query); }
    renderer.render(scene, camera);
    if (query) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); pendingQueries.push({ query, measured: measuring }); }
    const t2 = performance.now();
    pollQueries(measuring);
    frames += 1;
    state.frames = frames;
    state.simTime = simTime;
    if (!firstFrameSent) {
      firstFrameSent = true;
      state.drawCalls = renderer.info.render.calls;
      post('first-frame', { bootMs, drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles });
    }
    if (measuring) {
      simMs.push(t1 - t0);
      renderMs.push(t2 - t1);
      intervalMs.push(frameStart - lastFrameStart);
      stepsPerFrame.push(n);
    }
    lastFrameStart = frameStart;
    if (!measuring && simTime >= warmSeconds) {
      measuring = true;
      warmInfo = { epochMs: epoch(), frames, steps, simTime };
      post('warm', { frames, steps, simTime });
    }
    if (measuring && simTime >= simSeconds) finish();
  }

  function finish() {
    state.done = true;
    const wallS = (epoch() - warmInfo.epochMs) / 1000;
    const frameCount = frames - warmInfo.frames;
    const avgSpeed = cars.reduce((a, c) => a + c.distance, 0) / cars.length / simTime;
    const minChassisY = Math.min(...cars.map(c => c.body.translation().y));
    const results = {
      target: 'three.js + rapier.js', renderer: glRenderer, userAgent: navigator.userAgent, label,
      checksum: world0.checksum, buildings: world0.buildings.length, drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles, bootMs, measuredWallS: wallS, frames: frameCount, steps: steps - warmInfo.steps,
      fps: frameCount / wallS, stepsPerS: (steps - warmInfo.steps) / wallS,
      simMs: stats(simMs), renderMs: stats(renderMs), cpuMainMs: stats(simMs.map((s, i) => s + renderMs[i])),
      intervalMs: stats(intervalMs), gpuMs: stats(gpuMs), timerQuery: Boolean(timerExt),
      sanity: { avgCarSpeed: avgSpeed, minChassisY, jsHeapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null },
    };
    state.results = results;
    post('done', { results });
  }
  requestAnimationFrame(frame);
}

main().catch(error => { state.error = String(error?.stack ?? error); post('error', { error: state.error }); });
