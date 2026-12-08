import * as THREE from 'three';

export function createVehicleBeams(scene) {
  const capacity = 96;
  const geometry = new THREE.PlaneGeometry();
  const data = new Uint8Array(32 * 32 * 4);
  for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) {
    const t = 1 - z / 31;
    const edge = Math.max(0, 1 - Math.abs(x / 31 * 2 - 1) / (0.25 + 0.75 * t));
    const i = (z * 32 + x) * 4;
    data.fill(255, i, i + 3);
    data[i + 3] = 255 * edge * (1 - t) * Math.min(1, t * 9);
  }
  const map = new THREE.DataTexture(data, 32, 32);
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({ color: '#fff0cc', map, opacity: 0.36, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false });
  const pools = new THREE.InstancedMesh(geometry, material, capacity);
  pools.name = 'Vehicle headlight pools';
  pools.frustumCulled = false;
  pools.visible = false;
  pools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(pools);
  const spots = Array.from({ length: 4 }, () => new THREE.SpotLight('#fff0cc', 0, 24, 0.26, 0.7));
  for (const light of spots) scene.add(light, light.target);
  const cache = new WeakMap();
  const candidates = new Map();
  const point = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const transform = new THREE.Object3D();

  function collect(root, observer) {
    if (!root || !root.visible) return;
    if (!cache.has(root)) {
      const lamps = [];
      root.traverse(node => {
        if (!node.isMesh) return;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        if (/^Lamp_Head/i.test(node.name) || materials.some(mat => /Lamp_(LED_)?Head/i.test(mat?.name))) lamps.push(node);
      });
      cache.set(root, lamps);
    }
    const active = cache.get(root).filter(node => node.visible && (Array.isArray(node.material) ? node.material : [node.material])
      .some(mat => mat?.emissiveIntensity > 0.5 && mat.emissive?.getHex() !== 0));
    if (!active.length) {
      candidates.delete(root);
      return;
    }
    point.copy(root.position);
    forward.set(0, 0, 1).applyQuaternion(root.quaternion);
    const lamp = active[0];
    if (!lamp.geometry.boundingBox) lamp.geometry.computeBoundingBox();
    lamp.localToWorld(lamp.geometry.boundingBox.getCenter(point));
    // The emitters sit in front of the centre on both vehicle rig schemas.
    if (forward.dot(transform.position.copy(point).sub(root.position)) < 0) forward.negate();
    candidates.set(root, { point: point.clone(), forward: forward.clone(), distance: point.distanceToSquared(observer), seen: performance.now() });
  }

  /** A lamp pair that is not a mesh (an instanced bus): its centre and facing, under `key`, refreshed every frame it is lit. */
  function collectAt(key, at, facing, observer) {
    candidates.set(key, { point: at.clone(), forward: facing.clone(), distance: at.distanceToSquared(observer), seen: performance.now(), free: true });
  }

  return {
    collect,
    collectAt,
    // The tier alone sets how many lights exist: a light-count change relinks every lit program in one frame
    // (A7g, 1.4-3 s at dusk), so night only drives the intensity. Set before the warm-ups compile anything.
    setQuality(tier) {
      const real = tier === 'HIGH' ? 4 : tier === 'MEDIUM' ? 2 : 0;
      spots.forEach((light, index) => { light.visible = index < real; });
    },
    render(enabled) {
      for (const [root, car] of candidates) {
        if (!enabled || (!car.free && !root.parent) || performance.now() - car.seen > 250) candidates.delete(root);
      }
      const ordered = [...candidates.values()].sort((a, b) => a.distance - b.distance);
      spots.forEach((light, index) => {
        const car = ordered[index];
        light.intensity = enabled && light.visible && car && car.distance < 1600 ? 205 : 0;
        if (!light.intensity) return;
        light.position.copy(car.point);
        light.target.position.copy(car.point).addScaledVector(car.forward, 14);
        light.target.position.y -= 2.8;
      });
      let count = 0;
      for (const car of ordered) {
        if (car.distance > 4900 || count === capacity) break;
        transform.position.copy(car.point).addScaledVector(car.forward, 6);
        transform.position.y = 0.022;
        transform.rotation.set(-Math.PI / 2, 0, Math.atan2(car.forward.x, car.forward.z));
        transform.scale.set(4.6, 12, 1);
        transform.updateMatrix();
        pools.setMatrixAt(count++, transform.matrix);
      }
      pools.count = count;
      pools.visible = count > 0;
      if (count) pools.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      for (const light of spots) { light.target.removeFromParent(); light.removeFromParent(); }
      pools.removeFromParent();
      pools.dispose();
      geometry.dispose();
      material.dispose();
      map.dispose();
    },
  };
}
