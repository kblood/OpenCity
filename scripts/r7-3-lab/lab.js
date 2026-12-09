// R7-3 archetype lab: draws one kit descriptor (real-size or legacy) the way the city does, so a fixed camera can
// photograph it on every tier by day and night. The shell boxes are one instanced mesh (the city batches them per tile);
// everything else goes through the game's own `createBuildingsView` (details, lit panels, glass, signs, pools, doors),
// with the game's lighting numbers (main.js) and tier table (quality.js). A 1.76 m figure and a real car model stand
// in the frame for scale. Driven from scripts/r7-3-shots.mjs through window.__lab.
// R7-4: the shell and the room-facing panes take the city's facades (kit params for real-size descriptors, the city's own
// mapping for legacy shells); `?facades=off` draws them plain, the before shots.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { buildSite, createNamer, seeded, lightLevel, ALL_ARCHETYPES } from '../../src/vendor/extensions/buildings/index.js';
import { createBuildingsView } from '../../src/game/buildings/view.js';
import { QUALITY } from '../../src/game/quality.js';
import { createCityFacades, facadeLighting, facadesEnabled, structureFacade } from '../../src/game/city/facades.js';
import { kitSite } from '../../src/vendor/extensions/facades/kit.js';

const SKY_DAY = '#b7c9cd', SKY_NIGHT = '#0a1020';
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(SKY_DAY, 45, 130);
const camera = new THREE.PerspectiveCamera(59, 1, 0.11, 140);
const hemisphere = new THREE.HemisphereLight('#e0eef0', '#8f7e68', 2.15);
const sun = new THREE.DirectionalLight('#fff0d6', 2.5);
scene.add(hemisphere, sun, sun.target);
const world = new THREE.Group();
scene.add(world);

const box = new THREE.BoxGeometry(1, 1, 1);
const shellMaterial = new THREE.MeshStandardMaterial({ roughness: 0.85 });
const facades = facadesEnabled(location.search) ? createCityFacades({ THREE, renderer, tier: 'HIGH' }) : null;
if (facades) facades.patch(shellMaterial);
const facadeLight = {};
const NEAR0 = 0.11;
const stage = { site: null, view: null, shell: null, extras: new THREE.Group(), tier: 'HIGH', hour: 14, loaded: false };
world.add(stage.extras);

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
let carTemplate = null;
async function loadCar() {
  try {
    const gltf = await loader.loadAsync('/vehicle-assets/aster_sedan.glb');
    carTemplate = gltf.scene;
  } catch (error) {
    console.warn('car model failed, using a box', error.message);
  }
}

function figureMesh() {
  const group = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: '#d9a07a', roughness: 0.7 });
  const shirt = new THREE.MeshStandardMaterial({ color: '#e8541c', roughness: 0.7 });
  const legs = new THREE.MeshStandardMaterial({ color: '#2a3a55', roughness: 0.8 });
  // 1.76 m: legs 0.86, torso 0.6, head 0.3 (the player capsule is radius 0.34, height 1.76).
  const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.86, 12), legs); lower.position.y = 0.43;
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.2, 0.6, 12), shirt); torso.position.y = 1.16;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.135, 14, 10), skin); head.position.y = 1.625;
  for (const m of [lower, torso, head]) { m.castShadow = true; group.add(m); }
  return group;
}

function carMesh() {
  const group = new THREE.Group();
  if (carTemplate) {
    const car = carTemplate.clone(true);
    car.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.add(car);
    return group;
  }
  const paint = new THREE.MeshStandardMaterial({ color: '#8a1f2b', roughness: 0.4, metalness: 0.4 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.75, 4.6), paint); body.position.y = 0.65;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 2.3), paint); cabin.position.set(0, 1.3, -0.2);
  for (const m of [body, cabin]) { m.castShadow = true; group.add(m); }
  return group;
}

function setLighting(hour) {
  const dark = hour < 6 || hour > 19.5 ? 1 : hour < 7.5 ? 0.5 : hour > 18 ? 0.5 : 0;
  stage.dark = dark;
  const day = 1 - dark;
  scene.background = new THREE.Color(dark > 0.7 ? SKY_NIGHT : SKY_DAY);
  scene.fog.color.copy(scene.background);
  hemisphere.color.set(dark > 0.7 ? '#4a5f8c' : '#e0eef0');
  hemisphere.groundColor.set(dark > 0.7 ? '#1c1a1f' : '#8f7e68');
  hemisphere.intensity = 2.15 * day + 0.55 * dark;
  sun.color.set(dark > 0.7 ? '#9db4e8' : '#fff0d6');
  sun.intensity = 2.5 * day + 0.28 * dark;
  renderer.toneMappingExposure = 1.12;
  if (facades) facades.setLighting(facadeLighting(dark, scene.background, scene.fog.color, facadeLight));
  return dark;
}

function applyLights() {
  const { view, site, dark } = stage;
  if (!view) return;
  for (const light of site.lights) view.setLevel(light.id, lightLevel(light.kind, dark, true));
  view.flush();
}

function clearSite() {
  if (stage.view) stage.view.dispose();
  if (stage.shell) { stage.shell.removeFromParent(); stage.shell.dispose(); if (stage.shell.geometry !== box) stage.shell.geometry.dispose(); }
  stage.extras.clear();
  stage.view = stage.shell = stage.site = null;
}

function ground(site) {
  // Street on the +z side: kerb at the lot edge + 3 m of sidewalk, a 14 m road, then the far sidewalk. Plain colours.
  const [w, d] = [site.footprint.width, site.footprint.depth];
  const edge = d / 2;
  const mat = color => new THREE.MeshStandardMaterial({ color, roughness: 0.95 });
  const add = (color, x, z, sx, sz, y = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(sx, sz), mat(color));
    m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); m.receiveShadow = true; stage.extras.add(m);
  };
  add('#7d8a62', 0, 0, 600, 600, -0.012);                         // grass everywhere
  add('#a8a59c', 0, edge + 1.5, 600, 3, -0.004);                  // sidewalk
  add('#4b4f52', 0, edge + 3 + 7, 600, 14, -0.006);             // road
  add('#d8c15a', 0, edge + 10, 600, 0.12, -0.002);              // centre line
  add('#a8a59c', 0, edge + 3 + 14 + 1.5, 600, 3, -0.004);
  for (const sx of [-1, 1]) add('#8a8780', sx * (w / 2 + 6), 0, 12, d, -0.01);   // neighbouring lots, so the lot reads as a lot
}

function addShell(site) {
  const kit = site.facade ? kitSite(site).boxes : null;
  const specs = [];
  const items = site.boxes.filter((b, i) => {
    if (b.hidden) return false;
    // As the city maps them: kit params for a real-size descriptor, city/facades.js for a legacy shell box.
    specs.push(kit ? kit[i] : structureFacade({ x: b.at[0], y: b.at[1], z: b.at[2], width: b.size[0], height: b.size[1], depth: b.size[2],
      color: b.color, solid: b.solid !== false, b9: true }, 'lab'));
    return true;
  });
  const mesh = new THREE.InstancedMesh(facades ? box.clone() : box, shellMaterial, items.length);
  const transform = new THREE.Object3D(), tint = new THREE.Color();
  items.forEach((item, i) => {
    transform.position.fromArray(item.at);
    transform.rotation.set(item.pitch ?? 0, item.yaw ?? 0, 0, 'YXZ');
    transform.scale.fromArray(item.size);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    mesh.setColorAt(i, tint.set(item.color ?? '#ffffff'));
  });
  if (facades) facades.attach(mesh, specs);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  world.add(mesh);
  stage.shell = mesh;
}

function configureTier(tier, site) {
  const q = QUALITY[tier];
  stage.tier = tier;
  renderer.setPixelRatio(q.pixels);
  renderer.shadowMap.enabled = sun.castShadow = q.shadows;
  const half = Math.max(site.footprint.width, site.footprint.depth) * 0.75 + 20;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 400 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(tier === 'HIGH' ? 4096 : 2048, tier === 'HIGH' ? 4096 : 2048);
  if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  sun.shadow.normalBias = 0.024;
  sun.shadow.bias = -0.00015;
  sun.target.position.set(0, 0, 0);
  sun.position.set(-37, 58, 24).normalize().multiplyScalar(160);
  camera.far = q.distance + 9; camera.near = NEAR0;
  scene.fog.near = q.distance * 0.46;
  scene.fog.far = q.distance;
  camera.updateProjectionMatrix();
}

window.__lab = {
  ready: false,
  archetypes: Object.keys(ALL_ARCHETYPES),
  async init(width = 1600, height = 900) {
    await loadCar();
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    this.ready = true;
  },
  /** Builds `archetype` at the origin facing +z. `options` go to the generator. Returns the descriptor's summary. */
  show(archetype, { seed = 7, options = {} } = {}) {
    clearSite();
    const namer = createNamer(seeded(seed));
    const site = buildSite({ archetype, id: `lab-${archetype}`, lot: { x: 0, y: 0, z: 0, yaw: 0 }, seed, namer, options });
    stage.site = site;
    ground(site);
    addShell(site);
    stage.view = createBuildingsView({ parent: world, sites: [site], tier: stage.tier, facades });
    stage.shell.layers.enableAll();
    return { boxes: site.boxes.length, details: site.details.length, glass: site.glass.length, lit: site.lit.length, name: site.name,
      enterable: site.enterable, plan: site.plan, height: site.height };
  },
  /** Places the scale references: a 1.76 m figure at [x, z] and a car at [x, z] with a heading (radians, 0 faces +z). */
  props({ figure = null, car = null }) {
    for (const old of stage.extras.children.filter(c => c.userData.prop)) stage.extras.remove(old);
    if (figure) { const f = figureMesh(); f.position.set(figure[0], 0, figure[1]); f.userData.prop = true; stage.extras.add(f); }
    if (car) { const c = carMesh(); c.position.set(car[0], 0, car[1]); c.rotation.y = car[2] ?? 0; c.userData.prop = true; stage.extras.add(c); }
  },
  /** Quality tier and hour; call after `show`. Loads the facade atlas at the tier's texture size, as a game started on it would. */
  async setup(tier, hour) {
    stage.hour = hour;
    setLighting(hour);
    configureTier(tier, stage.site);
    if (facades) {
      facades.setQuality(tier);
      if (!facades.ready || facades.stats().textureTier !== tier) await facades.load(tier);
    }
    applyLights();
  },
  /** Facade runtime stats (texture bytes, tier) or null when `?facades=off`. */
  facades: () => facades?.stats() ?? null,
  /** Camera and one rendered frame (two, so shadow maps and light levels settle). */
  async shoot({ eye, target, clearFog = false }) {
    // Evidence shots only: `clearFog` removes the tier fog and far plane so a 100 m building can be seen whole (the game's fog stays on for the tier shots).
    if (clearFog) { scene.fog.near = 1e5; scene.fog.far = 2e5; camera.far = 600; camera.near = 1.5; camera.updateProjectionMatrix(); }
    camera.position.fromArray(eye);
    camera.lookAt(...target);
    camera.updateMatrixWorld();
    stage.view.setQuality(stage.tier, QUALITY[stage.tier].distance, eye[0], eye[2]);
    stage.view.updateVisibility(eye[0], eye[2], true);
    applyLights();
    for (let i = 0; i < 3; i++) {
      renderer.shadowMap.needsUpdate = true;
      renderer.render(scene, camera);
      await new Promise(r => requestAnimationFrame(r));
    }
    renderer.render(scene, camera);
    const info = renderer.info.render;
    return { calls: info.calls, triangles: info.triangles, gpu: (() => {
      const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    })() };
  },
  /** Descriptor facts a script can print without rendering. */
  facts: () => ({ doors: stage.site.doors.map(d => ({ id: d.id, size: d.size, use: d.use })), plan: stage.site.plan, facade: stage.site.facade?.faces?.length }),
};
