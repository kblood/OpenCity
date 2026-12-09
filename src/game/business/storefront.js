// B10 storefront dressing: what a shop looks like from the street and from inside. Pure data: it returns decor boxes (merged into a few
// meshes by decor.js) and solid boxes (counters, shelves, fridges, window glass colliders: they become city structures with collision).
//
// Everything is in a unit's local frame: x to the right of a visitor facing the shop, z from the back wall (negative) to the street
// (positive), y up from the floor surface. `room` says where the walls are:
//   { x0, x1, back, front, counterX, counterZ, counterW, doorX, doorW, windows: [[from, to]], height }
// `front` is the centre line of the front wall (thickness 0.25), `back` of the back wall, `x0`/`x1` of the side walls.
export const WALL = 0.25;

const GREENS = ['#4f8f4a', '#6aa84f', '#3d7a3b'];
const PRODUCE = ['#d9442f', '#e8a22c', '#78b043', '#b8d34a', '#8a3a7a', '#f1d046'];
const PACKS = ['#d9534f', '#f0ad4e', '#e8dca0', '#5bc0de', '#8e6bbf', '#f5f5f0', '#3d7ea6', '#c9a227', '#b04a6a', '#6fae5a'];
const BOTTLES = ['#2f5a2f', '#6b3b1e', '#a8b8c0', '#8a1f2b', '#c9a227', '#274a7a', '#3a3a3a'];
const WHITES = ['#f4f4ef', '#e7efe9', '#d4e6dc', '#f0e8d8', '#c8dbe8'];

const shade = (hex, f) => {
  const n = parseInt(hex.slice(1), 16);
  const c = k => Math.max(0, Math.min(255, Math.round(((n >> k) & 255) * f)));
  return '#' + ((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, '0');
};

export function dressUnit({ type, room, color, rng }) {
  const decor = [], solids = [];
  const put = (level, kind, at, size, c, extra = {}) => decor.push({ level, kind, at, size, color: c, ...extra });
  const solid = (at, size, c, extra = {}) => solids.push({ at, size, color: c, ...extra });
  const pick = list => list[Math.floor(rng() * list.length) % list.length];
  const { x0, x1, back, front, counterX = 0, counterZ, counterW = 5.2, doorX = 0, doorW = 2.2, height = 3.4 } = room;
  const width = x1 - x0, depth = front - back, mx = (x0 + x1) / 2, mz = (back + front) / 2;
  const innerBack = back + WALL / 2, innerL = x0 + WALL / 2, innerR = x1 - WALL / 2;
  const wide = width > 10;
  const food = ['diner', 'pizza', 'fast-food'].includes(type);
  const paint = { convenience: '#e9e2cf', supermarket: '#eef0e6', liquor: '#2d2430', pharmacy: '#f1f5f2', pawn: '#d8c9a4', electronics: '#1f2430',
    diner: '#eadfc8', pizza: '#e8d3b0', 'fast-food': '#f3e2b0', bank: '#e6e9ec', fuel: '#e9e2cf', 'gun-store': '#cfc7b8', clothing: '#e9dfe6', barber: '#e3ebe9' }[type] ?? '#e9e2cf';
  const wainscot = shade(color, 0.8);

  // ---------- shell finish: walls, ceiling, floor, lights ----------
  put(0, 'solid', [mx, 1.65, innerBack + 0.02], [width - WALL, 3.3, 0.03], paint);
  for (const [sx, side] of [[innerL + 0.02, 1], [innerR - 0.02, -1]]) put(0, 'solid', [sx, 1.65, mz], [0.03, 3.3, depth - WALL], paint, { side });
  put(0, 'solid', [mx, 0.55, innerBack + 0.04], [width - WALL, 1.1, 0.03], wainscot);
  for (const sx of [innerL + 0.04, innerR - 0.04]) put(0, 'solid', [sx, 0.55, mz], [0.03, 1.1, depth - WALL], wainscot);
  put(0, 'solid', [mx, height - 0.1, mz], [width - WALL, 0.06, depth - WALL], '#ece8dd');
  const strips = wide ? 4 : 2;
  for (let i = 0; i < strips; i++) {
    for (const z of [back + depth * 0.3, back + depth * 0.7]) {
      put(1, 'glow', [x0 + width * (i + 0.5) / strips, height - 0.15, z], [Math.min(1.8, width / strips * 0.7), 0.03, 0.4], '#fff6dc');
    }
  }
  const tiled = ['bank', 'diner', 'pizza', 'pharmacy', 'fast-food', 'supermarket'].includes(type);
  if (tiled) {
    const tile = 1.2, cols = Math.floor((width - WALL) / tile), rows = Math.floor((depth - WALL) / tile);
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      if ((i + j) % 2) put(1, 'solid', [innerL + tile * (i + 0.5) + (width - WALL - cols * tile) / 2, 0.05, innerBack + tile * (j + 0.5)], [tile, 0.02, tile],
        type === 'bank' ? '#b9c0c8' : type === 'diner' || type === 'pizza' ? '#7a2e2a' : '#cfd8d0');
    }
  } else {
    put(0, 'solid', [mx, 0.05, mz], [width - 1.2, 0.02, depth - 1.2], shade(color, 0.55));
  }

  // ---------- facade: windows, frames, door, awning, trim ----------
  const frameColor = shade(color, 0.45);
  const front0 = front + WALL / 2;
  for (const [a, b] of room.windows ?? []) {
    const w = b - a, c = (a + b) / 2;
    put(0, 'glass', [c, 1.725, front], [w, 1.75, 0.04], '#b6dbe3');
    solid([c, 1.725, front], [w, 1.75, 0.14], '#b6dbe3', { hidden: true });
    put(0, 'solid', [c, 0.88, front0 + 0.02], [w + 0.1, 0.08, 0.1], frameColor);
    put(0, 'solid', [c, 2.62, front0 + 0.02], [w + 0.1, 0.08, 0.1], frameColor);
    for (let x = a; x <= b + 0.01; x += w / Math.max(1, Math.round(w / 1.15))) put(0, 'solid', [x, 1.75, front0 + 0.02], [0.07, 1.75, 0.1], frameColor);
    // a window display: shelf boards and goods against the glass
    put(1, 'solid', [c, 0.5, front - 0.55], [w - 0.4, 0.4, 0.5], shade(color, 0.7));
    if (type === 'bank') continue;
    for (let x = a + 0.3; x < b - 0.25; x += 0.34) {
      const palette = type === 'liquor' ? BOTTLES : type === 'electronics' ? ['#202633', '#5b86c9', '#d8dde3']
        : type === 'clothing' ? ['#9a4a2c', '#23304a', '#e9e1cf', '#4f5634', '#6b2638'] : type === 'barber' ? ['#d6c8a8', '#2f4a5a', '#7a2a2a'] : PACKS;
      put(2, 'solid', [x, 0.82 + (type === 'liquor' ? 0.2 : 0), front - 0.55], type === 'liquor' ? [0.14, 0.5, 0.14] : [0.26, 0.28, 0.26], pick(palette));
    }
    if (type === 'pawn' || type === 'gun-store') for (let x = a + 0.15; x < b; x += 0.28) put(1, 'solid', [x, 1.75, front0 + 0.07], [0.03, 1.75, 0.03], '#2b2d30'); // security bars
  }
  put(0, 'solid', [mx, 0.38, front0 + 0.02], [width - 0.3, 0.7, 0.04], frameColor);
  if (!(room.windows ?? []).length) put(0, 'solid', [mx, 1.5, front0 + 0.02], [width - 0.3, 1.2, 0.03], shade(color, 0.9));
  for (const side of [-1, 1]) put(0, 'solid', [doorX + side * (doorW / 2 + 0.05), 1.2, front0 + 0.02], [0.1, 2.4, 0.14], '#25282c');
  put(0, 'solid', [doorX, 2.45, front0 + 0.02], [doorW + 0.3, 0.1, 0.14], '#25282c');
  put(1, 'glass', [doorX - doorW / 2 + 0.12, 1.2, front - 0.55], [0.04, 2.3, 0.9], '#b6dbe3');           // the door leaf, propped open
  put(1, 'solid', [doorX - doorW / 2 + 0.12, 1.1, front - 0.12], [0.06, 0.06, 0.06], '#d0d3d6');
  put(0, 'solid', [doorX, 0.04, front + 0.5], [doorW + 0.6, 0.05, 1.0], '#3b3d40');                         // door mat
  for (const x of [x0 + 0.2, x1 - 0.2]) put(0, 'solid', [x, 1.9, front0 + 0.06], [0.4, 3.8, 0.2], frameColor); // corner piers
  // awning over the pavement: a valance and tilted stripes
  const awnY = 2.5, awnZ = front0 + 0.85;
  const n = Math.max(6, Math.round((width - 0.6) / 0.9)), sw = (width - 0.6) / n;
  for (let i = 0; i < n; i++) {
    put(0, 'solid', [x0 + 0.3 + sw * (i + 0.5), awnY, awnZ], [sw, 0.05, 1.7], color, { rx: 0.22 });
    if (i % 2) put(1, 'solid', [x0 + 0.3 + sw * (i + 0.5), awnY + 0.03, awnZ], [sw, 0.05, 1.7], '#f4efe4', { rx: 0.22 });
  }
  put(0, 'solid', [mx, awnY - 0.34, front0 + 1.66], [width - 0.6, 0.2, 0.04], shade(color, 0.9));
  put(0, 'solid', [mx, height + 0.62, front0 - 0.04], [width, 0.5, 0.2], shade(color, 0.7));                  // parapet band above the roof edge
  put(1, 'solid', [mx, height + 0.95, front0 - 0.04], [width + 0.2, 0.12, 0.3], '#d9d4c7');                  // cornice
  put(2, 'glow', [x1 - 0.05, 2.0, front0 + 0.7], [0.08, 0.7, 0.9], '#fff2d6', { ry: 0 });                    // hanging blade sign
  put(2, 'solid', [x1 - 0.05, 2.55, front0 + 0.35], [0.05, 0.05, 0.8], '#25282c');
  // street furniture
  put(2, 'solid', [x0 + 0.5, 0.35, front + 0.7], [0.7, 0.7, 0.55], '#5d5a52');                              // planter
  put(2, 'solid', [x0 + 0.5, 0.85, front + 0.7], [0.55, 0.5, 0.4], pick(GREENS));
  put(2, 'solid', [x1 - 0.55, 0.45, front + 0.65], [0.5, 0.9, 0.5], '#3f4a52');                             // bin
  put(3, 'solid', [doorX + 2.4, 0.5, front + 0.65], [0.5, 1.0, 0.04], '#f1e9d0', { ry: 0.15 });             // sandwich board
  put(3, 'solid', [doorX + 2.4, 0.5, front + 0.62], [0.55, 1.05, 0.03], '#2b2d30', { ry: 0.15 });

  // ---------- counter ----------
  const staffZ = counterZ - 0.95;
  solid([counterX, 0.55, counterZ], [counterW, 1.1, 0.8], shade(color, 0.6));
  put(0, 'solid', [counterX, 1.13, counterZ], [counterW + 0.1, 0.06, 0.95], '#e8e1d2');
  put(0, 'solid', [counterX, 0.5, counterZ + 0.42], [counterW, 0.95, 0.04], color);
  put(1, 'solid', [counterX + counterW / 2 - 0.8, 1.3, counterZ - 0.05], [0.45, 0.28, 0.4], '#2a2c30');
  put(1, 'glow', [counterX + counterW / 2 - 0.8, 1.38, counterZ + 0.16], [0.3, 0.16, 0.02], '#9be7ae');
  put(2, 'solid', [counterX - counterW / 2 + 0.5, 1.28, counterZ + 0.1], [0.5, 0.2, 0.3], pick(PACKS));
  put(2, 'solid', [counterX - 0.3, 1.2, counterZ + 0.15], [0.3, 0.1, 0.22], '#e0d6b8');
  put(3, 'solid', [counterX + 0.9, 1.27, counterZ + 0.05], [0.12, 0.18, 0.12], pick(PACKS));
  put(2, 'solid', [counterX, 2.0, counterZ - 0.4], [counterW * 0.7, 0.6, 0.04], '#222428');                  // price board behind the clerk
  put(2, 'glow', [counterX, 2.0, counterZ - 0.37], [counterW * 0.66, 0.5, 0.02], '#d8e8c8');

  // ---------- shelving and goods by type ----------
  const shelfFrom = back + 0.35, shelfTo = Math.min(front - 2.2, counterZ + 1.6);
  const shelfLen = shelfTo - shelfFrom;
  const wallShelves = (palette, boards = 3, level = 1) => {
    for (const side of [-1, 1]) {
      const x = side < 0 ? innerL + 0.4 : innerR - 0.4;
      if (!wide && side > 0 && ['gun-store'].includes(type)) continue;
      solid([x, 0.95, (shelfFrom + shelfTo) / 2], [0.5, 1.9, shelfLen], shade(color, 0.75));
      for (let b = 0; b < boards; b++) {
        put(level, 'solid', [x - side * 0.02, 0.35 + b * 0.5, (shelfFrom + shelfTo) / 2], [0.52, 0.04, shelfLen], '#d6cdb8');
        for (let z = shelfFrom + 0.2; z < shelfTo - 0.1; z += 0.28) {
          put(2, 'solid', [x - side * 0.2, 0.55 + b * 0.5, z], [0.16, 0.22 + rng() * 0.12, 0.2], pick(palette));
          if (b === 1) put(3, 'solid', [x - side * 0.2, 0.55 + b * 0.5 + 0.28, z], [0.14, 0.14, 0.16], pick(palette));
        }
      }
      put(0, 'solid', [x, 1.95, (shelfFrom + shelfTo) / 2], [0.52, 0.06, shelfLen], shade(color, 0.6));
    }
  };
  const islands = (palette, kind = 'goods') => {
    if (!wide) return;
    const z = Math.min(front - 2.4, counterZ + 2.7);
    for (const x of [-3.0, 3.0]) {
      solid([x, 0.6, z], [2.4, 1.2, 0.8], shade(color, 0.7));
      put(1, 'solid', [x, 1.22, z], [2.5, 0.05, 0.9], '#d6cdb8');
      for (let i = -5; i <= 5; i++) {
        for (const dz of [-0.26, 0.26]) {
          if (kind === 'produce') put(2, 'solid', [x + i * 0.2, 1.36, z + dz], [0.17, 0.17, 0.17], pick(PRODUCE));
          else put(2, 'solid', [x + i * 0.2, 1.38, z + dz], [0.14, 0.22 + rng() * 0.1, 0.18], pick(palette));
        }
      }
      put(3, 'solid', [x, 1.75, z], [2.0, 0.5, 0.04], pick(['#d9442f', '#e8a22c', '#3d7ea6']));          // aisle sign
    }
  };
  const fridges = (from, to) => {
    const len = to - from, cx = (from + to) / 2;
    solid([cx, 1.0, innerBack + 0.45], [len, 2.0, 0.8], '#cfd6da');
    put(1, 'glass', [cx, 1.0, innerBack + 0.89], [len - 0.1, 1.8, 0.04], '#bfe6f2');
    put(1, 'glow', [cx, 1.0, innerBack + 0.86], [len - 0.2, 1.7, 0.02], '#dcf3fb');
    for (let b = 0; b < 4; b++) for (let x = from + 0.2; x < to - 0.15; x += 0.26) {
      put(2, 'solid', [x, 0.35 + b * 0.42, innerBack + 0.8], [0.15, 0.3, 0.15], pick(PACKS));
    }
    put(0, 'solid', [cx, 2.08, innerBack + 0.45], [len, 0.14, 0.82], '#4a5057');
  };
  const rack = (from, to, palette, bottles = false) => {   // goods on the back wall behind the clerk
    const len = to - from, cx = (from + to) / 2;
    for (let b = 0; b < 4; b++) {
      put(1, 'solid', [cx, 1.2 + b * 0.5, innerBack + 0.14], [len, 0.04, 0.3], '#cdbfa4');
      for (let x = from + 0.15; x < to - 0.1; x += bottles ? 0.2 : 0.28) {
        put(2, 'solid', [x, 1.2 + b * 0.5 + 0.2, innerBack + 0.14], bottles ? [0.11, 0.36, 0.11] : [0.2, 0.3, 0.2], pick(palette));
      }
    }
  };
  const seats = (positions, c) => {
    for (const [x, z] of positions) {
      put(2, 'solid', [x, 0.42, z], [0.42, 0.06, 0.42], c);
      put(2, 'solid', [x, 0.21, z], [0.06, 0.42, 0.06], '#3b3d40');
      put(3, 'solid', [x, 0.7, z + (z < mz ? -0.2 : 0.2)], [0.42, 0.5, 0.05], c);
    }
  };
  const doorGap = (xa, xb) => !(xb > doorX - doorW / 2 - 0.4 && xa < doorX + doorW / 2 + 0.4);

  switch (type) {
    case 'convenience': case 'fuel':
      wallShelves(PACKS); islands(PACKS);
      if (wide) fridges(counterX + counterW / 2 + 0.6, innerR - 0.3);
      rack(counterX - counterW / 2, counterX + counterW / 2, PACKS);
      put(2, 'solid', [counterX - counterW / 2 - 0.5, 0.7, counterZ - 0.2], [0.5, 1.4, 0.5], '#b0302a');       // lottery / coffee station
      break;
    case 'supermarket':
      wallShelves(PACKS, 4); islands(PRODUCE, 'produce');
      if (wide) fridges(counterX + counterW / 2 + 0.6, innerR - 0.3);
      rack(counterX - counterW / 2, counterX + counterW / 2, PACKS);
      for (let i = 0; i < 4; i++) put(2, 'solid', [doorX - doorW / 2 - 0.55, 0.3 + i * 0.12, front - 0.7], [0.5, 0.1, 0.35], '#c8412f'); // stacked baskets
      break;
    case 'liquor':
      wallShelves(BOTTLES, 4); islands(BOTTLES);
      rack(counterX - counterW / 2, counterX + counterW / 2, BOTTLES, true);
      put(1, 'glow', [doorX + 3.2, 1.9, front0 - 0.2], [1.6, 0.35, 0.03], '#ff4fa3');                         // neon
      if (wide) fridges(counterX + counterW / 2 + 0.6, innerR - 0.3);
      break;
    case 'pharmacy':
      wallShelves(WHITES, 4); islands(WHITES);
      rack(counterX - counterW / 2, counterX + counterW / 2, WHITES);
      put(1, 'glow', [mx, 3.0, front0 + 0.03], [0.9, 0.9, 0.04], '#35c57a'); put(1, 'glow', [mx, 3.0, front0 + 0.03], [0.3, 1.2, 0.045], '#35c57a');
      if (wide) seats([[x1 - 1.6, -1.4], [x1 - 2.4, -1.4], [x1 - 3.2, -1.4]], '#4a7aa5');
      break;
    case 'pawn':
      wallShelves(['#8a6a3a', '#5a5a5a', '#2b4a6a', '#c9a227'], 4); islands(['#8a6a3a', '#5a5a5a', '#c9a227']);
      for (let i = 0; i < 4; i++) {                                                                           // guitars on the back wall
        const x = counterX - counterW / 2 + 0.4 + i * 0.9;
        put(2, 'solid', [x, 2.0, innerBack + 0.12], [0.36, 0.55, 0.08], pick(['#8a4b22', '#b8741c', '#3f2a18']));
        put(2, 'solid', [x, 2.6, innerBack + 0.12], [0.07, 0.6, 0.06], '#2b1d12');
      }
      put(1, 'glow', [mx, 3.05, front0 + 0.04], [2.6, 0.4, 0.04], '#ffcf4a');                                // WE BUY GOLD tube
      put(2, 'glass', [counterX, 1.35, counterZ + 0.55], [counterW - 0.4, 0.5, 0.5], '#cfe8ee');             // glass display top
      break;
    case 'electronics':
      wallShelves(['#202633', '#5b86c9', '#d8dde3'], 4); islands(['#202633', '#5b86c9', '#d8dde3']);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
        const x = counterX + counterW / 2 + 1.3 + i * 1.5 - (wide ? 0 : 5);
        put(1, 'solid', [x, 1.5 + j * 0.75, innerBack + 0.14], [1.3, 0.7, 0.06], '#15171c');
        put(1, 'glow', [x, 1.5 + j * 0.75, innerBack + 0.18], [1.2, 0.6, 0.02], pick(['#3b6fd4', '#c24a8a', '#34b58a', '#e0a83a']));
      }
      break;
    case 'diner': case 'pizza': case 'fast-food': {
      const tables = wide ? [[-5.2, -2.0], [-5.2, 0.0], [5.2, -2.0], [5.2, 0.0]] : [];
      for (const [x, z] of tables) {
        solid([x, 0.4, z], [1.1, 0.8, 1.1], '#8b6b4a');
        put(2, 'solid', [x, 0.82, z], [1.2, 0.05, 1.2], '#d9d0b8');
        put(3, 'solid', [x, 0.9, z], [0.12, 0.18, 0.12], '#c8412f');
        seats([[x - 0.95, z], [x + 0.95, z]], food && type === 'pizza' ? '#b8452f' : '#3f7f8a');
      }
      for (let i = 0; i < 4; i++) {                                                                           // counter stools
        put(2, 'solid', [counterX - 1.8 + i * 1.2, 0.5, counterZ + 0.9], [0.34, 0.08, 0.34], '#a1302a');
        put(2, 'solid', [counterX - 1.8 + i * 1.2, 0.25, counterZ + 0.9], [0.07, 0.5, 0.07], '#c9ccd0');
      }
      rack(counterX - counterW / 2, counterX + counterW / 2, ['#d9442f', '#f1d046', '#f4f4ef']);
      put(1, 'solid', [counterX, 2.25, innerBack + 0.14], [counterW * 0.9, 0.9, 0.06], '#1e1f22');             // menu board
      put(1, 'glow', [counterX, 2.25, innerBack + 0.18], [counterW * 0.85, 0.8, 0.02], '#f6e7b4');
      for (let i = 0; i < 6; i++) put(2, 'solid', [counterX - 2.0 + i * 0.8, 2.25, innerBack + 0.2], [0.55, 0.06, 0.02], '#3b3426');
      if (type === 'pizza') { put(1, 'solid', [counterX + counterW / 2 + 1.6, 1.0, innerBack + 0.7], [1.8, 2.0, 1.2], '#8a4b3a'); put(2, 'glow', [counterX + counterW / 2 + 1.6, 0.8, innerBack + 1.31], [0.9, 0.5, 0.02], '#ff9a2e'); }
      if (type === 'fast-food') { put(1, 'solid', [counterX + counterW / 2 + 1.5, 0.5, innerBack + 0.7], [2.2, 1.0, 1.0], '#a8adb2'); put(2, 'solid', [counterX + counterW / 2 + 1.5, 2.1, innerBack + 0.8], [2.2, 0.5, 1.0], '#6a6f75'); }
      break;
    }
    case 'bank':
      put(1, 'glass', [counterX, 1.75, counterZ + 0.15], [counterW, 0.9, 0.04], '#cfe8ee');                  // teller screen
      for (let i = 0; i < 3; i++) put(1, 'solid', [counterX - 1.8 + i * 1.8, 1.4, counterZ + 0.15], [0.06, 1.2, 0.06], '#9aa0a6');
      for (let i = 0; i < 4; i++) {                                                                           // queue posts and rope
        const x = doorX - 1.9 + i * 1.27;
        put(1, 'solid', [x, 0.45, counterZ + 2.2], [0.1, 0.9, 0.1], '#c9a227');
        if (i) put(1, 'solid', [x - 0.63, 0.85, counterZ + 2.2], [1.17, 0.04, 0.04], '#8a1f2b');
      }
      if (wide) {
        for (const x of [x1 - 2.2, x1 - 5.0]) {
          solid([x, 0.4, -0.8], [1.6, 0.8, 0.8], '#6e5a48'); put(1, 'solid', [x, 0.82, -0.8], [1.7, 0.05, 0.9], '#a58a64');
          put(2, 'solid', [x, 0.5, -1.45], [0.5, 1.0, 0.5], '#2c3a4a');
        }
        solid([x0 + 1.6, 0.5, -3.2], [0.9, 1.0, 0.9], '#5a4a3a'); put(2, 'solid', [x0 + 1.6, 1.4, -3.2], [0.9, 0.9, 0.9], pick(GREENS));
      }
      put(1, 'glow', [mx - 2.4, 2.7, innerBack + 0.14], [3.0, 0.5, 0.03], '#cfe8ff');                         // lobby sign wall
      put(2, 'solid', [mx + 2.6, 2.1, innerBack + 0.1], [1.6, 1.0, 0.04], '#8a1f2b');                          // flag
      break;
    case 'gun-store':
      for (const side of [-1, 1]) {
        const x = side < 0 ? innerL + 0.12 : innerR - 0.12;
        put(1, 'solid', [x, 1.8, mz - 0.4], [0.06, 1.2, depth - 2.0], '#5b4a3a');                                // pegboard walls
        for (let z = back + 0.6; z < counterZ + 1.8; z += 0.55) put(2, 'solid', [x - side * 0.14, 1.85 + (z * 7 % 3) * 0.1, z], [0.22, 0.08, 0.4], '#1d1f22'); // long guns on pegs
      }
      put(1, 'glass', [counterX, 1.35, counterZ + 0.52], [counterW - 0.4, 0.5, 0.55], '#cfe8ee');
      for (let x = counterX - counterW / 2 + 0.4; x < counterX + counterW / 2 - 0.3; x += 0.55) put(2, 'solid', [x, 1.22, counterZ + 0.52], [0.3, 0.1, 0.12], '#25282c'); // handguns in the case
      put(1, 'solid', [mx, 2.5, innerBack + 0.1], [1.8, 1.1, 0.04], '#c9a227');
      put(1, 'glow', [mx, 2.5, innerBack + 0.13], [1.6, 0.9, 0.02], '#ffe9a8');
      for (let i = 0; i < 5; i++) put(2, 'solid', [innerL + 1.0 + i * 1.0, 0.25, back + 1.0], [0.6, 0.5, 0.5], '#4e5b3a'); // ammo crates
      break;
    case 'clothing':
      for (const side of [-1, 1]) {
        const x = side < 0 ? innerL + 0.35 : innerR - 0.35;
        solid([x, 0.8, mz - 0.5], [0.5, 1.6, depth - 2.6], shade(color, 0.7));
        put(1, 'solid', [x - side * 0.3, 1.9, mz - 0.5], [0.04, 0.04, depth - 2.6], '#c9ccd0');
        for (let z = back + 0.5; z < counterZ + 2.2; z += 0.4) put(2, 'solid', [x - side * 0.34, 1.35, z], [0.05, 1.0, 0.3], pick(['#9a4a2c', '#23304a', '#e9e1cf', '#4f5634', '#6b2638', '#c39a35', '#3d5f8c']));
        for (let b = 0; b < 3; b++) for (let z = back + 0.5; z < counterZ + 2.0; z += 0.55) put(2, 'solid', [x - side * 0.05, 0.3 + b * 0.4, z], [0.34, 0.14, 0.4], pick(['#9a4a2c', '#23304a', '#e9e1cf', '#4f5634', '#6b2638']));
      }
      put(1, 'glass', [mx, 1.5, innerBack + 0.06], [1.3, 2.0, 0.03], '#dce6ea');                               // mirror
      put(1, 'solid', [mx, 1.5, innerBack + 0.04], [1.5, 2.2, 0.03], '#2c2a2e');
      put(2, 'solid', [innerR - 0.6, 1.2, back + 0.8], [0.9, 2.4, 0.1], '#7a3a5a');                            // fitting curtain
      break;
    case 'barber':
      put(1, 'glass', [mx, 1.7, innerBack + 0.06], [width - 1.4, 1.1, 0.03], '#dce6ea');
      put(1, 'solid', [mx, 1.7, innerBack + 0.04], [width - 1.2, 1.3, 0.03], '#2c2a2e');
      for (const x of [-1.3, 1.3]) {
        put(2, 'solid', [x, 0.3, back + 1.3], [0.55, 0.6, 0.55], '#7a2a2a');
        put(2, 'solid', [x, 0.75, back + 1.0], [0.55, 0.7, 0.1], '#7a2a2a');
        put(2, 'solid', [x, 0.07, back + 1.3], [0.7, 0.14, 0.7], '#9a9ea4');
      }
      for (let i = 0; i < 8; i++) put(1, i % 2 ? 'solid' : 'glow', [innerR - 0.25, 0.8 + i * 0.22, front - 0.5], [0.16, 0.2, 0.16], i % 2 ? '#f2f2ef' : '#d0383c'); // pole
      for (let i = 0; i < 5; i++) put(2, 'solid', [x0 + 0.8 + i * 0.7, 1.05, front - 0.9], [0.16, 0.3, 0.16], pick(['#2f4a5a', '#d6c8a8', '#7a2a2a']));
      break;
    default:
      wallShelves(PACKS); islands(PACKS);
  }
  void doorGap; void staffZ;
  return { decor, solids };
}
