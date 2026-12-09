// A fleet of city buses drawn as instances: every bus at one level of detail shares one draw for its opaque parts and LOD 0 and 1
// share one more for their glass, so a street full of buses costs at most five draws (four body levels and the glass) plus two
// for a bus the camera sits in (its roof cut away). Doors, wheels, brake lamps and the destination display are per-bus values
// the shaders read, so nothing is cloned per bus.
//
//   const fleet = createBusFleet({ parent: scene });
//   fleet.add('run-7', { accent: '#2f6fd0', route: 'R2', destination: 'Southfield' });
//   fleet.set('run-7', { x, y, z, yaw, pitch, lod: 0, doors: true, braking: false });   // every frame it is drawn
//   fleet.setLights({ night: true });                                                    // head and tail lamps, saloon, display
//   fleet.update(dt);                                                                    // doors and wheels advance, buffers written
//   fleet.remove('run-7');
//
// The geometry is city-bus.js (measured in metres, built in code). `drawSign(context, width, height, sign)` replaces the default
// amber dot-matrix display drawing.
import * as THREE from 'three';
import { buildCityBus, busTriangles, CITY_BUS_12M } from './city-bus.js';

export const BUS_LOD_COUNT = 4;
const SIGN_WIDTH = 512, SIGN_HEIGHT = 64;
const DOOR_SECONDS = 1.1;

// ---- shaders --------------------------------------------------------------------------------------------------------------

const VERTEX_HEAD = /* glsl */`
attribute float busAccent;
attribute float busGlow;
attribute float busLamp;
attribute vec2 busDoor;
attribute vec3 busHub;
attribute vec4 busState; // per bus: door opening 0..1, wheel turn (rad), brake 0..1, sign row
uniform vec4 busLights;   // head lamps, tail lamps, saloon light, display brightness
uniform float busRows;
varying vec3 vBusEmit;
varying float vBusSign;
varying vec2 vBusSignUv;
vec3 busMove(vec3 p) {
  float open = busState.x;
  p.x += busDoor.x * clamp(open * 4.0, 0.0, 1.0);
  p.z += busDoor.y * smoothstep(0.22, 1.0, open);
  if (busHub.x > 0.5) {
    float c = cos(busState.y), s = sin(busState.y);
    vec2 q = p.yz - busHub.yz;
    p.yz = busHub.yz + vec2(c * q.x - s * q.y, s * q.x + c * q.y);
  }
  return p;
}
vec3 busTurn(vec3 n) {
  if (busHub.x > 0.5) {
    float c = cos(busState.y), s = sin(busState.y);
    n.yz = vec2(c * n.y - s * n.z, s * n.y + c * n.z);
  }
  return n;
}
`;

function patchBody(material) {
  material.customProgramCacheKey = () => 'city-bus-body';
  material.onBeforeCompile = shader => {
    material.userData.shader = shader;
    shader.uniforms.busLights = material.userData.lights;
    shader.uniforms.busRows = material.userData.rows;
    shader.uniforms.busSigns = material.userData.signs;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}\nattribute float busShade;\nvarying float vBusShade;`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = busTurn(vec3( normal ));\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3( tangent.xyz );\n#endif')
      .replace('#include <begin_vertex>', 'vec3 transformed = busMove(vec3( position ));')
      .replace('#include <color_vertex>', `
        vColor = vec3(1.0);
        #ifdef USE_COLOR
          vColor = color;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vColor = mix(vColor, instanceColor.rgb, busAccent);
        #endif
        vec3 busEmit = busGlow > 0.0 ? vColor * busGlow * busLights.z * 3.4 : vec3(1.0, 0.86, 0.62) * (-busGlow) * busLights.z;
        float lamp = busLamp;
        if (abs(lamp - 1.0) < 0.5) busEmit = vec3(1.0, 0.94, 0.84) * busLights.x * 3.0;
        else if (abs(lamp - 2.0) < 0.5) busEmit = vec3(1.0, 0.04, 0.02) * (busLights.y * 1.6 + busState.z * 5.0);
        else if (abs(lamp - 3.0) < 0.5) busEmit = vec3(1.0, 0.04, 0.02) * busState.z * 5.0;
        else if (abs(lamp - 4.0) < 0.5) busEmit = vec3(1.0, 0.42, 0.04) * busLights.y * 0.9;
        else if (abs(lamp - 5.0) < 0.5) busEmit = vec3(0.92, 0.95, 1.0) * 2.2;
        vBusEmit = busEmit;
        vBusSign = step(5.5, lamp);
        vBusSignUv = vec2(uv.x, 1.0 - (busState.w + 1.0 - uv.y) / busRows);
        vBusShade = busShade;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec4 busLights;
        uniform sampler2D busSigns;
        varying vec3 vBusEmit;
        varying float vBusSign;
        varying vec2 vBusSignUv;
        varying float vBusShade;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        // the far levels' contact shadow, in the opaque body: a dither instead of blending
        if (vBusShade > 0.5) {
          float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (noise > vBusShade - 1.0) discard;
        }`)
      .replace('#include <opaque_fragment>', 'if (vBusShade > 0.5) outgoingLight = vec3(0.0);\n#include <opaque_fragment>')
      .replace('vec3 totalEmissiveRadiance = emissive;', `vec3 totalEmissiveRadiance = emissive + vBusEmit;
        if (vBusSign > 0.5) totalEmissiveRadiance += texture2D(busSigns, vBusSignUv).rgb * busLights.w;`);
  };
  return material;
}

function patchGlass(material) {
  material.customProgramCacheKey = () => 'city-bus-glass';
  material.onBeforeCompile = shader => {
    shader.uniforms.busLights = material.userData.lights;
    shader.uniforms.busRows = material.userData.rows;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}\nattribute float busShade;\nvarying float vBusShade;`)
      .replace('#include <begin_vertex>', 'vec3 transformed = busMove(vec3( position ));\nvBusShade = busShade;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vBusShade;')
      .replace('#include <opaque_fragment>', `
        // raked and sky-facing panes mirror the sky (as the car glass does); the contact shadow is plain black with its own alpha
        float skyFacing = smoothstep(0.3, 0.8, dot(normalize(normal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
        outgoingLight = mix(outgoingLight, vec3(0.50, 0.60, 0.68), skyFacing * 0.42);
        diffuseColor.a = mix(diffuseColor.a, 0.84, skyFacing);
        if (vBusShade > 0.5) { outgoingLight = vec3(0.0); diffuseColor.a = vBusShade - 1.0; }
        #include <opaque_fragment>`);
  };
  return material;
}

// ---- destination display atlas --------------------------------------------------------------------------------------------

/** The default display: an amber dot-matrix panel with the route number boxed on the left and the destination beside it. */
export function drawBusSign(g, width, height, { route = '', destination = '' }) {
  g.fillStyle = '#000000';
  g.fillRect(0, 0, width, height);
  const amber = '#ffb21e';
  const fit = (text, x, maxWidth, size) => {
    g.font = `bold ${size}px "Arial Narrow", "Roboto Condensed", Arial, sans-serif`;
    const measured = g.measureText(text).width;
    const scale = measured > maxWidth ? maxWidth / measured : 1;
    g.save();
    g.translate(x, height / 2 + 1);
    g.scale(scale, 1);
    g.fillText(text, 0, 0);
    g.restore();
  };
  g.fillStyle = amber;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  // the route number fills the left quarter (the rear and side displays show only that quarter)
  fit(String(route), width * 0.02, width * 0.21, Math.round(height * 0.82));
  fit(String(destination), width * 0.27, width * 0.71, Math.round(height * 0.62));
  // the LED grid: dark lines between the dots
  g.fillStyle = 'rgba(0, 0, 0, 0.35)';
  for (let x = 0; x < width; x += 3) g.fillRect(x, 0, 1, height);
  for (let y = 0; y < height; y += 3) g.fillRect(0, y, width, 1);
}

/** A canvas atlas of display rows (one per route and destination), shared by the bus and train fleets. */
export function createSignAtlas(drawSign, { width: W = SIGN_WIDTH, height: H = SIGN_HEIGHT } = {}) {
  const rows = new Map(); // key -> row
  let capacity = 16;
  let canvas = null, context = null;
  const texture = new THREE.Texture();
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const uniform = { value: texture };
  const rowsUniform = { value: capacity };
  const signs = [];
  const make = () => {
    if (typeof document === 'undefined') return false;
    canvas ??= document.createElement('canvas');
    canvas.width = W;
    canvas.height = H * capacity;
    context = canvas.getContext('2d');
    if (!context) return false;
    signs.forEach((sign, row) => { context.save(); context.translate(0, row * H); drawSign(context, W, H, sign); context.restore(); });
    texture.image = canvas;
    texture.needsUpdate = true;
    return true;
  };
  return {
    uniform, rowsUniform,
    row(sign) {
      const key = sign.key ?? `${sign.route}\u0000${sign.destination}`;
      if (rows.has(key)) return rows.get(key);
      const row = signs.length;
      rows.set(key, row);
      signs.push(sign);
      if (row >= capacity) { capacity *= 2; rowsUniform.value = capacity; texture.dispose(); make(); }
      else if (context) {
        context.save(); context.translate(0, row * H); drawSign(context, W, H, sign); context.restore();
        texture.needsUpdate = true;
      } else make();
      return row;
    },
    get size() { return signs.length; },
    dispose() { texture.dispose(); },
  };
}

// ---- the fleet ------------------------------------------------------------------------------------------------------------

const instanceAttributes = (geometry, capacity) => {
  const state = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  state.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('busState', state);
  return state;
};

/**
 * @param options.parent   Object3D the fleet's meshes go under.
 * @param options.spec     bus measurements (city-bus.js CITY_BUS_12M).
 * @param options.capacity buses per level of detail.
 * @param options.shadows  LOD 0 and 1 bodies cast shadows.
 * @param options.drawSign `(context, width, height, { route, destination })` paints one display row.
 */
export function createBusFleet({ parent, spec = CITY_BUS_12M, capacity = 32, shadows = false, drawSign = drawBusSign } = {}) {
  const root = new THREE.Group();
  root.name = 'Bus fleet';
  parent?.add(root);
  const lods = buildCityBus(spec);
  const atlas = createSignAtlas(drawSign);
  const lights = { value: new THREE.Vector4(0, 0.12, 0.08, 1) };
  const shared = { lights, rows: atlas.rowsUniform, signs: atlas.uniform };
  const body = patchBody(new THREE.MeshStandardMaterial({ name: 'City bus', vertexColors: true, roughness: 0.42, metalness: 0.08, emissive: 0x000000 }));
  Object.assign(body.userData, shared);
  const glass = patchGlass(new THREE.MeshStandardMaterial({ name: 'City bus glass', color: '#ffffff', vertexColors: true, roughness: 0.08, metalness: 0,
    transparent: true, opacity: 0.5, depthWrite: false }));
  glass.forceSinglePass = true;
  Object.assign(glass.userData, shared);

  const meshes = [];
  const mesh = (geometry, material, size, name, accented = true) => {
    const own = geometry.clone(); // each instanced mesh keeps its own per-bus attribute
    const instanced = new THREE.InstancedMesh(own, material, size);
    instanced.name = name;
    instanced.frustumCulled = false;
    instanced.count = 0;
    instanced.visible = false;
    instanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (accented) {
      instanced.setColorAt(0, new THREE.Color(1, 1, 1));
      instanced.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    const state = instanceAttributes(own, size);
    root.add(instanced);
    const entry = { mesh: instanced, state, size };
    meshes.push(entry);
    return entry;
  };
  const bodies = lods.map((lod, i) => mesh(lod.body, body, capacity, `City bus LOD${i}`));
  const glassMesh = mesh(lods[0].glass, glass, capacity * 2 + 2, 'City bus glass', false);
  const cutaway = mesh(lods.cutaway.body, body, 2, 'City bus (cutaway)');
  const triangles = busTriangles(lods);

  const buses = new Map();
  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const position = new THREE.Vector3(), scale = new THREE.Vector3(1, 1, 1), accent = new THREE.Color();

  function setShadows(on) {
    for (const entry of [bodies[0], bodies[1], cutaway]) { entry.mesh.castShadow = Boolean(on); entry.mesh.receiveShadow = Boolean(on); }
  }
  setShadows(shadows);

  function place(entry, bus) {
    const i = entry.mesh.count;
    if (i >= entry.size) return false;
    entry.mesh.setMatrixAt(i, bus.matrix);
    if (entry.mesh.instanceColor) entry.mesh.setColorAt(i, bus.accent);
    entry.state.array.set(bus.state, i * 4);
    entry.mesh.count = i + 1;
    return true;
  }

  return {
    root, spec, triangles, lods,
    get count() { return buses.size; },
    get signRows() { return atlas.size; },
    has: id => buses.has(id),
    /** A bus joins the fleet: its accent colour (the parts painted with it) and its display text. */
    add(id, { accent: colour = spec.paint, route = '', destination = '' } = {}) {
      const bus = buses.get(id) ?? { matrix: new THREE.Matrix4(), accent: new THREE.Color(), state: new Float32Array(4), door: 0, wheel: 0, last: null,
        target: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, lod: 0, doors: false, braking: false, cutaway: false, visible: true } };
      bus.accent.set(colour);
      bus.sign = { route, destination };
      bus.state[3] = atlas.row(bus.sign);
      buses.set(id, bus);
      return bus;
    },
    /** Changes a bus's display text (a new leg, a new destination). */
    sign(id, route, destination) {
      const bus = buses.get(id);
      if (!bus || (bus.sign.route === route && bus.sign.destination === destination)) return;
      bus.sign = { route, destination };
      bus.state[3] = atlas.row(bus.sign);
    },
    /**
     * Where and how a bus is drawn this frame. `lod` 0..3; `cutaway` draws LOD 0 without its roof (a camera inside); `quaternion`
     * ({ x, y, z, w }) replaces yaw and pitch when the bus leans (a physics body).
     */
    set(id, { x, y = 0, z, yaw = 0, pitch = 0, quaternion: turn = null, lod = 0, doors = false, braking = false, cutaway: cut = false, visible = true }) {
      const bus = buses.get(id);
      if (!bus) return;
      Object.assign(bus.target, { x, y, z, yaw, pitch, lod: Math.max(0, Math.min(BUS_LOD_COUNT - 1, lod | 0)), doors, braking, cutaway: cut, visible });
      // a full orientation (a driven bus leaning in its suspension) overrides yaw and pitch for drawing
      if (turn) (bus.turn ??= new THREE.Quaternion()).set(turn.x, turn.y, turn.z, turn.w);
      else bus.turn = null;
    },
    remove(id) { buses.delete(id); },
    /** Where a bus was last placed, with its door opening (0..1) and wheel angle. */
    pose(id) {
      const bus = buses.get(id);
      return bus ? { ...bus.target, door: bus.door, wheel: bus.wheel, sign: { ...bus.sign } } : null;
    },
    /** Night: head and tail lamps, the saloon lights and a brighter display. `interior` and `display` override the defaults. */
    setLights({ night = false, interior, display } = {}) {
      lights.value.set(night ? 1 : 0, night ? 1 : 0.12, interior ?? (night ? 1 : 0.08), display ?? (night ? 1.25 : 1));
    },
    setShadows,
    /** Advances doors and wheels by `dt` seconds and writes every instance buffer. */
    update(dt = 0) {
      for (const entry of meshes) entry.mesh.count = 0;
      for (const bus of buses.values()) {
        const t = bus.target;
        if (!t.visible || !Number.isFinite(t.x) || !Number.isFinite(t.z)) { bus.last = null; continue; }
        // wheels roll with the distance actually covered (no speed needed from the caller)
        if (bus.last && dt > 0) {
          const dx = t.x - bus.last.x, dz = t.z - bus.last.z;
          const forward = dx * Math.sin(t.yaw) + dz * Math.cos(t.yaw);
          const step = Math.hypot(dx, dz) < 8 ? forward : 0; // a teleport is not a roll
          bus.wheel = (bus.wheel + step / spec.wheelRadius) % (Math.PI * 2);
        }
        bus.last = { x: t.x, z: t.z };
        bus.door = THREE.MathUtils.clamp(bus.door + (t.doors ? 1 : -1) * dt / DOOR_SECONDS, 0, 1);
        bus.state[0] = bus.door;
        bus.state[1] = bus.wheel;
        bus.state[2] = t.braking ? 1 : 0;
        if (bus.turn) quaternion.copy(bus.turn);
        else quaternion.setFromEuler(euler.set(t.pitch, t.yaw, 0, 'YXZ'));
        position.set(t.x, t.y, t.z);
        bus.matrix.compose(position, quaternion, scale);
        if (t.cutaway) place(cutaway, bus);
        else place(bodies[t.lod], bus);
        if (t.cutaway || t.lod <= 1) place(glassMesh, bus);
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
    /** How many buses each level holds this frame: [LOD0, LOD1, LOD2, LOD3, cutaway]. */
    get levels() { return [...bodies.map(entry => entry.mesh.count), cutaway.mesh.count]; },
    dispose() {
      for (const entry of meshes) { entry.mesh.removeFromParent(); entry.mesh.geometry.dispose(); entry.mesh.dispose(); }
      for (const lod of lods) lod.body.dispose();
      lods.cutaway.body.dispose();
      lods[0].glass.dispose();
      body.dispose();
      glass.dispose();
      atlas.dispose();
      root.removeFromParent();
      buses.clear();
    },
  };
}
