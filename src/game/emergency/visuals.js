import * as THREE from 'three';

const waterCaps = { HIGH: 56, MEDIUM: 32, LOW: 18, MINIMAL: 9 };

function box(parent, geometry, material, size, position) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.scale.set(...size);
  mesh.position.set(...position);
  parent.add(mesh);
  return mesh;
}

export function createServiceKit(role, dimensions) {
  const ambulance = role === 'ambulance';
  const [width, height, length] = dimensions;
  const root = new THREE.Group();
  root.name = ambulance ? 'Quay Medical response kit' : 'Slate Fire & Rescue equipment';
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const panel = new THREE.PlaneGeometry(1, 1);
  const metal = new THREE.MeshStandardMaterial({ color: '#303a43', roughness: .8 });
  const trim = new THREE.MeshStandardMaterial({ color: ambulance ? '#128c89' : '#f5c46a', roughness: .55 });
  const lamps = ['#52d5fa', ambulance ? '#00dfae' : '#ff5739'].map(color => new THREE.MeshBasicMaterial({ color }));
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 144;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = ambulance ? '#117976' : '#522126';
  ctx.fillRect(0, 0, 512, 144);
  ctx.fillStyle = ambulance ? '#8cebd9' : '#ffd581';
  ctx.fillRect(0, 121, 512, 23);
  ctx.font = 'bold 53px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(ambulance ? 'QUAY MEDICAL' : 'SLATE FIRE & RESCUE', 256, 83, 480);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const decal = new THREE.MeshBasicMaterial({ map: texture });
  const sideZ = ambulance ? -.33 : -1.6;
  const bodySide = ambulance ? .981 : 1.248;
  for (const sign of [-1, 1]) {
    const side = box(root, panel, decal, [ambulance ? 2.45 : 3.06, ambulance ? .34 : .64, 1],
      [sign * bodySide, ambulance ? .95 : 1.86, sideZ]);
    side.rotation.y = sign * Math.PI / 2;
  }
  const tail = box(root, panel, decal, [ambulance ? 1.30 : 1.54, ambulance ? .27 : .54, 1],
    [0, ambulance ? .91 : 1.66, ambulance ? -2.405 : -4.06]);
  tail.rotation.y = Math.PI;
  const top = height;
  const topZ = ambulance ? .38 : 1.06;
  box(root, geometry, metal, [width * .67, .08, .27], [0, top, topZ]);
  const lights = lamps.map((material, index) => box(root, geometry, material, [width * .28, .105, .21],
    [(index ? 1 : -1) * width * .157, top + .084, topZ]));
  if (!ambulance) {
    for (const x of [-.61, .61]) box(root, geometry, trim, [.08, .12, length * .33], [x, height + .065, -1.32]);
    for (let i = 0; i < 6; i++) box(root, geometry, metal, [1.29, .095, .055], [0, height + .065, -2.35 + i * .42]);
  }
  return {
    root,
    lamps(active, now) {
      const step = Math.floor(now * 7) % 4;
      for (let i = 0; i < lights.length; i++) lights[i].visible = active && step >> 1 === i && step % 2 === 0;
    },
    dispose() {
      root.removeFromParent();
      for (const resource of [geometry, panel, metal, trim, decal, texture, ...lamps]) resource.dispose();
    },
  };
}

export function createResponseVisuals(scene) {
  let geometry, waterGeometry, waterMaterial, water, uniforms;
  const droplets = new Float32Array(waterCaps.HIGH * 3);

  function prepare() {
    if (geometry) return;
    geometry = new THREE.BoxGeometry(1, 1, 1);
    uniforms = ['#14635d', '#a16b20', '#263540', '#b9896d', '#daedab'].map(color =>
      new THREE.MeshStandardMaterial({ color, roughness: .82 }));
  }
  return {
    crew(role) {
      prepare();
      const group = new THREE.Group();
      group.name = role === 'ambulance' ? 'Quay Medical paramedic' : 'Slate firefighter';
      const fabric = uniforms[role === 'ambulance' ? 0 : 1];
      const [, , boot, skin, tape] = uniforms;
      const torso = new THREE.Group();
      torso.position.y = .79;
      group.add(torso);
      box(torso, geometry, fabric, [.41, .58, .25], [0, .30, 0]);
      box(torso, geometry, tape, [.43, .065, .27], [0, .22, 0]);
      box(torso, geometry, skin, [.215, .255, .21], [0, .72, 0]);
      box(torso, geometry, role === 'fire' ? tape : fabric, [.28, .12, .29], [0, .84, 0]);
      const legs = [], arms = [];
      for (const side of [-1, 1]) {
        const leg = new THREE.Group();
        leg.position.set(side * .111, .77, 0);
        group.add(leg);
        box(leg, geometry, fabric, [.185, .67, .2], [0, -.33, 0]);
        box(leg, geometry, boot, [.19, .145, .29], [0, -.70, .035]);
        legs.push(leg);
        const arm = new THREE.Group();
        arm.position.set(side * .27, .51, 0);
        torso.add(arm);
        box(arm, geometry, fabric, [.14, .49, .15], [0, -.23, 0]);
        box(arm, geometry, skin, [.13, .14, .13], [0, -.52, 0]);
        if (role === 'fire' && side > 0) box(arm, geometry, boot, [.11, .26, .12], [0, -.54, .06]);
        arms.push(arm);
      }
      scene.add(group);
      return {
        pose(point, yaw, stride, action) {
          group.position.set(point.x, point.y ?? 0, point.z);
          group.rotation.y = yaw;
          torso.rotation.x = action === 'treat' ? .74 : action === 'water' ? .14 : 0;
          torso.position.y = action === 'treat' ? .49 : .79;
          legs.forEach((leg, i) => { leg.rotation.x = action === 'treat' ? -.62 : stride * (i ? -.55 : .55); });
          arms.forEach((arm, i) => { arm.rotation.x = action ? -1.31 + stride * (action === 'treat' ? .12 : .035) * (i ? 1 : -1)
            : stride * (i ? .41 : -.41); });
        },
        dispose() { group.removeFromParent(); },
      };
    },
    spray(from, to, now, quality, streams = 1) {
      if (!water) {
        waterGeometry = new THREE.BufferGeometry();
        waterGeometry.setDrawRange(0, 0);
        waterGeometry.setAttribute('position', new THREE.BufferAttribute(droplets, 3).setUsage(THREE.DynamicDrawUsage));
        waterMaterial = new THREE.PointsMaterial({ color: '#b3e4ff', size: .13, transparent: true, opacity: .8, depthWrite: false });
        water = new THREE.Points(waterGeometry, waterMaterial);
        water.frustumCulled = false;
        water.name = 'Fire hose water';
        scene.add(water);
      }
      const cap = waterCaps[quality];
      const count = Math.floor(cap / streams);
      const offset = waterGeometry.drawRange.count;
      const end = Math.min(cap, offset + count);
      for (let i = offset; i < end; i++) {
        const t = (i / count + now * 2.1) % 1;
        const jitter = (.05 + t * .38) * Math.sin(i * 6.37 + now * 8);
        droplets[3 * i] = from.x + (to.x - from.x) * t + jitter;
        droplets[3 * i + 1] = from.y + (to.y - from.y) * t + Math.sin(t * Math.PI) * .68 + jitter;
        droplets[3 * i + 2] = from.z + (to.z - from.z) * t - jitter;
      }
      water.visible = true;
      waterGeometry.setDrawRange(0, end);
      waterGeometry.attributes.position.needsUpdate = true;
    },
    clearWater() {
      if (!water) return;
      water.visible = false;
      waterGeometry.setDrawRange(0, 0);
    },
    dispose() {
      water?.removeFromParent();
      for (const resource of [geometry, waterGeometry, waterMaterial, ...(uniforms ?? [])]) resource?.dispose();
    },
  };
}
