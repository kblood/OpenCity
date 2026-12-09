// three.js water effects: pooled splash droplets (one instanced draw, GPU ballistic motion) spawned from the world's
// splash / wake disturbances, and the underwater camera overlay (tint and vignette; the game applies the fog and the
// muffled-audio hook from the `water:camera` event). Fixed-size buffers, partial attribute uploads, uniform-only per frame.
const DROP_VERTEX = /* glsl */`
attribute vec4 iOrigin;   // x, y, z, birth time
attribute vec4 iVel;      // vx, vy, vz, size
uniform float uTime;
uniform float uLife;
varying vec2 vUv;
varying float vFade;
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
void main() {
  float age = uTime - iOrigin.w;
  vUv = position.xy + 0.5;
  if (age < 0.0 || age > uLife) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vFade = 0.0; return; }
  vec3 p = iOrigin.xyz + iVel.xyz * age + vec3(0.0, -4.9, 0.0) * age * age;
  vFade = (1.0 - age / uLife) * step(iOrigin.y - 0.25, p.y);
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  mvPosition.xy += position.xy * iVel.w * (1.0 + 1.6 * age);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}
`;
const DROP_FRAGMENT = /* glsl */`
uniform vec3 uColor;
varying vec2 vUv;
varying float vFade;
#include <common>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  float r = length(vUv - 0.5) * 2.0;
  float a = (1.0 - smoothstep(0.55, 1.0, r)) * vFade * 0.85;
  if (a < 0.01) discard;
  vec3 color = uColor;
  #ifdef TONE_MAPPING
  color = toneMapping(color);
  #endif
  gl_FragColor = linearToOutputTexel(vec4(color, a));
  #include <fog_fragment>
}
`;
// A raw shader: its program key carries no light, shadow, fog, tone-mapping or render-target state, so the program
// prewarm() compiles is the one every later draw uses, whatever the game changed in between (A7g). The tint is written
// as given.
const OVERLAY_VERTEX = /* glsl */`
precision mediump float;
attribute vec3 position;
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const OVERLAY_FRAGMENT = /* glsl */`
precision mediump float;
uniform vec3 uTint;
uniform float uStrength;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 c = vUv - 0.5;
  float vignette = smoothstep(0.25, 0.85, length(c) * 1.25);
  float shimmer = 0.04 * sin(vUv.x * 23.0 + uTime * 1.7) * sin(vUv.y * 17.0 - uTime * 1.3);
  gl_FragColor = vec4(uTint * (1.0 + shimmer), clamp(uStrength * (0.35 + 0.5 * vignette), 0.0, 0.92));
}
`;

const BACKDROP_FRAGMENT = /* glsl */`
precision mediump float;
uniform vec3 uColor;
void main() { gl_FragColor = vec4(uColor, 1.0); }
`;

const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export function createSplashes({ THREE, world, max = 512, life = 1.3, color = '#e9f3f2' } = {}) {
  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  const origin = new THREE.InstancedBufferAttribute(new Float32Array(max * 4).fill(-1e6), 4);
  const vel = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
  origin.setUsage(THREE.DynamicDrawUsage); vel.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('iOrigin', origin);
  geometry.setAttribute('iVel', vel);
  geometry.instanceCount = max;
  const material = new THREE.ShaderMaterial({
    name: 'WaterSplash', vertexShader: DROP_VERTEX, fragmentShader: DROP_FRAGMENT, transparent: true, depthWrite: false, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uLife: { value: life }, uColor: { value: new THREE.Color(color) } }]),
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'WaterSplashes';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  let cursor = 0, lastId = 0, budget = 0, spawned = 0;
  const y = [0, 0, 0];
  function spawn(d) {
    const count = Math.min(28, Math.round((d.kind === 'splash' ? 10 : 3) * d.strength * (0.6 + d.radius * 0.4)));
    const surface = world.getSurfaceHeight(d.x, d.z, d.time);
    const base = Number.isFinite(surface) ? surface : d.level;
    let lo = cursor, n = 0;
    for (let k = 0; k < count && n < budget; k++, n++) {
      const i = cursor;
      cursor = (cursor + 1) % budget;
      const a = hash(d.id * 31 + k) * Math.PI * 2, s = 0.4 + hash(d.id * 17 + k * 3) * 0.6;
      const up = (d.kind === 'splash' ? 2.2 : 1.1) * Math.sqrt(d.strength) * (0.5 + hash(d.id * 7 + k * 5));
      const out = d.radius * (0.8 + 1.4 * s);
      origin.array.set([d.x + Math.cos(a) * d.radius * 0.3 * s, base + 0.02, d.z + Math.sin(a) * d.radius * 0.3 * s, d.time + k * 0.012], i * 4);
      vel.array.set([Math.cos(a) * out + d.vx * 0.3, up, Math.sin(a) * out + d.vz * 0.3, 0.08 + 0.1 * s * Math.min(2, d.strength)], i * 4);
    }
    if (!n) return;
    // Upload only what changed (one range, or two when the ring wrapped).
    if (lo + n <= budget) { origin.addUpdateRange(lo * 4, n * 4); vel.addUpdateRange(lo * 4, n * 4); }
    else { origin.addUpdateRange(0, budget * 4); vel.addUpdateRange(0, budget * 4); }
    origin.needsUpdate = true; vel.needsUpdate = true;
    spawned += n;
    void y;
  }
  return {
    mesh, material,
    get spawned() { return spawned; },
    setQuality() {
      budget = Math.min(max, world.budgets.splashes);
      geometry.instanceCount = Math.max(1, budget);
      mesh.visible = budget > 0;
      cursor = 0;
    },
    update(camera) {
      material.uniforms.uTime.value = world.time;
      const list = world.disturbances;
      for (const d of list) {
        if (d.id <= lastId) continue;
        lastId = d.id;
        if (!budget || (d.kind !== 'splash' && d.strength < 0.35)) continue;
        if (camera && Math.hypot(d.x - camera.position.x, d.z - camera.position.z) > 90) continue;
        spawn(d);
      }
    },
    dispose() { geometry.dispose(); quad.dispose(); material.dispose(); },
  };
}

// Under water nothing should show the sky: rays that pass every mesh (the far end of a channel, the gap between the bed
// and the surface at the horizon) would hit the clear colour. This fog-coloured full-screen triangle is drawn before
// everything else, only while the camera is under water.
// three applies fog after tone mapping and encoding, with the fog colour in the target's output colour space, so a fully
// fogged pixel is the fog colour encoded for that target. The backdrop is raw (its program key holds no colour-space
// state), so it is encoded here, for the target about to be drawn into; written linear it showed as a dark band at the
// horizon, between the fogged surface and the fogged bed.
export function unlitColorSpace(THREE, renderer) {
  const target = renderer?.getRenderTarget?.() ?? null;
  if (!target) return renderer?.outputColorSpace ?? THREE.ColorManagement.workingColorSpace;
  return target.isXRRenderTarget ? target.texture.colorSpace : THREE.ColorManagement.workingColorSpace;
}

export function createUnderwaterBackdrop({ THREE } = {}) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const material = new THREE.RawShaderMaterial({
    name: 'WaterUnderwaterBackdrop', vertexShader: OVERLAY_VERTEX, fragmentShader: BACKDROP_FRAGMENT,
    uniforms: { uColor: { value: new THREE.Color('#0d4a4f') } },
    depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'WaterUnderwaterBackdrop';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1e9;
  mesh.visible = false;
  const color = new THREE.Color('#0d4a4f');
  mesh.onBeforeRender = (renderer) => { color.getRGB(material.uniforms.uColor.value, unlitColorSpace(THREE, renderer)); };
  return {
    mesh, material, color,
    set(on, value = null) {
      mesh.visible = on;
      if (value) color.copy(value);
    },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}

export function createUnderwaterOverlay({ THREE } = {}) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const material = new THREE.RawShaderMaterial({
    name: 'WaterUnderwater', vertexShader: OVERLAY_VERTEX, fragmentShader: OVERLAY_FRAGMENT,
    uniforms: { uTint: { value: new THREE.Color('#0d4a4f') }, uStrength: { value: 0 }, uTime: { value: 0 } },
    transparent: true, depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'WaterUnderwaterOverlay';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1e6;
  mesh.visible = false;
  return {
    mesh, material,
    set(on, { tint = null, strength = 0.55, time = 0 } = {}) {
      mesh.visible = on;
      material.uniforms.uStrength.value = on ? strength : 0;
      material.uniforms.uTime.value = time;
      if (tint) material.uniforms.uTint.value.set(tint);
    },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}
