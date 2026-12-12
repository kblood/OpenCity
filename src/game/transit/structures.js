// Fixed structures for the transit data: bus stop furniture (the GameSystems transit kit's glass shelter, bench, lit panel and stop
// pole) and the elevated metro (deck, parapets, slab track with real rails, the overhead line, platforms with canopies, street
// entrances). They are boxes the city tiles already know how to draw and collide with (city.tiles[].structures), so the whole line
// costs no draw of its own; the shelter glass, lit panels and stop flags are panes drawn by transit/visuals.js (stopPanes below).
// B9's station and depot buildings replace the platform and entrance boxes; the deck, platforms and entrance positions come from
// the data, so they move with the layout.
import { createPath, busStopFurniture, BUS_SHELTER } from '../../vendor/extensions/transit/index.js';

const box = (x, y, z, width, height, depth, color, extra = {}) => ({ x, y, z, width, height, depth, color, solid: true, ...extra });
const GREY = '#59616b', CONCRETE = '#8c9096', DARK = '#2c3138', STEEL = '#4b5157', RAIL_STEEL = '#6f6a63', PLINTH = '#77797a';

// Rail geometry (metres, from the track bed = the deck top): the vehicle-render metro car's measurements.
export const RAIL = Object.freeze({ gauge: 1.435, top: 0.15, plinth: 0.06, carHalfWidth: 1.25, platformTop: 0.8, platformGap: 0.07,
  platformWidth: 3.0, wire: 4.745, mastSpacing: 48 });
/** The platform's centre line, from the line's centre: just clear of a car's side. */
export const platformCentre = track => track + RAIL.carHalfWidth + RAIL.platformGap + RAIL.platformWidth / 2;

/** The lines serving each stop: [{ id, color }]. */
function linesByStop(def) {
  const out = new Map();
  for (const line of def.lines) for (const id of new Set([...line.stops, ...(line.return ?? [])])) {
    if (!out.has(id)) out.set(id, []);
    out.get(id).push({ id: line.id, color: line.color ?? '#cccccc' });
  }
  return out;
}

// SMOKE-FIX (pedestrian-smoke, both worlds): the kit shelter is 1.45 m deep and its back wall, downstream end wall and panel
// housing are solid. Centred on the stop point (the pavement's middle, where the walk line runs) it closed the pavement, and
// ambient walkers stopped dead at its end walls (legacy stallEvents 9, real 1). A shelter now stands off the footway: on the
// verge between the pavement and the kerb when the street has one wide enough (the real arterials' 1.5 m verge), else at the
// back of the pavement when that leaves a clear footway in front (CLEAR_FOOTWAY, the usual 1.5 m minimum beside a shelter)
// with its front at least a body's half-width (WALK_CLEARANCE) off the walk line. Where neither fits (the legacy grid's 2.45 m
// pavements) the stop is its pole, flag and timetable.
export const CLEAR_FOOTWAY = 1.5;
export const WALK_CLEARANCE = 0.3;
const BACK_GAP = 0.1; // from the shelter's back wall to the back of the pavement (a building or fence line)

const VERGE_GAP = 0.02; // a 1.5 m verge holds the 1.45 m shelter with this gap at its back (to the pavement) and its front

/**
 * The kit options for one stop. `pavement` (m, the sidewalk's width) is the stop's own (`stop.pavement`, the real city) or the
 * city's (`pavement`, the legacy grid's sidewalk); `stop.verge` the verge right inside it. The stop point is taken as the
 * pavement's middle (out = 0; + toward the back). Returns { shelter, spec } for busStopFurniture.
 */
export function stopLayout(stop, pavement) {
  const width = stop.pavement ?? pavement, verge = stop.verge ?? 0;
  const depth = BUS_SHELTER.depth;
  if (!(width > 0)) throw new Error(`bus stop ${stop.id}: no pavement width`);
  const at = out => ({ shelter: true, spec: { ...BUS_SHELTER, offset: { ...BUS_SHELTER.offset, out } } });
  if (verge >= depth + 2 * VERGE_GAP) return at(-width / 2 - VERGE_GAP - depth / 2);
  const back = width / 2 - BACK_GAP, front = back - depth;
  if (width - BACK_GAP - depth >= CLEAR_FOOTWAY && front >= WALK_CLEARANCE) return at(back - depth / 2);
  return { shelter: false, spec: BUS_SHELTER };
}

/**
 * The ground a shelter covers (its roof's outline plus `pad`), as axis-aligned rects [x0, z0, x1, z1], one per stop that has a
 * shelter. Street furniture and trees keep out of them (city/real-props.js, real-world.js streetTrees).
 */
export function shelterFootprints(def, { pavement = 0, pad = 0 } = {}) {
  const rects = [];
  for (const stop of def.stops) {
    if (stop.kind !== 'bus') continue;
    const { shelter, spec } = stopLayout(stop, pavement);
    if (!shelter) continue;
    const { boxes } = busStopFurniture(stop, { spec, shelter });
    const roof = boxes.find(box => box.color === spec.colors.roof);
    const c = Math.abs(Math.cos(roof.yaw)), n = Math.abs(Math.sin(roof.yaw));
    const hx = (roof.width * c + roof.depth * n) / 2 + pad, hz = (roof.width * n + roof.depth * c) / 2 + pad;
    rects.push([roof.x - hx, roof.z - hz, roof.x + hx, roof.z + hz]);
  }
  return rects;
}

/** (x, z) -> whether the point lies in one of `rects`. */
export const insideRects = rects => (x, z) => rects.some(([x0, z0, x1, z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1);

const furniture = (stop, lines, pavement) => busStopFurniture(stop, { lines: lines.get(stop.id) ?? [], ...stopLayout(stop, pavement) });

/**
 * Everything the data needs standing in the world. Returns tile structure items. `curb` lifts the bus stop furniture onto the
 * pavement (its top above the road); `pavement` is the pavement width for stops that carry none (stopLayout); the rail structures
 * carry their own heights from the data.
 */
export function transitStructures(def, { curb = 0, pavement = 0 } = {}) {
  const items = [];
  const byId = new Map(def.stops.map(stop => [stop.id, stop]));
  const lines = linesByStop(def);
  for (const stop of def.stops) {
    if (stop.kind !== 'bus') continue;
    for (const item of furniture(stop, lines, pavement).boxes) items.push({ ...item, y: item.y + curb, facade: null });
  }
  for (const line of def.lines) if (line.mode !== 'bus' && line.path) railLine(items, line, byId);
  return items;
}

/** The glass, lit panels and flags of every bus stop (transit kit panes), for the shelter view. */
export function stopPanes(def, { curb = 0, pavement = 0 } = {}) {
  const lines = linesByStop(def);
  return def.stops.filter(stop => stop.kind === 'bus').flatMap(stop => furniture(stop, lines, pavement).panes
    .map(pane => ({ ...pane, y: pane.y + curb })));
}

/** Boxes along a path every `span` metres (long thin things: rails, wires, parapets), skipping [s0, s1] ranges in `gaps`. */
function along(items, path, span, make, gaps = []) {
  for (let s = 0; s < path.length - 1e-6; s += span) {
    const length = Math.min(span, path.length - s);
    if (gaps.some(([a, b]) => s < b && s + length > a)) {
      // split the span round the gaps: draw the parts outside them
      let from = s;
      for (const [a, b] of [...gaps].sort((p, q) => p[0] - q[0])) {
        if (b <= from || a >= s + length) continue;
        if (a > from) make(path.at(from + (a - from) / 2, {}), a - from);
        from = Math.max(from, b);
      }
      if (s + length > from + 0.05) make(path.at(from + (s + length - from) / 2, {}), s + length - from);
      continue;
    }
    make(path.at(s + length / 2, {}), length);
  }
}

function railLine(items, line, byId) {
  const centre = createPath(line.path);
  const track = line.track ?? 1.9;
  const deckWidth = (line.deckWidth ?? 2 * track + 4.6);
  const span = 24;
  const pose = {};
  const offsetAt = (at, across) => [at.x - Math.cos(at.yaw) * across, at.z + Math.sin(at.yaw) * across]; // + across = right of travel
  // stations: where the platforms are along the line
  const stations = line.stops.map(id => {
    const stop = byId.get(id);
    const hit = centre.project(stop.at[0], stop.at[1]);
    return { stop, s: hit.s, length: stop.platform ?? 36 };
  });
  const platformGaps = stations.map(({ s, length }) => [s - length / 2 - 0.5, s + length / 2 + 0.5]);

  // deck: one slab per span along the line, top level with the track bed
  along(items, centre, span, (mid, length) => items.push(box(mid.x, mid.y - 0.45, mid.z, deckWidth, 0.9, length + 0.05, CONCRETE, { yaw: mid.yaw })));
  // pillars: the data says where (default every 24 m, offset by `pillarOffset`), under the deck
  for (let s = line.pillarOffset ?? 12; s < centre.length; s += line.pillarSpacing ?? 24) {
    const at = centre.at(s, pose);
    items.push(box(at.x, at.y / 2 - 0.45, at.z, 1.1, at.y - 0.9, 1.1, GREY, { yaw: at.yaw }));
    // the pier cap that carries the deck: wider than the pillar, a step under the slab
    items.push(box(at.x, at.y - 1.15, at.z, deckWidth - 1.6, 0.5, 1.6, GREY, { yaw: at.yaw, solid: false }));
  }
  // parapets along both deck edges (not where a platform stands on the edge)
  for (const side of [-1, 1]) {
    const edge = centre.offset(side * (deckWidth / 2 - 0.12));
    along(items, edge, span, (mid, length) => {
      items.push(box(mid.x, mid.y + 0.45, mid.z, 0.24, 0.9, length + 0.02, CONCRETE, { yaw: mid.yaw, solid: false }));
      items.push(box(mid.x, mid.y + 0.92, mid.z, 0.3, 0.06, length + 0.02, '#a3a6a8', { yaw: mid.yaw, solid: false }));
    }, platformGaps);
  }
  // slab track: a concrete plinth under each track, two rails on it at standard gauge
  for (const side of [-1, 1]) {
    const axis = centre.offset(side * track);
    along(items, axis, span, (mid, length) => items.push(box(mid.x, mid.y + RAIL.plinth / 2, mid.z, 2.5, RAIL.plinth, length + 0.02, PLINTH, { yaw: mid.yaw, solid: false })));
    for (const rail of [-1, 1]) {
      const path = centre.offset(side * track + rail * (RAIL.gauge / 2 + 0.0335));
      along(items, path, span, (mid, length) => {
        const height = RAIL.top - RAIL.plinth;
        items.push(box(mid.x, mid.y + RAIL.plinth + height / 2, mid.z, 0.07, height, length + 0.01, RAIL_STEEL, { yaw: mid.yaw, solid: false }));
      });
    }
  }
  // the overhead line: centre masts with a cantilever over both tracks, a contact wire over each track (at the pantograph's
  // working height) and the catenary wire above it
  for (let s = (line.mastOffset ?? 6); s < centre.length; s += line.mastSpacing ?? RAIL.mastSpacing) {
    const at = centre.at(s, pose);
    items.push(box(at.x, at.y + 2.85, at.z, 0.22, 5.7, 0.22, STEEL, { yaw: at.yaw, solid: false }));
    items.push(box(at.x, at.y + 5.55, at.z, 2 * track + 0.8, 0.12, 0.12, STEEL, { yaw: at.yaw, solid: false }));
    for (const side of [-1, 1]) {
      const [x, z] = offsetAt(at, side * track);
      items.push(box(x, at.y + (RAIL.wire + 5.5) / 2, z, 0.04, 5.5 - RAIL.wire, 0.04, STEEL, { yaw: at.yaw, solid: false })); // the dropper at the mast
    }
  }
  for (const side of [-1, 1]) {
    const wire = centre.offset(side * track);
    along(items, wire, span, (mid, length) => {
      items.push(box(mid.x, mid.y + RAIL.wire + 0.012, mid.z, 0.025, 0.025, length + 0.01, DARK, { yaw: mid.yaw, solid: false }));
      items.push(box(mid.x, mid.y + 5.46, mid.z, 0.02, 0.02, length + 0.01, DARK, { yaw: mid.yaw, solid: false }));
    });
  }
  // stations: platforms on both outer sides (yellow tactile edge, a white coping line), a canopy over each, a fence at the back,
  // and the street entrance
  for (const { stop, s, length } of stations) {
    const at = centre.at(s, {});
    const right = [-Math.cos(at.yaw), Math.sin(at.yaw)];
    const sin = Math.sin(at.yaw), cos = Math.cos(at.yaw);
    const place = (across, ahead) => [at.x + right[0] * across + sin * ahead, at.z + right[1] * across + cos * ahead];
    const top = RAIL.platformTop;
    for (const side of [-1, 1]) {
      const middle = platformCentre(track), inner = track + RAIL.carHalfWidth + RAIL.platformGap;
      const [px, pz] = place(side * middle, 0);
      items.push(box(px, at.y + top / 2, pz, RAIL.platformWidth, top, length, '#a8a59c', { yaw: at.yaw }));
      const strip = (offset, width, color) => {
        const [x, z] = place(side * offset, 0);
        items.push(box(x, at.y + top + 0.004, z, width, 0.008, length, color, { yaw: at.yaw, solid: false }));
      };
      strip(inner + 0.06, 0.12, '#e9e6dc');
      strip(inner + 0.42, 0.5, '#e8c53a');
      // the back fence and the canopy on posts along it
      const back = inner + RAIL.platformWidth - 0.08;
      const [fx, fz] = place(side * back, 0);
      items.push(box(fx, at.y + top + 0.55, fz, 0.06, 1.1, length, STEEL, { yaw: at.yaw }));
      const posts = Math.max(2, Math.round(length / 8) + 1);
      for (let i = 0; i < posts; i++) {
        const ahead = (i / (posts - 1) - 0.5) * (length - 2);
        const [x, z] = place(side * (back - 0.25), ahead);
        items.push(box(x, at.y + top + 1.5, z, 0.16, 3.0, 0.16, GREY, { yaw: at.yaw }));
      }
      const roofIn = inner - 0.15, roofOut = back + 0.2;
      const [cx, cz] = place(side * (roofIn + roofOut) / 2, 0);
      items.push(box(cx, at.y + top + 3.06, cz, roofOut - roofIn, 0.12, length + 1, '#3a4048', { yaw: at.yaw, solid: false }));
      // a pale soffit under it (from the platform the canopy reads as a thin lit roof, not a black slab)
      items.push(box(cx, at.y + top + 2.995, cz, roofOut - roofIn - 0.1, 0.01, length + 0.9, '#c3c6c2', { yaw: at.yaw, solid: false }));
      // benches against the fence between the posts, a slatted seat on two legs
      for (const ahead of [-length / 4, length / 4]) {
        const [bx, bz] = place(side * (back - 0.42), ahead);
        items.push(box(bx, at.y + top + 0.44, bz, 0.42, 0.05, 1.9, '#8a6a4c', { yaw: at.yaw, solid: false }));
        for (const leg of [-0.7, 0.7]) {
          const [lx, lz] = place(side * (back - 0.42), ahead + leg);
          items.push(box(lx, at.y + top + 0.21, lz, 0.36, 0.42, 0.05, STEEL, { yaw: at.yaw, solid: false }));
        }
      }
      // a line-colour fascia along the canopy's track edge, and the station name boards hung under it at both ends
      const [ex, ez] = place(side * (roofIn - 0.02), 0);
      items.push(box(ex, at.y + top + 2.96, ez, 0.04, 0.32, length + 1, line.color ?? '#d1495b', { yaw: at.yaw, solid: false }));
      for (const end of [-1, 1]) {
        const [nx, nz] = place(side * (inner + 1.2), end * (length / 2 - 6));
        items.push(box(nx, at.y + top + 2.6, nz, 0.06, 0.36, 2.2, '#1d2a3a', { yaw: at.yaw, solid: false }));
      }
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
