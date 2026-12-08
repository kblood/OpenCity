import * as THREE from 'three';
import { COLLISION } from '../physics.js';

const reach = { HIGH: 25, MEDIUM: 21, LOW: 16, MINIMAL: 12 };

export function createActivityVisuals(scene, physics, courses) {
  const assets = [];
  const keep = resource => { assets.push(resource); return resource; };
  const root = new THREE.Group();
  root.name = 'City activities';
  scene.add(root);
  const basic = color => keep(new THREE.MeshBasicMaterial({ color }));
  const ring = keep(new THREE.TorusGeometry(1, .075, 6, 24));
  const curtain = keep(new THREE.CylinderGeometry(.96, 1, 1, 24, 1, true));
  function beacon(color, radius, height, point) {
    const marker = new THREE.Group();
    const edge = new THREE.Mesh(ring, basic(color));
    edge.scale.setScalar(radius);
    edge.rotation.x = -Math.PI / 2;
    const light = new THREE.Mesh(curtain, keep(new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: .16, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    })));
    light.position.y = height / 2;
    light.scale.set(radius, height, radius);
    marker.add(edge, light);
    root.add(marker);
    place(marker, point);
    return marker;
  }
  function place(marker, point) {
    marker.visible = Boolean(point);
    if (point) marker.position.set(point.x, point.y + .08, point.z);
  }
  const starts = courses.races.map(race => beacon(0x9fe5fa, 2.4, 1.7, race.grid));
  const arrow = new THREE.Shape().moveTo(-.8, -.75).lineTo(.8, -.75).lineTo(.8, -.12).lineTo(0, 1.1)
    .lineTo(-.8, -.12).closePath();
  const arrowGeometry = keep(new THREE.ShapeGeometry(arrow));
  const arrowMaterial = basic(0xa6e7fa);
  for (const [index, race] of courses.races.entries()) {
    const direction = new THREE.Mesh(arrowGeometry, arrowMaterial);
    direction.rotation.set(-Math.PI / 2, 0, Math.PI + race.yaw, 'YXZ');
    starts[index].add(direction);
  }
  const gate = beacon(0x72d9fc, 4.2, 2.1);
  const taxi = beacon(0xf8c767, 2.4, 1.35);

  const { width, length, rise } = courses.jumps[0];
  const rampGeo = keep(new THREE.BoxGeometry(width, .22, Math.hypot(length, rise)));
  const stripeGeo = keep(new THREE.BoxGeometry(.14, .025, Math.hypot(length, rise)));
  const rampMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x454954, roughness: .88 }));
  const stripeMaterial = basic(0xffa64f);
  const bodies = courses.jumps.map(ramp => {
    const mesh = new THREE.Mesh(rampGeo, rampMaterial);
    const angle = Math.atan2(rise, length);
    mesh.rotation.set(-angle, ramp.yaw, 0, 'YXZ');
    mesh.position.set(ramp.x, rise / 2 - .104, ramp.z);
    for (const sign of [-1, 1]) {
      const stripe = new THREE.Mesh(stripeGeo, stripeMaterial);
      stripe.position.set(sign * (width / 2 - .12), .11, 0);
      mesh.add(stripe);
    }
    root.add(mesh);
    return physics.addBody({ type: 'box', size: [width, .22, Math.hypot(length, rise)] }, 0,
      { position: mesh.position.toArray(), quaternion: mesh.quaternion.toArray() },
      { userData: { surface: 'asphalt' }, contacts: false, group: COLLISION.city });
  });

  const tokenGeo = keep(new THREE.BoxGeometry(.37, .49, .09));
  const stampGeo = keep(new THREE.CircleGeometry(.107, 12));
  const tokenMaterial = basic(0xc8afff), stampMaterial = basic(0x372c56);
  const tokens = new Map(courses.finds.map(token => {
    const mesh = new THREE.Mesh(tokenGeo, tokenMaterial);
    mesh.position.set(token.x, token.y + .55, token.z);
    mesh.rotation.y = Math.PI / 5;
    const stamp = new THREE.Mesh(stampGeo, stampMaterial);
    stamp.position.z = .048;
    mesh.add(stamp);
    mesh.visible = false;
    root.add(mesh);
    return [token.id, mesh];
  }));
  let visible = new Set();
  return {
    setRace(race, point) {
      starts.forEach(marker => { marker.visible = !race; });
      place(gate, point);
    },
    setTaxi: point => place(taxi, point),
    radius: tier => reach[tier],
    showFinds(next) {
      for (const id of visible) if (!next.has(id)) tokens.get(id).visible = false;
      for (const id of next) if (!visible.has(id)) tokens.get(id).visible = true;
      visible = next;
    },
    dispose() {
      root.removeFromParent();
      for (const body of bodies) physics.remove(body);
      for (const resource of assets) resource.dispose();
    },
  };
}
