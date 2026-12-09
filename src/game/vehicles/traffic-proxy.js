import * as THREE from 'three';
import { COLLISION } from '../physics.js';
import { trafficModel, vehicleModel } from './catalog.js';

// Solid stand-ins for traffic cars that run on their lane rails without a vehicle body. Every car the player can reach must be
// solid to the player's car on every quality tier, but a full dynamic body per car costs a chassis step each (the traffic system
// caps those at 0 to 5 by tier). A proxy is one kinematic box shaped like the car's chassis, moved to follow the car's rail pose;
// it only collides with vehicle bodies (the driven car, parked cars, bodied traffic) and the player on foot. It never sleeps and
// does not move unless its car does, so a queue of stopped cars costs nothing per step.
//
// The proxy is driven from the physics step's own callback: after each fixed step it integrates its target by the car's speed and
// eases toward the rail pose, then holds the body at that pose for the next step. A kinematic body therefore moves a few
// centimetres per step with a matching velocity, so a car that hits it is pushed away or stopped instead of tunnelling past a
// pose that jumped a whole traffic update (up to 1/hz of travel, over a metre) at once.
const MASK = COLLISION.vehicle | COLLISION.player;
const FOLLOW = 9; // 1/s: how fast the proxy eases toward the rail pose between traffic updates
const SNAP = 4; // m: a rail pose further than this (a respawn, a route change) teleports the proxy
const SETTLE = 0.002; // m: below this and with the car stopped the proxy is left alone
const CHECK = 12; // steps between two nearby checks (0.1 s)
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

// `nearby()` lists rail cars close to the player that have no proxy yet. The traffic system asks for proxies at its own rate; this is a
// second, physics-rate check, so a car the player reaches between two traffic updates (or while the scheduler is busy) is solid anyway.
export function createTrafficProxies({ physics, nearby }) {
  let steps = 0;
  const diag = { sweeps: 0, candidates: 0, added: 0, errors: 0 };
  const proxies = new Map();
  const offset = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);

  function pose(proxy) {
    rotation.setFromAxisAngle(up, proxy.yaw);
    offset.fromArray(proxy.offset).applyQuaternion(rotation);
    return { position: [proxy.x + offset.x, proxy.y + offset.y, proxy.z + offset.z], quaternion: rotation.toArray() };
  }

  function add(actor) {
    if (proxies.has(actor.id)) return true;
    // T1 transit: a bus has no catalog model; its box comes with the actor (size [w, h, l], centre offset).
    const { chassisSizeM, chassisOffsetM } = actor.proxyBox ?? vehicleModel(trafficModel(actor)).definition.dynamics;
    const { x, y = 0, z, yaw } = actor.pose;
    // The box runs from the ground to the roof (the car's own box starts at the sills): a ramp-free face, so a car that runs into the
    // proxy at speed hits a wall instead of riding up its nose.
    const top = chassisOffsetM[1] + chassisSizeM[1] / 2;
    const size = [chassisSizeM[0], top, chassisSizeM[2]];
    const proxy = { actor, id: actor.id, x, y, z, yaw, offset: [chassisOffsetM[0], top / 2, chassisOffsetM[2]], moved: true };
    // Jolt and cannon both take a mass 0 kinematic body; the car's mass is irrelevant (it is never pushed).
    proxy.body = physics.addBody({ type: 'box', size }, 0, pose(proxy), {
      kinematic: true, group: COLLISION.vehicle, mask: MASK, contacts: true, allowSleep: false,
      userData: { vehicleId: actor.id, trafficProxy: true, surface: 'vehicle' },
    });
    proxies.set(actor.id, proxy);
    return true;
  }

  function remove(id) {
    const proxy = proxies.get(id);
    if (!proxy) return;
    physics.remove(proxy.body);
    proxies.delete(id);
  }

  const off = physics.onStep(dt => {
    if (nearby && ++steps % CHECK === 0) {
      diag.sweeps++;
      for (const actor of nearby()) {
        diag.candidates++;
        if (proxies.has(actor.id)) continue;
        add(actor);
        actor.proxy = true;
        diag.added++;
      }
    }
    for (const proxy of proxies.values()) {
      const { actor } = proxy;
      // The car was given a body of its own (a carjack or a pursuit): the stand-in must not overlap it for another step.
      if (actor.physics) { remove(proxy.id); actor.proxy = false; continue; }
      const target = actor.pose;
      const speed = actor.stationary ? 0 : Math.max(0, actor.speed ?? 0);
      let { x, z, yaw } = proxy;
      if (Math.hypot(target.x - x, target.z - z) > SNAP) {
        x = target.x; z = target.z; yaw = target.yaw;
      } else {
        const k = Math.min(1, FOLLOW * dt);
        x += Math.sin(yaw) * speed * dt + (target.x - x) * k;
        z += Math.cos(yaw) * speed * dt + (target.z - z) * k;
        yaw += wrap(target.yaw - yaw) * k;
      }
      const y = target.y ?? 0;
      if (!proxy.moved && speed === 0 && Math.abs(x - proxy.x) < SETTLE && Math.abs(z - proxy.z) < SETTLE &&
        Math.abs(wrap(yaw - proxy.yaw)) < 1e-3 && y === proxy.y) continue;
      Object.assign(proxy, { x, y, z, yaw, moved: false });
      physics.hold(proxy.body, pose(proxy));
    }
  });

  return {
    add,
    remove,
    has: id => proxies.has(id),
    body: id => proxies.get(id)?.body,
    // Where the stand-in is now (it leads or trails the rail pose by up to a metre while the car is moving).
    pose: id => { const proxy = proxies.get(id); return proxy && { x: proxy.x, y: proxy.y, z: proxy.z, yaw: proxy.yaw }; },
    get count() { return proxies.size; },
    diag,
    ids: () => [...proxies.keys()],
    dispose() {
      off();
      for (const id of [...proxies.keys()]) remove(id);
    },
  };
}
