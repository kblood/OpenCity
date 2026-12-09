// Street furniture for a bus stop, measured in metres and described as data (no engine): a three-bay glass shelter in a thin
// metal frame, a thin flat roof that overhangs the kerb side, a slatted bench on two legs, an illuminated
// double-sided panel at the upstream end (a network map inside, an advert outside), and the stop pole with its flag.
//
//   const { boxes, panes } = busStopFurniture(stop, { lines: [{ id: 'R2', color: '#2f6fd0' }] });
//
// `boxes` are oriented boxes { x, y, z, width, height, depth, yaw, pitch, color, solid, hidden, part } a host draws in its own
// box batch (width runs across the pavement, depth along the kerb, y is the box centre above the pavement top). Some are hidden
// colliders (the glass walls, so a walker cannot pass through them). `panes` are flat quads { x, y, z, width, height, yaw, kind,
// row } a host draws with glass or light: kind 'glass', 'map', 'advert' (both lit at night) and 'flag' (the stop's sign: the
// host paints `row` = { stop, lines } into it). A pane faces along its yaw (+Z of its own frame).
//
// Frame: `stop.at` [x, z] is the waiting spot on the pavement, `stop.dir` [dx, dz] the way buses travel past it. The shelter's
// back faces the buildings: the right of travel when traffic keeps right (`kerb: 'right'`, the default) and the left otherwise.
export const BUS_SHELTER = Object.freeze({
  bays: 3, bay: 1.4,          // three glass bays along the kerb
  depth: 1.45,                // front posts to the back wall
  height: 2.42,               // top of the frame; the roof sits on it
  post: 0.06,                 // square steel posts
  roof: { thickness: 0.08, front: 0.4, back: 0.06, ends: 0.12 },
  glass: { bottom: 0.12, top: 2.32 },
  bench: { length: 1.9, seat: 0.46, depth: 0.36, slats: 3 },
  panel: { width: 1.24, height: 1.82, bottom: 0.32, thickness: 0.14 },
  pole: { along: 5.0, out: -0.55, height: 2.95, flag: [0.5, 0.62] }, // the pole stands by the bus's front door
  offset: { along: -0.4, out: 0.15 },  // the shelter's centre from the stop point (out: toward its back)
  colors: { frame: '#3d4349', roof: '#4a5157', soffit: '#c9ccc9', bench: '#8a6a4c', legs: '#2f3439', pole: '#6d7379', housing: '#2c3136', footing: '#7c7e7c' },
});

/** The shelter, bench, panel and pole for one stop. `lines`: [{ id, color }] serving it, for the flag. */
export function busStopFurniture(stop, { lines = [], kerb = 'right', spec = BUS_SHELTER, shelter = true } = {}) {
  const [x0, z0] = stop.at;
  const [dx0, dz0] = stop.dir ?? [1, 0];
  const n = Math.hypot(dx0, dz0) || 1;
  const dx = dx0 / n, dz = dz0 / n;
  const yaw = Math.atan2(dx, dz);
  // `back`: from the kerb toward the buildings. The right of travel is (-dz, dx); its yaw turns +X to (cos, -sin) = the left.
  const sideSign = kerb === 'left' ? -1 : 1;
  const back = [-dz * sideSign, dx * sideSign];
  // local (u across toward the back, v along travel) to world; a box's own +X is the world left of travel, so `width` is across
  const at = (u, v) => [x0 + back[0] * u + dx * v, z0 + back[1] * u + dz * v];
  const boxes = [], panes = [];
  const box = (u, v, y, across, height, along, color, extra = {}) => {
    const [x, z] = at(u, v);
    boxes.push({ x, y, z, width: across, height, depth: along, yaw, pitch: 0, color, solid: false, hidden: false, ...extra });
  };
  // a pane faces `facing` (+1 toward the back, -1 toward the kerb, or 'along' +1/-1 for the end walls)
  const pane = (u, v, y, width, height, facing, kind, extra = {}) => {
    const [x, z] = at(u, v);
    // a pane's own +Z: across faces use the back direction, end faces the travel direction
    const normal = facing.along ? [dx * facing.along, dz * facing.along] : [back[0] * facing.across, back[1] * facing.across];
    panes.push({ x, y, z, width, height, yaw: Math.atan2(normal[0], normal[1]), kind, ...extra });
  };
  const C = spec.colors;
  const { pole } = spec;

  if (shelter) {
    const L = spec.bays * spec.bay, D = spec.depth, H = spec.height, p = spec.post;
    const cu = spec.offset.out, cv = spec.offset.along;
    const uBack = cu + D / 2, uFront = cu - D / 2;
    const v0 = cv - L / 2, v1 = cv + L / 2;
    // posts: four along the back wall, two at the front corners
    for (let i = 0; i <= spec.bays; i++) box(uBack, v0 + i * spec.bay, H / 2, p, H, p, C.frame);
    for (const v of [v0, v1]) box(uFront, v, H / 2, p, H, p, C.frame);
    // frame rails: the back wall's bottom and top, the end walls' bottom and top
    for (const y of [spec.glass.bottom - 0.02, spec.glass.top + 0.03]) {
      box(uBack, cv, y, 0.05, 0.05, L, C.frame);
      for (const v of [v0, v1]) box(cu, v, y, D, 0.05, 0.05, C.frame);
    }
    // beams along the front and back, the roof plate on top, overhanging the kerb side and both ends
    box(uFront, cv, H - 0.06, 0.08, 0.12, L + p, C.frame);
    box(uBack, cv, H - 0.06, 0.08, 0.12, L + p, C.frame);
    const r = spec.roof;
    const roofAcross = D + r.front + r.back, roofU = cu + (r.back - r.front) / 2;
    box(roofU, cv, H + r.thickness / 2, roofAcross, r.thickness, L + 2 * r.ends, C.roof);
    // a line-colour fascia strip along the roof's kerb edge (the first line's colour)
    box(roofU - roofAcross / 2 - 0.006, cv, H + r.thickness / 2, 0.012, r.thickness * 0.6, L + 2 * r.ends, lines[0]?.color ?? C.frame);
    // a pale soffit under the roof (the light-coloured underside shows the roof as a thin plate from below)
    box(roofU, cv, H + 0.005, roofAcross - 0.06, 0.01, L + 2 * r.ends - 0.06, C.soffit);
    // the glass: the back wall's three bays, the downstream end wall; the upstream end carries the lit panel
    const gy = (spec.glass.bottom + spec.glass.top) / 2, gh = spec.glass.top - spec.glass.bottom;
    for (let i = 0; i < spec.bays; i++) {
      const v = v0 + (i + 0.5) * spec.bay;
      pane(uBack, v, gy, spec.bay - p, gh, { across: -1 }, 'glass');
      pane(uBack, v, gy, spec.bay - p, gh, { across: 1 }, 'glass');
    }
    pane(cu, v1, gy, D - p, gh, { along: 1 }, 'glass');
    pane(cu, v1, gy, D - p, gh, { along: -1 }, 'glass');
    // colliders behind the glass: the back wall and the downstream end (hidden, solid); the panel housing is solid itself
    box(uBack, cv, H / 2, 0.08, H, L, C.frame, { solid: true, hidden: true });
    box(cu, v1, H / 2, D, H, 0.08, C.frame, { solid: true, hidden: true });
    // the illuminated panel in the upstream end wall: a housing, a map inside, an advert outside
    const P = spec.panel;
    const pu = cu + 0.05, py = P.bottom + P.height / 2;
    box(pu, v0, py, P.width + 0.08, P.height + 0.1, P.thickness, C.housing, { solid: true });
    box(pu, v0, P.bottom / 2, 0.08, P.bottom, 0.08, C.legs);
    pane(pu, v0 + P.thickness / 2 + 0.003, py, P.width, P.height, { along: 1 }, 'map');
    pane(pu, v0 - P.thickness / 2 - 0.003, py, P.width, P.height, { along: -1 }, 'advert');
    // the bench: slats on two legs, standing in front of the back wall
    const B = spec.bench;
    const bu = uBack - 0.08 - B.depth / 2;
    const slat = B.depth / B.slats;
    for (let i = 0; i < B.slats; i++) box(bu - B.depth / 2 + (i + 0.5) * slat, cv, B.seat - 0.02, slat - 0.025, 0.04, B.length, C.bench);
    for (const v of [cv - B.length / 2 + 0.22, cv + B.length / 2 - 0.22]) {
      box(bu, v, (B.seat - 0.04) / 2, 0.05, B.seat - 0.04, 0.05, C.legs);
      box(bu, v, B.seat - 0.055, B.depth - 0.02, 0.03, 0.05, C.legs);     // the cross bar under the slats
      box(bu - 0.02, v, 0.02, B.depth - 0.06, 0.04, 0.12, C.legs);         // the foot plate
    }
    // the lean rail between the bench and the panel end, for those who stand
    box(uBack - 0.1, v0 + 0.5, 0.8, 0.04, 0.04, 0.6, C.frame);
  }

  // the stop pole by the front door, a flag at the top (double-sided), a timetable case at eye height
  const pu = pole.out, pv = pole.along;
  box(pu, pv, pole.height / 2, 0.076, pole.height, 0.076, C.pole);
  box(pu, pv, 0.03, 0.24, 0.06, 0.24, C.footing);
  const [fw, fh] = pole.flag;
  const fy = pole.height - fh / 2 - 0.05;
  box(pu, pv, fy, 0.03, fh + 0.03, fw + 0.03, C.housing);
  // the flag faces up and down the street: its two faces look along travel
  const row = { stop: stop.name ?? stop.id ?? '', lines: lines.map(line => ({ id: line.id, color: line.color ?? '#cccccc' })) };
  pane(pu, pv + 0.018, fy, fw, fh, { along: 1 }, 'flag', { row });
  pane(pu, pv - 0.018, fy, fw, fh, { along: -1 }, 'flag', { row });
  box(pu - 0.06, pv, 1.45, 0.06, 0.42, 0.3, C.housing);
  pane(pu - 0.092, pv, 1.45, 0.27, 0.38, { across: -1 }, 'timetable');
  return { boxes, panes, yaw, back };
}
