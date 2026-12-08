// Where the missions' grid offsets stand in each world. A mission names places as [column, row] offsets (-2..2) from the
// city's middle junction (data.js); this file turns an offset into a junction (`road`), a pavement spot beside the street
// running away from it (`sidewalk`) and a kerb-side parking spot next to that (`parked`), plus the Wren Flat phone and cot.
//
// Legacy: the 48 m grid, as the missions were written (road = the junction of coordinates[3 + x] and coordinates[3 + z]; the
// pavement 7.3 m east of the north-south street and 20 m south of the junction).
// Real: the downtown street grid. Its five north-south lines (the arterial and v1..v4) and five east-west lines (the arterial
// and u1..u4) are the five columns and rows, so every offset is a real junction; the pavement is 1.3 m past the kerb of the
// north-south street (on the side towards the district for the edge street), 20 m from the junction (towards the district).
import { economyLocations } from '../economy/locations.js';

const SIDEWALK_IN = 1.3, ALONG = 20, PARK_IN = 1.2;

/** The five grid lines along one axis: the district's own streets (and its arterial edges), nearest the district centre. */
function lines(city, district, axis) {
  const [x0, z0] = district.polygon.reduce((m, p) => [Math.min(m[0], p[0]), Math.min(m[1], p[1])], [Infinity, Infinity]);
  const [x1, z1] = district.polygon.reduce((m, p) => [Math.max(m[0], p[0]), Math.max(m[1], p[1])], [-Infinity, -Infinity]);
  const [lo, hi, spanLo, spanHi] = axis === 'x' ? [x0, x1, z0, z1] : [z0, z1, x0, x1];
  const found = new Set();
  for (const street of city.streets) {
    const [a, b] = [street.line[0], street.line.at(-1)];
    const constant = axis === 'x' ? a[0] === b[0] : a[1] === b[1];
    if (!constant) continue;
    const at = axis === 'x' ? a[0] : a[1];
    const [s0, s1] = axis === 'x' ? [Math.min(a[1], b[1]), Math.max(a[1], b[1])] : [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    // on (or within a road width of) the district, and running along a good part of it
    if (at < lo - 12 || at > hi + 12 || Math.min(s1, spanHi) - Math.max(s0, spanLo) < (spanHi - spanLo) / 2) continue;
    found.add(at);
  }
  const middle = (lo + hi) / 2;
  return [...found].sort((p, q) => Math.abs(p - middle) - Math.abs(q - middle)).slice(0, 5).sort((p, q) => p - q);
}

/** The half width of the road surface across `axis` at a point (the street's own rectangle). */
function halfWidth(city, x, z, axis) {
  const rect = (city.roadSurfaces ?? []).filter(r => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3])
    .sort((p, q) => (axis === 'x' ? (p[2] - p[0]) - (q[2] - q[0]) : (p[3] - p[1]) - (q[3] - q[1])))[0];
  if (!rect) return city.grid.roadWidth / 2 || 6;
  return axis === 'x' ? (rect[2] - rect[0]) / 2 : (rect[3] - rect[1]) / 2;
}

export function missionPlaces(city) {
  if (!city.real) {
    const block = Math.floor(city.grid.blocks / 2);
    const road = ([x, z]) => ({ x: city.coordinates[block + x], y: 0, z: city.coordinates[block + z] });
    const sidewalk = offset => {
      const { x, z } = road(offset);
      return { x: x + 7.3, y: 0.16, z: z + 20 };
    };
    const parked = offset => { const { x, z } = sidewalk(offset); return { x: x - 2.5, y: 0, z }; };
    // the phone on the pavement of the street west of the middle one, 12.5 m past the car-sales desk; the cot 5 m short of it
    const safehouse = sidewalk([-1, -1]);
    return { road, sidewalk, parked, safehouse, bed: { ...safehouse, z: safehouse.z - 5 } };
  }
  // real: the city's economy places the phone and the cot in front of the Wren Flat shell (real-city.js economyOf)
  const { safehouse: [sx, sy, sz], bed: [bx, by, bz] } = economyLocations(city);
  const safehouse = { x: sx, y: sy, z: sz }, bed = { x: bx, y: by, z: bz };
  const downtown = city.districts.find(d => d.id === 'downtown') ?? city.districts[0];
  const xs = lines(city, downtown, 'x'), zs = lines(city, downtown, 'z');
  if (xs.length < 5 || zs.length < 5) throw new Error(`missions: the downtown grid has ${xs.length} x ${zs.length} lines, 5 x 5 needed`);
  const column = i => Math.max(0, Math.min(4, 2 + i)), row = j => Math.max(0, Math.min(4, 2 + j));
  const road = ([i, j]) => ({ x: xs[column(i)], y: 0, z: zs[row(j)] });
  // the pavement on the district side of the north-south street, 20 m along it into the district
  const side = i => (column(i) === 4 ? -1 : 1), along = j => (row(j) === 4 ? -1 : 1);
  const spot = ([i, j], inset) => {
    const { x, z } = road([i, j]);
    const zz = z + along(j) * ALONG;
    return { x: x + side(i) * (halfWidth(city, x, zz, 'x') + inset), z: zz };
  };
  const sidewalk = offset => ({ ...spot(offset, SIDEWALK_IN), y: city.grid.curb ?? 0.16 });
  const parked = offset => ({ ...spot(offset, -PARK_IN), y: 0 });
  return { road, sidewalk, parked, safehouse, bed };
}
