// Placeholder fixed structures for the transit data: bus stop poles, signs and shelters, and the elevated metro (deck, pillars,
// platforms, canopies, street entrances). They are plain boxes the city tiles already know how to draw and collide with
// (city.tiles[].structures). B9's station and depot buildings replace the platform and entrance boxes; the deck, platforms
// and entrance positions come from the data, so they move with the layout.
import { createPath } from '../../vendor/extensions/transit/index.js';

const box = (x, y, z, width, height, depth, color, extra = {}) => ({ x, y, z, width, height, depth, color, solid: true, ...extra });
const GREY = '#59616b', CONCRETE = '#8c9096', DARK = '#2c3138';

/** Everything the data needs standing in the world. Returns tile structure items. */
export function transitStructures(def) {
  const items = [];
  const byId = new Map(def.stops.map(stop => [stop.id, stop]));
  const lineColors = new Map();
  for (const line of def.lines) for (const id of [...line.stops, ...(line.return ?? [])]) if (!lineColors.has(id)) lineColors.set(id, line.color ?? '#cccccc');
  for (const stop of def.stops) if (stop.kind === 'bus') busStop(items, stop, lineColors.get(stop.id) ?? '#e8a21b');
  for (const line of def.lines) if (line.mode !== 'bus' && line.path) railLine(items, line, byId);
  return items;
}

function busStop(items, stop, color) {
  const [x, z] = stop.at;
  const [dx, dz] = stop.dir ?? [1, 0];
  const yaw = Math.atan2(dx, dz);
  // 'away' runs from the kerb toward the buildings (left of travel), 'along' with the bus; box width is across, depth along
  const away = { x: dz, z: -dx };
  const at = (along, off) => [x + dx * along + away.x * off, z + dz * along + away.z * off];
  const [px, pz] = at(-3.6, -0.8);
  items.push(box(px, 1.6, pz, 0.12, 3.2, 0.12, GREY, { yaw, solid: false }));
  items.push(box(px, 3.05, pz, 0.07, 0.55, 0.55, color, { yaw, solid: false }));
  const [rx, rz] = at(0.4, 0.6);
  items.push(box(rx, 2.55, rz, 1.3, 0.1, 3.6, DARK, { yaw, solid: false }));
  const [wx, wz] = at(0.4, 1.2);
  items.push(box(wx, 1.3, wz, 0.08, 2.2, 3.4, '#9cc6d4', { yaw, solid: false }));
  const [bx, bz] = at(0.4, 0.75);
  items.push(box(bx, 0.45, bz, 0.5, 0.1, 2.4, '#6b5a47', { yaw, solid: false }));
}

function railLine(items, line, byId) {
  const centre = createPath(line.path);
  const track = line.track ?? 1.9;
  const deckWidth = (line.deckWidth ?? 2 * track + 4.6);
  const span = 24;
  const pose = {};
  // deck: one slab per span along the line, top just under the rails
  for (let s = 0; s < centre.length - 1; s += span) {
    const length = Math.min(span, centre.length - s);
    const mid = centre.at(s + length / 2, {});
    items.push(box(mid.x, mid.y - 0.45, mid.z, deckWidth, 0.9, length + 0.05, CONCRETE, { yaw: mid.yaw }));
  }
  // pillars: two per 48 m block would be the grid's rhythm; the data says where (default every 24 m, offset by `pillars`)
  for (let s = line.pillarOffset ?? 12; s < centre.length; s += line.pillarSpacing ?? 24) {
    const at = centre.at(s, pose);
    items.push(box(at.x, at.y / 2 - 0.45, at.z, 1.1, at.y - 0.9, 1.1, GREY, { yaw: at.yaw }));
  }
  // rails: two thin dark boxes per track, drawn along the deck
  for (const side of [-1, 1]) {
    const rail = centre.offset(side * track);
    for (let s = 0; s < rail.length - 1; s += span) {
      const length = Math.min(span, rail.length - s);
      const mid = rail.at(s + length / 2, {});
      items.push(box(mid.x, mid.y + 0.04, mid.z, 1.5, 0.08, length + 0.05, '#4a4f55', { yaw: mid.yaw, solid: false }));
    }
  }
  // stations: platforms on both outer sides, a canopy, and the street entrance
  for (const id of line.stops) {
    const stop = byId.get(id);
    const hit = centre.project(stop.at[0], stop.at[1]);
    const at = centre.at(hit.s, {});
    const length = stop.platform ?? 36;
    const right = [-Math.cos(at.yaw), Math.sin(at.yaw)];
    for (const side of [-1, 1]) {
      const offset = side * (track + 1.25 + 1.5);
      items.push(box(at.x + right[0] * offset, at.y + 0.4, at.z + right[1] * offset, 3.0, 0.8, length, '#a8a59c', { yaw: at.yaw }));
      // a yellow edge strip
      const edge = side * (track + 1.25 + 0.1);
      items.push(box(at.x + right[0] * edge, at.y + 0.76, at.z + right[1] * edge, 0.2, 0.04, length, '#e8c53a', { yaw: at.yaw, solid: false }));
    }
    items.push(box(at.x, at.y + 5.4, at.z, 2 * track + 8.4, 0.3, length + 2, '#3a4048', { yaw: at.yaw, solid: false }));
    for (const end of [-1, 1]) for (const side of [-1, 1]) {
      const sx = at.x + right[0] * side * (track + 3.7) + Math.sin(at.yaw) * end * (length / 2 - 1);
      const sz = at.z + right[1] * side * (track + 3.7) + Math.cos(at.yaw) * end * (length / 2 - 1);
      items.push(box(sx, at.y + 3, sz, 0.25, 5.2, 0.25, GREY, { solid: false }));
    }
    // the street entrance: a kiosk on the pavement beside the line (south/right side of the line heading east)
    const gate = entranceOf(stop, at, right, line);
    items.push(box(gate.x, 1.6, gate.z, 1.9, 3.2, 2.6, '#2d3d4a', { yaw: at.yaw }));
    items.push(box(gate.x, 3.45, gate.z, 2.2, 0.3, 2.9, line.color ?? '#d1495b', { yaw: at.yaw, solid: false }));
  }
}

/** The ground-level entrance of a station and its platform spot: derived from the line, shared with the runtime. */
export function entranceOf(stop, at, right, line) {
  const side = line.entranceSide ?? 1;
  const distance = line.entranceDistance ?? 7.4;
  return { x: at.x + right[0] * side * distance, z: at.z + right[1] * side * distance, side, distance };
}
