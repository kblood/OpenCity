// Fixed-camera scratch lab (the A3e visual gate): one car under the game's daylight, scripted strokes, fixed views and image metrics.
// scripts/scratch-reference.mjs drives it. By hand: `npm run dev`, then /tools/scratch-lab/index.html?scene=ref&quality=HIGH&view=side.
// Query: quality (HIGH | MEDIUM | LOW | MINIMAL), model (a vehicle-assets id), scene (ref | all | none), system=off (no scratch system
// at all, for the clean-paint A/B), view (shown on load). The game's car look is on by default; env=off (no car reflections, and the
// paint's metalness capped as the game does then), contact=off (no contact shadow), paint=off (no peel or flakes), metal=raw (no cap
// even without reflections), coat=<roughness> (override the paint's clear coat).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createScratchSystem } from '../../src/vendor/extensions/vehicle-damage/scratch-gpu.js';
import { STROKE_KINDS, bumpStroke, gashStrokes, makeStroke, newTrail, scrapeSpan } from '../../src/vendor/extensions/vehicle-damage/scratch-model.js';

const params = new URLSearchParams(location.search);
const quality = (params.get('quality') ?? 'HIGH').toUpperCase();
const model = params.get('model') ?? 'aster_sedan';
const sceneName = params.get('scene') ?? 'ref';
const systemOn = params.get('system') !== 'off';
const envOn = params.get('env') !== 'off';
const WIDTH = 1280, HEIGHT = 800;

// The game's daylight (src/game lighting at noon): ACES at 1.12, a sky and ground hemisphere and the sun from the south-west.
const renderer = new THREE.WebGLRenderer({ antialias: quality !== 'MINIMAL', preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(WIDTH, HEIGHT);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#b7c9cd'); // the game's noon sky (main.js SKY)
scene.add(new THREE.HemisphereLight('#e0eef0', '#8f7e68', 2.15));
const sun = new THREE.DirectionalLight('#fff0d6', 2.5);
sun.position.set(-37, 58, -24);
scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: '#3d4247', roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
const camera = new THREE.PerspectiveCamera(59, WIDTH / HEIGHT, 0.05, 200);

const WHEELS = ['FL', 'FR', 'RL', 'RR'].flatMap(corner => [`Steer_${corner}`, `Wheel_${corner}`, `Tire_${corner}`]);
const root = (await new GLTFLoader().loadAsync(`/vehicle-assets/${model}.glb`)).scene;
scene.add(root);
root.updateWorldMatrix(true, true);
const box = new THREE.Box3().setFromObject(root);
const min = box.min, max = box.max, size = box.getSize(new THREE.Vector3());

// A 1.6 s grind along a wall at 30 km/h on the right flank, built by the game's own stroke model (one sample per six ticks, as the
// flank probe reports it).
function wallGrind() {
  const trail = newTrail(), strokes = new Set();
  const x = max.x - 0.04, y = min.y + size.y * 0.42;
  for (let i = 0; i < 16; i++) {
    const result = scrapeSpan(trail, { front: [x, y, max.z - 0.6], rear: [x, y, min.z + 0.5], normal: [1, 0, 0], speed: 8.3, serial: 1 + i });
    if (result) strokes.add(result.stroke);
  }
  return [...strokes];
}
// Every kind of mark at once, for looking around: two right-flank scrapes, a slanted left sideswipe, a glancing front-left corner
// hit and a rear bump.
function everything() {
  const y = min.y + size.y * 0.42, x = max.x - 0.05;
  const corner = [min.x + 0.35, min.y + size.y * 0.35, max.z - 0.02];
  return [
    makeStroke(STROKE_KINDS.scrape, [x, y, max.z - 0.5], [x, y - 0.03, min.z + 0.45], [1, 0, 0], 0.05, 0.95, 1234),
    makeStroke(STROKE_KINDS.scrape, [x, y + 0.16, max.z - 1.2], [x, y + 0.18, min.z + 1.6], [1, 0, 0], 0.03, 0.45, 777),
    makeStroke(STROKE_KINDS.scrape, [min.x + 0.05, y + 0.1, max.z - 0.8], [min.x + 0.05, y - 0.08, min.z + 1.8], [-1, 0, 0], 0.045, 0.7, 4242),
    ...gashStrokes({ point: corner, normal: [0, 0, 1], deltaV: 8, serial: 9, stage: 0, slide: [1, 0, 0] }),
    ...gashStrokes({ point: corner, normal: [0, 0, 1], deltaV: 8, serial: 9, stage: 1, slide: [1, 0, 0] }),
    bumpStroke({ point: [0.3, min.y + size.y * 0.35, min.z + 0.02], normal: [0, 0, -1], speed: 5, serial: 3 }),
  ];
}
// The game's material tweaks (src/game/vehicles/visuals.js): metallic paint capped when there is nothing to reflect, the clear coat
// near a mirror, glass alpha-blended instead of transmissive, raked panes mirroring the sky.
root.traverse(node => {
  for (const material of [node.material ?? []].flat()) {
    if (material.name === 'Paint' || material.name.startsWith('Paint_DeepPetrol')) {
      if (!envOn && params.get('metal') !== 'raw') material.metalness = Math.min(0.52, material.metalness);
      if (material.clearcoat > 0) material.clearcoatRoughness = Math.min(0.04, material.clearcoatRoughness);
    }
    if (material.name.startsWith('Paint') && params.has('coat')) material.clearcoatRoughness = Number(params.get('coat'));
    if (!material.transmission) continue;
    Object.assign(material, { transmission: 0, transparent: true, opacity: 0.28, depthWrite: false, metalness: 0 });
    if (/^Glass(?:_|$)/.test(material.name)) {
      material.color.set('#263b4a');
      Object.assign(material, { opacity: 0.55, roughness: 0.15 });
      material.specularColor.set('#d0e3f0');
      material.customProgramCacheKey = () => 'opencity-sky-glass';
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
          float skyFacing = smoothstep(0.30, 0.80, dot(normalize(normal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
          outgoingLight = mix(outgoingLight, vec3(0.50, 0.60, 0.68), skyFacing * 0.42);
          diffuseColor.a = mix(diffuseColor.a, 0.84, skyFacing);
          #include <opaque_fragment>`);
      };
    }
  }
});
// Car reflections (vehicle/reflections.js) on the car's exterior materials, under the same noon light (the game's car-light.js).
if (envOn) {
  const { createCarReflections, specularOnlyEnvironment } = await import('../../src/vendor/extensions/vehicle/reflections.js');
  specularOnlyEnvironment(THREE);
  const reflections = createCarReflections({ THREE, renderer });
  const linear = color => new THREE.Color(color).toArray();
  reflections.update({ sky: linear(scene.background), skyLight: linear(new THREE.Color('#e0eef0').multiplyScalar(2.15)),
    groundLight: linear(new THREE.Color('#8f7e68').multiplyScalar(2.15)), sun: linear(new THREE.Color('#fff0d6').multiplyScalar(2.5)),
    sunDirection: sun.position.clone().normalize().toArray(), windows: 0, haze: 0 });
  root.traverse(node => { for (const material of [node.material ?? []].flat()) if (reflections.wants(material)) reflections.apply(material); });
  window.reflections = reflections;
}
// Paint detail (vehicle/paint.js): orange peel and flakes, on MEDIUM and HIGH as in the game.
if (params.get('paint') !== 'off') {
  const { createCarPaint } = await import('../../src/vendor/extensions/vehicle/paint.js');
  const paint = createCarPaint({ THREE, detail: quality === 'MEDIUM' || quality === 'HIGH' ? 1 : 0 });
  root.traverse(node => { for (const material of [node.material ?? []].flat()) if (paint.wants(material)) paint.apply(material); });
}
// The car's contact shadow (vehicle/contact-shadows.js).
if (params.get('contact') !== 'off') {
  const { createContactShadows } = await import('../../src/vendor/extensions/vehicle/contact-shadows.js');
  const shadows = createContactShadows({ THREE });
  scene.add(shadows.mesh);
  shadows.begin();
  shadows.add({ position: [0, 0, 0], quaternion: [0, 0, 0, 1], width: size.x * 0.92, length: size.z * 0.96, ground: 0.001 });
  shadows.end();
}
const strokes = sceneName === 'ref' ? wallGrind() : sceneName === 'all' ? everything() : [];
const system = systemOn ? createScratchSystem({ THREE }) : null;
const skin = system?.attach(root, { quality, wheels: WHEELS });
if (skin) { if (strokes.length) skin.set(strokes); else skin.warm(); }
// The empty field, swapped in to render the same car clean for the metrics.
const blank = new THREE.DataTexture(new Uint8Array([0, 0, 128, 128]), 1, 1);
blank.needsUpdate = true;
const marks = on => { if (skin?.mask) skin.uniforms.uScratchMap.value = on ? skin.mask.texture : blank; };

const views = {
  // The visual-gate set: close side, three-quarter front, chase and top.
  side: [[max.x + 1.35, min.y + size.y * 0.48, 0.15], [max.x, min.y + size.y * 0.42, 0.15]],
  q34: [[max.x + 2.7, min.y + 1.45, max.z + 2.2], [0.2, min.y + 0.55, 0.3]],
  chase: [[1.4, min.y + 2.3, min.z - 5.0], [0, min.y + 0.8, max.z * 0.4]],
  top: [[max.x + 1.0, min.y + 5.2, 0.15], [0.1, min.y + 0.5, 0.15]],
  // Working views.
  close: [[max.x + 0.9, min.y + size.y * 0.55, 0.3], [max.x, min.y + size.y * 0.4, -0.2]],
  closer: [[max.x + 0.45, min.y + size.y * 0.5, 0.5], [max.x, min.y + size.y * 0.4, 0.2]],
  mid: [[max.x + 3.2, min.y + 1.3, 1.2], [0, min.y + 0.6, 0]],
  left: [[min.x - 3.2, min.y + 1.3, 0.8], [0, min.y + 0.6, 0]],
  front: [[min.x - 1.2, min.y + 1.2, max.z + 2.2], [min.x + 0.4, min.y + 0.5, max.z]],
  gash: [[min.x - 0.2, min.y + size.y * 0.5, max.z + 0.9], [min.x + 0.35, min.y + size.y * 0.35, max.z]],
  rear: [[1.0, min.y + 1.3, min.z - 2.6], [0.3, min.y + 0.5, min.z]],
};

function render(view, offset = [0, 0, 0]) {
  const [eye, at] = views[view];
  camera.position.set(eye[0] + offset[0], eye[1] + offset[1], eye[2] + offset[2]);
  camera.lookAt(at[0] + offset[0], at[1] + offset[1], at[2] + offset[2]);
  camera.updateMatrixWorld();
  skin?.tick();
  renderer.render(scene, camera);
}
function grab() {
  const gl = renderer.getContext();
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels; // rows bottom-up
}
const luminance = (pixels, i) => 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
// Screen position of a model-frame point, in readPixels coordinates (y up).
const project = point => {
  const v = new THREE.Vector3(...point).applyMatrix4(root.matrixWorld).project(camera);
  return [(v.x * 0.5 + 0.5) * WIDTH, (v.y * 0.5 + 0.5) * HEIGHT];
};
// A scrape's band on screen: the quad from end to end, `reach` metres either side of its line across the face.
function bandQuad(stroke, reach) {
  const course = new THREE.Vector3(...stroke.b).sub(new THREE.Vector3(...stroke.a)).normalize();
  const across = new THREE.Vector3().crossVectors(new THREE.Vector3(...stroke.n), course).normalize().multiplyScalar(reach);
  const corner = (end, sign) => project(new THREE.Vector3(...end).addScaledVector(across, sign).toArray());
  return [corner(stroke.a, 1), corner(stroke.b, 1), corner(stroke.b, -1), corner(stroke.a, -1)];
}
function inside(quad, x, y) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = quad[i], [bx, by] = quad[(i + 1) % 4];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross !== 0) { if (sign && Math.sign(cross) !== sign) return false; sign = Math.sign(cross); }
  }
  return true;
}
const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
// The pixels the marks change in this view (sum of |RGB| differences from the same car clean above 12/255).
function markedRegion(view) {
  marks(false); render(view); const clean = grab();
  marks(true); render(view); const marked = grab();
  const region = [];
  for (let y = 1; y < HEIGHT - 1; y++) for (let x = 1; x < WIDTH - 1; x++) {
    const i = (y * WIDTH + x) * 4;
    if (Math.abs(marked[i] - clean[i]) + Math.abs(marked[i + 1] - clean[i + 1]) + Math.abs(marked[i + 2] - clean[i + 2]) > 12) region.push(y * WIDTH + x);
  }
  return { region, clean, marked };
}

window.lab = {
  quality, model, scene: sceneName, strokes,
  views: Object.keys(views),
  render(view) { render(view); return renderer.info.programs.length; },
  // A downscaled PNG of a view (data URL), for the committed reference images.
  shot(view, width = 640, height = 400) {
    render(view);
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(renderer.domElement, 0, 0, width, height);
    return canvas.toDataURL('image/png');
  },
  // The full frame (base64 RGBA, rows bottom-up), for a pixel diff when two digests disagree.
  pixels(view) {
    render(view);
    const pixels = grab();
    let text = '';
    for (let i = 0; i < pixels.length; i += 0x8000) text += String.fromCharCode.apply(null, pixels.subarray(i, i + 0x8000));
    return btoa(text);
  },
  // A digest of the full-resolution frame, for exact clean-paint A/B across page loads: FNV-1a of every pixel and of each row.
  digest(view) {
    render(view);
    const pixels = grab(), rows = [];
    let all = 0x811c9dc5;
    for (let y = 0; y < HEIGHT; y++) {
      let row = 0x811c9dc5;
      for (let i = y * WIDTH * 4, end = i + WIDTH * 4; i < end; i++) { row = Math.imul(row ^ pixels[i], 16777619); all = Math.imul(all ^ pixels[i], 16777619); }
      rows.push(row >>> 0);
    }
    return { all: all >>> 0, rows };
  },
  // What the marks do to this view's image: how many pixels they change, how many of those fall outside the scrape bands (0.2 m either
  // side of each scrape's line), near-white pixels and isolated bright dots among them, and the dominant line orientation in them
  // against the scrape's own direction on screen.
  metrics(view) {
    if (!skin?.mask) return null;
    const { region, marked } = markedRegion(view);
    const quads = strokes.filter(stroke => stroke.k === STROKE_KINDS.scrape).map(stroke => bandQuad(stroke, 0.2));
    let outside = 0, white = 0, dots = 0, jxx = 0, jyy = 0, jxy = 0;
    for (const p of region) {
      const x = p % WIDTH, y = (p - x) / WIDTH, i = p * 4;
      if (quads.length && !quads.some(quad => inside(quad, x + 0.5, y + 0.5))) outside++;
      if (Math.min(marked[i], marked[i + 1], marked[i + 2]) >= 225) white++;
      const l = luminance(marked, i);
      if (NEIGHBOURS.every(([dx, dy]) => luminance(marked, i + (dy * WIDTH + dx) * 4) < l - 40)) dots++;
      // Structure tensor of the marked image's luminance (central differences).
      const gx = (luminance(marked, i + 4) - luminance(marked, i - 4)) / 2, gy = (luminance(marked, i + WIDTH * 4) - luminance(marked, i - WIDTH * 4)) / 2;
      jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
    }
    const count = region.length || 1;
    // The lines run across the dominant gradient.
    const gradient = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
    const lines = ((gradient + Math.PI / 2) * 180 / Math.PI + 180) % 180;
    const coherence = Math.hypot(jxx - jyy, 2 * jxy) / Math.max(1e-6, jxx + jyy);
    let expected = null;
    const scrape = strokes.find(stroke => stroke.k === STROKE_KINDS.scrape);
    if (scrape) { const [ax, ay] = project(scrape.a), [bx, by] = project(scrape.b); expected = ((Math.atan2(by - ay, bx - ax) * 180 / Math.PI) + 360) % 180; }
    const deviation = expected === null ? null : Math.min(Math.abs(lines - expected), 180 - Math.abs(lines - expected));
    return { pixels: region.length, outsideBand: quads.length ? outside / count : null, white: white / count, dotsPer10k: dots / count * 1e4,
      lineAngle: lines, scrapeAngle: expected, deviation, coherence };
  },
  // Flicker in motion: the camera slides along the car in quarter-pixel steps (at the view's focus); the mean luminance change per step
  // over the marked pixels, with the marks and without them (clean paint over the same pixels).
  shimmer(view, steps = 8) {
    if (!skin?.mask) return null;
    const { region } = markedRegion(view);
    const [eye, at] = views[view];
    const metresPerPixel = 2 * Math.hypot(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / HEIGHT;
    let lastMarked = null, lastClean = null, marked = 0, clean = 0;
    for (let k = 0; k <= steps; k++) {
      const offset = [0, 0, k * metresPerPixel * 0.25];
      marks(true); render(view, offset); const m = grab();
      marks(false); render(view, offset); const c = grab();
      if (lastMarked) for (const p of region) {
        marked += Math.abs(luminance(m, p * 4) - luminance(lastMarked, p * 4));
        clean += Math.abs(luminance(c, p * 4) - luminance(lastClean, p * 4));
      }
      lastMarked = m; lastClean = c;
    }
    marks(true);
    const samples = Math.max(1, region.length * steps);
    return { marked: marked / samples, clean: clean / samples };
  },
  // Milliseconds per frame over `frames` renders of a view (gl.finish at the end), for rough before/after cost.
  time(view, frames = 200) {
    render(view);
    const gl = renderer.getContext();
    const start = performance.now();
    for (let i = 0; i < frames; i++) renderer.render(scene, camera);
    gl.finish();
    return (performance.now() - start) / frames;
  },
};
render(params.get('view') ?? 'side');
window.labReady = true;
