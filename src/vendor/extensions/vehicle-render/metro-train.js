// A light-metro car, built in code at real size, for an elevated or surface rapid-transit line: no file to load, no licence to
// track, every level of detail from the same measurements. The design is generic and original (a 12 m stainless-steel car,
// flat sides, a dark window band, two double-leaf pocket sliding doors per side painted in the line colour, an open gangway, a
// raked cab with a destination display, two bogies, a single-arm pantograph); it copies no operator's train or livery.
//
//   const lods = buildMetroCar(METRO_CAR_12M);           // [{ body, glass }, ...] for LOD 0..3
//
// Frame: the origin is on the track bed (the top of the deck) under the middle of the car, +Z is the way of travel, +X the car's
// left. One geometry serves every car of a train: each end is drawn twice, as a cab and as a gangway, and `trainPart` says which
// version a vertex belongs to, so the fleet shows the right one per car (train-fleet.js) without a second mesh:
//   trainPart  0 always, 1 front cab, 2 front gangway, 3 rear cab, 4 rear gangway, 5 pantograph, 6 left door leaf, 7 right door leaf
// The other attributes are the city bus's (city-bus.js): color, busAccent (the line colour), busGlow (saloon light, < 0 a warm far
// window), busLamp (1 head, 2 tail, 6 destination display), busDoor (a leaf's open offset), busHub (wheel spin), busShade (the soft
// contact shadow).
import * as THREE from 'three';
import { BusMeshBuilder, panelRects } from './city-bus.js';

export const METRO_CAR_12M = Object.freeze({
  id: 'metro_car_12m',
  length: 12.0, width: 2.5, height: 3.3,
  gap: 0.4,             // between two cars' end walls: the gangway bellows bridge it
  rail: 0.15,           // rail top above the track bed
  skirt: 0.62,          // bottom of the side panels
  floor: 0.8,           // floor top (level with the platforms)
  sill: 1.45, glassBottom: 1.5, glassTop: 2.44, band: 2.62, eave: 2.86, roof: 3.3,
  ceiling: 2.68,
  doors: [{ z: 3.05, width: 1.3 }, { z: -3.05, width: 1.3 }], // on both sides; doorTop is the top of the band
  end: 0.5,             // the length of each end module (cab or gangway) at either end of the shared body
  bogies: [4.05, -4.05], axle: 0.95, wheelRadius: 0.33, gauge: 1.435,
  pantograph: { z: 1.6, head: 4.72 }, // the head's working height above the track bed
  paint: '#cfd4d8',
});

const C = {
  paint: null, band: '#15191d', roof: '#9aa0a6', skirt: '#3a3f45', under: '#25292d', bogie: '#2b2e31', wheel: '#55595e', rim: '#8a8f95',
  spring: '#6d2a1c', bellows: '#1b1c1e', lining: '#dfe2e4', floor: '#596068', seat: '#2f4f6e', seatShell: '#8c949b', pole: '#d7dbe0',
  ceiling: '#eceeef', led: '#f4f6ff', dash: '#1e2226', head: '#e7ecf1', tail: '#5a0b0b', sign: '#040404', glass: '#1b2932',
  farWindow: '#1d2830', grey: '#6b7177', insulator: '#7a3b2a', panto: '#5d6369', coupler: '#2a2d30', nosing: '#d8b02a',
};
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
const hex = value => new THREE.Color(value);
const colours = {};
const colour = name => (colours[name] ??= hex(C[name]));
const NONE_STYLE = Object.freeze({ color: null, accent: 0, glow: 0, lamp: 0, door: [0, 0], hub: null, shade: 0, part: 0 });

/** The bus builder plus `trainPart`: which end version (or optional part) a vertex belongs to. */
export class TrainMeshBuilder extends BusMeshBuilder {
  constructor() {
    super();
    this.a.trainPart = [];
    this.style = { ...this.style, part: 0 };
  }

  with(style, fn) {
    const named = typeof style.color === 'string' && C[style.color] ? { ...style, color: colour(style.color) } : style;
    super.with(named, fn);
  }

  vertex(p, n, uv) {
    super.vertex(p, n, uv);
    this.a.trainPart.push(this.style.part ?? 0);
  }

  geometry() {
    const geometry = super.geometry();
    geometry.setAttribute('trainPart', new THREE.Float32BufferAttribute(this.a.trainPart, 1));
    return geometry;
  }
}

/** Levels of detail: what each one keeps. */
const LEVELS = [
  { wheel: 18, arc: 4, interior: 'full', openings: true, glass: true, details: true, bogie: 'full' },
  { wheel: 12, arc: 3, interior: 'simple', openings: true, glass: true, details: true, bogie: 'simple' },
  { wheel: 8, arc: 2, interior: 'none', openings: false, glass: false, details: false, bogie: 'simple' },
  { wheel: 6, arc: 1, interior: 'none', openings: false, glass: false, details: false, bogie: 'block', far: true },
];
export const TRAIN_LOD_COUNT = LEVELS.length;

/** Where the doors, windows and ends are, from the spec. */
export function trainLayout(spec = METRO_CAR_12M) {
  const hz = spec.length / 2, hw = spec.width / 2, inner = hz - spec.end;
  const doors = spec.doors.map(door => ({ z: door.z, z0: door.z - door.width / 2, z1: door.z + door.width / 2, width: door.width }));
  // window bays between the doors and toward the ends, 10 cm pillars; the bays stop short of the end modules
  const stops = [-inner + 0.15, ...[...doors].sort((p, q) => p.z - q.z).flatMap(door => [door.z0 - 0.12, door.z1 + 0.12]), inner - 0.15];
  const windows = [];
  for (let i = 0; i + 1 < stops.length; i += 2) {
    const [a, b] = [stops[i], stops[i + 1]];
    const length = b - a;
    if (length < 0.4) continue;
    const count = Math.max(1, Math.round(length / 2.1));
    const step = length / count;
    for (let k = 0; k < count; k++) windows.push([a + k * step + (k ? 0.05 : 0), a + (k + 1) * step - (k < count - 1 ? 0.05 : 0)]);
  }
  return { hz, hw, inner, doors, windows, doorTop: spec.band, roofRadius: 0.44 };
}

// ---- cross-section --------------------------------------------------------------------------------------------------------

/** The outline of the car's cross-section above the band: [x, y] from the left eave over the roof to the right eave. */
function roofOutline(spec, layout, segments) {
  const { hw, roofRadius: r } = layout;
  const top = spec.roof, cy = top - r;
  const points = [[hw, spec.band], [hw, spec.eave]];
  // a gentle cant from the eave up to the radius, then the radius into the flat roof
  const shoulder = Math.max(spec.eave, cy);
  if (shoulder > spec.eave + 1e-6) points.push([hw, shoulder]);
  for (let i = 1; i <= segments; i++) {
    const t = i / segments * Math.PI / 2;
    points.push([hw - r + Math.cos(t) * r, cy + Math.sin(t) * r]);
  }
  return [...points, ...points.slice().reverse().map(([x, y]) => [-x, y])];
}

function outlineNormal(spec, layout, [x, y]) {
  const { hw, roofRadius: r } = layout;
  if (Math.abs(x) >= hw - 1e-6) return v3(Math.sign(x), 0, 0);
  if (Math.abs(x) <= hw - r + 1e-6) return v3(0, 1, 0);
  return v3(x - Math.sign(x) * (hw - r), y - (spec.roof - r), 0).normalize();
}

/** Sweeps the roof outline from z0 to z1 (z may depend on the outline point: `zAt(point, end)`). */
function sweepRoof(b, spec, layout, outline, z0, z1) {
  for (let i = 0; i < outline.length - 1; i++) {
    const p = outline[i], q = outline[i + 1];
    if (Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6) continue;
    const np = outlineNormal(spec, layout, p), nq = outlineNormal(spec, layout, q);
    const za0 = typeof z0 === 'function' ? z0(p) : z0, zb0 = typeof z0 === 'function' ? z0(q) : z0;
    const za1 = typeof z1 === 'function' ? z1(p) : z1, zb1 = typeof z1 === 'function' ? z1(q) : z1;
    const a = v3(p[0], p[1], za0), bq = v3(q[0], q[1], zb0), c = v3(q[0], q[1], zb1), d = v3(p[0], p[1], za1);
    b.triSmooth(a, bq, c, np, nq, nq);
    b.triSmooth(a, c, d, np, nq, np);
  }
}

/** The roof from eave to eave between z0 and z1: paint on the cant rails, the roof colour across the top. */
function roofShell(b, spec, layout, level, z0, z1) {
  const outline = roofOutline(spec, layout, Math.max(1, level.arc));
  b.with({ color: hex(spec.paint) }, () => { sweepRoof(b, spec, layout, outline.slice(1, 3), z0, z1); sweepRoof(b, spec, layout, outline.slice(-3, -1), z0, z1); });
  b.with({ color: 'roof' }, () => sweepRoof(b, spec, layout, outline.slice(2, -2), z0, z1));
  return outline;
}

// ---- the shared body ------------------------------------------------------------------------------------------------------

/** One side wall of the shared body (z within +-inner): the lower panel, the window band with its openings, the doors. */
function sideWall(b, spec, layout, side, level) {
  const { inner, doors, windows, doorTop, hw } = layout;
  const facing = v3(side, 0, 0);
  const at = inset => (z, y) => v3(side * (hw - inset), y, z);
  const outer = at(0), lining = at(0.06);
  const doorCuts = doors.map(door => [door.z0, door.z1, spec.floor, doorTop]);
  const windowCuts = level.openings ? windows.map(([z0, z1]) => [z0, z1, spec.glassBottom, spec.glassTop]) : [];
  const rects = (y0, y1, cuts) => panelRects(-inner, inner, y0, y1, cuts);
  // lower panel: the skirt strip, the stainless panel with a line-colour waist stripe
  const bands = [[spec.skirt, spec.skirt + 0.1, 'skirt', 0], [spec.skirt + 0.1, 1.12, 'paint', 0], [1.12, 1.24, 'paint', 1], [1.24, spec.sill, 'paint', 0]];
  for (const [y0, y1, name, accent] of bands) b.with({ color: name === 'paint' ? hex(spec.paint) : name, accent }, () => {
    for (const [z0, z1, a, c] of rects(y0, y1, doorCuts)) b.quad(outer(z0, a), outer(z1, a), outer(z1, c), outer(z0, c), facing);
  });
  // the window band (dark) and the stainless strip above it to the eave
  b.with({ color: 'band' }, () => {
    for (const [z0, z1, a, c] of rects(spec.sill, spec.band, [...doorCuts, ...windowCuts])) b.quad(outer(z0, a), outer(z1, a), outer(z1, c), outer(z0, c), facing);
  });
  b.with({ color: hex(spec.paint) }, () => b.quad(outer(-inner, spec.band), outer(inner, spec.band), outer(inner, spec.eave), outer(-inner, spec.eave), facing));
  if (level.openings) {
    // reveals round the windows and the door openings; the saloon lining behind them
    b.with({ color: 'band' }, () => {
      for (const [z0, z1] of windows) b.reveal([[z0, spec.glassBottom], [z1, spec.glassBottom], [z1, spec.glassTop], [z0, spec.glassTop]], outer, lining);
      for (const door of doors) b.reveal([[door.z0, spec.floor], [door.z0, doorTop], [door.z1, doorTop], [door.z1, spec.floor]], outer, lining, false);
    });
    if (level.interior !== 'none') b.with({ color: 'lining', glow: 0.26 }, () => {
      for (const [z0, z1, a, c] of rects(spec.floor, spec.ceiling, [...doorCuts, ...windowCuts])) b.quad(lining(z0, a), lining(z1, a), lining(z1, c), lining(z0, c), facing.clone().negate());
    });
    // the door thresholds: a yellow nosing at the floor edge
    b.with({ color: 'nosing', glow: 0.2 }, () => {
      for (const door of doors) b.box(Math.min(side * (hw - 0.07), side * (hw + 0.005)), spec.floor - 0.03, door.z0, Math.max(side * (hw - 0.07), side * (hw + 0.005)), spec.floor, door.z1, 'ny');
    });
  } else {
    b.with({ color: 'farWindow', glow: -0.9 }, () => {
      const x = side * (hw + 0.004);
      for (const [z0, z1] of windows) b.quad(v3(x, spec.glassBottom, z0), v3(x, spec.glassBottom, z1), v3(x, spec.glassTop, z1), v3(x, spec.glassTop, z0), facing);
    });
  }
  doorLeaves(b, spec, layout, side, level, null);
}

/** Pocket sliding door leaves (two per door, painted in the line colour, a tall window), sliding into the wall along z. */
function doorLeaves(b, spec, layout, side, level, glass) {
  const { doors, doorTop, hw } = layout;
  const part = side > 0 ? 6 : 7;
  const x = side * (hw - 0.025);
  for (const door of doors) {
    const half = door.width / 2;
    for (const leaf of [-1, 1]) {
      const z0 = leaf < 0 ? door.z0 + 0.01 : door.z + 0.006, z1 = leaf < 0 ? door.z - 0.006 : door.z1 - 0.01;
      const open = [0, leaf * (half - 0.03)];
      if (glass) {
        glass.with({ color: 'glass', door: open, part }, () => glass.quad(v3(x + side * 0.012, 1.3, z0 + 0.08), v3(x + side * 0.012, 1.3, z1 - 0.08),
          v3(x + side * 0.012, doorTop - 0.14, z1 - 0.08), v3(x + side * 0.012, doorTop - 0.14, z0 + 0.08), v3(side, 0, 0)));
        continue;
      }
      if (!level.openings) {
        b.with({ color: 'band', accent: 1, part }, () => b.quad(v3(x + side * 0.03, spec.skirt + 0.08, z0), v3(x + side * 0.03, spec.skirt + 0.08, z1),
          v3(x + side * 0.03, doorTop, z1), v3(x + side * 0.03, doorTop, z0), v3(side, 0, 0)));
        continue;
      }
      const xi = x - side * 0.02, xo = x + side * 0.012, lo = Math.min(xi, xo), hi = Math.max(xi, xo);
      b.with({ color: 'band', accent: 1, door: open, part }, () => {
        b.box(lo, spec.floor + 0.01, z0, hi, 1.3, z1);                 // lower panel
        b.box(lo, doorTop - 0.14, z0, hi, doorTop, z1);                // top rail
        b.box(lo, 1.3, z0, hi, doorTop - 0.14, z0 + 0.08);             // stiles
        b.box(lo, 1.3, z1 - 0.08, hi, doorTop - 0.14, z1);
      });
      if (level.details) b.with({ color: 'bellows', door: open, part }, () => {
        // the rubber nosing on the meeting edge
        const edge = leaf < 0 ? z1 : z0;
        b.box(lo - 0.004, spec.floor + 0.02, Math.min(edge, edge - leaf * 0.03), hi + 0.004, doorTop - 0.02, Math.max(edge, edge - leaf * 0.03));
      });
    }
  }
}

/** The roof over the shared body, roof equipment boxes and the side destination displays. */
function roof(b, spec, layout, level) {
  const { inner } = layout;
  roofShell(b, spec, layout, level, -inner, inner);
  // roof equipment: the saloon air-conditioning units
  b.with({ color: 'roof' }, () => {
    for (const z of [-3.4, 3.4]) {
      b.box(-0.75, spec.roof - 0.02, z - 1.0, 0.75, spec.roof + 0.24, z + 1.0, 'ny');
      if (level.details) b.with({ color: 'grey' }, () => { for (let i = 0; i < 4; i++) b.box(-0.6, spec.roof + 0.24, z - 0.8 + i * 0.45, 0.6, spec.roof + 0.25, z - 0.6 + i * 0.45, 'ny'); });
    }
  });
  // side displays: one per side, above the window band next to the first door (lamp 6, read from the sign atlas)
  if (level.openings) for (const s of [-1, 1]) {
    const door = layout.doors.reduce((p, q) => (q.z > p.z ? q : p));
    const z1 = door.z0 - 0.25, z0 = z1 - 1.0, x = s * (layout.hw + 0.004);
    b.with({ color: 'sign', lamp: 6 }, () => b.quad(v3(x, spec.band + 0.03, z0), v3(x, spec.band + 0.03, z1), v3(x, spec.eave - 0.04, z1), v3(x, spec.eave - 0.04, z0), v3(s, 0, 0),
      s < 0 ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[1, 0], [0, 0], [0, 1], [1, 1]]));
  }
}

/** Under the floor: the underframe skirt, equipment cases between the bogies, a dark slab so the deck never shows through. */
function underframe(b, spec, layout, level) {
  const { hw } = layout;
  b.with({ color: 'under' }, () => {
    b.box(-hw + 0.04, spec.skirt, -layout.hz + 0.03, hw - 0.04, spec.floor - 0.02, layout.hz - 0.03, 'py');
    const [front, back] = [Math.max(...spec.bogies) - 1.45, Math.min(...spec.bogies) + 1.45];
    if (level.details) for (const [z0, z1, w] of [[back + 0.2, -0.6, 0.95], [0.1, front - 0.2, 0.9]]) b.box(-w, 0.42, z0, w, spec.skirt, z1, 'py');
    else b.box(-0.9, 0.45, back + 0.2, 0.9, spec.skirt, front - 0.2, 'py');
  });
}

/** A bogie: two wheelsets in a frame with coil springs, under the body; the wheels turn about `busHub`. */
function bogie(b, spec, level, zc) {
  const r = spec.wheelRadius, axleY = spec.rail + r, g = spec.gauge / 2 + 0.035;
  if (level.bogie === 'block') {
    b.with({ color: 'bogie' }, () => b.box(-1.0, spec.rail + 0.05, zc - 1.3, 1.0, spec.skirt, zc + 1.3, 'py'));
    for (const dz of [-spec.axle, spec.axle]) for (const s of [-1, 1]) b.with({ color: 'wheel', hub: [axleY, zc + dz] }, () =>
      b.lathe(s * g, axleY, zc + dz, [[r, -0.065], [r, 0.065], [0, 0.065]], level.wheel, [r / 2, 0]));
    return;
  }
  for (const dz of [-spec.axle, spec.axle]) {
    const z = zc + dz;
    for (const s of [-1, 1]) {
      b.with({ color: 'wheel', hub: [axleY, z] }, () => b.lathe(s * g, axleY, z, [[0.12, -s * 0.06], [r - 0.02, -s * 0.06], [r + 0.02, -s * 0.07], [r + 0.02, -s * 0.05], [r, -s * 0.04],
        [r - 0.01, s * 0.065], [0.12, s * 0.065]], level.wheel, [0.2, 0]));
      if (level.bogie === 'full') b.with({ color: 'rim', hub: [axleY, z] }, () => b.lathe(s * (g + 0.07), axleY, z, [[0.12, 0], [0.08, s * 0.03], [0, s * 0.04]], Math.max(8, level.wheel >> 1), [0, -s * 0.2]));
    }
    // the axle
    b.with({ color: 'bogie', hub: [axleY, z] }, () => b.lathe(0, axleY, z, [[0.07, -g + 0.05], [0.07, g - 0.05]], 8, [0, 0]));
  }
  b.with({ color: 'bogie' }, () => {
    for (const s of [-1, 1]) {
      // side frames outside the wheels, dipping between the axles
      const x0 = s * (g + 0.1), x1 = s * (g + 0.24);
      b.box(Math.min(x0, x1), axleY - 0.08, zc - spec.axle - 0.32, Math.max(x0, x1), axleY + 0.12, zc + spec.axle + 0.32);
      if (level.bogie === 'full') {
        b.box(Math.min(x0, x1), axleY - 0.2, zc - 0.45, Math.max(x0, x1), axleY - 0.08, zc + 0.45);
        // axle boxes
        for (const dz of [-spec.axle, spec.axle]) b.box(Math.min(x0, x1) - 0.02, axleY - 0.1, zc + dz - 0.16, Math.max(x0, x1) + 0.02, axleY + 0.1, zc + dz + 0.16);
      }
    }
    // the transom and bolster
    b.box(-g - 0.1, axleY - 0.06, zc - 0.32, g + 0.1, axleY + 0.1, zc + 0.32);
    b.box(-g + 0.1, axleY + 0.1, zc - 0.2, g - 0.1, spec.skirt, zc + 0.2, 'py');
  });
  if (level.bogie === 'full') {
    b.with({ color: 'spring' }, () => {
      for (const s of [-1, 1]) for (const dz of [-spec.axle, spec.axle]) b.tube(v3(s * (g + 0.17), axleY + 0.12, zc + dz * 0.62), v3(s * (g + 0.17), spec.skirt - 0.03, zc + dz * 0.62), 0.07, 8);
    });
    // brake units inboard of the wheels
    b.with({ color: 'grey' }, () => { for (const s of [-1, 1]) for (const dz of [-spec.axle, spec.axle]) b.block(s * (g - 0.14), axleY + 0.02, zc + dz * 0.6, 0.12, 0.18, 0.22); });
  }
}

/** The saloon: floor, longitudinal seats, poles, grab rails, ceiling with light strips and advert panels. */
function interior(b, spec, layout, level) {
  if (level.interior === 'none') return;
  const { inner, hw, doors } = layout;
  const iw = hw - 0.06, simple = level.interior === 'simple';
  b.with({ color: 'floor', glow: 0.22 }, () => b.quad(v3(-iw, spec.floor, -inner), v3(iw, spec.floor, -inner), v3(iw, spec.floor, inner), v3(-iw, spec.floor, inner), v3(0, 1, 0)));
  // seats: longitudinal benches along both walls in each bay between and beyond the doors
  const sorted = [...doors].sort((p, q) => p.z - q.z);
  const bays = [];
  let from = -inner + 0.05;
  for (const door of sorted) { bays.push([from, door.z0 - 0.18]); from = door.z1 + 0.18; }
  bays.push([from, inner - 0.05]);
  const seatH = spec.floor + 0.45, depth = 0.46;
  for (const s of [-1, 1]) for (const [z0, z1] of bays) {
    if (z1 - z0 < 0.5) continue;
    const count = Math.max(1, Math.floor((z1 - z0) / 0.47));
    const pitch = (z1 - z0) / count;
    const xw = s * (iw - 0.02), xf = s * (iw - depth);
    if (simple) {
      b.with({ color: 'seat', glow: 0.3 }, () => {
        b.box(Math.min(xw, xf), seatH - 0.07, z0, Math.max(xw, xf), seatH, z1);
        b.box(Math.min(xw, xw - s * 0.08), seatH, z0, Math.max(xw, xw - s * 0.08), seatH + 0.55, z1);
      });
      continue;
    }
    b.with({ color: 'seatShell', glow: 0.26 }, () => {
      b.box(Math.min(xw, xf), spec.floor + 0.12, z0, Math.max(xw, xf + s * 0.06), seatH - 0.08, z1);      // the plinth (heaters behind a grille)
    });
    for (let i = 0; i < count; i++) {
      const za = z0 + i * pitch + 0.015, zb = z0 + (i + 1) * pitch - 0.015;
      b.with({ color: 'seat', glow: 0.32 }, () => {
        b.box(Math.min(xw, xf), seatH - 0.08, za, Math.max(xw, xf), seatH, zb);                              // cushion
        b.box(Math.min(xw, xw - s * 0.09), seatH + 0.04, za, Math.max(xw, xw - s * 0.09), seatH + 0.56, zb); // back
      });
    }
    // the screens at the bay ends next to the doors
    b.with({ color: 'seatShell', glow: 0.26 }, () => {
      for (const z of [z0, z1]) if (Math.abs(Math.abs(z) - inner) > 0.2) b.box(Math.min(xw, xf - s * 0.05), spec.floor + 0.2, z - 0.015, Math.max(xw, xf - s * 0.05), seatH + 0.75, z + 0.015);
    });
  }
  if (!simple) {
    // vertical poles at the door edges and mid-car, horizontal rails above the seats
    b.with({ color: 'pole', glow: 0.32 }, () => {
      for (const door of doors) for (const s of [-1, 1]) for (const z of [door.z0 - 0.12, door.z1 + 0.12]) b.tube(v3(s * (iw - depth - 0.05), seatH + 0.05, z), v3(s * (iw - depth - 0.05), spec.ceiling, z), 0.017, 8);
      for (const z of [-1.1, 1.1]) b.tube(v3(0, spec.floor, z), v3(0, spec.ceiling, z), 0.019, 8);
      for (const s of [-1, 1]) b.tube(v3(s * (iw - depth - 0.05), 1.98, -inner + 0.2), v3(s * (iw - depth - 0.05), 1.98, inner - 0.2), 0.016, 6);
    });
  }
  // ceiling with two LED strips; advert frames along the cant
  b.with({ color: 'ceiling', glow: 0.5 }, () => {
    b.quad(v3(-iw + 0.3, spec.ceiling, -inner), v3(iw - 0.3, spec.ceiling, -inner), v3(iw - 0.3, spec.ceiling, inner), v3(-iw + 0.3, spec.ceiling, inner), v3(0, -1, 0));
    for (const s of [-1, 1]) b.quad(v3(s * iw, spec.glassTop + 0.02, -inner), v3(s * iw, spec.glassTop + 0.02, inner), v3(s * (iw - 0.3), spec.ceiling, inner), v3(s * (iw - 0.3), spec.ceiling, -inner), v3(-s, -1, 0));
  });
  b.with({ color: 'led', glow: 5 }, () => {
    for (const s of [-1, 1]) b.quad(v3(s * 0.62, spec.ceiling - 0.01, -inner + 0.2), v3(s * 0.5, spec.ceiling - 0.01, -inner + 0.2), v3(s * 0.5, spec.ceiling - 0.01, inner - 0.2), v3(s * 0.62, spec.ceiling - 0.01, inner - 0.2), v3(0, -1, 0));
  });
  if (!simple) b.with({ glow: 0.9 }, () => {
    // advert cards in the cant panels: a few line-colour cards and pale ones between them
    for (const s of [-1, 1]) for (let i = 0; i < 6; i++) {
      const z = -inner + 0.6 + i * (2 * inner - 1.2) / 5;
      b.with({ color: i % 2 ? '#c9b48a' : '#8fb3c9', accent: i % 3 === 0 ? 1 : 0 }, () => {
        const xa = s * (iw - 0.04), xb = s * (iw - 0.2);
        b.quad(v3(xa, spec.glassTop + 0.05, z - 0.3), v3(xa, spec.glassTop + 0.05, z + 0.3), v3(xb, spec.ceiling - 0.03, z + 0.3), v3(xb, spec.ceiling - 0.03, z - 0.3), v3(-s, -1, 0));
      });
    }
  });
}

// ---- the ends -------------------------------------------------------------------------------------------------------------

/** The gangway end at `end` (+1 front, -1 rear): the last half metre of body, an end wall with the gangway opening, bellows. */
function gangwayEnd(b, spec, layout, level, end) {
  const { hz, hw, inner } = layout;
  const part = end > 0 ? 2 : 4;
  const za = end * inner, zb = end * hz;
  const [z0, z1] = [Math.min(za, zb), Math.max(za, zb)];
  const face = v3(0, 0, end);
  b.with({ part }, () => {
    // side walls of the end module: the same bands as the body
    for (const s of [-1, 1]) {
      const x = s * hw, f = v3(s, 0, 0);
      for (const [y0, y1, name, accent] of [[spec.skirt, spec.skirt + 0.1, 'skirt', 0], [spec.skirt + 0.1, 1.12, 'paint', 0], [1.12, 1.24, 'paint', 1], [1.24, spec.sill, 'paint', 0],
        [spec.sill, spec.band, 'band', 0], [spec.band, spec.eave, 'paint', 0]]) {
        b.with({ color: name === 'paint' ? hex(spec.paint) : name, accent }, () => b.quad(v3(x, y0, z0), v3(x, y0, z1), v3(x, y1, z1), v3(x, y1, z0), f));
      }
    }
    const outline = roofShell(b, spec, layout, level, z0, z1);
    // the end wall with the gangway opening (1.1 m wide, from the floor to 2.05 m)
    const wall = [[hw, spec.skirt], ...outline.slice(1), [-hw, spec.skirt]];
    const opening = level.openings ? [[[-0.55, spec.floor], [0.55, spec.floor], [0.55, 2.05], [-0.55, 2.05]]] : [];
    b.with({ color: hex(spec.paint) }, () => b.plane2D(wall, opening, (x, y) => v3(x, y, zb), face));
    // the bellows: a dark rubber frame from the end wall half way across the gap, with ribs
    const reach = spec.gap / 2 + 0.01;
    b.with({ color: 'bellows' }, () => {
      const zo = zb + end * reach;
      const X = 0.72, Y0 = spec.floor - 0.1, Y1 = 2.25;
      for (const [xa, ya, xb, yb, n] of [[-X, Y1, X, Y1, v3(0, 1, 0)], [-X, Y0, X, Y0, v3(0, -1, 0)], [X, Y0, X, Y1, v3(1, 0, 0)], [-X, Y0, -X, Y1, v3(-1, 0, 0)]]) {
        b.quad(v3(xa, ya, zb), v3(xb, yb, zb), v3(xb, yb, zo), v3(xa, ya, zo), n);
      }
      if (level.details) for (let i = 1; i <= 3; i++) {
        const z = zb + end * reach * i / 4;
        for (const s of [-1, 1]) b.box(Math.min(s * X, s * (X + 0.03)), Y0, z - 0.015, Math.max(s * X, s * (X + 0.03)), Y1, z + 0.015);
        b.box(-X, Y1, z - 0.015, X, Y1 + 0.03, z + 0.015);
      }
      // the gangway floor plate
      if (level.openings) b.quad(v3(-0.55, spec.floor, zb), v3(0.55, spec.floor, zb), v3(0.55, spec.floor, zo), v3(-0.55, spec.floor, zo), v3(0, 1, 0));
      // the inner face of the bellows (seen through the opening)
      if (level.openings) for (const [xa, ya, xb, yb, n] of [[-0.55, 2.05, 0.55, 2.05, v3(0, -1, 0)], [0.55, Y0, 0.55, 2.05, v3(-1, 0, 0)], [-0.55, Y0, -0.55, 2.05, v3(1, 0, 0)]]) {
        b.quad(v3(xa, ya, zb), v3(xb, yb, zb), v3(xb, yb, zo), v3(xa, ya, zo), n);
      }
    });
    // the semi-permanent coupler between the cars
    if (level.details) b.with({ color: 'coupler' }, () => b.box(-0.12, 0.5, Math.min(zb, zb + end * reach), 0.12, 0.66, Math.max(zb, zb + end * reach)));
    if (level.interior !== 'none') b.with({ color: 'lining', glow: 0.26 }, () => {
      // the inside of the end wall round the opening, and the floor and ceiling of the end module
      const zi = zb - end * 0.06;
      const iw = hw - 0.06;
      b.plane2D([[iw, spec.floor], [iw, spec.ceiling], [-iw, spec.ceiling], [-iw, spec.floor], [-0.55, spec.floor], [-0.55, 2.05], [0.55, 2.05], [0.55, spec.floor]], [],
        (x, y) => v3(x, y, zi), face.clone().negate());
      for (const s of [-1, 1]) b.quad(v3(s * iw, spec.floor, za), v3(s * iw, spec.floor, zi), v3(s * iw, spec.ceiling, zi), v3(s * iw, spec.ceiling, za), v3(-s, 0, 0));
      b.with({ color: 'floor', glow: 0.22 }, () => b.quad(v3(-iw, spec.floor, za), v3(iw, spec.floor, za), v3(iw, spec.floor, zi), v3(-iw, spec.floor, zi), v3(0, 1, 0)));
      b.with({ color: 'ceiling', glow: 0.5 }, () => b.quad(v3(-iw, spec.ceiling, za), v3(iw, spec.ceiling, za), v3(iw, spec.ceiling, zi), v3(-iw, spec.ceiling, zi), v3(0, -1, 0)));
      // the gangway's own inside: dark, lit faintly
      b.with({ color: 'bellows', glow: 0.1 }, () => {
        for (const [xa, xb, n] of [[0.55, 0.55, v3(-1, 0, 0)], [-0.55, -0.55, v3(1, 0, 0)]]) b.quad(v3(xa, spec.floor, zi), v3(xb, spec.floor, zb), v3(xb, 2.05, zb), v3(xa, 2.05, zi), n);
        b.quad(v3(-0.55, 2.05, zi), v3(0.55, 2.05, zi), v3(0.55, 2.05, zb), v3(-0.55, 2.05, zb), v3(0, -1, 0));
      });
    });
  });
}

/** How far back from the end the cab's front face sits at height y: a vertical nose, a raked windscreen, the display header. */
function cabRake(spec, y) {
  if (y <= 1.22) return 0;
  if (y <= 2.48) return (y - 1.22) / (2.48 - 1.22) * 0.3;
  return 0.3 + Math.min(1, (y - 2.48) / (spec.roof - 2.48)) * 0.16;
}

/** The cab at `end` (+1 front, -1 rear): the raked front, the windscreen, the display, head and tail lamps, the driver's desk. */
function cabEnd(b, spec, layout, level, end, glass) {
  const { hz, hw, inner } = layout;
  const part = end > 0 ? 1 : 3;
  const face = v3(0, 0, end);
  const zf = y => end * (hz - cabRake(spec, y));
  const za = end * inner;
  const ws = { x0: -hw + 0.14, x1: hw - 0.14, y0: 1.3, y1: 2.42 };
  if (glass) {
    glass.with({ color: 'glass', part }, () => glass.quad(v3(ws.x0, ws.y0, zf(ws.y0) + end * 0.005), v3(ws.x1, ws.y0, zf(ws.y0) + end * 0.005),
      v3(ws.x1, ws.y1, zf(ws.y1) + end * 0.005), v3(ws.x0, ws.y1, zf(ws.y1) + end * 0.005), face));
    return;
  }
  b.with({ part }, () => {
    // side walls of the cab: from the end of the shared body to the raked front, the bands as on the body
    for (const s of [-1, 1]) {
      const x = s * hw, f = v3(s, 0, 0);
      for (const [y0, y1, name, accent] of [[spec.skirt, spec.skirt + 0.1, 'skirt', 0], [spec.skirt + 0.1, 1.12, 'paint', 0], [1.12, 1.24, 'paint', 1], [1.24, spec.sill, 'paint', 0],
        [spec.sill, spec.band, 'band', 0], [spec.band, spec.eave, 'paint', 0]]) {
        b.with({ color: name === 'paint' ? hex(spec.paint) : name, accent }, () => {
          const pts = [[za, y0], [zf(y0), y0], ...(y0 < 1.22 && y1 > 1.22 ? [[zf(1.22), 1.22]] : []), [zf(y1), y1], [za, y1]];
          b.plane2D(pts, [], (z, y) => v3(x, y, z), f);
        });
      }
    }
    // the roof over the cab, ending at the raked header
    const outline = roofShell(b, spec, layout, level, za, ([, y]) => zf(y));
    // the front face in horizontal strips: nose (paint with the stripe and a dark lower apron), windscreen frame, header, roof cap
    const strip = (y0, y1, x0 = -hw, x1 = hw) => b.quad(v3(x0, y0, zf(y0)), v3(x1, y0, zf(y0)), v3(x1, y1, zf(y1)), v3(x0, y1, zf(y1)), face);
    b.with({ color: 'skirt' }, () => strip(spec.skirt, spec.skirt + 0.12));
    b.with({ color: hex(spec.paint) }, () => strip(spec.skirt + 0.12, 1.12));
    b.with({ color: hex(spec.paint), accent: 1 }, () => strip(1.12, 1.22));
    b.with({ color: 'band' }, () => {
      strip(1.22, ws.y0);
      strip(ws.y1, 2.48);
      strip(ws.y0, ws.y1, -hw, ws.x0);
      strip(ws.y0, ws.y1, ws.x1, hw);
      strip(2.48, spec.eave);
      if (level.details) b.box(-0.02, ws.y0, zf(ws.y0) + (end > 0 ? -0.02 : 0), 0.02, ws.y1, zf(ws.y0) + (end > 0 ? 0 : 0.02)); // the windscreen's centre wiper park
    });
    // the roof cap: the outline above the eave, raked
    b.with({ color: hex(spec.paint) }, () => {
      const cap = outline.filter(([, y]) => y >= spec.eave - 1e-6);
      b.plane2D(cap, [], (x, y) => v3(x, y, zf(y)), face);
    });
    if (!level.openings) b.with({ color: 'farWindow', glow: -0.5 }, () => b.quad(v3(ws.x0, ws.y0, zf(ws.y0) + end * 0.004), v3(ws.x1, ws.y0, zf(ws.y0) + end * 0.004),
      v3(ws.x1, ws.y1, zf(ws.y1) + end * 0.004), v3(ws.x0, ws.y1, zf(ws.y1) + end * 0.004), face));
    // the destination display in the header (lamp 6, the sign atlas row)
    b.with({ color: 'sign', lamp: 6 }, () => {
      const y0 = 2.5, y1 = 2.76, x = 0.95;
      const uv = [[0, 0], [1, 0], [1, 1], [0, 1]]; // x already runs left to right as seen from ahead of this end
      b.quad(v3(-x * end, y0, zf(y0) + end * 0.006), v3(x * end, y0, zf(y0) + end * 0.006), v3(x * end, y1, zf(y1) + end * 0.006), v3(-x * end, y1, zf(y1) + end * 0.006), face, uv);
    });
    // lamps: a head lamp pair and a tail lamp pair in each corner; the leading cab lights its heads, the trailing one its tails
    for (const s of [-1, 1]) {
      const z = end * (hz + 0.012);
      b.with({ color: 'band' }, () => b.box(Math.min(s * 0.55, s * 1.08), 0.86, Math.min(end * hz, z + end * 0.01), Math.max(s * 0.55, s * 1.08), 1.06, Math.max(end * hz, z + end * 0.01)));
      const lens = (xa, xb, lamp, name) => b.with({ color: name, lamp }, () => b.quad(v3(s * xa, 0.9, z + end * 0.012), v3(s * xb, 0.9, z + end * 0.012), v3(s * xb, 1.02, z + end * 0.012), v3(s * xa, 1.02, z + end * 0.012), face));
      lens(0.6, 0.84, end > 0 ? 1 : 0, 'head');
      lens(0.88, 1.04, end > 0 ? 0 : 2, 'tail');
    }
    // the anticlimber, the automatic coupler and a step
    b.with({ color: 'coupler' }, () => {
      b.box(-hw + 0.1, spec.skirt - 0.05, end > 0 ? hz - 0.05 : -hz - 0.1, hw - 0.1, spec.skirt + 0.1, end > 0 ? hz + 0.1 : -hz + 0.05);
      if (level.details) b.box(-0.16, 0.46, end > 0 ? hz : -hz - 0.32, 0.16, 0.66, end > 0 ? hz + 0.32 : -hz);
    });
    if (level.interior !== 'none') {
      // the cab inside: a lining behind the front, the desk, a seat, the back wall with a door to the saloon
      const iw = hw - 0.06;
      b.with({ color: 'dash', glow: 0.12 }, () => {
        b.box(-iw, spec.floor, end > 0 ? hz - 0.75 : -hz + 0.25, iw, 1.28, end > 0 ? hz - 0.25 : -hz + 0.75);
        if (level.interior === 'full') b.block(0.5, spec.floor + 0.25, end * (hz - 1.15), 0.48, 0.5, 0.48);
        if (level.interior === 'full') b.block(0.5, spec.floor + 0.8, end * (hz - 1.42), 0.46, 0.65, 0.08);
      });
      // the inside of the cab shell: side linings, the front below and above the windscreen, the ceiling
      b.with({ color: 'dash', glow: 0.1 }, () => {
        const zi = y => zf(y) - end * 0.05;
        for (const s of [-1, 1]) b.plane2D([[za, spec.floor], [zi(spec.floor), spec.floor], [zi(1.22), 1.22], [zi(spec.ceiling), spec.ceiling], [za, spec.ceiling]], [],
          (z, y) => v3(s * iw, y, z), v3(-s, 0, 0));
        const inside = (y0, y1) => b.quad(v3(-iw, y0, zi(y0)), v3(iw, y0, zi(y0)), v3(iw, y1, zi(y1)), v3(-iw, y1, zi(y1)), face.clone().negate());
        inside(1.22, ws.y0); inside(ws.y1, spec.ceiling);
        for (const [x0, x1] of [[-iw, ws.x0], [ws.x1, iw]]) b.quad(v3(x0, ws.y0, zi(ws.y0)), v3(x1, ws.y0, zi(ws.y0)), v3(x1, ws.y1, zi(ws.y1)), v3(x0, ws.y1, zi(ws.y1)), face.clone().negate());
        b.quad(v3(-iw, spec.ceiling, za), v3(iw, spec.ceiling, za), v3(iw, spec.ceiling, zi(spec.ceiling)), v3(-iw, spec.ceiling, zi(spec.ceiling)), v3(0, -1, 0));
        b.quad(v3(-iw, spec.floor, za), v3(iw, spec.floor, za), v3(iw, spec.floor, zi(spec.floor)), v3(-iw, spec.floor, zi(spec.floor)), v3(0, 1, 0));
      });
      b.with({ color: 'lining', glow: 0.26 }, () => {
        const zb = za + end * 0.02;
        b.plane2D([[iw, spec.floor], [iw, spec.ceiling], [-iw, spec.ceiling], [-iw, spec.floor], [-0.35, spec.floor], [-0.35, 2.0], [0.35, 2.0], [0.35, spec.floor]], [],
          (x, y) => v3(x, y, zb), face.clone().negate());
        b.with({ color: 'dash', glow: 0.1 }, () => b.quad(v3(-0.35, spec.floor, zb + end * 0.01), v3(0.35, spec.floor, zb + end * 0.01), v3(0.35, 2.0, zb + end * 0.01), v3(-0.35, 2.0, zb + end * 0.01), face.clone().negate()));
      });
    }
  });
}

/** The pantograph (part 5): a single-arm frame on insulators, raised to the contact wire. */
function pantograph(b, spec, level) {
  const { z, head } = spec.pantograph;
  const y0 = spec.roof;
  b.with({ part: 5 }, () => {
    b.with({ color: 'insulator' }, () => {
      for (const [x, dz] of [[-0.45, -0.55], [0.45, -0.55], [-0.45, 0.55], [0.45, 0.55]]) b.tube(v3(x, y0, z + dz), v3(x, y0 + 0.2, z + dz), 0.05, level.details ? 8 : 4);
    });
    b.with({ color: 'panto' }, () => {
      b.box(-0.55, y0 + 0.2, z - 0.65, 0.55, y0 + 0.26, z + 0.65);
      const hinge = v3(0, y0 + 0.3, z - 0.45), knee = v3(0, y0 + 0.62 + (head - y0 - 0.9) * 0.35, z + 0.95), top = v3(0, head - 0.06, z - 0.05);
      const seg = level.details ? 8 : 4;
      for (const s of [-1, 1]) b.tube(v3(s * 0.32, hinge.y, hinge.z), v3(s * 0.05, knee.y, knee.z), 0.035, seg);
      b.tube(knee, top, 0.03, seg);
      if (level.details) b.tube(v3(0, y0 + 0.28, z + 0.3), v3(0, knee.y - 0.05, knee.z - 0.1), 0.015, 6); // the lower guide rod
      // the head: two collector strips with drooping horns
      for (const dz of [-0.14, 0.14]) {
        b.box(-0.62, head - 0.04, z - 0.05 + dz - 0.025, 0.62, head, z - 0.05 + dz + 0.025);
        if (level.details) for (const s of [-1, 1]) b.tube(v3(s * 0.62, head - 0.02, z - 0.05 + dz), v3(s * 0.86, head - 0.2, z - 0.05 + dz), 0.015, 5);
      }
      b.box(-0.06, head - 0.12, z - 0.24, 0.06, head - 0.04, z + 0.14);
    });
  });
}

/** The glass: side windows, door panes (they slide with the leaves), the windscreens of both cab versions, the contact shadow. */
function glassOf(spec, layout, { shadow = true } = {}) {
  const g = new TrainMeshBuilder();
  const { hw, windows } = layout;
  g.with({ color: 'glass' }, () => {
    for (const s of [-1, 1]) for (const [z0, z1] of windows) {
      const x = s * (hw - 0.012);
      g.quad(v3(x, spec.glassBottom, z0), v3(x, spec.glassBottom, z1), v3(x, spec.glassTop, z1), v3(x, spec.glassTop, z0), v3(s, 0, 0));
    }
  });
  for (const s of [-1, 1]) doorLeaves(null, spec, layout, s, LEVELS[0], g);
  for (const end of [1, -1]) cabEnd(null, spec, layout, LEVELS[0], end, g);
  if (shadow) contactShadow(g, layout, 1);
  return g.geometry();
}

/** A soft dark rectangle on the track bed under the car (busShade = 1 + alpha: an opaque-ish core fading out at the edge). */
export function contactShadow(g, layout, strength = 1, y = 0.02) {
  const { hw, hz } = layout;
  const core = [hw - 0.3, hz - 0.5], edge = [hw + 0.25, hz + 0.3];
  const inner = 1 + 0.55 * strength, outer = 1.0001;
  const up = v3(0, 1, 0);
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const saved = g.style;
  g.style = { ...NONE_STYLE, ...saved, color: colour('band'), shade: inner, glow: 0, lamp: 0, accent: 0 };
  const push = (p, shade) => { g.style.shade = shade; g.vertex(p, up); };
  const c = ring.map(([sx, sz]) => v3(sx * core[0], y, sz * core[1]));
  push(c[0], inner); push(c[2], inner); push(c[1], inner); push(c[0], inner); push(c[3], inner); push(c[2], inner);
  for (let i = 0; i < 4; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % 4];
    const a = v3(ax * core[0], y, az * core[1]), b = v3(bx * core[0], y, bz * core[1]);
    const cc = v3(bx * edge[0], y, bz * edge[1]), d = v3(ax * edge[0], y, az * edge[1]);
    // wound to face up (counter-clockwise seen from above)
    const flip = new THREE.Vector3().crossVectors(b.clone().sub(a), cc.clone().sub(a)).y < 0;
    if (!flip) { push(a, inner); push(b, inner); push(cc, outer); push(a, inner); push(cc, outer); push(d, outer); }
    else { push(a, inner); push(cc, outer); push(b, inner); push(a, inner); push(d, outer); push(cc, outer); }
  }
  g.style = saved;
}

/**
 * Builds the car's levels of detail: [{ body, glass }] for LOD 0..3 (LOD 0 and 1 share their glass; LOD 2 and 3 have opaque
 * windows that glow at night, no glass, and carry the contact shadow in the body, drawn dithered).
 */
export function buildMetroCar(spec = METRO_CAR_12M) {
  const layout = trainLayout(spec);
  const make = index => {
    const level = LEVELS[index];
    const b = new TrainMeshBuilder();
    b.level = level;
    for (const side of [-1, 1]) sideWall(b, spec, layout, side, level);
    roof(b, spec, layout, level);
    underframe(b, spec, layout, level);
    for (const z of spec.bogies) bogie(b, spec, level, z);
    interior(b, spec, layout, level);
    for (const end of [1, -1]) { gangwayEnd(b, spec, layout, level, end); cabEnd(b, spec, layout, level, end, null); }
    pantograph(b, spec, level);
    if (!level.glass) contactShadow(b, layout, 0.8);
    return b.geometry();
  };
  const glass = glassOf(spec, layout);
  const lods = LEVELS.map((level, index) => ({ body: make(index), glass: level.glass ? glass : null }));
  lods.layout = layout;
  lods.spec = spec;
  return lods;
}

/** Triangles per level (body + glass), for budgets and reports. */
export function trainTriangles(lods) {
  return lods.map(({ body, glass }) => body.attributes.position.count / 3 + (glass ? glass.attributes.position.count / 3 : 0));
}
