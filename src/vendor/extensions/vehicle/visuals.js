import { vehicleDefinition } from './definition.js';

const WHEELS = ['FL', 'FR', 'RL', 'RR'];
const COMPRESSIONS = ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'];
export const VEHICLE_LAMPS = {
  head: ['Lamp_Head_L', 'Lamp_Head_R'],
  tail: ['Lamp_Tail_L', 'Lamp_Tail_R'],
  brake: ['Lamp_Brake_L', 'Lamp_Brake_R'],
  reverse: ['Lamp_Reverse_L', 'Lamp_Reverse_R'],
  left: ['Lamp_Indicator_FL', 'Lamp_Indicator_RL'],
  right: ['Lamp_Indicator_FR', 'Lamp_Indicator_RR'],
};
const LAMPS = VEHICLE_LAMPS;
// Lamp nodes a model may carry but need not: switched with their channel when present, never required.
// Lamp_TailLid_* is the boot-lid part of a split tail lamp; it hangs on the trunk pivot.
export const VEHICLE_LAMPS_OPTIONAL = {
  tail: ['Lamp_TailLid_L', 'Lamp_TailLid_R'],
};
const materials = object => Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
const rest = object => object && { position: object.position.clone(), quaternion: object.quaternion.clone() };

export function vehicleModelFile(value, lod = 0) {
  const definition = vehicleDefinition(value);
  if (![0, 1, 2].includes(lod)) throw new RangeError(`Unknown vehicle model LOD: ${lod}`);
  const suffix = lod === 0 ? '' : definition.schema === 1 ? '_low' : `_lod${lod}`;
  return `${definition.id}${suffix}.glb`;
}

export function vehicleVisualNodes(value, lod = 0) {
  const definition = vehicleDefinition(value);
  vehicleModelFile(definition, lod);
  const names = Object.values(definition.parts).map(part => part.node);
  if (definition.schema === 1) return names;
  names.push('Body', ...WHEELS.flatMap(label => [`Steer_${label}`, `Wheel_${label}`]));
  if (lod === 0) {
    names.push('Cargo', 'CargoVolume', ...Object.values(LAMPS).flat(), ...WHEELS.map(label => `Tire_${label}`),
      ...(definition.seats?.seats.map(seat => `Seat_${seat.id}`) ?? []));
  }
  return names;
}

function lampState(state) {
  const flashing = state.indicatorPhase < 0.5;
  return {
    head: state.lights, tail: state.lights, brake: state.controls.brake > 0,
    reverse: state.controls.gear === -1,
    left: flashing && ['left', 'hazard'].includes(state.indicators),
    right: flashing && ['right', 'hazard'].includes(state.indicators),
  };
}

// Three.js and the asset loader are supplied by the host.
export function bindVehicleVisual(root, { THREE, definition: value, lod = 0, strict = true } = {}) {
  if (!root?.getObjectByName || !THREE?.Quaternion || !THREE?.Vector3) throw new TypeError('root and THREE required');
  const definition = vehicleDefinition(value), legacy = definition.schema === 1;
  const find = name => root.getObjectByName(name);
  if (strict) {
    const missing = vehicleVisualNodes(definition, lod).filter(name => !find(name));
    if (missing.length) throw new Error(`Vehicle model missing ${missing.join(', ')}`);
  }
  const rootRest = rest(root);
  const hinges = Object.entries(definition.parts).map(([key, part]) => ({
    key, part, object: find(part.node), axis: new THREE.Vector3(...part.axis),
    slide: part.slide && new THREE.Vector3(...part.slide),
  }));
  const wheels = WHEELS.map((label, index) => {
    const object = find(`Wheel_${label}`), steer = find(`Steer_${label}`);
    const tire = object?.getObjectByName(legacy ? `Wheel_${label}__Rubber_Tire` : `Tire_${label}`);
    return { label, index, object, steer, tire, tireScale: tire?.scale.clone() };
  });
  const wheelPivots = new Set(wheels.map(wheel => wheel.steer).filter(Boolean));
  const modelBody = legacy ? null : find('Body');
  const body = modelBody === root ? null : modelBody;
  const commonParent = wheels.find(wheel => wheel.steer)?.steer.parent;
  // Some exporters place the carriers under Body. Move them to the adjoining
  // ground frame for the life of the binding so chassis tilt cannot tilt the hubs.
  const frame = legacy ? find('Aster_Sedan') ?? root : (commonParent === body ? body.parent ?? root : commonParent) ?? root;
  if (strict && wheels.some(({ object, steer }) => (object || steer) &&
    (!object || !steer || object.parent !== steer || (steer.parent !== frame && steer.parent !== body)))) {
    throw new Error('Vehicle steering pivots must share the ground frame and contain their wheel pivots');
  }
  const chassis = body ?? new THREE.Group();
  const chassisRest = rest(chassis), moved = [];
  if (!body) {
    chassis.name = 'VehicleChassisVisual';
    frame.add(chassis);
  }
  function reparent(object, parent) {
    moved.push({ object, parent: object.parent, ...rest(object), scale: object.scale.clone() });
    parent.attach(object);
  }
  if (body && body !== frame) {
    for (const steer of wheelPivots) if (steer.parent === body) reparent(steer, frame);
  }
  if (chassis !== frame && chassis.parent === frame) {
    for (const child of [...frame.children]) {
      if (child !== chassis && !wheelPivots.has(child)) reparent(child, chassis);
    }
  }
  for (const hinge of hinges) hinge.rest = rest(hinge.object);
  for (const wheel of wheels) {
    wheel.rest = rest(wheel.object);
    wheel.steerRest = rest(wheel.steer);
  }

  const cargoVolume = find('CargoVolume'), cargoVisibility = cargoVolume?.visible;
  if (cargoVolume) cargoVolume.visible = false;
  const paintName = legacy ? 'Paint_DeepPetrol_MetallicClearcoat' : 'Paint';
  const paintMaterials = new Map(), legacyLamps = new Map(), paintObjects = [];
  root.traverse(object => {
    const originals = materials(object);
    if (originals.some(material => material.name === paintName && material.color)) {
      paintObjects.push({ object, material: object.material });
      const replacements = originals.map(material => {
        if (material.name !== paintName || !material.color) return material;
        if (!paintMaterials.has(material)) paintMaterials.set(material, material.clone());
        return paintMaterials.get(material);
      });
      object.material = Array.isArray(object.material) ? replacements : replacements[0];
    }
    for (const material of originals) {
      if (legacy && material.name?.startsWith('Lamp_LED')) legacyLamps.set(material, material.emissiveIntensity);
    }
  });
  const lampMaterials = {}, cloned = [];
  if (!legacy) {
    for (const [channel, names] of Object.entries(LAMPS)) {
      const byMaterial = new Map();
      for (const name of [...names, ...(VEHICLE_LAMPS_OPTIONAL[channel] ?? [])]) {
        find(name)?.traverse(object => {
          const originals = materials(object);
          if (!originals.some(material => material.emissive)) return;
          const replacements = originals.map(material => {
            if (!material.emissive) return material;
            if (!byMaterial.has(material)) {
              const lamp = material.clone();
              if (!lamp.emissive.getHex() && lamp.color) lamp.emissive.copy(lamp.color);
              lamp.emissiveIntensity = 0;
              byMaterial.set(material, lamp);
            }
            return byMaterial.get(material);
          });
          cloned.push({ object, material: object.material });
          object.material = Array.isArray(object.material) ? replacements : replacements[0];
        });
      }
      lampMaterials[channel] = [...byMaterial.values()];
    }
  }

  const q = new THREE.Quaternion(), x = new THREE.Vector3(1, 0, 0), y = new THREE.Vector3(0, 1, 0);
  const spin = new THREE.Euler(0, 0, 0, 'XYZ');
  let disposed = false;
  return {
    get root() { return root; },
    setPaintTint(tint) {
      for (const [original, material] of paintMaterials) {
        if (tint == null) material.color.copy(original.color);
        else material.color.set(tint);
      }
    },
    update(state, { moveRoot = false, suspension = null, tires = null, tireRideDropM = 0, steerRad } = {}) {
      if (state.definitionId !== undefined && state.definitionId !== definition.id) throw new Error('Vehicle visual definition differs');
      for (const h of hinges) {
        if (!h.object) continue;
        const fraction = state.parts[h.key].fraction;
        h.object.quaternion.copy(h.rest.quaternion).multiply(q.setFromAxisAngle(h.axis, h.part.openAngleRad * fraction));
        if (h.slide) h.object.position.copy(h.rest.position).addScaledVector(h.slide, fraction);
      }
      if (suspension) {
        const { bodyOffsetM, pitchRad, rollRad, staticSagM, compressionM } = suspension;
        if (![bodyOffsetM, pitchRad, rollRad, staticSagM].every(Number.isFinite) || staticSagM < 0 || !compressionM)
          throw new TypeError('Invalid vehicle suspension visual state');
        chassis.position.copy(chassisRest.position);
        chassis.position.y += bodyOffsetM;
        chassis.quaternion.copy(chassisRest.quaternion).multiply(q.setFromEuler(spin.set(pitchRad, 0, rollRad)));
      } else {
        chassis.position.copy(chassisRest.position);
        chassis.quaternion.copy(chassisRest.quaternion);
      }
      for (const w of wheels) {
        w.object?.quaternion.copy(w.rest.quaternion).multiply(q.setFromAxisAngle(x, state.wheelAngle));
        if (w.steer && w.index < 2) {
          const angle = steerRad ?? state.controls.steer * definition.dynamics.maxSteerRad;
          w.steer.quaternion.copy(w.steerRest.quaternion).multiply(q.setFromAxisAngle(y, angle));
        }
        let offset = tires ? tireRideDropM - (tires[w.label]?.radiusDropM ?? 0) : 0;
        if (w.steer && suspension) {
          const delta = suspension.compressionM[COMPRESSIONS[w.index]];
          if (!Number.isFinite(delta)) throw new TypeError(`Missing suspension compression for wheel ${w.label}`);
          offset += delta - suspension.staticSagM;
        }
        if (w.steer) w.steer.position.y = w.steerRest.position.y + offset;
        if (w.tire) {
          const scale = tires?.[w.label]?.radiusScale ?? 1;
          const v = w.tireScale;
          if (legacy) w.tire.scale.set(v.x * scale, v.y, v.z * scale);
          else w.tire.scale.set(v.x, v.y * scale, v.z * scale);
        }
      }
      for (const material of legacyLamps.keys()) material.emissiveIntensity = state.lights && state.electrics ? 3 : 0.12;
      if (!legacy) {
        const channels = lampState(state);
        for (const [channel, lamps] of Object.entries(lampMaterials)) {
          for (const lamp of lamps) lamp.emissiveIntensity = state.electrics && channels[channel] ? 3 : 0;
        }
      }
      if (moveRoot) {
        root.position.fromArray(state.position);
        root.rotation.y = state.heading;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [material, intensity] of legacyLamps) material.emissiveIntensity = intensity;
      for (const { object, material } of cloned.reverse()) object.material = material;
      for (const { object, material } of paintObjects) object.material = material;
      for (const material of paintMaterials.values()) material.dispose();
      for (const lamps of Object.values(lampMaterials)) for (const lamp of lamps) lamp.dispose();
      if (cargoVolume) cargoVolume.visible = cargoVisibility;
      for (const hinge of hinges) if (hinge.object) {
        hinge.object.position.copy(hinge.rest.position);
        hinge.object.quaternion.copy(hinge.rest.quaternion);
      }
      for (const { object, steer, tire, rest: wheelRest, steerRest, tireScale } of wheels) {
        if (object) object.quaternion.copy(wheelRest.quaternion);
        if (steer) {
          steer.position.copy(steerRest.position);
          steer.quaternion.copy(steerRest.quaternion);
        }
        if (tire) tire.scale.copy(tireScale);
      }
      chassis.position.copy(chassisRest.position);
      chassis.quaternion.copy(chassisRest.quaternion);
      for (const { object, parent, position, quaternion, scale } of moved.reverse()) {
        parent.add(object);
        object.position.copy(position);
        object.quaternion.copy(quaternion);
        object.scale.copy(scale);
      }
      if (!body) frame.remove(chassis);
      root.position.copy(rootRest.position);
      root.quaternion.copy(rootRest.quaternion);
    },
  };
}

export function createVehicleVisualLOD({ definition: value, THREE, parent, load, release = () => {} } = {}) {
  const definition = vehicleDefinition(value);
  if (typeof load !== 'function') throw new TypeError('Vehicle LOD requires a model loader');
  let binding, selected, state, options, tint, revision = 0, disposed = false;
  function unload(bound) {
    const { root } = bound;
    root.removeFromParent();
    bound.dispose();
    release(root);
  }
  return {
    get root() { return binding?.root; },
    get lod() { return selected; },
    async setLOD(lod) {
      if (disposed) throw new Error('Vehicle visual LOD is disposed');
      const filename = vehicleModelFile(definition, lod);
      const request = ++revision;
      if (lod === selected) return true;
      let root, next;
      try {
        root = await load(filename, lod);
        if (request === revision) {
          next = bindVehicleVisual(root, { THREE, definition, lod });
          if (binding) {
            root.position.copy(binding.root.position);
            root.quaternion.copy(binding.root.quaternion);
          }
          if (state) next.update(state, options);
          if (tint !== undefined) next.setPaintTint(tint);
        }
      } catch (error) {
        next?.dispose();
        if (root) release(root);
        if (request !== revision) return false;
        throw error;
      }
      if (!next) {
        release(root);
        return false;
      }
      if (binding) unload(binding);
      parent?.add(root);
      binding = next;
      selected = lod;
      return true;
    },
    update(nextState, nextOptions) {
      state = nextState;
      options = nextOptions;
      binding?.update(state, options);
    },
    setPaintTint(value) {
      tint = value;
      binding?.setPaintTint(tint);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      revision++;
      if (binding) unload(binding);
      binding = undefined;
    },
  };
}
