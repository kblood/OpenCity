import * as THREE from 'three';

// Draw pooled objects before gameplay. compileAsync alone does not upload vertex buffers.
export async function warmActivation(renderer, scene, camera, actorRoots, vehicleRoots, signal) {
  const stage = new THREE.Scene();
  stage.fog = scene.fog;
  for (const light of scene.children.filter(object => object.isLight)) {
    const copy = light.clone();
    stage.add(copy);
    if (copy.target) stage.add(copy.target);
  }
  const view = camera.clone();
  view.position.set(0, 1, 4);
  view.lookAt(0, 1, 0);
  async function* roots() {
    yield* actorRoots;
    yield* vehicleRoots;
  }
  try {
    for await (const root of roots()) {
      // Let pending model decoders and input/resize tasks run between uploads.
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      const parent = root.parent;
      const visible = root.visible;
      const culled = [];
      root.traverse(object => {
        if (object.isMesh && object.frustumCulled) {
          culled.push(object);
          object.frustumCulled = false;
        }
      });
      root.visible = true;
      stage.add(root);
      try {
        await renderer.compileAsync(stage, view);
        signal.throwIfAborted();
        const scissor = renderer.getScissor(new THREE.Vector4());
        const scissorTest = renderer.getScissorTest();
        const shadowUpdate = renderer.shadowMap.needsUpdate;
        try {
          renderer.setScissor(0, 0, 1, 1);
          renderer.setScissorTest(true);
          renderer.shadowMap.needsUpdate = renderer.shadowMap.enabled;
          renderer.render(stage, view);
        } finally {
          renderer.setScissor(scissor);
          renderer.setScissorTest(scissorTest);
          renderer.shadowMap.needsUpdate = shadowUpdate;
        }
      } finally {
        stage.remove(root);
        parent?.add(root);
        root.visible = visible;
        for (const object of culled) object.frustumCulled = true;
      }
    }
  } finally {
    for (const object of stage.children) object.shadow?.dispose();
  }
}
