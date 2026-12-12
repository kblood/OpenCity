// R7-5: street furniture for the real-scale city, placed from the lane network's links and cross-sections instead of the
// legacy 48 m grid. The shape matches props/layout.js (`streetProps`: props, lamps, bollards; `signalPoles`) so the view, the
// props system and the physics layout read it unchanged. Pure and deterministic.
import { analyseSection } from '../../vendor/extensions/world-layout/index.js';
import { CURB, tileIndex } from './real-tiles.js';
import { insideRects, shelterFootprints } from '../transit/structures.js';

const hash = (...values) => {
  let h = 2166136261;
  for (const value of values) h = Math.imul(h ^ (Math.round(value * 7) | 0), 16777619) >>> 0;
  return h;
};
const tileKeyAt = (x, z) => `${tileIndex(x)}:${tileIndex(z)}`;

/** Which way a link runs and its two ends; links in a real city are axis aligned. */
function linkFrame(link) {
  const [a, b] = [link.line[0], link.line.at(-1)];
  const alongX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { a, b, alongX, length, dir: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] };
}

export function realStreetProps(city) {
  const props = [], lamps = [], counts = {};
  // No lamp, hydrant, bin or bench inside a bus shelter (city.transitData; transit/structures.js shelterFootprints).
  const sheltered = insideRects(city.transitData ? shelterFootprints(city.transitData, { pad: 0.4 }) : []);
  const push = (kind, x, z, yaw) => {
    if (sheltered(x, z)) return null;
    counts[kind] = (counts[kind] ?? 0) + 1;
    const prop = { id: `${kind}-${counts[kind]}`, kind, x, y: kind === 'lamp' ? 0 : CURB, z, yaw, tile: tileKeyAt(x, z), level: { lamp: 0, hydrant: 1, bin: 1, bench: 2 }[kind] };
    props.push(prop);
    return prop;
  };
  for (const link of city.network.links) {
    const { a, alongX, length, dir } = linkFrame(link);
    if (length < 30) continue;
    const info = analyseSection(link.class), kerb = info.kerbToKerb / 2;
    const from = link.standStart + 8, to = length - link.standEnd - 8;
    // R7-7b-2: real street-light spacing is 25 to 35 m: both kerbs of an arterial or a downtown street, staggered half a step, and
    // one kerb (alternating by street) of the quieter ones. A pole on the far kerb faces the other way (`flip`).
    const spacing = link.class === 'arterial' ? 32 : link.class === 'downtown' ? 28 : 33;
    const both = link.class === 'arterial' || link.class === 'downtown';
    const point = (d, offset) => [a[0] + dir[0] * d + (alongX ? 0 : offset), a[1] + dir[1] * d + (alongX ? offset : 0)];
    const sides = both ? [1, -1] : [hash(a[0], a[1], link.id.length) % 2 ? 1 : -1];
    for (const side of sides) {
      for (let d = from + (side < 0 ? spacing / 2 : 0); d <= to; d += spacing) {
        const [x, z] = point(d, side * (kerb + 0.6));
        const flip = side > 0 ? 1 : -1;   // +1: the arm reaches toward -x / -z (the original), -1 toward +x / +z
        const prop = push('lamp', x, z, (alongX ? Math.PI : -Math.PI / 2) + (flip < 0 ? Math.PI : 0));
        if (prop) lamps.push({ id: prop.id, x, z, yaw: prop.yaw, axis: alongX ? 'z' : 'x', flip, bulb: alongX ? [x, 5.34, z - flip] : [x - flip, 5.34, z] });
      }
    }
    // The other kerb: hydrants and bins, spaced with a stable jitter, then benches on downtown sidewalks. Each faces the road (+z
    // or +x from this kerb), as legacy props do (yaw = the block edge's outward normal): the smashables' staging and the bench seat read it.
    const facing = alongX ? 0 : Math.PI / 2;
    const rng = k => (hash(link.id.length, a[0], a[1], k) % 1000) / 1000;
    let k = 0;
    for (let d = from + 20; d <= to; d += 55, k++) {
      const [x, z] = point(d + rng(k) * 12, -(kerb + 0.7));
      push(k % 3 === 0 ? 'hydrant' : 'bin', x, z, facing);
    }
    // A bench stands at the back of the sidewalk (its backrest 0.15 m inside the right-of-way edge), facing the road, as on the legacy
    // blocks. At kerb + 1.6 m it stood on the downtown walk line (the 3.7 m sidewalk's centre, kerb + 1.85 m) and walkers stalled
    // against it (pedestrian-smoke ?world=real: stallEvents 4 at one bench).
    if (link.class === 'downtown') {
      for (let d = from + 30; d <= to; d += 90) { const [x, z] = point(d, -(info.row / 2 - 0.45)); push('bench', x, z, facing); }
    }
  }
  return { props, lamps, bollards: [] };
}

/** One pole at each corner of every signalled junction, just past the kerb of the two crossing streets. */
export function realSignalPoles(city) {
  const classes = Object.fromEntries(['arterial', 'downtown', 'collector', 'local'].map(c => [c, analyseSection(c).kerbToKerb / 2]));
  const poles = [];
  const corners = [[1, 1, -1, 0], [-1, 1, 1, 0], [1, -1, -1, 0], [-1, -1, 1, 0]];
  for (const item of city.laneGraph.intersections) {
    if ((item.mode ?? item.control) !== 'signal') continue;
    const half = Math.max(...(item.classes ?? ['downtown']).map(c => classes[c] ?? 6)) + 0.7;
    for (const [sx, sz, dx] of corners) {
      const x = item.x + sx * half, z = item.z + sz * half;
      poles.push({ id: `signal-${poles.length + 1}`, intersection: item.id, x, z, dx, dz: -sz, yaw: Math.atan2(-dx, sz), tile: tileKeyAt(x, z) });
    }
  }
  return poles;
}
