// The grime map: one RGBA8 texture per model in UV1, baked on the GPU at load and shared by every car of the model.
//   R ambient occlusion (cosine-weighted visibility of the sky over the model's own geometry, wheels included, glass not)
//   G dirt affinity: where road film settles (crevices, the lower body, rear-facing panels the spray hits, flat tops dust)
//   B mud affinity: sills, the lower doors and bumpers and the panels round and behind each wheel
// A model that ships a baked AO in its UV1 keeps it (the host passes it to wear.setModelGrime instead of baking).
//
// The bake: for each of N directions (Fibonacci sphere, the lower half thinned out), an orthographic depth map of the model, then
// every wear mesh drawn flat in UV1 space testing its texels against that depth (offset along the normal, so no depth bias acne)
// and adding (visible x cos, cos) into a half-float target. A double-sided mesh is tested on both sides and keeps the more exposed
// one: the cars draw everything double-sided, and some panels (a box van's skin) are wound inwards, so their normals point into
// the box, where the liner hides the sky. A last pass turns the sums into AO, mixes in the affinities from each
// texel's height, facing and distance to the wheels, and dilates the charts into their gutters. Work is time-sliced: `step()` does
// as many directions as fit the frame budget, so no frame pays for a whole bake. The four bake programs are prewarmed with
// compileAsync before the first bake (A7: no compile inside a frame). With no directions (MINIMAL) only the affinities bake, and
// R holds a shelter term instead of AO (the wheel wells, and the underbody beneath the floor): six full-target passes.

const DEPTH_SIZE = 512;
const MAX_WHEELS = 6;

const UV_VERTEX = `
  #ifndef USE_UV1
    attribute vec2 uv1;
  #endif
  varying vec3 vModel;
  varying vec3 vNormalModel;
  void main() {
    vModel = (modelMatrix * vec4(position, 1.0)).xyz;
    vNormalModel = normalize(mat3(modelMatrix) * normal);
    gl_Position = vec4(uv1 * 2.0 - 1.0, 0.0, 1.0);
  }`;
// Visibility of one direction, accumulated: (visible x cos, cos) for the side the normal points to, and with TWO_SIDED the same
// for the other side in (z, w).
const ACCUMULATE_FRAGMENT = `
  uniform sampler2D uDepth;
  uniform mat4 uLight;
  uniform vec3 uDirection;
  uniform float uOffset;
  varying vec3 vModel;
  varying vec3 vNormalModel;
  float seen(vec3 n) {
    vec4 clip = uLight * vec4(vModel + n * uOffset, 1.0);
    vec3 ndc = clip.xyz / clip.w;
    return step(ndc.z * 0.5 + 0.5, texture2D(uDepth, ndc.xy * 0.5 + 0.5).r + 1e-4);
  }
  void main() {
    vec3 n = normalize(vNormalModel);
    float facing = dot(n, uDirection);
    // A texel facing away from the direction still counts it (cos 0) so every texel's weights sum the same hemisphere.
    float w = max(facing, 0.0);
    gl_FragColor = vec4(seen(n) * w, w, 0.0, 0.0);
    #ifdef TWO_SIDED
      float back = max(-facing, 0.0);
      gl_FragColor.zw = vec2(seen(-n) * back, back);
    #endif
  }`;
// Per-texel attributes the affinities need: height 0..1, normal y and z (0..1), and 1 + the wheel proximity (0 marks an empty texel).
const ATTRIBUTE_FRAGMENT = `
  uniform vec2 uHeight;
  uniform vec4 uWheels[${MAX_WHEELS}];
  uniform int uWheelCount;
  varying vec3 vModel;
  varying vec3 vNormalModel;
  void main() {
    vec3 n = normalize(vNormalModel);
    float near = 0.0;
    for (int i = 0; i < ${MAX_WHEELS}; i++) {
      if (i >= uWheelCount) break;
      vec3 d = vModel - uWheels[i].xyz;
      float r = uWheels[i].w;
      // The arch round the tyre and the panel behind it, where the tyre throws its spray.
      float around = 1.0 - smoothstep(r * 1.15, r * 2.1, length(d.yz));
      // A tyre throws its spray backwards (the model frame's -z): the sill and door behind a front wheel, the bumper behind a rear one.
      float behind = smoothstep(0.0, -r * 1.6, d.z) * (1.0 - smoothstep(r * 0.4, r * 3.0, abs(d.z) - r));
      near = max(near, max(around, behind * 0.8) * (1.0 - smoothstep(r * 0.9, r * 2.5, d.y + r * 0.3)));
    }
    float h = clamp((vModel.y - uHeight.x) / max(1e-3, uHeight.y - uHeight.x), 0.0, 1.0);
    gl_FragColor = vec4(h, n.y * 0.5 + 0.5, n.z * 0.5 + 0.5, 1.0 + near);
  }`;
// Without the AO directions (MINIMAL): the shelter the body's shape alone gives, as (visibility, 1) in the sum target's front pair.
// A face in the ring round a tyre turned towards its axle (the arch liner, the lip's return) sees mostly tyre and liner, and
// a flat face low inside the footprint (the floor pan, a plate over the axle) sees the floor above it or the road below. With no
// AO at all both took the full sky fill: a pale slab seen through the arch (blind review 9). Faces turned away from a wheel (the
// fender skin, the flare's top), the outer skin at the footprint's edge (doors, sills, bumpers) and upright faces stay open: a
// truck's box sits low in its model's height and inside a footprint its mirrors widen, so a side test alone shaded its skin.
const WELL_FRAGMENT = `
  uniform vec4 uWheels[${MAX_WHEELS}];
  uniform int uWheelCount;
  uniform vec2 uHeight;
  uniform vec4 uFootprint;  // x, z centre and half extents of the model's box
  varying vec3 vModel;
  varying vec3 vNormalModel;
  void main() {
    vec3 n = normalize(vNormalModel);
    float shut = 0.0;
    for (int i = 0; i < ${MAX_WHEELS}; i++) {
      if (i >= uWheelCount) break;
      vec3 d = vModel - uWheels[i].xyz;
      float r = uWheels[i].w;
      float radial = length(d.yz);
      vec3 toAxle = -vec3(0.0, d.y, d.z) / max(radial, 1e-4);
      float ring = smoothstep(r * 0.85, r * 1.0, radial) * (1.0 - smoothstep(r * 1.35, r * 1.75, radial));
      float across = 1.0 - smoothstep(r * 0.8, r * 1.3, abs(d.x));
      shut = max(shut, ring * across * smoothstep(0.1, 0.6, dot(n, toAxle)));
    }
    vec2 inside = abs(vModel.xz - uFootprint.xy) / max(uFootprint.zw, vec2(1e-3));
    float h = (vModel.y - uHeight.x) / max(1e-3, uHeight.y - uHeight.x);
    float under = (1.0 - smoothstep(0.7, 0.92, inside.x)) * (1.0 - smoothstep(0.75, 0.95, inside.y)) * (1.0 - smoothstep(0.26, 0.4, h));
    shut = max(shut, under * smoothstep(0.55, 0.85, abs(n.y)));
    gl_FragColor = vec4(1.0 - 0.8 * shut, 1.0, 0.0, 0.0);
  }`;
const QUAD_VERTEX = `
  varying vec2 vUv;
  void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FINAL_FRAGMENT = `
  uniform sampler2D uSum;
  uniform sampler2D uAttributes;
  uniform float uFront;
  uniform float uAo;
  varying vec2 vUv;
  void main() {
    vec4 sum = texture2D(uSum, vUv);
    vec4 at = texture2D(uAttributes, vUv);
    if (at.w < 0.5 || (uAo > 0.5 && sum.y + sum.w <= 1e-4)) { gl_FragColor = vec4(0.0); return; }
    // The more exposed side of a two-sided texel is the one a viewer sees (one-sided texels have no back weights).
    float front = sum.y > 1e-4 ? sum.x / sum.y : 0.0, back = sum.w > 1e-4 ? sum.z / sum.w : 0.0;
    float ao = clamp(max(front, back), 0.0, 1.0);
    // Contact AO reads darker than the raw visibility: lift the open panels, keep the crevices.
    // (An affinity-only bake's sum holds the wells' occlusion alone, already final.)
    ao = uAo > 0.5 ? smoothstep(0.0, 0.85, ao) : sum.y > 1e-4 ? front : 1.0;
    float h = at.x, ny = at.y * 2.0 - 1.0, nz = at.z * 2.0 - 1.0, wheel = at.w - 1.0;
    if (back > front) { ny = -ny; nz = -nz; }
    float crevice = 1.0 - ao;
    float low = 1.0 - smoothstep(0.15, 0.7, h);
    float rear = smoothstep(0.2, -0.8, nz * uFront);
    float up = smoothstep(0.6, 0.95, ny);
    // Road film settles low and in the crevices; the spray on the tail fades upwards with the rest (a high rear panel took nearly the
    // sill's film and read as blotched in blind review 8).
    float dirt = clamp(0.14 + crevice * 0.6 + low * 0.4 + rear * 0.3 * (0.35 + 0.65 * low) + up * 0.12, 0.0, 1.0);
    float mud = clamp(smoothstep(0.42, 0.05, h) * 0.75 + wheel * 0.7 + smoothstep(-0.2, -0.8, ny) * low * 0.3 - up * 0.4, 0.0, 1.0);
    gl_FragColor = vec4(ao, dirt, mud, 1.0);
  }`;
// One texel of dilation: an empty texel takes the mean of its covered neighbours (alpha marks coverage).
const DILATE_FRAGMENT = `
  uniform sampler2D uSource;
  uniform vec2 uTexel;
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(uSource, vUv);
    if (c.a > 0.5) { gl_FragColor = c; return; }
    vec4 total = vec4(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 s = texture2D(uSource, vUv + vec2(float(x), float(y)) * uTexel);
      total += vec4(s.rgb * s.a, s.a);
    }
    gl_FragColor = total.a > 0.0 ? vec4(total.rgb / total.a, 1.0) : vec4(0.0);
  }`;

// N directions over the sphere, the upper hemisphere denser (the sky lights a car; the road under it mostly occludes).
export function bakeDirections(count) {
  const out = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    // y from 1 down to -0.6: below the horizon only grazing directions (light bounced off the road).
    const y = 1 - (i + 0.5) / count * 1.6;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    out.push([Math.cos(i * golden) * r, y, Math.sin(i * golden) * r]);
  }
  return out;
}

export function createGrimeBaker({ THREE }) {
  const quad = new THREE.BufferGeometry();
  quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const flat = (fragmentShader, uniforms, extra = {}) => new THREE.ShaderMaterial({
    vertexShader: QUAD_VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, ...extra });
  // Plain depth (no logarithmic depth even when the game's renderer uses it), compared linearly in the accumulate pass.
  const depthMaterial = new THREE.ShaderMaterial({ colorWrite: false, side: THREE.DoubleSide,
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }' });
  const accumulate = new THREE.ShaderMaterial({
    vertexShader: UV_VERTEX, fragmentShader: ACCUMULATE_FRAGMENT, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    uniforms: { uDepth: { value: null }, uLight: { value: new THREE.Matrix4() }, uDirection: { value: new THREE.Vector3() }, uOffset: { value: 0.01 } },
  });
  // The two-sided variant shares the uniforms, so one set per direction drives both.
  const accumulateTwoSided = accumulate.clone();
  accumulateTwoSided.uniforms = accumulate.uniforms;
  accumulateTwoSided.defines = { TWO_SIDED: '' };
  const attributes = new THREE.ShaderMaterial({
    vertexShader: UV_VERTEX, fragmentShader: ATTRIBUTE_FRAGMENT, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    uniforms: { uHeight: { value: new THREE.Vector2(0, 1) }, uWheels: { value: Array.from({ length: MAX_WHEELS }, () => new THREE.Vector4()) },
      uWheelCount: { value: 0 } },
  });
  const wells = new THREE.ShaderMaterial({
    vertexShader: UV_VERTEX, fragmentShader: WELL_FRAGMENT, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    blending: THREE.NoBlending, uniforms: { uWheels: attributes.uniforms.uWheels, uWheelCount: attributes.uniforms.uWheelCount,
      uHeight: attributes.uniforms.uHeight, uFootprint: { value: new THREE.Vector4() } },
  });
  const final = flat(FINAL_FRAGMENT, { uSum: { value: null }, uAttributes: { value: null }, uFront: { value: 1 }, uAo: { value: 1 } });
  const dilate = flat(DILATE_FRAGMENT, { uSource: { value: null }, uTexel: { value: new THREE.Vector2() } });
  const quadMesh = new THREE.Mesh(quad, final);
  quadMesh.frustumCulled = false;
  const quadScene = new THREE.Scene().add(quadMesh);
  const flatCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  function state(renderer) {
    const saved = { target: renderer.getRenderTarget(), autoClear: renderer.autoClear, color: renderer.getClearColor(new THREE.Color()),
      alpha: renderer.getClearAlpha(), xr: renderer.xr?.enabled, shadow: renderer.shadowMap.autoUpdate };
    return () => {
      renderer.setRenderTarget(saved.target);
      renderer.autoClear = saved.autoClear;
      renderer.setClearColor(saved.color, saved.alpha);
      if (renderer.xr) renderer.xr.enabled = saved.xr;
      renderer.shadowMap.autoUpdate = saved.shadow;
    };
  }

  // Compile the bake programs off the frame (KHR_parallel_shader_compile where available).
  async function prewarm(renderer) {
    const scene = new THREE.Scene();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(9), 3));
    geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(6), 2));
    for (const material of [depthMaterial, accumulate, accumulateTwoSided, attributes, wells, final, dilate]) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
    // Compile against a render target, as the bake draws: three keys a program on the output colour space and tone mapping,
    // which are the canvas's with no target bound (sRGB, the renderer's tone mapping) and linear, none, for a target. Compiled
    // for the canvas, every pass linked again at the first bake, inside a frame (the in-game MINIMAL smoke caught three).
    // compile() runs synchronously inside compileAsync, so the target only needs binding for the call.
    const target = new THREE.WebGLRenderTarget(1, 1);
    const saved = renderer.getRenderTarget?.() ?? null;
    let ready;
    renderer.setRenderTarget?.(target);
    try { ready = renderer.compileAsync(scene, flatCamera); } finally { renderer.setRenderTarget?.(saved); }
    try { await ready; } finally { geometry.dispose(); target.dispose(); }
  }

  // Start a bake for a prepared model (wear.js record). Returns a job: `step(renderer, allows)` runs directions while
  // `allows()` says the frame has room, `done`, `texture` (the RGBA8 grime map, valid once done), `progress`, `dispose()`.
  function start(record, { size = 512, directions = 64, wheels = [], occluders } = {}) {
    const { scene: source, meshes } = record;
    source.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(source.matrixWorld).invert();
    // Occluders: every opaque mesh of the model, in the model frame (glass lets the sky in).
    const depthScene = new THREE.Scene(), uvScene = new THREE.Scene();
    const box = new THREE.Box3();
    const toModel = node => new THREE.Matrix4().multiplyMatrices(inverse, node.matrixWorld);
    source.traverse(node => {
      if (!node.isMesh || node.isInstancedMesh || !node.visible) return;
      const materials = [node.material].flat();
      if (occluders ? !occluders(node) : materials.every(m => m.transparent || m.transmission > 0)) return;
      const copy = new THREE.Mesh(node.geometry, depthMaterial);
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(toModel(node));
      copy.matrixWorld.copy(copy.matrix);
      copy.frustumCulled = false;
      depthScene.add(copy);
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      box.union(node.geometry.boundingBox.clone().applyMatrix4(copy.matrix));
    });
    for (const mesh of meshes) {
      if (!mesh.geometry.attributes.uv1) continue;
      const twoSided = [mesh.material].flat().some(material => material?.side === THREE.DoubleSide);
      const copy = new THREE.Mesh(mesh.geometry, twoSided ? accumulateTwoSided : accumulate);
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(toModel(mesh));
      copy.matrixWorld.copy(copy.matrix);
      copy.frustumCulled = false;
      uvScene.add(copy);
    }
    depthScene.matrixWorldAutoUpdate = false;
    uvScene.matrixWorldAutoUpdate = false;
    const centre = box.getCenter(new THREE.Vector3()), radius = box.getSize(new THREE.Vector3()).length() * 0.5 + 0.05;
    const depthTarget = new THREE.WebGLRenderTarget(DEPTH_SIZE, DEPTH_SIZE, { depthBuffer: true });
    depthTarget.depthTexture = new THREE.DepthTexture(DEPTH_SIZE, DEPTH_SIZE, THREE.UnsignedIntType);
    const sum = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const attributeTarget = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const ping = [0, 1].map(() => new THREE.WebGLRenderTarget(size, size, { depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false }));
    for (const target of ping) target.texture.colorSpace = THREE.NoColorSpace;
    const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.01, radius * 4);
    const list = bakeDirections(directions);
    const wheelList = wheels.slice(0, MAX_WHEELS);
    let next = 0, finished = false, output = null, cleared = false;
    const job = {
      get done() { return finished; },
      // Whether the map's R is a full AO (an affinity-only bake writes only the wells' and underbody's shelter there).
      ao: list.length > 0,
      get progress() { return finished ? 1 : next / (list.length + 2); },
      get texture() { return output?.texture ?? null; },
      step(renderer, allows = () => true) {
        if (finished) return true;
        const restore = state(renderer);
        renderer.autoClear = false;
        if (renderer.xr) renderer.xr.enabled = false;
        renderer.shadowMap.autoUpdate = false;
        try {
          if (!cleared) {
            renderer.setClearColor(0x000000, 0);
            renderer.setRenderTarget(sum);
            renderer.clear(true, false, false);
            // Attributes once.
            renderer.setRenderTarget(attributeTarget);
            renderer.clear(true, false, false);
            attributes.uniforms.uHeight.value.set(box.min.y, box.max.y);
            wheelList.forEach((wheel, i) => attributes.uniforms.uWheels.value[i].set(...wheel));
            attributes.uniforms.uWheelCount.value = wheelList.length;
            uvScene.overrideMaterial = attributes;
            renderer.render(uvScene, flatCamera);
            if (list.length === 0) {
              const middle = box.getCenter(new THREE.Vector3()), half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
              wells.uniforms.uFootprint.value.set(middle.x, middle.z, half.x, half.z);
              renderer.setRenderTarget(sum);
              uvScene.overrideMaterial = wells;
              renderer.render(uvScene, flatCamera);
            }
            uvScene.overrideMaterial = null;
            cleared = true;
            if (!allows()) return false;
          }
          while (next < list.length) {
            const d = list[next++];
            camera.position.set(centre.x + d[0] * radius * 2, centre.y + d[1] * radius * 2, centre.z + d[2] * radius * 2);
            camera.up.set(Math.abs(d[1]) > 0.95 ? 1 : 0, Math.abs(d[1]) > 0.95 ? 0 : 1, 0);
            camera.lookAt(centre);
            camera.updateMatrixWorld(true);
            camera.updateProjectionMatrix();
            renderer.setRenderTarget(depthTarget);
            renderer.clear(false, true, false);
            renderer.render(depthScene, camera);
            accumulate.uniforms.uDepth.value = depthTarget.depthTexture;
            accumulate.uniforms.uLight.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            accumulate.uniforms.uDirection.value.set(d[0], d[1], d[2]);
            accumulate.uniforms.uOffset.value = radius * 2 / DEPTH_SIZE * 2.5;
            renderer.setRenderTarget(sum);
            renderer.render(uvScene, flatCamera);
            if (!allows()) return false;
          }
          // Final: affinities, then three texels of dilation into the gutters.
          quadMesh.material = final;
          final.uniforms.uSum.value = sum.texture;
          final.uniforms.uAttributes.value = attributeTarget.texture;
          final.uniforms.uAo.value = list.length > 0 ? 1 : 0;
          renderer.setRenderTarget(ping[0]);
          renderer.clear(true, false, false);
          renderer.render(quadScene, flatCamera);
          quadMesh.material = dilate;
          dilate.uniforms.uTexel.value.set(1 / size, 1 / size);
          let read = 0;
          for (let pass = 0; pass < 3; pass++) {
            dilate.uniforms.uSource.value = ping[read].texture;
            renderer.setRenderTarget(ping[1 - read]);
            renderer.render(quadScene, flatCamera);
            read = 1 - read;
          }
          output = ping[read];
          ping[1 - read].dispose();
          depthTarget.depthTexture.dispose();
          depthTarget.dispose();
          sum.dispose();
          attributeTarget.dispose();
          next++;
          finished = true;
          return true;
        } finally {
          restore();
        }
      },
      dispose() {
        for (const target of [...ping, sum, attributeTarget, depthTarget]) target.dispose();
        depthTarget.depthTexture?.dispose();
        output = null;
      },
    };
    return job;
  }

  return {
    prewarm,
    start,
    dispose() {
      for (const material of [depthMaterial, accumulate, accumulateTwoSided, attributes, wells, final, dilate]) material.dispose();
      quad.dispose();
    },
  };
}

// Wheel spheres (model frame, [x, y, z, radius]) from a prepared scene's tyre or wheel nodes, for the mud affinity.
export function wheelSpheres(THREE, scene, names = /^(?:Tire|Wheel)_(?:FL|FR|RL|RR|ML|MR|M?\d)$/) {
  scene.updateMatrixWorld(true);
  const inverse = new THREE.Matrix4().copy(scene.matrixWorld).invert();
  const out = [], seen = new Set();
  scene.traverse(node => {
    if (!names.test(node.name ?? '')) return;
    const label = node.name.replace(/^(?:Tire|Wheel)_/, '');
    if (seen.has(label)) return;
    const box = new THREE.Box3().setFromObject(node);
    if (box.isEmpty()) return;
    seen.add(label);
    box.applyMatrix4(inverse);
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    out.push([centre.x, centre.y, centre.z, Math.max(size.y, size.z) * 0.5]);
  });
  return out;
}
