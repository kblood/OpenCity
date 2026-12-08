import { shopCollisionLayout } from './economy/locations.js';
import { createPhysics, preloadPhysics } from '../vendor/extensions/host/physics-backends.js';
import { cityCollisionLayout } from './city/generate.js';
import { createTileStream } from './city/tile-stream.js';
import { SIGNAL_POLE, signalPoles, streetProps, tileKey } from './props/layout.js';

export const FIXED_STEP = 1 / 120;
export const COLLISION = { city: 1, player: 2, pedestrian: 4, vehicle: 8 };

export { preloadPhysics };
export const DEFAULT_PHYSICS = 'jolt';
export const isPhysicsBackend = value => value === 'cannon' || value === 'jolt';
const PHYSICS_QUALITY = {
  high: { iterations: 16, ccdSpeedThreshold: 16, sleepSpeedLimit: 0.08 },
  medium: { iterations: 10, ccdSpeedThreshold: 22, sleepSpeedLimit: 0.1 },
  low: { iterations: 6, sleepSpeedLimit: 0.12 },
  minimal: { iterations: 6, sleepSpeedLimit: 0.15 },
};
const TILE_RADIUS = { high: 132, medium: 112, low: 92, minimal: 80 };

export async function createCityPhysics(city, { backend, tier }) {
  const quality = backend === 'jolt' ? joltQuality(tier) : {};
  const adapter = await createPhysics({
    backend, ...quality,
    fixedStep: FIXED_STEP, allowSleep: true, friction: 0.65, restitution: 0,
  });
  if (backend === 'cannon') configureCannon(adapter);
  const layout = cityCollisionLayout(city);
  const handles = [];

  function addCompound(boxes, surface, origin = [0, 0, 0]) {
    const shapes = boxes.map(({ center, size, orientation }) => ({
      type: 'box', size, orientation, offset: center.map((value, i) => value - origin[i]),
    }));
    const body = adapter.addBody(shapes, 0, { position: origin }, {
      userData: { surface }, contacts: false, group: COLLISION.city,
    });
    handles.push(body);
    return body;
  }

  addCompound(layout.grounds, 'asphalt', layout.ground.center);
  // C15: the beds under the water (boxes and tilted boxes; heightfields for the pond and the fen).
  for (const { colliders, surface } of layout.waterBeds) {
    const boxes = colliders.filter(c => c.size);
    if (boxes.length) addCompound(boxes, surface, boxes[0].center);
    for (const { heightfield, origin, cell } of colliders.filter(c => c.heightfield)) {
      handles.push(adapter.addBody({ type: 'heightfield', heights: heightfield, elementSize: cell }, 0,
        { position: [origin[0], 0, origin[1]] }, { userData: { surface }, contacts: false, group: COLLISION.city }));
    }
  }
  addCompound(layout.borders, 'perimeter');
  const tiles = layout.chunks.slice();
  for (const tile of tiles) {
    const { surfaces, buildings } = tile;
    const first = surfaces[0] ?? buildings[0];
    if (!first) continue;
    tile.origin = first.center;
    tile.body = addCompound([...surfaces, ...buildings], 'concrete', tile.origin);
    if (city.expanded) {
      adapter.suspendBody(tile.body);
      tile.active = false;
    }
  }

  // Bollards and traffic signal poles never break, so they are plain static boxes in a compound of their own per tile (the chase
  // camera reads only layout.chunks, so a post never pulls it in). Everything else in the street is the props system's.
  const posts = new Map();
  const signalBase = city.grid.curb;
  const solidPosts = [...streetProps(city).bollards, ...signalPoles(city).map(({ x, z, tile }) => ({
    tile, center: [x, signalBase + SIGNAL_POLE.collider[1] / 2, z], size: SIGNAL_POLE.collider }))];
  for (const post of solidPosts) {
    if (!posts.has(post.tile)) posts.set(post.tile, []);
    posts.get(post.tile).push(post);
  }
  for (const tile of tiles) {
    const list = posts.get(tileKey(tile));
    if (!list) continue;
    tile.postOrigin = list[0].center;
    tile.posts = addCompound(list.map(({ center, size }) => ({ center, size })), 'metal', tile.postOrigin);
    if (city.expanded) adapter.suspendBody(tile.posts);
  }
  const leaveListeners = new Set();

  for (const { origin, boxes } of city.real && !city.economy ? [] : shopCollisionLayout(city)) { // R7-6: the real plaza's ATMs and respray bay (its shops are building sites)
    addCompound(boxes, 'concrete', origin);
    layout.chunks.push({ surfaces: [], buildings: boxes });
  }

  const stream = city.expanded && createTileStream(tiles, tile => {
    if (tile.body) adapter.resumeBody(tile.body, { position: tile.origin });
    if (tile.posts) adapter.resumeBody(tile.posts, { position: tile.postOrigin });
    tile.active = true;
  }, tile => {
    if (tile.body) adapter.suspendBody(tile.body);
    if (tile.posts) adapter.suspendBody(tile.posts);
    tile.active = false;
    for (const listener of leaveListeners) listener(tileKey(tile));
  });
  let radius = TILE_RADIUS[tier];
  if (stream) {
    const [x, , z] = city.spawns.player.position;
    stream.update(x, z, radius, true);
    city.isLoaded = ({ x, z }) => stream.contains(x, z);
  }
  return {
    adapter,
    layout,
    get staticBodies() { return handles.length - (stream ? tiles.reduce((n, tile) => n + (tile.active ? 0 : (tile.body ? 1 : 0) + (tile.posts ? 1 : 0)), 0) : 0); },
    get streaming() { return stream ? stream.stats() : null; },
    /** Calls back with the tile key when a streamed tile unloads, so props knocked loose there can be put back. */
    onTileLeave(listener) { leaveListeners.add(listener); return () => leaveListeners.delete(listener); },
    updateTiles({ x, z }) { return stream && stream.update(x, z, radius); },
    setTier(name) {
      const tier = name.toLowerCase();
      radius = TILE_RADIUS[tier];
      if (backend === 'jolt') adapter.setWorldQuality(joltQuality(tier));
    },
    dispose() { adapter.dispose(); },
  };
}

function joltQuality(tier) {
  return { ...PHYSICS_QUALITY[tier], tier: tier === 'minimal' ? 'low' : tier, sleepTimeLimit: 0.5 };
}

const CANNON_TILT_RATE = 2; // rad/s
function configureCannon(adapter) {
  const { world, CANNON } = adapter;
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.broadphase.useBoundingBoxes = true;
  world.solver.iterations = 8;
  const addBody = adapter.addBody.bind(adapter);
  // Cannon's contact solver throws a struck light car onto its roof in a hard side impact (Jolt keeps it on its wheels), so the roll and pitch
  // rate of vehicle bodies is capped after every step. A driven or crashing car never rolls this fast; a flip needs several rad/s.
  const vehicleBodies = new Set();
  world.addEventListener('postStep', () => {
    for (const body of vehicleBodies) {
      if (!body.world) { vehicleBodies.delete(body); continue; }
      const spin = body.angularVelocity;
      spin.x = Math.max(-CANNON_TILT_RATE, Math.min(CANNON_TILT_RATE, spin.x));
      spin.z = Math.max(-CANNON_TILT_RATE, Math.min(CANNON_TILT_RATE, spin.z));
    }
  });
  adapter.addBody = (shape, mass, pose, options) => {
    const handle = addBody(shape, mass, pose, options);
    if (options?.userData?.vehicleId !== undefined && mass > 0 && !options.kinematic) vehicleBodies.add(handle.body);
    if (options?.fixedRotation) {
      handle.body.fixedRotation = true;
      handle.body.updateMassProperties();
    }
    return handle;
  };
  adapter.setCollisionMask = (handle, mask) => { handle.body.collisionFilterMask = mask; };
  adapter.setVelocity = (handle, linear, angular) => {
    handle.body.velocity.set(...linear);
    handle.body.angularVelocity.set(...angular);
  };
}
