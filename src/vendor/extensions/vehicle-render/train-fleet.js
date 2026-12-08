// Metro trains drawn as instances: every car at one level of detail, in every train, shares one draw for its opaque parts, and LOD 0
// and 1 share one more for their glass, so a whole line of trains costs at most five draws. A car is one geometry with both
// versions of each end (a cab and a gangway) and an optional pantograph; per-car flags pick what shows, so the leading car shows
// its cab at the front, the middle cars their gangways and the last car its cab at the back, without a second mesh.
//
//   const fleet = createTrainFleet({ parent: scene });
//   fleet.add('m1-3', { cars: 3, accent: '#d23c3c', route: 'M1', destination: 'Harbour' });
//   fleet.set('m1-3', { cars: poses, lod: 0, doors: true, doorSide: 'right' });  // poses [{ x, y, z, yaw, pitch }] front car first
//   fleet.setLights({ night: true });
//   fleet.update(dt);
//
// The geometry is metro-train.js (measured in metres, built in code). A pose's y is the top of the track bed (rails sit on it).
import * as THREE from 'three';
import { buildMetroCar, trainTriangles, METRO_CAR_12M, TRAIN_LOD_COUNT } from './metro-train.js';
import { createSignAtlas } from './bus-fleet.js';

export { TRAIN_LOD_COUNT };
const DOOR_SECONDS = 2.2;
const FLAG = { frontCab: 1, rearCab: 2, pantograph: 4, doorsLeft: 8, doorsRight: 16 };

// ---- shaders --------------------------------------------------------------------------------------------------------------

// WebGL2 guarantees 16 vertex attributes and the car uses them all: `trainPart` rides in busHub.x (hub flag + 2 * part, see
// packPart) instead of an attribute of its own.
const VERTEX_HEAD = /* glsl */`
attribute vec2 busDoor;
attribute vec3 busHub;
attribute vec4 busState; // per car: door opening 0..1, wheel turn (rad), flags, sign row
float trainFlag(float bit) { return mod(floor(busState.z / bit + 0.01), 2.0); }
float trainPartOf() { return floor(busHub.x * 0.5 + 0.01); }
bool trainHub() { return mod(busHub.x + 0.01, 2.0) > 0.5; }
bool trainHidden() {
  float p = trainPartOf();
  if (p < 0.5) return false;
  if (p < 1.5) return trainFlag(1.0) < 0.5;
  if (p < 2.5) return trainFlag(1.0) > 0.5;
  if (p < 3.5) return trainFlag(2.0) < 0.5;
  if (p < 4.5) return trainFlag(2.0) > 0.5;
  if (p < 5.5) return trainFlag(4.0) < 0.5;
  return false;
}
vec3 trainMove(vec3 p) {
  float part = trainPartOf();
  float side = part > 6.5 ? trainFlag(16.0) : (part > 5.5 ? trainFlag(8.0) : 0.0);
  float open = busState.x * side;
  p.x += busDoor.x * clamp(open * 4.0, 0.0, 1.0);
  p.z += busDoor.y * smoothstep(0.12, 1.0, open);
  if (trainHub()) {
    float c = cos(busState.y), s = sin(busState.y);
    vec2 q = p.yz - busHub.yz;
    p.yz = busHub.yz + vec2(c * q.x - s * q.y, s * q.x + c * q.y);
  }
  if (trainHidden()) p = vec3(0.0);
  return p;
}
vec3 trainTurn(vec3 n) {
  if (trainHub()) {
    float c = cos(busState.y), s = sin(busState.y);
    n.yz = vec2(c * n.y - s * n.z, s * n.y + c * n.z);
  }
  return n;
}
`;

// a far level's contact shadow is drawn in the opaque body as a dither (no blending, no extra draw)
const DITHER = /* glsl */`
  if (vTrainShade > 0.5) {
    float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (noise > vTrainShade - 1.0) discard;
  }
`;

/** Folds the `trainPart` attribute into busHub.x (hub flag + 2 * part): one attribute fewer, under WebGL's 16. */
export function packPart(geometry) {
  const part = geometry.getAttribute('trainPart'), hub = geometry.getAttribute('busHub');
  if (!part || !hub) return geometry;
  for (let i = 0; i < hub.count; i++) hub.setX(i, (hub.getX(i) > 0.5 ? 1 : 0) + 2 * part.getX(i));
  geometry.deleteAttribute('trainPart');
  return geometry;
}

function patchBody(material) {
  material.customProgramCacheKey = () => 'metro-train-body';
  material.onBeforeCompile = shader => {
    shader.uniforms.trainLights = material.userData.lights;
    shader.uniforms.trainRows = material.userData.rows;
    shader.uniforms.trainSigns = material.userData.signs;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        ${VERTEX_HEAD}
        attribute float busAccent;
        attribute float busGlow;
        attribute float busLamp;
        attribute float busShade;
        uniform vec4 trainLights; // head lamps, tail lamps, saloon light, display brightness
        uniform float trainRows;
        varying vec3 vTrainEmit;
        varying float vTrainSign;
        varying vec2 vTrainSignUv;
        varying float vTrainShade;`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = trainTurn(vec3( normal ));\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3( tangent.xyz );\n#endif')
      .replace('#include <begin_vertex>', 'vec3 transformed = trainMove(vec3( position ));')
      .replace('#include <color_vertex>', `
        vColor = vec3(1.0);
        #ifdef USE_COLOR
          vColor = color;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vColor = mix(vColor, instanceColor.rgb, busAccent);
        #endif
        vec3 emit = busGlow > 0.0 ? vColor * busGlow * trainLights.z * 3.4 : vec3(1.0, 0.9, 0.72) * (-busGlow) * trainLights.z;
        if (abs(busLamp - 1.0) < 0.5) emit = vec3(1.0, 0.95, 0.86) * trainLights.x * 3.0;
        else if (abs(busLamp - 2.0) < 0.5) emit = vec3(1.0, 0.04, 0.02) * trainLights.y * 2.2;
        vTrainEmit = emit;
        vTrainSign = step(5.5, busLamp);
        vTrainSignUv = vec2(uv.x, 1.0 - (busState.w + 1.0 - uv.y) / trainRows);
        vTrainShade = busShade;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec4 trainLights;
        uniform sampler2D trainSigns;
        varying vec3 vTrainEmit;
        varying float vTrainSign;
        varying vec2 vTrainSignUv;
        varying float vTrainShade;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${DITHER}`)
      .replace('vec3 totalEmissiveRadiance = emissive;', `vec3 totalEmissiveRadiance = emissive + vTrainEmit;
        if (vTrainSign > 0.5) totalEmissiveRadiance += texture2D(trainSigns, vTrainSignUv).rgb * trainLights.w;`)
      .replace('#include <opaque_fragment>', 'if (vTrainShade > 0.5) outgoingLight = vec3(0.0);\n#include <opaque_fragment>');
  };
  return material;
}

function patchGlass(material) {
  material.customProgramCacheKey = () => 'metro-train-glass';
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}\nattribute float busShade;\nvarying float vTrainShade;`)
      .replace('#include <begin_vertex>', 'vec3 transformed = trainMove(vec3( position ));\nvTrainShade = busShade;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vTrainShade;')
      .replace('#include <opaque_fragment>', `
        float skyFacing = smoothstep(0.3, 0.8, dot(normalize(normal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
        outgoingLight = mix(outgoingLight, vec3(0.50, 0.60, 0.68), skyFacing * 0.42);
        diffuseColor.a = mix(diffuseColor.a, 0.84, skyFacing);
        if (vTrainShade > 0.5) { outgoingLight = vec3(0.0); diffuseColor.a = vTrainShade - 1.0; }
        #include <opaque_fragment>`);
  };
  return material;
}

/** The shadow pass sees the same car: hidden ends and the lowered pantograph cast nothing, doors cast where they are. */
function patchDepth(material) {
  material.customProgramCacheKey = () => 'metro-train-depth';
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <begin_vertex>', 'vec3 transformed = trainMove(vec3( position ));');
  };
  return material;
}

// ---- destination display --------------------------------------------------------------------------------------------------

/** The default display: white LED text on black, the line's badge (its colour, its name) on the left. */
export function drawTrainSign(g, width, height, { route = '', destination = '', colour = '#d23c3c' }) {
  g.fillStyle = '#000000';
  g.fillRect(0, 0, width, height);
  const badge = height * 1.25;
  g.fillStyle = colour;
  g.fillRect(width * 0.02, height * 0.1, badge, height * 0.8);
  const fit = (text, x, maxWidth, size, fill) => {
    g.font = `bold ${size}px "Arial Narrow", "Roboto Condensed", Arial, sans-serif`;
    const measured = g.measureText(text).width;
    const scale = measured > maxWidth ? maxWidth / measured : 1;
    g.save();
    g.fillStyle = fill;
    g.translate(x, height / 2 + 1);
    g.scale(scale, 1);
    g.fillText(text, 0, 0);
    g.restore();
  };
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  fit(String(route), width * 0.02 + badge * 0.12, badge * 0.76, Math.round(height * 0.66), '#ffffff');
  fit(String(destination), width * 0.04 + badge + width * 0.03, width * 0.9 - badge, Math.round(height * 0.6), '#eef4ff');
  g.fillStyle = 'rgba(0, 0, 0, 0.3)';
  for (let x = 0; x < width; x += 3) g.fillRect(x, 0, 1, height);
  for (let y = 0; y < height; y += 3) g.fillRect(0, y, width, 1);
}

// ---- the fleet ------------------------------------------------------------------------------------------------------------

/**
 * @param options.parent   Object3D the fleet's meshes go under.
 * @param options.spec     car measurements (metro-train.js METRO_CAR_12M).
 * @param options.capacity cars per level of detail.
 * @param options.shadows  LOD 0 and 1 bodies cast and receive shadows.
 * @param options.drawSign `(context, width, height, { route, destination, colour })` paints one display row.
 */
export function createTrainFleet({ parent, spec = METRO_CAR_12M, capacity = 48, shadows = false, drawSign = drawTrainSign } = {}) {
  const root = new THREE.Group();
  root.name = 'Train fleet';
  parent?.add(root);
  const lods = buildMetroCar(spec);
  const atlas = createSignAtlas(drawSign);
  const lights = { value: new THREE.Vector4(0.7, 0.6, 0.1, 1) };
  const shared = { lights, rows: atlas.rowsUniform, signs: atlas.uniform };
  const body = patchBody(new THREE.MeshStandardMaterial({ name: 'Metro car', vertexColors: true, roughness: 0.34, metalness: 0.32, emissive: 0x000000 }));
  Object.assign(body.userData, shared);
  const glass = patchGlass(new THREE.MeshStandardMaterial({ name: 'Metro car glass', color: '#ffffff', vertexColors: true, roughness: 0.08, metalness: 0,
    transparent: true, opacity: 0.5, depthWrite: false }));
  glass.forceSinglePass = true;
  const depth = patchDepth(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));

  const meshes = [];
  const mesh = (geometry, material, size, name, accented = true) => {
    const own = packPart(geometry.clone());
    const instanced = new THREE.InstancedMesh(own, material, size);
    instanced.name = name;
    instanced.frustumCulled = false;
    instanced.count = 0;
    instanced.visible = false;
    instanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    instanced.customDepthMaterial = depth;
    if (accented) {
      instanced.setColorAt(0, new THREE.Color(1, 1, 1));
      instanced.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    const state = new THREE.InstancedBufferAttribute(new Float32Array(size * 4), 4);
    state.setUsage(THREE.DynamicDrawUsage);
    own.setAttribute('busState', state);
    root.add(instanced);
    const entry = { mesh: instanced, state, size };
    meshes.push(entry);
    return entry;
  };
  const bodies = lods.map((lod, i) => mesh(lod.body, body, capacity, `Metro car LOD${i}`));
  const glassMesh = mesh(lods[0].glass, glass, capacity * 2, 'Metro car glass', false);
  const triangles = trainTriangles(lods);

  const trains = new Map();
  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const position = new THREE.Vector3(), scale = new THREE.Vector3(1, 1, 1);
  const carState = new Float32Array(4);

  function setShadows(on) {
    for (const entry of [bodies[0], bodies[1]]) { entry.mesh.castShadow = Boolean(on); entry.mesh.receiveShadow = Boolean(on); }
  }
  setShadows(shadows);

  function place(entry, colour, state) {
    const i = entry.mesh.count;
    if (i >= entry.size) return false;
    entry.mesh.setMatrixAt(i, matrix);
    if (entry.mesh.instanceColor) entry.mesh.setColorAt(i, colour);
    entry.state.array.set(state, i * 4);
    entry.mesh.count = i + 1;
    return true;
  }

  const pantographs = (n, which) => {
    if (which === false || which === 'none') return new Set();
    if (Array.isArray(which)) return new Set(which);
    if (which === 'all') return new Set(Array.from({ length: n }, (_, i) => i));
    return new Set([Math.floor((n - 1) / 2)]); // one on the middle car (the front-middle one when the count is even)
  };

  return {
    root, spec, triangles, lods,
    get count() { return trains.size; },
    get signRows() { return atlas.size; },
    has: id => trains.has(id),
    /** A train joins the fleet: its car count, line colour, display text and which cars carry a raised pantograph. */
    add(id, { cars = 3, accent = '#d23c3c', route = '', destination = '', pantograph = 'middle' } = {}) {
      const train = trains.get(id) ?? { colour: new THREE.Color(), door: 0, wheel: 0, last: null, row: 0,
        target: { cars: [], lod: 0, lods: null, doors: false, doorSide: 'right', visible: true } };
      train.cars = Math.max(1, cars | 0);
      train.colour.set(accent);
      train.accent = accent;
      train.pantographs = pantographs(train.cars, pantograph);
      train.sign = { route, destination, colour: accent };
      train.row = atlas.row(train.sign);
      trains.set(id, train);
      return train;
    },
    /** Changes a train's display text. */
    sign(id, route, destination) {
      const train = trains.get(id);
      if (!train || (train.sign.route === route && train.sign.destination === destination)) return;
      train.sign = { route, destination, colour: train.accent };
      train.row = atlas.row(train.sign);
    },
    /**
     * Where a train is drawn this frame: `cars` its car poses (front car first, { x, y, z, yaw, pitch }), `lod` 0..3 for the whole
     * train or `lods` one per car, `doors` open on `doorSide` ('left', 'right' or 'both': the side of the way of travel).
     */
    set(id, { cars, lod = 0, lods: perCar = null, doors = false, doorSide = 'right', visible = true }) {
      const train = trains.get(id);
      if (!train) return;
      Object.assign(train.target, { cars: cars ?? train.target.cars, lod: Math.max(0, Math.min(TRAIN_LOD_COUNT - 1, lod | 0)), lods: perCar, doors, doorSide, visible });
    },
    remove(id) { trains.delete(id); },
    /** A train's last pose with its door opening (0..1) and wheel angle. */
    pose(id) {
      const train = trains.get(id);
      return train ? { ...train.target, cars: train.target.cars.map(car => ({ ...car })), door: train.door, wheel: train.wheel, sign: { ...train.sign } } : null;
    },
    /** Night: brighter head lamps, tail lamps, the saloon lights and the displays. `interior` and `display` override the defaults. */
    setLights({ night = false, interior, display } = {}) {
      lights.value.set(night ? 1 : 0.7, night ? 1 : 0.6, interior ?? (night ? 1 : 0.1), display ?? (night ? 1.2 : 1));
    },
    setShadows,
    /** Advances doors and wheels by `dt` seconds and writes every instance buffer. */
    update(dt = 0) {
      for (const entry of meshes) entry.mesh.count = 0;
      for (const train of trains.values()) {
        const t = train.target;
        const poses = t.cars;
        if (!t.visible || !poses.length || !Number.isFinite(poses[0]?.x)) { train.last = null; continue; }
        const lead = poses[0];
        if (train.last && dt > 0) {
          const dx = lead.x - train.last.x, dz = lead.z - train.last.z;
          const forward = dx * Math.sin(lead.yaw) + dz * Math.cos(lead.yaw);
          const step = Math.hypot(dx, dz) < 12 ? forward : 0;
          train.wheel = (train.wheel + step / spec.wheelRadius) % (Math.PI * 2);
        }
        train.last = { x: lead.x, z: lead.z };
        train.door = THREE.MathUtils.clamp(train.door + (t.doors ? 1 : -1) * dt / DOOR_SECONDS, 0, 1);
        const doorFlags = (t.doorSide === 'left' || t.doorSide === 'both' ? FLAG.doorsLeft : 0) | (t.doorSide === 'right' || t.doorSide === 'both' ? FLAG.doorsRight : 0);
        const n = poses.length;
        for (let i = 0; i < n; i++) {
          const car = poses[i];
          if (!Number.isFinite(car?.x) || !Number.isFinite(car?.z)) continue;
          const lod = Math.max(0, Math.min(TRAIN_LOD_COUNT - 1, (t.lods?.[i] ?? t.lod) | 0));
          const flags = (i === 0 ? FLAG.frontCab : 0) | (i === n - 1 ? FLAG.rearCab : 0) | (train.pantographs.has(i) ? FLAG.pantograph : 0) | doorFlags;
          carState[0] = train.door;
          carState[1] = train.wheel;
          carState[2] = flags;
          carState[3] = train.row;
          euler.set(car.pitch ?? 0, car.yaw ?? 0, 0, 'YXZ');
          quaternion.setFromEuler(euler);
          position.set(car.x, car.y ?? 0, car.z);
          matrix.compose(position, quaternion, scale);
          place(bodies[lod], train.colour, carState);
          if (lod <= 1) place(glassMesh, train.colour, carState);
        }
      }
      for (const entry of meshes) {
        const { mesh: m } = entry;
        m.visible = m.count > 0;
        if (!m.count) continue;
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
        entry.state.needsUpdate = true;
      }
    },
    /** Draw calls the fleet issues this frame (before shadows). */
    get draws() { return meshes.filter(entry => entry.mesh.visible).length; },
    /** How many cars each level holds this frame: [LOD0, LOD1, LOD2, LOD3]. */
    get levels() { return bodies.map(entry => entry.mesh.count); },
    dispose() {
      for (const entry of meshes) { entry.mesh.removeFromParent(); entry.mesh.geometry.dispose(); entry.mesh.dispose(); }
      for (const lod of lods) lod.body.dispose();
      lods[0].glass.dispose();
      body.dispose();
      glass.dispose();
      depth.dispose();
      atlas.dispose();
      root.removeFromParent();
      trains.clear();
    },
  };
}
