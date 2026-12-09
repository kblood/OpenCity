import * as THREE from 'three';
import { COLLISION } from '../physics.js';

const spread = .15;

// The spotlight stays in the scene from the start at intensity 0. Three keys every lit program on the number of spot
// lights and spot shadows, so adding the light when the helicopter arrived (and removing it on stand-down) relinked
// every lit material in view inside one frame: 0.2-1.5 s on the D3D11 backend (A7g). The shadow follows the tier.
export function createAirLight(scene) {
  const light = new THREE.SpotLight(0xffedb5, 0, 68, spread, .54, 2);
  light.shadow.mapSize.set(256, 256);
  light.shadow.bias = -.0015;
  light.shadow.camera.near = 4;
  light.shadow.autoUpdate = false;
  scene.add(light, light.target);
  return {
    light,
    setQuality(tier) { light.castShadow = tier === 'HIGH'; },
    dispose() {
      scene.remove(light, light.target);
      light.dispose();
    },
  };
}

export function createPoliceAir(scene, physics, origin, heading, time, requestShadow, light) {
  const root = new THREE.Group(), rotor = new THREE.Group();
  const target = new THREE.Vector3(origin.x, origin.y ?? 0, origin.z);
  const desired = new THREE.Vector3();
  const body = new THREE.MeshStandardMaterial({ color: 0x233d57, roughness: .58 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x749bb1, metalness: .24, roughness: .2 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x22292c });
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff0ba });
  const red = new THREE.MeshBasicMaterial({ color: 0xf04c38 });
  const rotorPaint = new THREE.MeshBasicMaterial({ color: 0x293740, transparent: true, opacity: .63 });

  function part(geometry, material, at, size, parent = root) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...at);
    mesh.scale.set(...size);
    parent.add(mesh);
    return mesh;
  }
  const sphere = new THREE.SphereGeometry(1, 12, 8), box = new THREE.BoxGeometry();
  part(sphere, body, [0, 0, .14], [1.32, 1, 2.45]);
  part(sphere, glass, [0, .16, 1.24], [1.23, .79, 1.46]);
  part(box, body, [0, .25, -2.65], [.43, .48, 3.92]).rotation.x = .085;
  part(box, body, [0, .81, -4.35], [.23, 1.45, .54]).rotation.x = -.35;
  part(box, red, [0, 1.45, -4.58], [.24, .18, .38]);
  part(box, steel, [0, 1.24, 0], [.2, .92, .21]);
  part(sphere, lamp, [0, -.92, 1.37], [.26, .21, .22]);
  for (const x of [-1, 1]) {
    part(box, steel, [x, -1.12, .13], [.13, .11, 3.44]);
    part(box, steel, [x * .88, -.8, -.75], [.12, .7, .12]).rotation.z = x * .26;
    part(box, steel, [x * .88, -.8, .91], [.12, .7, .12]).rotation.z = x * .26;
  }
  root.add(rotor);
  rotor.position.y = 1.65;
  part(box, rotorPaint, [0, 0, 0], [9.6, .035, .28], rotor);
  part(box, rotorPaint, [0, 0, 0], [.28, .035, 9.6], rotor);

  light.intensity = 3100;
  const beamGeometry = new THREE.BufferGeometry();
  beamGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, -1, 1, 0, 1, 1, 0], 3));
  const beamWidth = { value: 0 };
  const beamPaint = new THREE.ShaderMaterial({
    uniforms: { apex: { value: light.position }, end: { value: light.target.position }, beamWidth },
    vertexShader: `
      uniform vec3 apex;
      uniform vec3 end;
      uniform float beamWidth;
      varying vec2 section;
      void main() {
        section = position.xy;
        vec3 side = normalize(cross(end - apex, cameraPosition - apex));
        vec3 world = mix(apex, end, position.y) + side * position.x * beamWidth;
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }`,
    fragmentShader: `
      varying vec2 section;
      void main() {
        float side = abs(section.x) / max(.001, section.y);
        float alpha = .48 * (1. - smoothstep(.28, 1., side)) * smoothstep(0., .04, section.y);
        alpha *= 1. - smoothstep(.70, 1., section.y);
        gl_FragColor = vec4(1., .89, .64, alpha);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, forceSinglePass: true,
  });
  const beam = new THREE.Mesh(beamGeometry, beamPaint);
  beam.frustumCulled = false;
  const position = root.position;
  function station(point, bearing) {
    const sine = Math.sin(bearing), cosine = Math.cos(bearing);
    desired.set(point.x + sine * 32 - cosine * 15, (point.y ?? 0) + 19, point.z + cosine * 32 + sine * 15);
  }
  station(origin, heading);
  position.copy(desired);
  let observedAt = time, lastFrame = time, lightTarget = null, blocked = false, shadowAt = -Infinity;
  scene.add(root, beam);

  function ray(point) {
    return physics.raycast([position.x, position.y - .89, position.z], [point.x, (point.y ?? 0) + 1.05, point.z],
      { mask: COLLISION.city });
  }

  return {
    position,
    sees(point, center) {
      if (!center || Math.hypot(point.x - center.x, point.z - center.z) > 18) return false;
      return !ray(point);
    },
    update(point, facing, now, contact) {
      if (contact) observedAt = now;
      const bearing = now - observedAt < 2.4 ? facing : facing + (now - observedAt) * .32;
      station(point, bearing);
      root.rotation.y = Math.atan2(point.x - position.x, point.z - position.z);
      target.set(point.x, point.y ?? 0, point.z);
      const hit = ray(point);
      blocked = Boolean(hit);
      lightTarget = hit?.point;
    },
    render(now) {
      const dt = Math.min(.12, Math.max(0, now - lastFrame));
      lastFrame = now;
      position.lerp(desired, 1 - Math.exp(-dt * 1.25));
      rotor.rotation.y = now * 35;
      light.position.copy(position);
      light.position.y -= .89;
      light.target.position.copy(target);
      if (lightTarget) light.target.position.fromArray(lightTarget);
      const beamLength = Math.max(1, light.target.position.distanceTo(light.position));
      beamWidth.value = beamLength * Math.tan(spread);
      light.distance = Math.min(68, beamLength + (blocked ? .12 : 12));
      if (light.castShadow && now >= shadowAt) {
        shadowAt = now + .23;
        light.shadow.needsUpdate = true;
        requestShadow();
      }
    },
    info: () => ({ position: position.toArray(), target: target.toArray(), shadow: light.castShadow, blocked }),
    dispose() {
      scene.remove(root, beam);
      light.intensity = 0;
      for (const resource of [sphere, box, body, glass, steel, lamp, red, rotorPaint, beamGeometry, beamPaint]) resource.dispose();
    },
  };
}
