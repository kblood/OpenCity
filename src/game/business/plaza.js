// B10 plaza storefronts. The plaza's early kiosks (Wren Corner Market, Latch & Lead armory, Thread & Tack outfitter, Brass Comb Barbers) were
// open boxes with a sign. They are replaced by walk-in shops (window facade, door, awning, counter, shelves, staff spot, lighting) that
// ride the plaza tile's own `structures` like the business lots do. The economy lane keeps its shop logic (counter hit boxes, the C16
// fitting rooms); the new shells are built around the same origins so every existing interaction still lines up.
//
// Contract with the economy code: `city.replacedKiosks` is a Set of kiosk ids ('store', 'armory', 'outfitter', 'barber') whose old box
// parts must not be drawn or collided. B9 may later replace these units again with real shells; it sets the same ids.
// ATMs stay (the machine itself is the economy's); here they get a booth: back and side panels, a roof, a lit header.
import { economyLocations } from '../economy/locations.js';
import { box, shell, toWorld, dressLot, LOT_FLOOR as FLOOR } from './lots.js';
import { makeLocal } from './decor.js';

/** Local frame of every unit: +z to the plaza (street) side, x to the right of a visitor walking in. yaw PI because the plaza shops face -z. */
const UNITS = [
  { id: 'store', type: 'convenience', name: 'Wren Corner Market', color: '#3f7a6c', at: 'store', dz: 0, width: 6, back: -3.9, front: 2.4, counterZ: -1.0, counterX: 0,
    counterW: 4.4, anchor: -1.0, windows: [[-2.75, -1.45], [1.45, 2.75]], sign: 4.4 },
  { id: 'armory', type: 'gun-store', name: 'Latch & Lead', color: '#5b3e31', at: 'armory', dz: 1.03, width: 7.2, back: -4.4, front: 2.6, counterZ: -1.0, counterX: 0,
    counterW: 4.8, anchor: -1.0, windows: [[-3.3, -1.55], [1.55, 3.3]], sign: 5.2 },
  { id: 'outfitter', type: 'clothing', name: 'Thread & Tack', color: '#5a4a6a', at: 'outfitter', dz: 0, width: 6, back: -3.6, front: 3.4, counterZ: 1.8, counterX: 1.25,
    counterW: 1.8, anchor: 0, windows: [[-2.75, -1.45], [1.45, 2.75]], sign: 4.4 },
  { id: 'barber', type: 'barber', name: 'Brass Comb Barbers', color: '#2f5a6e', at: 'barber', dz: 0, width: 4.8, back: -3.6, front: 3.4, counterZ: 1.8, counterX: 0.95,
    counterW: 1.6, anchor: 0, windows: [[-2.2, -1.3], [1.3, 2.2]], sign: 3.8 },
];

function plazaTile(city) {
  const block = city.blocks.find(b => b.plaza);
  if (!block) return null;
  const chunkSize = city.grid?.chunkSize ?? 1;
  const tileId = `${Math.floor(block.column / chunkSize)}:${Math.floor(block.row / chunkSize)}`;
  return city.tiles?.get ? city.tiles.get(tileId) : city.tiles?.find?.(candidate => candidate.id === tileId);
}

function atmBooth(origin) {
  const frame = { cx: origin[0], cz: origin[2], yaw: Math.PI, width: 2.4 };
  const structures = [];
  const wall = '#2f3d3b', trim = '#d9d4c7';
  structures.push(box(frame, [0, FLOOR + 1.3, -0.5], [2.2, 2.6, 0.12], wall));
  for (const side of [-1, 1]) structures.push(box(frame, [side * 1.06, FLOOR + 1.3, 0.55], [0.1, 2.6, 2.2], wall));
  structures.push(box(frame, [0, FLOOR + 2.7, 0.6], [2.5, 0.16, 2.5], '#4a5057', false));
  structures.push(box(frame, [0, FLOOR + 2.83, 0.6], [2.6, 0.08, 2.6], trim, false));
  structures.push(box(frame, [0, FLOOR + 0.02, 0.6], [2.2, 0.04, 2.0], '#3b3d40', false));
  const decor = [
    { level: 0, kind: 'glow', at: [0, 2.35, 0.7], size: [1.7, 0.22, 0.04], color: '#8ae6b4' },
    { level: 1, kind: 'glow', at: [0, 2.6, 0.6], size: [1.2, 0.03, 0.8], color: '#fff6dc' },
    { level: 1, kind: 'solid', at: [-0.7, 1.2, -0.42], size: [0.5, 0.6, 0.04], color: '#c9d4d0' },
    { level: 2, kind: 'solid', at: [0.9, 0.6, 1.2], size: [0.3, 0.3, 0.3], color: '#3f4a52' },
    { level: 2, kind: 'solid', at: [0.9, 0.85, 1.2], size: [0.34, 0.04, 0.34], color: '#d9d4c7' },
  ];
  return { structures, decor, frame };
}

export function reservePlazaUnits(city) {
  if (city.plazaUnits) return city.plazaUnits;
  const tile = plazaTile(city);
  if (!tile?.structures) return null;          // the 6x6 core test map has no tiles; the old kiosks stay there
  const locations = economyLocations(city);
  const units = [], replaced = new Set();
  for (const spec of UNITS) {
    const origin = locations[spec.at];
    if (!origin) continue;
    const frame = { cx: origin[0], cz: origin[2] + spec.dz + spec.anchor, yaw: Math.PI, width: spec.width };
    const structures = [];
    const x0 = -spec.width / 2, x1 = spec.width / 2;
    shell(frame, structures, { x0, x1, back: spec.back, front: spec.front, color: '#c9c3b4', doorX: 0, windows: spec.windows });
    const room = { x0, x1, back: spec.back, front: spec.front, counterX: spec.counterX, counterZ: spec.counterZ, counterW: spec.counterW, doorX: 0, doorW: 2.2,
      windows: spec.windows };
    const decor = dressLot(spec.id, spec.type, spec.color, frame, structures, room);
    const [sx, sy, sz] = toWorld(frame, [0, FLOOR + 3.0, spec.front + 0.13]);
    const signs = [{ text: spec.name.toUpperCase(), at: [sx, sy, sz], yaw: frame.yaw, width: spec.sign, height: 0.7, background: spec.color }];
    tile.structures.push(...structures);
    units.push({ id: spec.id, type: spec.type, frame, structures, decor, signs, center: toWorld(frame, [0, FLOOR, (spec.back + spec.front) / 2]) });
    replaced.add(spec.id);
  }
  locations.atms.forEach((origin, i) => {
    const booth = atmBooth(origin);
    tile.structures.push(...booth.structures);
    const decor = { id: `atm-${i}`, local: makeLocal({ cx: booth.frame.cx, cz: booth.frame.cz, yaw: booth.frame.yaw, y: FLOOR }), boxes: booth.decor };
    units.push({ id: `atm-${i}`, type: 'atm', frame: booth.frame, structures: booth.structures, decor, signs: [], center: [origin[0], FLOOR, origin[2]] });
  });
  city.replacedKiosks = replaced;
  city.plazaUnits = { units, replaced };
  return city.plazaUnits;
}

