import * as THREE from 'three';

// Submit a single staged draw without yielding while a live object is detached.
function createActivationStage(renderer, scene, camera) {
  const stage = new THREE.Scene();
  stage.fog = scene.fog;
  // The environment map is part of every standard material's program (LOOK-1): compile with the scene's own, whatever it is now.
  Object.defineProperty(stage, 'environment', { get: () => scene.environment, set() {} });
  scene.traverseVisible(light => {
    if (!light.isLight) return;
    const copy = light.clone();
    // Shadow shader variants do not need a full-resolution staging map.
    copy.shadow?.mapSize.set(16, 16);
    stage.add(copy);
    if (copy.target) stage.add(copy.target);
  });
  const view = camera.clone();
  view.position.set(0, 1, 4);
  view.lookAt(0, 1, 0);
  // Three picks a different program for an ordinary render target (no tone mapping, linear output), so a
  // staged draw into one linked a second program per material that nothing had compiled ahead: its first
  // draw blocked the main thread until ANGLE's D3D compile finished (0.1-1.4 s per draw in A7g). Flagging
  // the target as an output target, as WebXR does, makes three use the canvas programs that compileAsync
  // has already finished. Nothing else in r170 reads the flag for a single-sample target.
  const target = new THREE.WebGLRenderTarget(1, 1);
  target.isXRRenderTarget = true;
  target.texture.colorSpace = renderer.outputColorSpace;

  return {
    compileAsync(root) {
      // Three queues the programs synchronously and polls their completion asynchronously.
      // Compile without changing the root's parent while the game can render.
      return stall('compile', () => renderer.compileAsync(root, view, stage));
    },
    draw(root) {
      const parent = root.parent;
      const visible = root.visible;
      const culled = [];
      root.traverse(object => {
        if (object.isMesh && object.frustumCulled) {
          culled.push(object);
          object.frustumCulled = false;
        }
      });
      const previousTarget = renderer.getRenderTarget();
      const { calls, triangles, points, lines } = renderer.info.render;
      const shadowUpdate = renderer.shadowMap.needsUpdate;
      root.visible = true;
      stage.add(root);
      try {
        // Queue the canvas shader variants, then upload buffers on a private framebuffer.
        renderer.compile(stage, view);
        renderer.setRenderTarget(target);
        renderer.shadowMap.needsUpdate = renderer.shadowMap.enabled;
        renderer.render(stage, view);
      } finally {
        renderer.setRenderTarget(previousTarget);
        Object.assign(renderer.info.render, { calls, triangles, points, lines });
        renderer.shadowMap.needsUpdate = shadowUpdate;
        stage.remove(root);
        parent?.add(root);
        root.visible = visible;
        for (const object of culled) object.frustumCulled = true;
      }
    },
    dispose() {
      target.dispose();
      for (const object of stage.children) object.shadow?.dispose();
    },
  };
}

// Uploads a private root's textures and buffers a few at a time and yields between slices: one staged draw of a
// whole car (about a hundred geometries and up to eight textures) held the main thread for 75-130 ms (A7g).
// Only for roots nothing else renders: the meshes outside the current chunk are hidden during its draw. Staged
// variants mostly reuse the source car's geometry, so a mesh whose geometry an earlier root already uploaded is
// skipped: those slices only made the warm-up longer, and a car shown before it finished paid for that (A7g).
const uploaded = new WeakSet();
// R4-3: where the activation warm-up's time goes, as 'OpenCity warm <kind> <part>' performance measures (summed per part, see warmActivation).
const tally = {};
// Main-thread stalls of the warm-up's own work (over 40 ms, as 'OpenCity stall <what>' measures): what a hitch after entry is made of.
const stall = (what, work) => {
  const began = performance.now();
  try { return work(); } finally {
    const took = performance.now() - began;
    if (took > 40) performance.measure(`OpenCity stall ${what}`, { start: began, end: began + took });
  }
};
const timed = async (key, work) => {
  const began = performance.now();
  try { return await work(); } finally { tally[key] = (tally[key] ?? 0) + performance.now() - began; }
};
// How long the warm-up leaves the browser between slices. Played with the game running it stays gentle (8 ms of work, then 16 ms
// free); behind the loading screen (`warmActivation(..., { gated })`) nothing is drawn, so it runs in longer slices with short pauses.
const PACE = { gentle: { budget: 8, pause: 16, step: 32, pending: 6 }, gated: { budget: 30, pause: 2, step: 2, pending: 24 } };
let pace = PACE.gentle;
async function drawSliced(renderer, stage, root, signal, budgetMs = pace.budget) {
  const textures = new Set(), meshes = [];
  root.traverse(object => {
    if (!object.geometry || !object.visible) return;
    if (!uploaded.has(object.geometry) || object.isInstancedMesh) meshes.push(object);
    for (const material of [object.material].flat()) {
      for (const value of Object.values(material ?? {})) if (value?.isTexture && !value.isRenderTargetTexture) textures.add(value);
    }
  });
  const pause = () => new Promise(resolve => setTimeout(resolve, pace.pause)).then(() => signal.throwIfAborted());
  let start = performance.now();
  for (const texture of textures) {
    stall('texture', () => renderer.initTexture(texture));
    if (performance.now() - start > budgetMs) {
      await pause();
      start = performance.now();
    }
  }
  let size = 8;
  for (let index = 0; index < meshes.length;) {
    const chunk = new Set(meshes.slice(index, index + size));
    for (const mesh of meshes) mesh.visible = chunk.has(mesh);
    const began = performance.now();
    try { stall('draw', () => stage.draw(root)); }
    finally { for (const mesh of meshes) mesh.visible = true; }
    const took = performance.now() - began;
    tally['upload draw'] = (tally['upload draw'] ?? 0) + took;
    index += chunk.size;
    for (const mesh of chunk) uploaded.add(mesh.geometry);
    size = took < budgetMs / 2 ? size * 2 : took > budgetMs ? Math.max(1, size >> 1) : size;
    if (index < meshes.length) await pause();
  }
}

// Readies a root shown for the first time outside the activation warm-up: links its programs off the main thread,
// then uploads its buffers in slices. A car that appeared before the warm-up reached it otherwise linked or
// uploaded everything inside one frame (0.1-0.6 s in A7g).
export async function prepareRoot(renderer, scene, camera, root, signal = new AbortController().signal) {
  const stage = createActivationStage(renderer, scene, camera);
  try {
    await stage.compileAsync(root);
    await drawSliced(renderer, stage, root, signal);
  } finally {
    stage.dispose();
  }
}

// Three r170's compileAsync waits for linking. The first draw still reflects
// uniforms and attributes and retrieves driver diagnostics unless a program
// has already been used. Finish that work for the compiled canvas variants.
async function initializePrograms(renderer, signal) {
  let pending = renderer.info.programs.slice();
  while (pending.length) {
    signal.throwIfAborted();
    const deadline = performance.now() + pace.pending;
    const deferred = [];
    let index = 0;
    for (; index < pending.length && performance.now() < deadline; index++) {
      const program = pending[index];
      if (!program.program) continue;
      if (program.isReady()) stall('program', () => program.getUniforms());
      else deferred.push(program);
    }
    pending = deferred.concat(pending.slice(index));
    if (pending.length) await new Promise(resolve => setTimeout(resolve, pace.pause));
  }
}

export async function warmActivation(renderer, scene, camera, actorRoots, vehicleRoots, warmGore, signal, { gated = false, parallel = false } = {}) {
  const stage = createActivationStage(renderer, scene, camera);
  pace = gated ? PACE.gated : PACE.gentle;
  for (const key of Object.keys(tally)) delete tally[key];
  const began = performance.now();
  const nextSlice = () => timed('slice pause', async () => {
    await new Promise(resolve => setTimeout(resolve, pace.step));
    signal.throwIfAborted();
  });
  try {
    await nextSlice();
    // Never draw a program before its parallel link reports ready: the draw would wait for the link.
    // Gore and smoke hand over their roots inside temporary state, so they only compile here; the
    // program initialization below finishes their first use.
    const effects = [];
    warmGore(root => effects.push(stage.compileAsync(root)));
    await timed('effects compile', () => Promise.all(effects));
    for (const root of actorRoots) {
      await nextSlice();
      await timed('actor compile', () => stage.compileAsync(root));
      signal.throwIfAborted();
      await timed('actor draw', async () => stage.draw(root));
    }
    const vehicles = vehicleRoots[Symbol.asyncIterator]();
    if (!parallel) {
      for (;;) {
        const next = await timed('vehicle fetch', () => stall('stage', () => vehicles.next()));
        if (next.done) break;
        await nextSlice();
        await timed('vehicle compile', () => stage.compileAsync(next.value));
        signal.throwIfAborted();
        await drawSliced(renderer, stage, next.value, signal);
      }
    } else {
      // R4-3: three queues a root's programs in compileAsync's synchronous part, so every staged root is handed to compileAsync the
      // moment it arrives (the stream retains them until release()) and all the links run at once; the draws then find them built.
      const staged = [];
      try {
        for (;;) {
          const next = await timed('vehicle fetch', () => vehicles.next());
          if (next.done) break;
          staged.push({ root: next.value, ready: stage.compileAsync(next.value) });
          signal.throwIfAborted();
        }
        for (const { root, ready } of staged) {
          await nextSlice();
          await timed('vehicle compile', () => ready);
          signal.throwIfAborted();
          await drawSliced(renderer, stage, root, signal);
        }
      } finally {
        await vehicles.return?.();
        vehicles.release?.();
      }
    }
    await timed('program init', () => initializePrograms(renderer, signal));
  } finally {
    pace = PACE.gentle;
    stage.dispose();
    performance.measure('OpenCity warm total', { start: began, end: performance.now() });
    for (const [key, ms] of Object.entries(tally)) performance.measure(`OpenCity warm ${key}`, { start: 0, duration: ms });
  }
}

export async function warmCityTiles(renderer, scene, camera, roots, signal) {
  const stage = createActivationStage(renderer, scene, camera);
  const bundle = new THREE.Group();
  const entries = roots.map(root => ({ root, parent: root.parent, visible: root.visible,
    hidden: root.children.filter(child => !child.visible) }));
  // The tile roots join the bundle for one call (a compile or a draw) and go back to the scene.
  const withBundle = work => {
    try {
      for (const { root, hidden } of entries) {
        bundle.add(root);
        root.visible = true;
        for (const child of hidden) child.visible = true;
      }
      return work();
    } finally {
      for (const { root, parent, visible, hidden } of entries) {
        root.removeFromParent();
        parent?.add(root);
        root.visible = visible;
        for (const child of hidden) child.visible = false;
      }
    }
  };
  try {
    signal.throwIfAborted();
    // R4-3: link the tiles' programs first (three queues them in the synchronous part of compileAsync, alongside whatever
    // the caller has in flight), so the draw below finds them built instead of waiting for each link inside the draw.
    await withBundle(() => stage.compileAsync(bundle));
    signal.throwIfAborted();
    withBundle(() => stage.draw(bundle));
    await renderer.compileAsync(scene, camera);
    await initializePrograms(renderer, signal);
  } finally {
    stage.dispose();
  }
}

/**
 * Boot: the facade program (GameSystems extensions/facades, R7-4b) is one very long link (9-16 s on the farm's D3D11), and the
 * first frame waited for it: every start-up compile of the whole scene (water prewarm, city tiles) included it. Instead the
 * meshes that draw facades show a plain stand-in of their material (the masses as with `?facades=off`) while the facade
 * program links in the background; the facades come in once it is ready, with no link inside a frame. The stand-ins go in
 * at once; the link starts when `start` resolves (after the first frames: a link started earlier filled the driver's compile
 * threads and the start-up warm-ups waited behind it). Returns a promise that resolves when the facades are drawn.
 */
export function deferFacadePrograms(renderer, scene, camera, start) {
  if (!renderer.compileAsync) return Promise.resolve();
  const standIns = new Map();
  const swaps = [];
  scene.traverse(object => {
    const material = object.material;
    if (!object.isMesh || Array.isArray(material) || !material?.userData?.facade) return;
    let standIn = standIns.get(material);
    if (!standIn) {
      standIn = material.clone();
      delete standIn.userData.facade;
      standIn.name = `${material.name || 'facade'} (linking)`;
      standIns.set(material, standIn);
    }
    swaps.push({ mesh: object, original: material, standIn });
  });
  if (!swaps.length) return Promise.resolve();
  // Compiled through stand-ins of the meshes (same geometry, instancing and flags, the facade material), so the live meshes
  // keep their stand-in material until the program is ready.
  const proxies = new THREE.Group();
  for (const { mesh, original } of swaps) {
    const proxy = Object.create(mesh);
    proxy.material = original;
    proxy.parent = proxies;
    proxy.children = [];
    proxy.visible = true;
    proxies.children.push(proxy);
  }
  for (const { mesh, standIn } of swaps) mesh.material = standIn;
  const restore = () => {
    for (const { mesh, original, standIn } of swaps) if (mesh.material === standIn) mesh.material = original;
    for (const standIn of standIns.values()) standIn.dispose();
  };
  return Promise.resolve(start).then(() => renderer.compileAsync(proxies, camera, scene)).catch(error => console.warn('facade link', error)).then(restore);
}

/**
 * R4-5: a root mounted after deferFacadePrograms swapped the boot meshes (a city tile the worker built later) would draw the
 * facade material before its program is ready and link it inside that frame. Its facade meshes take the same plain stand-in
 * until `linked` (deferFacadePrograms' promise) resolves; the stand-in shares the boot stand-ins' program, so it is ready.
 */
const lateStandIns = new Map();
export function standInFacades(root, linked) {
  const swaps = [];
  root.traverse(object => {
    const material = object.material;
    if (!object.isMesh || Array.isArray(material) || !material?.userData?.facade) return;
    let standIn = lateStandIns.get(material);
    if (!standIn) {
      standIn = material.clone();
      delete standIn.userData.facade;
      standIn.name = `${material.name || 'facade'} (linking)`;
      lateStandIns.set(material, standIn);
      Promise.resolve(linked).then(() => { lateStandIns.delete(material); Promise.resolve().then(() => standIn.dispose()); });
    }
    swaps.push({ mesh: object, original: material, standIn });
    object.material = standIn;
  });
  if (swaps.length) Promise.resolve(linked).then(() => { for (const { mesh, original, standIn } of swaps) if (mesh.material === standIn) mesh.material = original; });
}
