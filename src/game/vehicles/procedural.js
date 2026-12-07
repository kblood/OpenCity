// Vehicles drawn in code rather than from a model file: the GameSystems city bus (vehicle-render/city-bus.js). The vehicle system
// treats them like every car (physics, seats, doors, the chase camera); its visual is only an anchor that records the car's pose,
// and the instanced bus fleet in transit/visuals.js draws the body from this registry in the same draw calls as the timetable buses.
export const PROCEDURAL = new Set(['city_bus']);

/** Live procedural cars: visual id -> { id, modelId, paint, state, coreState, root }. Read by transit/visuals.js each frame. */
export const proceduralCars = new Map();

let serial = 0;

/** A visual with the renderer's interface (vehicle-render/renderer.js create()) that draws nothing itself. */
export function proceduralVisual(THREE, { modelId, paint, parent, onReady, id, replay = false }) {
  const root = new THREE.Group();
  root.name = `procedural:${modelId}`;
  root.userData.procedural = modelId;
  parent?.add(root);
  const key = id ?? `${modelId}#${++serial}`;
  const entry = { id: key, modelId, paint, state: null, coreState: null, root, replay };
  let lod = null;
  if (!replay) proceduralCars.set(key, entry);
  const pose = () => {
    if (!entry.state?.position) return;
    root.position.fromArray(entry.state.position);
    if (entry.state.quaternion) root.quaternion.fromArray(entry.state.quaternion);
  };
  return {
    get root() { return root; },
    get replayPose() { return entry.state; },
    get replayCore() { return entry.coreState; },
    modelId, paint, id, procedural: true,
    get lod() { return lod; },
    async setLOD(next) {
      if (lod === next) return;
      lod = next;
      onReady?.();
    },
    setQuality() {},
    update(state, coreState) {
      entry.state = state;
      entry.coreState = coreState;
      pose();
    },
    setReplayDamage() {},
    emergencyLights() {},
    resetDamage() {},
    impact(detail, state) { entry.state = state; pose(); },
    get damageStats() { return undefined; },
    flushDamage() {},
    scratched() {},
    get scratchStats() { return undefined; },
    partCentres() { return {}; },
    dentField() { return null; },
    dispose() {
      if (proceduralCars.get(key) === entry) proceduralCars.delete(key);
      root.removeFromParent();
    },
  };
}
