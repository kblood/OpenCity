// Each landmark has one silhouette batch that remains visible beyond the tile
// draw radius. Its base and collision geometry use the same local tile plan.
export function placeLandmarks(city, add) {
  const { curb, blocks } = city.grid;
  const center = Math.floor(blocks / 2);
  const downtown = city.blocks.find(b => b.row === center - 1 && b.column === center);
  const tower = downtown.buildings[0];
  if (tower) {
    tower.height = 63;
    tower.color = '#829da6';
    const { x, z, width, depth } = tower;
    const parts = [];
    parts.push({ x, z, y: 31.5, width: width - 0.2, depth: depth - 0.2, height: 63, color: '#78919c' },
      { x, z, y: 67.3, width: 7.4, depth: 6.8, height: 8.6, color: '#5d7884' },
      { x, z, y: 72.1, width: 10.1, depth: 9.4, height: 1.3, color: '#c4aa78' },
      { x: x + 1.8, z, y: 78.9, width: 0.85, depth: 0.85, height: 13.6, color: '#e1cba5' });
    city.landmarks.push({ name: 'Ledger Needle', x, z, parts });
  }

  const dock = city.districtBlocks.find(b => b.row === center && b.column === blocks + 1);
  if (dock) {
    const { x, z } = dock;
    const parts = [];
    for (const ox of [-15.6, 15.6]) for (const oz of [-13.6, 13.6]) {
      parts.push({ x: x + ox, z: z + oz, y: curb + 15.7, width: 0.95, depth: 1, height: 31.4, color: '#c88840',
        solid: true });
    }
    for (const oz of [-13.6, 13.6]) {
      parts.push({ x: x + 3.3, z: z + oz, y: 32.2, width: 41, depth: 1.35, height: 2.4, color: '#d49b4f' });
      parts.push({ x: x + 17, z: z + oz, y: 31.1, width: 3.8, depth: 2.6, height: 1.45, color: '#524c45' });
      parts.push({ x: x + 17, z: z + oz, y: 24.3, width: 0.18, depth: 0.2, height: 12.6, color: '#625a4e' });
      parts.push({ x: x + 17, z: z + oz, y: 17.7, width: 3.2, depth: 0.7, height: 0.7, color: '#ddab67' });
    }
    for (const dx of [-12, 12]) {
      parts.push({ x: x + dx, z, y: 39, width: 0.8, depth: 1.1, height: 14.5, color: '#ba7739' });
      for (const d of [-1, 1]) parts.push({
        x: x + dx, z: z + d * 6.7, y: 39.5, width: 0.4, depth: 16.4, height: 0.35,
        pitch: d * 0.44, color: '#deaa60',
      });
    }
    for (const part of parts.filter(p => p.solid)) add({ ...part, hidden: true });
    city.landmarks.push({ name: 'Brindle Hoist', x, z, parts });
  }

  const works = city.districtBlocks.find(b => b.row === -2 && b.column === center + 1);
  if (works) {
    const { x, z } = works;
    const parts = [];
    for (const [ox, top] of [[-4.1, 43], [4.1, 52]]) {
      parts.push({ x: x + ox, z: z - 10.5, y: top / 2, width: 3, height: top, depth: 3,
        color: '#a47a64', shape: 'chimney', solid: true });
      for (const h of [top - 2.2, top - 7.4]) {
        parts.push({ x: x + ox, z: z - 10.5, y: h, width: 2.96, height: 1.75, depth: 2.96,
          color: '#e0cfad', shape: 'chimney' });
      }
    }
    for (const part of parts.filter(p => p.solid)) add({ ...part, hidden: true });
    city.landmarks.push({ name: 'The Cinder Twins', x, z, parts });
  }
}
