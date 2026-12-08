const BUDGETS = {
  high: { emitters: 4, puffs: 32, rate: 5.2 },
  mid: { emitters: 3, puffs: 20, rate: 4.2 },
  low: { emitters: 2, puffs: 10, rate: 3.5 },
  minimal: { emitters: 1, puffs: 4, rate: 2.8 },
};
const RANGE = 38;
const CAPACITY = BUDGETS.high.puffs;

export function createEngineSmoke({ THREE, scene, vehicles, visibleAt, engineOffset }) {
  const emitters = new Map();
  const nearest = [];
  const puffs = Array.from({ length: CAPACITY }, () => ({
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 0, dark: 0, seed: 0,
  }));
  const position = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  let mesh, data, style;
  let budget = BUDGETS.mid;
  let count = 0, selected = 0, seed = 814;

  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }

  function createMesh() {
    const plane = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry().copy(plane);
    plane.dispose();
    data = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.DynamicDrawUsage);
    style = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('puff', data);
    geometry.setAttribute('puffStyle', style);
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `
        attribute vec4 puff;
        attribute vec3 puffStyle;
        varying vec2 puffUv;
        varying vec3 look;
        void main() {
          puffUv = uv * 2.0 - 1.0;
          look = puffStyle;
          vec4 center = viewMatrix * vec4(puff.xyz, 1.0);
          center.xy += position.xy * puff.w;
          gl_Position = projectionMatrix * center;
        }`,
      fragmentShader: `
        varying vec2 puffUv;
        varying vec3 look;
        void main() {
          vec2 p = puffUv;
          float edge = sin(p.x * 6.0 + p.y * 8.0 + look.z) * 0.09
            + cos(p.y * 11.0 - p.x * 7.0 + look.z) * 0.07;
          float alpha = (1.0 - smoothstep(0.10, 0.87, length(p) + edge)) * look.x;
          if (alpha < 0.01) discard;
          vec3 tint = mix(vec3(0.74, 0.76, 0.77), vec3(0.19, 0.20, 0.21), look.y);
          gl_FragColor = vec4(tint + edge * 0.28, alpha);
        }`,
    });
    mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'Damaged engine smoke';
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    scene.add(mesh);
  }

  function emit(entry, dt) {
    const { id, stage } = entry;
    const dark = stage === 'dark';
    entry.credit += dt * budget.rate * (dark ? 1.35 : 1);
    if (entry.credit < 1) return;
    const due = Math.floor(entry.credit);
    entry.credit -= due;
    if (count === budget.puffs) return;
    const car = vehicles.combatCar(id);
    position.fromArray(engineOffset(car))
      .applyQuaternion(rotation.fromArray(car.quaternion)).add(origin.fromArray(car.position));
    for (let i = 0; i < due && count < budget.puffs; i++) {
      const puff = puffs[count++];
      puff.x = position.x + (random() - 0.5) * 0.16;
      puff.y = position.y + 0.05;
      puff.z = position.z + (random() - 0.5) * 0.16;
      puff.vx = (random() - 0.5) * 0.38 + car.linear[0] * 0.11;
      puff.vy = 0.72 + random() * 0.34;
      puff.vz = (random() - 0.5) * 0.38 + car.linear[2] * 0.11;
      puff.age = 0;
      puff.life = (dark ? 1.6 : 1.2) + random() * 0.25;
      puff.dark = Number(dark);
      puff.seed = random() * Math.PI * 2;
    }
  }

  function upload() {
    if (count && !mesh) createMesh();
    if (!mesh) return;
    mesh.visible = count > 0;
    mesh.geometry.instanceCount = count;
    if (!count) return;
    for (let i = 0; i < count; i++) {
      const puff = puffs[i];
      const fade = Math.min(1, 0.20 + puff.age * 8, (1 - puff.age / puff.life) * 2);
      data.setXYZW(i, puff.x, puff.y, puff.z, 0.55 + puff.age * (puff.dark ? 0.79 : 0.59));
      style.setXYZ(i, fade * (puff.dark ? 0.72 : 0.54), puff.dark, puff.seed);
    }
    data.clearUpdateRanges();
    data.addUpdateRange(0, count * 4);
    data.needsUpdate = true;
    style.clearUpdateRanges();
    style.addUpdateRange(0, count * 3);
    style.needsUpdate = true;
  }

  function tick(dt) {
    if (!emitters.size && !count) return false;
    const hadPuffs = count > 0;
    for (let i = count - 1; i >= 0; i--) {
      const puff = puffs[i];
      puff.age += dt;
      if (puff.age >= puff.life) {
        puffs[i] = puffs[--count];
        puffs[count] = puff;
      } else {
        puff.x += puff.vx * dt;
        puff.y += puff.vy * dt;
        puff.z += puff.vz * dt;
      }
    }
    const observer = vehicles.target;
    for (const [id, entry] of emitters) {
      const car = vehicles.combatCar(id);
      if (!car) continue;
      const [x, y, z] = car.position;
      const distance = (x - observer.x) ** 2 + (z - observer.z) ** 2;
      if (distance > RANGE ** 2 || !visibleAt(position.set(x, y, z))) continue;
      entry.distance = distance;
      nearest.push(entry);
    }
    nearest.sort((a, b) => a.distance - b.distance);
    selected = Math.min(nearest.length, budget.emitters);
    for (let i = 0; i < selected; i++) emit(nearest[i], dt);
    nearest.length = 0;
    if (hadPuffs || count) upload();
    return hadPuffs || count > 0;
  }

  return {
    tick,
    setStage(id, stage) {
      if (stage === 'light' || stage === 'dark') emitters.set(id, { id, stage, credit: 1 });
      else emitters.delete(id);
    },
    // Builds the puff mesh and hands it to `draw` (a host's compile-and-first-draw step) while it is hidden and empty, so the first
    // smoking vehicle does not stall a frame on the shader link.
    warm(draw) {
      if (!mesh) createMesh();
      mesh.visible = count > 0;
      const visible = mesh.visible;
      mesh.visible = true;
      try { draw(mesh); } finally { mesh.visible = visible; }
    },
    setQuality(tier) {
      if (BUDGETS[tier] === budget) return;
      budget = BUDGETS[tier];
      selected = Math.min(selected, budget.emitters);
      if (count <= budget.puffs) return;
      count = budget.puffs;
      upload();
    },
    get active() { return selected > 0 || count > 0; },
    stats() {
      let dark = 0;
      for (let i = 0; i < count; i++) dark += puffs[i].dark;
      return { emitters: selected, particles: count, light: count - dark, dark,
        caps: { emitters: budget.emitters, particles: budget.puffs } };
    },
    clear() {
      emitters.clear();
      selected = count = 0;
      upload();
    },
    dispose() {
      this.clear();
      mesh?.removeFromParent();
      mesh?.geometry.dispose();
      mesh?.material.dispose();
    },
  };
}
