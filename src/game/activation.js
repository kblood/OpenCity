import * as THREE from 'three';

// Submit a single staged draw without yielding while a live object is detached.
function createActivationStage(renderer, scene, camera) {
  const stage = new THREE.Scene();
  stage.fog = scene.fog;
  for (const light of scene.children.filter(object => object.isLight)) {
    const copy = light.clone();
    // Shadow shader variants do not need a full-resolution staging map.
    copy.shadow?.mapSize.set(16, 16);
    stage.add(copy);
    if (copy.target) stage.add(copy.target);
  }
  const view = camera.clone();
  view.position.set(0, 1, 4);
  view.lookAt(0, 1, 0);
  const target = new THREE.WebGLRenderTarget(1, 1);

  return {
    compileAsync(root) {
      // Three queues the programs synchronously and polls their completion asynchronously.
      // Compile without changing the root's parent while the game can render.
      return renderer.compileAsync(root, view, stage);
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

export async function warmActivation(renderer, scene, camera, actorRoots, vehicleRoots, warmGore, signal) {
  const stage = createActivationStage(renderer, scene, camera);
  const nextSlice = async () => {
    await new Promise(resolve => setTimeout(resolve, 32));
    signal.throwIfAborted();
  };
  try {
    await nextSlice();
    warmGore(stage.draw);
    for (const root of actorRoots) {
      await nextSlice();
      stage.draw(root);
    }
    for await (const root of vehicleRoots) {
      await nextSlice();
      await stage.compileAsync(root);
      signal.throwIfAborted();
      stage.draw(root);
    }
  } finally {
    stage.dispose();
  }
}

export async function warmCityTiles(renderer, scene, camera, roots, signal) {
  const stage = createActivationStage(renderer, scene, camera);
  const bundle = new THREE.Group();
  const entries = roots.map(root => ({ root, parent: root.parent, visible: root.visible,
    hidden: root.children.filter(child => !child.visible) }));
  try {
    signal.throwIfAborted();
    try {
      for (const { root, hidden } of entries) {
        bundle.add(root);
        root.visible = true;
        for (const child of hidden) child.visible = true;
      }
      stage.draw(bundle);
    } finally {
      for (const { root, parent, visible, hidden } of entries) {
        root.removeFromParent();
        parent?.add(root);
        root.visible = visible;
        for (const child of hidden) child.visible = false;
      }
    }
    await renderer.compileAsync(scene, camera);
  } finally {
    stage.dispose();
  }
}
