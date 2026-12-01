import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { bindVehicleVisual } from '../../vendor/extensions/vehicle/visuals.js';

const WHEELS = ['FL', 'FR', 'RL', 'RR'];

export async function loadAsterModels(baseURL) {
  const loader = new GLTFLoader();
  const geometry = new Set();
  const materials = new Set();
  const textures = new Set();
  const source = {};
  const loaded = await Promise.allSettled(Object.entries({ high: 'aster_sedan.glb', low: 'aster_sedan_low.glb' })
    .map(async ([tier, file]) => {
      const { scene } = await loader.loadAsync(new URL(file, baseURL).href);
      source[tier] = scene;
      scene.traverse(node => {
        if (!node.isMesh) return;
        geometry.add(node.geometry);
        const material = node.material;
        materials.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
        if (!material.transmission) return;
        material.transmission = 0;
        material.transparent = true;
        material.opacity = 0.28;
        material.depthWrite = false;
        material.metalness = 0;
      });
    }));

  function dispose() {
    for (const resource of [...geometry, ...materials, ...textures]) resource.dispose();
  }
  const failure = loaded.find(result => result.status === 'rejected');
  if (failure) {
    dispose();
    throw failure.reason;
  }

  return {
    dispose,
    create(tier, paint) {
      const root = source[tier].clone(true);
      const instances = new Map();
      root.traverse(node => {
        if (!node.isMesh) return;
        const material = node.material;
        const painted = material.name.startsWith('Paint_');
        if (!painted && !material.name.startsWith('Lamp_LED')) return;
        if (!instances.has(material)) {
          const instance = material.clone();
          if (painted) {
            instance.color.set(paint);
            instance.metalness = Math.min(0.52, instance.metalness);
          }
          instances.set(material, instance);
        }
        node.material = instances.get(material);
      });
      const binding = bindVehicleVisual(root, { THREE });
      const wheels = WHEELS.map(id => {
        const pivot = root.getObjectByName(`Steer_${id}`);
        return { pivot, position: pivot.position.clone(), rotation: pivot.quaternion.clone() };
      });
      const inverse = new THREE.Quaternion();
      const rotation = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      let destroyed;
      return {
        root,
        update(state, core) {
          root.position.fromArray(state.position);
          root.quaternion.fromArray(state.quaternion);
          inverse.copy(root.quaternion).invert();
          binding.update(core);
          if (destroyed !== state.destroyed) {
            destroyed = state.destroyed;
            for (const [material, instance] of instances) {
              if (material.name.startsWith('Paint_')) instance.color.set(destroyed ? '#282726' : paint);
            }
          }
          wheels.forEach(({ pivot, position, rotation: rest }, i) => {
            const wheel = state.wheels[i];
            if (wheel) pivot.position.fromArray(wheel.position).sub(root.position).applyQuaternion(inverse);
            else pivot.position.copy(position);
            if (i < 2) pivot.quaternion.copy(rest).multiply(rotation.setFromAxisAngle(up, state.steerRad));
          });
        },
        dispose() {
          root.removeFromParent();
          binding.dispose();
          for (const material of instances.values()) material.dispose();
        },
      };
    },
  };
}
