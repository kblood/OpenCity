// Where the street furniture stands. Pure and deterministic (city seed in, the same list out), so the view, the physics layout and the
// tests agree. Every prop sits on a block's sidewalk ring; `yaw` turns the prop's local +Z towards the road.
import { realSignalPoles, realStreetProps } from '../city/real-props.js';
const hash = (...values) => {
  let h = 2166136261;
  for (const value of values) h = Math.imul(h ^ (value | 0), 16777619) >>> 0;
  return h;
};
function mulberry(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

// Edge name, the unit vector pointing from the block towards the road on that edge, and the along-edge direction.
const EDGES = Object.freeze([
  { name: 'W', n: [-1, 0], t: [0, 1] },
  { name: 'E', n: [1, 0], t: [0, 1] },
  { name: 'N', n: [0, -1], t: [1, 0] },
  { name: 'S', n: [0, 1], t: [1, 0] },
]);
const yawOf = ([nx, nz]) => Math.atan2(nx, nz);

export const tileKey = tile => tile.id ?? `${tile.row},${tile.column}`;
// Tier at which a kind first appears (index into MINIMAL, LOW, MEDIUM, HIGH).
export const KIND_LEVEL = Object.freeze({ lamp: 0, bollard: 0, hydrant: 1, bin: 1, bench: 2, fence: 2 });

function tileBounds(city, tile) {
  if (tile.minX !== undefined) return tile;
  const { pitch } = city.grid;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, z } of tile.blocks) {
    minX = Math.min(minX, x - pitch / 2); maxX = Math.max(maxX, x + pitch / 2);
    minZ = Math.min(minZ, z - pitch / 2); maxZ = Math.max(maxZ, z + pitch / 2);
  }
  return { minX, maxX, minZ, maxZ };
}

const cache = new WeakMap();

/**
 * Returns { props, lamps, bollards }.
 *   props: every smashable or solid prop ({ id, kind, x, y, z, yaw, tile, level }).
 *   lamps: the street lights ({ id, x, z, yaw, axis, bulb: [x, y, z] }), one per lamp prop, in the order the old city view drew them.
 *          The arm reaches over the road along local +Z (axis 'x' for a lamp on a north-south road's kerb, 'z' on an east-west one).
 *   bollards: the solid boxes the physics layout adds per tile ({ tile, center, size }).
 */
function cityTiles(city) {
  const tiles = (city.tiles ?? city.chunks).map(tile => ({ key: tileKey(tile), bounds: tileBounds(city, tile), tile }));
  const owner = (x, z) => {
    let best = tiles[0], bestDistance = Infinity;
    for (const entry of tiles) {
      const { minX, maxX, minZ, maxZ } = entry.bounds;
      const d = Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ));
      if (d < bestDistance) { best = entry; bestDistance = d; if (d === 0) break; }
    }
    return best.key;
  };
  return { tiles, owner };
}

// Traffic signal poles (P1): one at each corner of every signalled intersection, on the sidewalk just past the kerb. The life view
// draws them here and the physics city gives each a static collider, so a car that mounts the corner hits the pole instead of
// passing through it. `dx, dz` is the approach the pole's lamps face (the direction traffic comes from).
export const SIGNAL_POLE = Object.freeze({ height: 3.1, collider: Object.freeze([0.24, 3.1, 0.24]) });
const signalCache = new WeakMap();
const isSignal = item => (item.mode ?? (item.incoming?.length === 4 ? 'signal' : null)) === 'signal';
const SIGNAL_DIRECTIONS = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]]);

export function signalPoles(city) {
  if (signalCache.has(city)) return signalCache.get(city);
  if (city.real) { const poles = realSignalPoles(city); signalCache.set(city, poles); return poles; }
  const { owner } = cityTiles(city);
  const control = city.grid.roadWidth / 2 + 0.6;
  const poles = [];
  for (const item of city.laneGraph?.intersections ?? []) {
    if (!isSignal(item)) continue;
    for (const [dx, dz] of SIGNAL_DIRECTIONS) {
      const x = item.x - dx * control - dz * control;
      const z = item.z - dz * control + dx * control;
      poles.push({ id: `signal-${poles.length + 1}`, intersection: item.id, x, z, dx, dz, yaw: Math.atan2(-dx, -dz), tile: owner(x, z) });
    }
  }
  signalCache.set(city, poles);
  return poles;
}

/**
 * The street's unbreakable posts, the bollards and traffic signal poles: { tile, center, size } boxes. The physics city gives each a
 * static metal collider; anything that plans a straight run through the street (a smoke's wall run) must steer clear of them too.
 */
export function solidPosts(city) {
  const signalBase = city.grid.curb;
  return [...streetProps(city).bollards, ...signalPoles(city).map(({ x, z, tile }) => ({
    tile, center: [x, signalBase + SIGNAL_POLE.collider[1] / 2, z], size: SIGNAL_POLE.collider }))];
}

export function streetProps(city) {
  if (cache.has(city)) return cache.get(city);
  if (city.real) { const real = realStreetProps(city); cache.set(city, real); return real; }
  const { pitch, roadWidth, curb } = city.grid;
  const half = (pitch - roadWidth) / 2;
  const { tiles, owner } = cityTiles(city);
  const props = [], lamps = [], bollards = [];
  const counts = {};
  const push = (kind, x, z, yaw, tile) => {
    counts[kind] = (counts[kind] ?? 0) + 1;
    const prop = { id: `${kind}-${counts[kind]}`, kind, x, y: curb, z, yaw, tile: tile ?? owner(x, z), level: KIND_LEVEL[kind] };
    props.push(prop);
    return prop;
  };

  // Street lights: the original grid of poles at every road's kerb, an arm reaching over the road.
  const roadCoordinates = city.roadCoordinates ?? { x: city.coordinates, z: city.coordinates };
  for (const x of roadCoordinates.x) for (const z of roadCoordinates.z.slice(0, -1)) {
    const kerb = x + roadWidth / 2 + 0.25;
    const midpoint = z + pitch / 2;
    const lamp = (px, pz, yaw, axis) => {
      const prop = push('lamp', px, pz, yaw);
      prop.y = 0;
      lamps.push({ id: prop.id, x: px, z: pz, yaw, axis, bulb: axis === 'x' ? [px - 1, 5.34, pz] : [px, 5.34, pz - 1] });
    };
    lamp(kerb, midpoint, -Math.PI / 2, 'x');
    if ((Math.round(x / pitch) + Math.round(z / pitch)) % 2 === 0) lamp(midpoint, kerb, Math.PI, 'z');
  }

  for (const entry of tiles) {
    for (const block of entry.tile.blocks) {
      const random = mulberry(hash(city.seed, block.row, block.column, 0x51e7));
      const at = (edge, inset, along) => [
        block.x + edge.n[0] * (half - inset) + edge.t[0] * along,
        block.z + edge.n[1] * (half - inset) + edge.t[1] * along,
      ];
      const pick = () => EDGES[Math.floor(random() * 4)];
      const sign = () => random() < 0.5 ? -1 : 1;
      const clear = (x, z, radius) => !(block.trees ?? []).some(tree => Math.hypot(tree.x - x, tree.z - z) < radius);
      // B9 building sites keep their lots and driveways free. A skipped prop still takes its number, so ids elsewhere stay put.
      const onSite = (x, z) => (block.siteClear ?? []).some(({ min, max }) => x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1]);
      const place = (kind, edge, inset, along, radius = 0.9) => {
        const [x, z] = at(edge, inset, along);
        if (onSite(x, z)) counts[kind] = (counts[kind] ?? 0) + 1;
        else if (clear(x, z, radius)) push(kind, x, z, yawOf(edge.n), entry.key);
      };
      const district = block.district ?? 'downtown';

      place('hydrant', pick(), 0.62, sign() * (7 + random() * 3));
      const first = pick();
      place('bin', first, 0.56, sign() * (3.5 + random() * 3.5), 0.7);
      const second = EDGES[(EDGES.indexOf(first) + 1 + Math.floor(random() * 3)) % 4];
      place('bin', second, 0.56, sign() * (3.5 + random() * 3.5), 0.7);
      if (!block.plaza && (district === 'downtown' || district === 'park' || district === 'suburbs')) {
        place('bench', pick(), 2.0, sign() * (4 + random() * 4), 1.4);
      }
      if (district !== 'highway') {
        for (const edge of [pick(), pick()]) for (const along of [-13.2, 13.2]) {
          const [x, z] = at(edge, 0.4, along);
          if (!clear(x, z, 0.8)) continue;
          if (onSite(x, z)) { counts.bollard = (counts.bollard ?? 0) + 1; continue; }
          const prop = push('bollard', x, z, yawOf(edge.n), entry.key);
          bollards.push({ tile: entry.key, center: [x, curb + 0.45, z], size: [0.32, 0.9, 0.32], id: prop.id });
        }
      }
      if (district === 'suburbs' || district === 'park') {
        const edge = pick();
        const start = sign() * (4.8 + random() * 2.4);
        for (let i = 0; i < 3; i++) place('fence', edge, 2.28, start + i * 2.55 * Math.sign(start), 1.3);
      }
    }
  }
  const result = { props, lamps, bollards };
  cache.set(city, result);
  return result;
}
