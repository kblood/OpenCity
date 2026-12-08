import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createWeaponModels } from '../../vendor/extensions/weapons/index.js';
import { INDEX } from '../combat/arsenal.js';

const WIDTH = 460, HEIGHT = 300;
const FOV = 28;
// Looking at the weapon's right side from slightly ahead and above: the muzzle points left, like a catalogue photo.
const START = { yaw: 1.2, pitch: 0.22 };
const PITCH_LIMIT = 1.35;

/**
 * The workbench's weapon viewer: its own small WebGLRenderer (created when the workbench opens, disposed when it closes),
 * a neutral background, a three-point light rig that follows the camera, and an orbit with pointer drag, wheel and keys.
 * The game is paused while the shop is open, so shader compiles here never touch play. Rendering is on demand.
 */
export function createWorkbenchPreview({ baseURL = new URL('weapon-assets/', document.baseURI).href } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'bench-canvas';
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Weapon preview. Drag to orbit, scroll to zoom, arrow keys rotate, plus and minus zoom, Home resets.');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#33393b');
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04).texture;
  scene.environment = environment;
  scene.environmentIntensity = 0.55;
  const camera = new THREE.PerspectiveCamera(FOV, WIDTH / HEIGHT, 0.01, 20);
  // Key, fill and back lights ride on the camera, so the weapon is lit the same way from every side.
  const rig = new THREE.Group();
  const key = new THREE.DirectionalLight('#fff1dc', 2.6);
  key.position.set(1.5, 2, 2);
  const fill = new THREE.DirectionalLight('#a9c0ff', 0.9);
  fill.position.set(-2.5, 0.4, 1.4);
  const back = new THREE.DirectionalLight('#ffffff', 1.8);
  back.position.set(0.4, 1.6, -2.4);
  rig.add(key, fill, back, key.target, fill.target, back.target);
  camera.add(rig);
  scene.add(camera, new THREE.HemisphereLight('#dfe8ee', '#2b3030', 0.35));

  const loader = new GLTFLoader();
  const models = createWeaponModels({ THREE, index: INDEX, load: url => loader.loadAsync(url), baseURL });
  const instances = new Map();
  const target = new THREE.Vector3();
  const orbit = { yaw: START.yaw, pitch: START.pitch, distance: 1, min: 0.2, max: 4 };
  const box = new THREE.Box3(), size = new THREE.Vector3();
  let current = null, token = 0, frame = 0, frames = 0, fitted = 0, disposed = false, signature = '', radius = 0.3;
  const signal = new AbortController();

  function place() {
    const flat = Math.cos(orbit.pitch);
    camera.position.set(Math.sin(orbit.yaw) * flat, Math.sin(orbit.pitch), Math.cos(orbit.yaw) * flat)
      .multiplyScalar(orbit.distance).add(target);
    camera.lookAt(target);
  }
  function draw() {
    frame = 0;
    if (disposed) return;
    place();
    renderer.render(scene, camera);
    // Read by the browser smoke: where the orbit is, and how many frames have been drawn.
    canvas.dataset.yaw = orbit.yaw.toFixed(3);
    canvas.dataset.pitch = orbit.pitch.toFixed(3);
    canvas.dataset.distance = orbit.distance.toFixed(3);
    canvas.dataset.fitted = fitted.toFixed(3);
    canvas.dataset.frames = String(++frames);
  }
  function invalidate() { if (!frame && !disposed) frame = requestAnimationFrame(draw); }

  /** Frame the whole weapon: centre on its bounds and back off until the bounding sphere fits the narrower field of view. */
  function fit() {
    if (!current) return;
    current.root.updateMatrixWorld(true);
    box.setFromObject(current.root);
    if (box.isEmpty()) return;
    box.getCenter(target);
    box.getSize(size);
    radius = size.length() / 2;
    const half = Math.min(FOV, 2 * Math.atan(Math.tan(FOV * Math.PI / 360) * WIDTH / HEIGHT) * 180 / Math.PI) * Math.PI / 360;
    orbit.distance = fitted = radius / Math.sin(half) * 1.08;
    orbit.min = radius * 0.8;
    orbit.max = orbit.distance * 2.6;
    camera.near = Math.max(0.005, orbit.min / 20);
    camera.far = orbit.max * 4;
    camera.updateProjectionMatrix();
    orbit.yaw = START.yaw;
    orbit.pitch = START.pitch;
    invalidate();
  }

  function rotate(dyaw, dpitch) {
    orbit.yaw -= dyaw;
    orbit.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, orbit.pitch + dpitch));
    invalidate();
  }
  function zoom(factor) {
    orbit.distance = Math.max(orbit.min, Math.min(orbit.max, orbit.distance * factor));
    invalidate();
  }

  let drag = null;
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    canvas.focus();
  }, { signal: signal.signal });
  canvas.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    rotate((event.clientX - drag.x) * 0.011, (event.clientY - drag.y) * 0.011);
    drag.x = event.clientX;
    drag.y = event.clientY;
  }, { signal: signal.signal });
  const release = event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.addEventListener('pointerup', release, { signal: signal.signal });
  canvas.addEventListener('pointercancel', release, { signal: signal.signal });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    zoom(Math.exp(Math.sign(event.deltaY) * 0.12));
  }, { passive: false, signal: signal.signal });
  canvas.addEventListener('keydown', event => {
    const steps = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] };
    if (steps[event.key]) rotate(...steps[event.key]);
    else if (event.key === '+' || event.key === '=') zoom(0.88);
    else if (event.key === '-' || event.key === '_') zoom(1.14);
    else if (event.key === 'Home') fit();
    else return;
    event.preventDefault();
  }, { signal: signal.signal });

  async function instanceFor(id) {
    let instance = instances.get(id);
    if (!instance) {
      await models.prepare([id]);
      instance = instances.get(id) ?? await models.instance(id);
      instances.set(id, instance);
    }
    return instance;
  }

  const api = {
    canvas,
    get weapon() { return current?.id ?? null; },
    /** Orbit state, for tests and the smoke. */
    get view() { return { ...orbit, weapon: current?.id ?? null, build: signature }; },
    fit,
    /**
     * Show `id` with `build` ({ slot: part }), `finish` and the extended-magazine `stretch`. A new weapon is framed; the same weapon keeps the camera.
     * Resolves when the model is on screen; a newer call supersedes an older one that is still loading.
     */
    async show(id, build, finish, stretch = 1) {
      const mine = ++token;
      const instance = await instanceFor(id);
      if (disposed || mine !== token) return false;
      const next = `${id}|${JSON.stringify(build)}|${finish}|${stretch}`;
      const changedWeapon = current?.id !== id;
      if (changedWeapon) {
        current?.root.removeFromParent();
        current = instance;
        scene.add(instance.root);
      }
      if (changedWeapon || next !== signature) {
        instance.configure(build, finish);
        instance.setMagazineStretch(stretch);
        signature = next;
      }
      if (changedWeapon) fit();
      else invalidate();
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      signal.abort();
      cancelAnimationFrame(frame);
      const geometries = new Set(), materials = new Set();
      for (const instance of instances.values()) {
        instance.root.traverse(node => {
          if (node.geometry) geometries.add(node.geometry);
          for (const material of [].concat(node.material ?? [])) materials.add(material);
        });
        instance.dispose();
      }
      models.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) {
        for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
        material.dispose();
      }
      instances.clear();
      environment.dispose();
      room.dispose?.();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
}
