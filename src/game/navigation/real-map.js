// R7-7b: the minimap base of the real-scale city, drawn from the real road polylines instead of the 48 m grid: the water, the
// district fills, the block slabs and buildings, then every street as a stroke of its true kerb-to-kerb width, the alleys,
// the stations and the district names. Canvas 2D only; `context` already maps world metres to pixels.
import { REAL_SCALE, kerbToKerb } from '../city/scale.js';

const FILL = { downtown: '#2f4a52', midrise: '#2d4350', corridor: '#33423f', suburb: '#2f4a3f' };
const NAMES = { downtown: 'Downtown', midrise: 'Midrise', corridor: 'Corridor', suburb: 'Alderbank' };
const ROAD = { arterial: '#6f8791', downtown: '#5f7882', collector: '#566f79', local: '#4b636c' };

export function drawRealBase(context, city) {
  const edge = city.cityEdge;
  const water = city.water;
  if (water) {
    context.fillStyle = '#25566a';
    context.fillRect(water.quay, -edge, edge - water.quay, 2 * edge);
    const [cx, cz] = water.lake.centre, [rx, rz] = water.lake.radius;
    context.beginPath();
    context.ellipse(cx, cz, rx, rz, 0, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#3d5a4a';
    context.fillRect(water.quay - 2, -edge, 2, 2 * edge);
    context.fillStyle = '#8a8a78';
    context.fillRect(water.quay, water.mole.z - 3, water.mole.x1 - water.quay, 6);
  }
  for (const block of city.blocks) {
    if (!block.face) continue;
    context.fillStyle = FILL[block.realDistrict] ?? '#293a41';
    for (const [x0, z0, x1, z1] of block.islandPieces) context.fillRect(x0, z0, x1 - x0, z1 - z0);
  }
  for (const block of city.blocks) {
    if (!block.islandPieces || block.face) continue;
    context.fillStyle = '#35505a';
    for (const [x0, z0, x1, z1] of block.islandPieces) context.fillRect(x0, z0, x1 - x0, z1 - z0);
  }
  context.fillStyle = '#41606b';
  for (const site of city.sites) context.fillRect(site.bounds.min[0], site.bounds.min[1], site.bounds.max[0] - site.bounds.min[0], site.bounds.max[1] - site.bounds.min[1]);
  context.lineCap = 'butt';
  for (const cls of ['local', 'collector', 'downtown', 'arterial']) {
    context.strokeStyle = ROAD[cls];
    context.lineWidth = kerbToKerb(REAL_SCALE.streets[cls]);
    context.beginPath();
    for (const street of city.streets) {
      if (street.class !== cls) continue;
      const [a, b] = street.line;
      context.moveTo(a[0], a[1]);
      context.lineTo(b[0], b[1]);
    }
    context.stroke();
  }
  context.fillStyle = '#4b636c';
  for (const { rect: [x0, z0, x1, z1] } of city.alleys ?? []) context.fillRect(x0, z0, x1 - x0, z1 - z0);
  for (const station of city.policeStations ?? []) {
    context.fillStyle = station.kind === 'police' ? '#6ea0ff' : '#ff9281';
    context.fillRect(station.x - 14, station.z - 14, 28, 28);
  }
}

/** District names at the centre of each district polygon. */
export function realLabels(city) {
  return city.districts.map(d => ({ name: NAMES[d.id] ?? d.id, x: (d.polygon[0][0] + d.polygon[2][0]) / 2, z: (d.polygon[0][1] + d.polygon[2][1]) / 2 }));
}
