// GPU-driven rain, snow and ground splashes around the camera. Takes THREE as a parameter (the extension imports no engine).
//
// Every particle is one instance of a tiny quad with a static random seed; its position is computed in the vertex shader from
// a few uniforms, wrapped into a box that follows the camera. So per frame the CPU writes a handful of uniforms: no buffer
// uploads, no per-particle work, and the tier changes only instanceCount (never a program). The shader program is created
// once: prewarm(renderer, camera) compiles it before the first rainy frame.
//
// Readability rules baked in: streaks are stretched along the velocity relative to the camera (so a moving camera tilts them),
// they are never thinner than about 1.2 pixels (alpha is reduced to compensate, which stops sub-pixel shimmer), and they fade
// in near the lens and out at the far edge of the box.

export const PRECIP_VERTEX = /* glsl */`
attribute vec4 aSeed;
uniform float uTime;
uniform vec3 uCenter;
uniform vec3 uVolume;
uniform vec3 uVelocity;
uniform vec3 uStreakDir;
uniform vec2 uSize;
uniform float uSway;
uniform float uPixel;
uniform float uAlpha;
uniform vec3 uColor;
uniform vec2 uFade;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float speed = 0.85 + 0.3 * aSeed.w;
  vec3 p = aSeed.xyz * uVolume + uVelocity * (uTime * speed);
  p.x += sin(uTime * (0.7 + aSeed.w) + aSeed.z * 40.0) * uSway;
  p.z += cos(uTime * (0.6 + aSeed.w) + aSeed.x * 40.0) * uSway;
  vec3 rel = mod(p - uCenter + 0.5 * uVolume, uVolume) - 0.5 * uVolume;
  vec3 world = uCenter + rel;
  vec3 toCam = cameraPosition - world;
  float dist = length(toCam);
  toCam /= max(dist, 1e-4);
  vec3 dir = normalize(uStreakDir);
  vec3 side = cross(dir, toCam);
  float sl = length(side);
  side = sl > 1e-4 ? side / sl : vec3(1.0, 0.0, 0.0);
  float width = uSize.x * (0.7 + 0.6 * aSeed.w);
  float pixelWorld = dist * uPixel;
  float wide = max(width, pixelWorld * 1.2);
  float length_ = uSize.y * (0.75 + 0.5 * fract(aSeed.w * 7.31));
  vec3 pos = world + side * (position.x * wide) - dir * (position.y * length_);
  float near = smoothstep(uFade.x, uFade.x * 3.0, dist);
  float far = 1.0 - smoothstep(uFade.y * 0.55, uFade.y, dist);
  vAlpha = uAlpha * near * far * (width / wide) * (0.6 + 0.4 * aSeed.w);
  vUv = vec2(position.x + 0.5, position.y);
  vColor = uColor;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}`;

export const PRECIP_FRAGMENT = /* glsl */`
uniform float uRound;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
  float streak = pow(across, 1.4) * mix(1.0, 0.18, vUv.y) * smoothstep(0.0, 0.06, vUv.y);
  vec2 q = vUv * 2.0 - 1.0;
  q.y = (vUv.y - 0.5) * 2.0;
  float flake = 1.0 - smoothstep(0.35, 1.0, length(q));
  float a = mix(streak, flake, uRound) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const SPLASH_VERTEX = /* glsl */`
attribute vec4 aSeed;
uniform float uTime;
uniform vec3 uCenter;
uniform vec3 uVolume;
uniform float uGround;
uniform float uRadius;
uniform float uAlpha;
uniform vec3 uColor;
uniform float uFadeFar;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float age = fract(uTime * (1.6 + 0.7 * aSeed.w) + aSeed.y * 13.7);
  vec2 cell = aSeed.xz * uVolume.xz;
  vec2 rel = mod(cell - uCenter.xz + 0.5 * uVolume.xz, uVolume.xz) - 0.5 * uVolume.xz;
  vec3 world = vec3(uCenter.x + rel.x, uGround + 0.02, uCenter.z + rel.y);
  float dist = length(cameraPosition - world);
  float grow = 0.08 + age * uRadius * (0.6 + 0.8 * aSeed.w);
  world.xz += position.xz * grow;
  vAlpha = uAlpha * (1.0 - age) * (1.0 - age) * (1.0 - smoothstep(uFadeFar * 0.5, uFadeFar, dist));
  vUv = position.xz * 2.0;
  vColor = uColor;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const SPLASH_FRAGMENT = /* glsl */`
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float r = length(vUv);
  float ring = smoothstep(0.55, 0.8, r) * (1.0 - smoothstep(0.8, 1.0, r));
  float a = ring * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const WRAP_SECONDS = 600; // the particle field is statistically uniform, so the periodic restart is invisible

export function createPrecipitation({
  THREE, scene = null, camera, weather, volume = [38, 26, 38], groundY = 0, rainFall = 11, snowFall = 1.6,
  rainStreakM = 0.85, rainWidthM = 0.016, snowSizeM = 0.075, rainColor = '#c4d4e2', snowColor = '#f2f6fb',
  splashRadiusM = 0.34, viewportHeight = 1080, maxRain, maxSnow, maxSplashes, parent = null, seed = 1234,
} = {}) {
  if (!THREE?.Mesh || !THREE.InstancedBufferGeometry || !camera || !weather) throw new TypeError('Precipitation needs THREE, a camera and a weather system');
  const capacity = {
    rain: maxRain ?? 2000, snow: maxSnow ?? 1300, splashes: maxSplashes ?? 140,
  };
  const state = { rain: 0, snow: 0, splash: 0, time: 0, disposed: false };
  const group = new THREE.Group();
  group.name = 'Weather precipitation';
  group.frustumCulled = false;

  let s = (seed >>> 0) || 1;
  const rand = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const base = new THREE.PlaneGeometry(1, 1);
  base.translate(0, 0.5, 0);
  function makeGeometry(count, quad) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
    geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geometry.instanceCount = 0;
    return geometry;
  }
  const flat = new THREE.PlaneGeometry(1, 1);
  flat.rotateX(-Math.PI / 2);
  const rainGeometry = makeGeometry(capacity.rain, base);
  const snowGeometry = makeGeometry(capacity.snow, base);
  const splashGeometry = makeGeometry(capacity.splashes, flat);

  const uniforms = () => ({
    uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uVolume: { value: new THREE.Vector3(...volume) },
    uVelocity: { value: new THREE.Vector3(0, -rainFall, 0) }, uStreakDir: { value: new THREE.Vector3(0, -1, 0) },
    uSize: { value: new THREE.Vector2(rainWidthM, rainStreakM) }, uSway: { value: 0 }, uPixel: { value: 0.002 },
    uAlpha: { value: 0.4 }, uColor: { value: new THREE.Color(rainColor) }, uFade: { value: new THREE.Vector2(0.9, volume[0] * 0.5) },
    uRound: { value: 0 },
  });
  const makeMaterial = (u) => new THREE.ShaderMaterial({ vertexShader: PRECIP_VERTEX, fragmentShader: PRECIP_FRAGMENT, uniforms: u,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: true });
  const rainUniforms = uniforms(), snowUniforms = uniforms();
  snowUniforms.uRound.value = 1;
  snowUniforms.uColor.value.set(snowColor);
  snowUniforms.uSize.value.set(snowSizeM, snowSizeM * 1.15);
  snowUniforms.uSway.value = 0.5;
  snowUniforms.uVelocity.value.set(0, -snowFall, 0);
  const rainMaterial = makeMaterial(rainUniforms), snowMaterial = makeMaterial(snowUniforms);
  const splashUniforms = {
    uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uVolume: { value: new THREE.Vector3(...volume) },
    uGround: { value: groundY }, uRadius: { value: splashRadiusM }, uAlpha: { value: 0.3 }, uColor: { value: new THREE.Color(rainColor) },
    uFadeFar: { value: volume[0] * 0.5 },
  };
  const splashMaterial = new THREE.ShaderMaterial({ vertexShader: SPLASH_VERTEX, fragmentShader: SPLASH_FRAGMENT, uniforms: splashUniforms,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: true });

  const meshes = [['Rain', rainGeometry, rainMaterial], ['Snow', snowGeometry, snowMaterial], ['Splashes', splashGeometry, splashMaterial]]
    .map(([name, geometry, material]) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `Weather ${name}`;
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      mesh.visible = false;
      group.add(mesh);
      return mesh;
    });
  const [rainMesh, snowMesh, splashMesh] = meshes;
  (parent ?? scene)?.add(group);

  let light = 1;
  const lastCamera = new THREE.Vector3();
  const camVelocity = new THREE.Vector3();
  let haveLast = false;
  const tmp = new THREE.Vector3();
  const tint = new THREE.Color();

  const api = {
    group,
    /** Meshes and their materials, for hosts that keep their own render lists. */
    meshes: { rain: rainMesh, snow: snowMesh, splashes: splashMesh },
    materials: [rainMaterial, snowMaterial, splashMaterial],
    /** Brightness of the ambient light, 0..1: rain and snow are tinted by it so they are not glowing at night. */
    setLightLevel(value) { light = Math.min(1, Math.max(0.04, value)); },
    setGround(y) { splashUniforms.uGround.value = y; },
    get counts() { return { rain: rainGeometry.instanceCount, snow: snowGeometry.instanceCount, splashes: splashGeometry.instanceCount }; },
    get visible() { return group.visible && (rainMesh.visible || snowMesh.visible); },

    /** Compile the (single) program ahead of the first rainy frame: call it during loading. */
    async prewarm(renderer, cam = camera) {
      if (!renderer?.compile && !renderer?.compileAsync) return;
      for (const mesh of meshes) mesh.visible = true;
      try { await (renderer.compileAsync ? renderer.compileAsync(group, cam) : renderer.compile(group, cam)); }
      finally { for (const mesh of meshes) mesh.visible = false; }
    },

    update(dt) {
      if (state.disposed) return;
      const budget = weather.budget;
      const rain = weather.rainIntensity, snow = weather.snowIntensity;
      state.time = (state.time + dt) % WRAP_SECONDS;
      const wind = weather.wind;
      const intensityRain = Math.min(1, rain / 0.9);
      const rainCount = Math.round(Math.min(capacity.rain, budget.rain) * Math.pow(intensityRain, 0.85));
      const snowCount = Math.round(Math.min(capacity.snow, budget.snow) * Math.pow(Math.min(1, snow / 0.9), 0.85));
      const splashCount = Math.round(Math.min(capacity.splashes, budget.splashes) * Math.pow(intensityRain, 1.2) * (weather.temperatureC > 0 ? 1 : 0));
      rainGeometry.instanceCount = rainCount;
      snowGeometry.instanceCount = snowCount;
      splashGeometry.instanceCount = splashCount;
      rainMesh.visible = rainCount > 0;
      snowMesh.visible = snowCount > 0;
      splashMesh.visible = splashCount > 0;
      group.visible = rainMesh.visible || snowMesh.visible || splashMesh.visible;
      if (!group.visible) { haveLast = false; return; }

      camera.getWorldPosition(tmp);
      if (haveLast && dt > 1e-5) camVelocity.copy(tmp).sub(lastCamera).multiplyScalar(1 / dt).lerp(camVelocity, 0.8);
      else camVelocity.set(0, 0, 0);
      lastCamera.copy(tmp);
      haveLast = true;
      const center = tmp.clone();
      center.y += volume[1] * 0.25;
      const fov = (camera.fov ?? 60) * Math.PI / 180;
      const pixel = 2 * Math.tan(fov / 2) / viewportHeight;

      if (rainCount > 0) {
        const u = rainUniforms;
        u.uTime.value = state.time;
        u.uCenter.value.copy(center);
        u.uVelocity.value.set(wind[0] * 0.5, -rainFall, wind[2] * 0.5);
        // Orientation follows the motion relative to the camera, clamped so a fast car never lays the rain flat.
        u.uStreakDir.value.copy(u.uVelocity.value).sub(camVelocity.clone().multiplyScalar(0.55));
        u.uStreakDir.value.y = Math.min(u.uStreakDir.value.y, -rainFall * 0.6);
        u.uSize.value.set(rainWidthM, rainStreakM * (0.8 + 0.4 * intensityRain));
        u.uPixel.value = pixel;
        u.uAlpha.value = (0.22 + 0.28 * intensityRain) * (0.35 + 0.65 * light);
        u.uColor.value.copy(tint.set(rainColor)).multiplyScalar(0.25 + 0.75 * light);
      }
      if (snowCount > 0) {
        const u = snowUniforms;
        u.uTime.value = state.time;
        u.uCenter.value.copy(center);
        u.uVelocity.value.set(wind[0] * 0.6, -snowFall, wind[2] * 0.6);
        u.uStreakDir.value.copy(u.uVelocity.value).sub(camVelocity.clone().multiplyScalar(0.35));
        u.uStreakDir.value.y = Math.min(u.uStreakDir.value.y, -0.8);
        u.uPixel.value = pixel;
        u.uAlpha.value = (0.55 + 0.25 * Math.min(1, snow / 0.9)) * (0.4 + 0.6 * light);
        u.uColor.value.copy(tint.set(snowColor)).multiplyScalar(0.3 + 0.7 * light);
      }
      if (splashCount > 0) {
        const u = splashUniforms;
        u.uTime.value = state.time;
        u.uCenter.value.copy(center);
        u.uAlpha.value = (0.16 + 0.2 * intensityRain) * (0.35 + 0.65 * light);
        u.uColor.value.copy(tint.set(rainColor)).multiplyScalar(0.3 + 0.7 * light);
      }
    },

    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      group.removeFromParent();
      for (const g of [rainGeometry, snowGeometry, splashGeometry, base, flat]) g.dispose();
      for (const m of api.materials) m.dispose();
    },
  };
  return api;
}
