export const DISTRICTS = Object.freeze({
  downtown: { name: 'Ledger Heights', color: '#334754', pavement: '#b2aaa0', people: 1 },
  suburbs: { name: 'Alderbank', color: '#455546', pavement: '#a99d88', people: 0.65 },
  docks: { name: 'Brindle Quay', color: '#564947', pavement: '#888d89', people: 0.42 },
  industrial: { name: 'Cinderworks', color: '#534c40', pavement: '#9b8e79', people: 0.5 },
  park: { name: 'Mallowmere Park', color: '#34584b', pavement: '#718658', people: 0.78 },
  highway: { name: 'Outer Reach', color: '#ad9271', people: 0 },
  // The real world's districts (?world=real, city.districts): the names the real minimap prints (navigation/real-map.js).
  midrise: { name: 'Midrise', color: '#2d4350', pavement: '#b2aaa0', people: 0.85 },
  corridor: { name: 'Corridor', color: '#33423f', pavement: '#9b8e79', people: 0.5 },
  suburb: { name: 'Alderbank', color: '#2f4a3f', pavement: '#a99d88', people: 0.65 },
});

export function districtFor(row, column, blocks) {
  if (row >= 0 && row < blocks && column >= 0 && column < blocks) return 'downtown';
  if (column < 0 && row < blocks - 1) return 'suburbs';
  if (column >= blocks && row >= 1) return 'docks';
  if (row < 0 || column >= blocks) return 'industrial';
  return 'park';
}

/** The district a point is in. Legacy: the 48 m grid's district plan. Real: the district polygon it lies in, or on an arterial
 *  (or the water or the ground past the edge) the nearest one, so the HUD and the pedestrian density never read a district the
 *  real world does not have. */
export function districtAt(city, point) {
  if (city.real) return realDistrictAt(city.districts, point.x, point.z);
  if (!city.expanded) return 'downtown';
  const { pitch, blocks } = city.grid;
  const origin = city.coordinates[0];
  if (Math.max(Math.abs(point.x), Math.abs(point.z)) > city.streetEdge) return 'highway';
  return districtFor(Math.floor((point.z - origin) / pitch), Math.floor((point.x - origin) / pitch), blocks);
}

function realDistrictAt(districts, x, z) {
  let best = 'downtown', gap = Infinity;
  for (const { id, polygon } of districts ?? []) {
    const xs = polygon.map(p => p[0]), zs = polygon.map(p => p[1]);
    const dx = Math.max(Math.min(...xs) - x, 0, x - Math.max(...xs)), dz = Math.max(Math.min(...zs) - z, 0, z - Math.max(...zs));
    const d = Math.hypot(dx, dz);
    if (d < gap) { best = id; gap = d; }
  }
  return best;
}

export function addDistrictBlock(block, random, curb) {
  const { x, z, district } = block;
  const props = block.props = [];
  function prop(dx, y, dz, w, h, d, color, options = {}) {
    props.push({ x: x + dx, y: curb + y, z: z + dz, width: w, height: h, depth: d, color, ...options });
  }
  function building(dx, dz, width, height, depth, color, options = {}) {
    block.buildings.push({ x: x + dx, z: z + dz, width, height, depth, color, ...options });
  }
  const choose = colors => colors[Math.floor(random() * colors.length)];
  if (district === 'suburbs') {
    block.driveways = [];
    for (const side of [-1, 1]) for (const end of [-1, 1]) {
      const dx = side * (8.5 + random() * 1.1), dz = end * 8.6;
      const color = choose(['#dfc8a9', '#a8b7b1', '#c18e74', '#e3d8bb', '#a89ea6']);
      const roof = choose(['#72584b', '#645c51', '#526166', '#8e6354']);
      prop(dx, 0.012, dz, 14.8, 0.024, 14.8, '#74885d');
      prop(dx - 3.8, 0.029, dz + end * 4.7, 2.8, 0.032, 8.8, '#aca79b');
      // The strip's mouth meets the kerb at the block's edge; the parking layer keeps the kerb in front of it clear.
      block.driveways.push({ x: x + dx - 3.8, z: z + dz + end * 4.7, mouth: [x + dx - 3.8, z + end * 18], end });
      building(dx + 0.8, dz - end * 1.8, 7.5, 3.1 + random() * 0.6, 6, color,
        { style: 'house', roof, facing: end });
      prop(dx + 5.2, 0.45, dz + end * 6.7, 0.45, 0.9, 0.45, '#596562');
      prop(dx + 2.1, 0.44, dz + end * 8, 4.6, 0.88, 0.18, '#e1d8bc');
      block.trees.push({ x: x + dx + 5.7, z: z + dz - end * 4.5 });
    }
  } else if (district === 'docks') {
    const palette = ['#b65542', '#43717a', '#b79557', '#466262', '#b2afa0'];
    for (const dx of [-11, -7, 5, 9, 13]) for (const dz of [-9, 1, 11]) {
      if (random() < 0.18) continue;
      const count = 1 + Math.floor(random() * 3);
      for (let i = 0; i < count; i++) {
        const color = choose(palette);
        prop(dx, i * 2.45 + 1.225, dz, 2.8, 2.45, 8.8, color, { solid: true });
        for (const end of [-1, 1]) {
          prop(dx, i * 2.45 + 1.26, dz + end * 4.42, 2.55, 2.15, 0.06, '#657273');
          prop(dx, i * 2.45 + 1.26, dz + end * 4.47, 0.11, 2.12, 0.08, '#b8bbb0');
        }
      }
    }
    for (const dz of [-15.5, 15.5]) prop(0, 0.02, dz, 31, 0.03, 0.19, '#d4ae62');
    if (block.column === block.coreSize + 1 && block.row === block.coreSize - 1) {
      for (const dx of [-15.8, 15.8]) for (const dz of [-14.6, 14.6]) {
        prop(dx, 8.5, dz, 0.75, 17, 0.85, '#ad6d43', { solid: true });
      }
      for (const dz of [-14.6, 14.6]) {
        prop(0, 17.4, dz, 33, 1.15, 0.92, '#c88753');
        prop(-7.4, 16.4, dz, 3.2, 1, 1.8, '#5c5148');
        prop(-7.4, 13.3, dz, 0.13, 5.3, 0.12, '#5c5148');
      }
    }
  } else if (district === 'industrial') {
    block.aprons = [];
    for (const side of [-1, 1]) {
      const height = 5.4 + random() * 3;
      building(side * 8.3, -2.6, 14.3, height, 20.5, choose(['#968775', '#b7a283', '#a39188', '#848c80']),
        { style: 'shed', cap: true, facing: 1 });
      prop(side * 8.3, 1.25, 8.1, 6.2, 2.5, 0.68, '#5d605e', { door: true }); // the plain city's door (facades draw their own)
      prop(side * 8.3, 0.05, 11, 12, 0.08, 4.8, '#999389');
      block.aprons.push({ index: block.aprons.length, x: x + side * 8.3, z: z + 11, width: 12, depth: 4.8 });
      prop(side * 10, height + 0.65, -7.5, 1.7, 1.3, 2.9, '#6d665d');
    }
  } else if (district === 'park') {
    block.pond = block.row === block.coreSize && block.column === Math.floor(block.coreSize / 2);
    if (block.pond) {
      prop(0, 0.044, 0, 24, 0.045, 18, '#6a7865', { shape: 'disc' });
      prop(0, 0.052, 0, 22.5, 0.044, 16.4, '#477a85', { shape: 'disc' });
      for (const side of [-1, 1]) {
        prop(side * 13.2, 0.026, 0, 2.1, 0.024, 29, '#c6bda1');
        prop(0, 0.028, side * 13.2, 26, 0.025, 2.1, '#c6bda1');
        prop(0, 0.031, side * 15, 2.1, 0.03, 5, '#c6bda1');
      }
    } else {
      prop(0, 0.026, 0, 2.8, 0.028, 35, '#c9bea3');
      prop(0, 0.028, 0, 35, 0.028, 2.8, '#c9bea3');
    }
    for (const side of [-1, 1]) for (const end of [-1, 1]) {
      for (const spacing of [7.6, 15.3]) block.trees.push({
        x: x + side * (spacing + random() * 0.9), z: z + end * (8.5 + random() * 3.2),
      });
      prop(side * 8, 0.49, end * (block.pond ? 11.6 : 2.7), 2.3, 0.18, 0.58, '#765544');
      prop(side * 8, 0.22, end * (block.pond ? 11.6 : 2.7), 1.6, 0.44, 0.34, '#4d5b54');
    }
  }
}
