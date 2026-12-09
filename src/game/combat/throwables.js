// Thrown grenades (W2): a fixed pool of meshes made at activation, ballistic flight that bounces off the city, and a fuse
// that ends in the shared explosion code. Nothing is created or compiled when a grenade is thrown; idle cost is zero.
import * as THREE from 'three';

export const THROWABLE_POOL = 4;
const GRAVITY = 9.81;
const RESTITUTION = .32;
const FRICTION = .6;
const REST_SPEED = .35;

/**
 * Advance one projectile by `dt` seconds. `raycast(from, to)` returns `{ point, normal, fraction }` or null. Mutates and
 * returns `projectile` ({ position, velocity, resting }); pure apart from the ray query, so a Node test can pin it.
 */
export function stepProjectile(projectile, dt, raycast) {
  if (projectile.resting) return projectile;
  const { position, velocity } = projectile;
  velocity[1] -= GRAVITY * dt;
  const next = [position[0] + velocity[0] * dt, position[1] + velocity[1] * dt, position[2] + velocity[2] * dt];
  const hit = raycast(position, next);
  if (!hit) {
    position.splice(0, 3, ...next);
    return projectile;
  }
  const [nx, ny, nz] = hit.normal;
  const into = velocity[0] * nx + velocity[1] * ny + velocity[2] * nz;
  // Reflect the normal component with restitution and damp the tangential slide.
  for (let i = 0; i < 3; i++) {
    const normal = hit.normal[i] * into;
    velocity[i] = (velocity[i] - normal) * FRICTION - normal * RESTITUTION;
  }
  // Stop just off the surface so the next ray does not start inside it.
  for (let i = 0; i < 3; i++) position[i] = hit.point[i] + hit.normal[i] * .03;
  if (ny > .64 && Math.hypot(...velocity) < REST_SPEED) {
    velocity.fill(0);
    projectile.resting = true;
  }
  return projectile;
}

/** The launch velocity for a throw along `direction` (unit), with a little loft so a level throw arcs. */
export function throwVelocity(direction, speed, loft = .18) {
  const v = [direction[0] * speed, direction[1] * speed + loft * speed, direction[2] * speed];
  return v;
}

export function createThrowables({ scene, raycast, onDetonate, onBounce = () => {} }) {
  const geometry = new THREE.CylinderGeometry(.031, .031, .09, 10);
  geometry.rotateX(Math.PI / 2);
  const material = new THREE.MeshStandardMaterial({ color: '#4d5236', roughness: .7, metalness: .15 });
  const live = [];
  const pool = Array.from({ length: THROWABLE_POOL }, () => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'Thrown grenade';
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = true;
    scene.add(mesh);
    return mesh;
  });
  let thrown = 0;

  return {
    /** Launch from `origin` along `direction`; false when every pool slot is in flight. */
    throw({ id, origin, direction, stats, causedByPlayer = true, now }) {
      const mesh = pool.find(candidate => !candidate.visible);
      if (!mesh) return false;
      mesh.visible = true;
      mesh.position.fromArray(origin);
      live.push({ id, mesh, stats, causedByPlayer, position: [...origin], velocity: throwVelocity(direction, stats.throwSpeed),
        resting: false, detonateAt: now + stats.fuse, spin: 6 + Math.random() * 4 });
      thrown++;
      return true;
    },
    /** True while anything is in flight (the caller keeps ticking). */
    get active() { return live.length > 0; },
    tick(now, dt) {
      if (!live.length) return false;
      const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
      for (let i = live.length - 1; i >= 0; i--) {
        const grenade = live[i];
        for (let step = 0; step < steps; step++) {
          const wasResting = grenade.resting;
          const speed = Math.hypot(...grenade.velocity);
          stepProjectile(grenade, dt / steps, raycast);
          if (!wasResting && Math.hypot(...grenade.velocity) < speed * .8 && speed > 2) onBounce(grenade.position, speed);
        }
        grenade.mesh.position.fromArray(grenade.position);
        if (!grenade.resting) grenade.mesh.rotation.x += grenade.spin * dt;
        if (now >= grenade.detonateAt) {
          grenade.mesh.visible = false;
          live.splice(i, 1);
          onDetonate({ id: grenade.id, position: grenade.position, stats: grenade.stats, causedByPlayer: grenade.causedByPlayer });
        }
      }
      return true;
    },
    /** Draw one pooled mesh so its program is compiled during activation. */
    warm(draw) {
      const mesh = pool[0];
      const visible = mesh.visible;
      mesh.visible = true;
      try { draw(mesh); } finally { mesh.visible = visible; }
    },
    clear() {
      for (const grenade of live) grenade.mesh.visible = false;
      live.length = 0;
    },
    stats() { return { live: live.length, thrown, pool: THROWABLE_POOL }; },
    dispose() {
      for (const mesh of pool) mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
