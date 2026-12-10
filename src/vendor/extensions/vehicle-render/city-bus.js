// A modern low-floor city bus, built in code at real size: no file to load, no licence to track, and every level of detail comes
// from the same measurements. The design is generic (a boxy two-axle 12 m body, flush black window band, rams-horn mirrors,
// two double-leaf plug doors on the kerb side, a raised rear saloon over the engine); it copies no maker's bus.
//
//   const lods = buildCityBus(CITY_BUS_12M);            // [{ body, glass }, ...] for LOD 0..3, plus lods.cutaway (no roof)
//
// Frame: the origin is on the ground under the middle of the bus, +Z is forward, +X is the bus's left. `kerbSide` -1 puts the doors
// on the right (traffic on the right). Geometry is non-indexed and carries the attributes bus-fleet.js reads:
//   color      vertex colour (linear), the look of every part, so one material draws the whole bus
//   busAccent  1 where the per-bus accent (a route colour) replaces the vertex colour
//   busGlow    interior light: > 0 lights the surface's own colour, < 0 a warm window glow (far levels' opaque windows)
//   busLamp    lamp channel: 1 head, 2 tail+brake, 3 brake only, 4 amber marker, 5 daytime running strip, 6 destination display
//   busDoor    (x, z) a door leaf's fully open offset (out, then along the body)
//   busHub     (1, y, z) for a wheel vertex: the axle it turns about
//   busShade   glass only: 1 + alpha on the soft contact shadow under the bus
import * as THREE from 'three';

export const CITY_BUS_12M = Object.freeze({
  id: 'city_bus_12m',
  length: 12.0, width: 2.55, height: 3.1,
  skirt: 0.28,          // bottom of the body panels
  sill: 1.06,           // bottom of the black window band
  band: 2.44,           // top of the window band, start of the roof shoulder
  roof: 2.98,           // roof at the centre line
  floor: 0.34, rearFloor: 0.74, rearStep: -1.6, // low floor ahead of the step, raised saloon over the engine behind it
  wheelRadius: 0.48, tyreWidth: 0.3, archRadius: 0.55,
  axles: [3.25, -2.65], // front and rear axle (z): 5.9 m wheelbase, 2.75 m front and 3.35 m rear overhang
  doors: [{ z: 4.7, width: 1.2 }, { z: 0.35, width: 1.2 }],
  kerbSide: -1,
  headlamp: [0.95, 0.66, 6.04], // one headlamp's centre (mirrored in x), for light pools
  paint: '#e6e9e7',
});

const hex = value => new THREE.Color(value);
const C = {
  paint: null, roof: '#eef0ee', band: '#0b0d0f', skirt: '#30353a', bumper: '#222528', lining: '#aab1b7', floor: '#474c52', nosing: '#d2a72a',
  fabric: '#2b3a58', shell: '#46536a', pole: '#e0b31c', rail: '#b8bdc2', ceiling: '#d3d6d8', led: '#f4f6ff', tyre: '#1a1b1d', rim: '#a5abb1',
  hub: '#575c62', liner: '#121314', housing: '#17191c', head: '#e9eef3', tail: '#6e0d0d', amber: '#b86c0c', sign: '#040404', plate: '#e8e8e0',
  mirror: '#111213', dash: '#1f2226', glass: '#1d2b34', farWindow: '#1f2a33', grille: '#15171a', vent: '#2b3035',
};
const colors = {};
const color = name => (colors[name] ??= hex(C[name]));

const WELL = 0.74; // how far in from the body side the wheel arch liners reach (past the rear twin's inner tyre)
const NONE = Object.freeze({ color: null, accent: 0, glow: 0, lamp: 0, door: [0, 0], hub: null, shade: 0 });
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);
const _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3(), _n = new THREE.Vector3();

/** Collects triangles with the bus attributes; `with(style, fn)` scopes the colour and flags of what `fn` adds. */
export class BusMeshBuilder {
  constructor() {
    this.a = { position: [], normal: [], color: [], uv: [], busAccent: [], busGlow: [], busLamp: [], busDoor: [], busHub: [], busShade: [] };
    this.style = { ...NONE, color: color('paint') };
  }

  with(style, fn) {
    const previous = this.style;
    this.style = { ...previous, ...style, color: typeof style.color === 'string' ? (C[style.color] ? color(style.color) : hex(style.color)) : style.color ?? previous.color };
    fn();
    this.style = previous;
  }

  get triangles() { return this.a.position.length / 9; }

  vertex(p, n, uv = [0, 0]) {
    const { a, style: s } = this;
    a.position.push(p.x, p.y, p.z);
    a.normal.push(n.x, n.y, n.z);
    a.color.push(s.color.r, s.color.g, s.color.b);
    a.uv.push(uv[0], uv[1]);
    a.busAccent.push(s.accent);
    a.busGlow.push(s.glow);
    a.busLamp.push(s.lamp);
    a.busDoor.push(s.door[0], s.door[1]);
    if (s.hub) a.busHub.push(1, s.hub[0], s.hub[1]); else a.busHub.push(0, 0, 0);
    a.busShade.push(s.shade);
  }

  /** A flat triangle; with `facing` it is wound so its front faces that way. */
  tri(p0, p1, p2, facing, uv0, uv1, uv2) {
    _e1.subVectors(p1, p0); _e2.subVectors(p2, p0);
    const n = _n.crossVectors(_e1, _e2);
    if (n.lengthSq() < 1e-14) return;
    n.normalize();
    if (facing && n.dot(facing) < 0) { [p1, p2] = [p2, p1]; [uv1, uv2] = [uv2, uv1]; n.negate(); }
    const normal = n.clone();
    this.vertex(p0, normal, uv0); this.vertex(p1, normal, uv1); this.vertex(p2, normal, uv2);
  }

  /** A smooth triangle (per-vertex normals), wound to face the mean normal. */
  triSmooth(p0, p1, p2, n0, n1, n2) {
    _e1.subVectors(p1, p0); _e2.subVectors(p2, p0);
    const n = _n.crossVectors(_e1, _e2);
    if (n.lengthSq() < 1e-14) return;
    if (n.dot(_e1.copy(n0).add(n1).add(n2)) < 0) { [p1, p2] = [p2, p1]; [n1, n2] = [n2, n1]; }
    this.vertex(p0, n0); this.vertex(p1, n1); this.vertex(p2, n2);
  }

  quad(p0, p1, p2, p3, facing, uvs) {
    this.tri(p0, p1, p2, facing, uvs?.[0], uvs?.[1], uvs?.[2]);
    this.tri(p0, p2, p3, facing, uvs?.[0], uvs?.[2], uvs?.[3]);
  }

  /** Axis-aligned box; `skip` names faces to leave out ('px', 'nx', 'py', 'ny', 'pz', 'nz'). */
  box(x0, y0, z0, x1, y1, z1, skip = '') {
    const P = (x, y, z) => v3(x, y, z);
    if (!skip.includes('px')) this.quad(P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1), v3(1, 0, 0));
    if (!skip.includes('nx')) this.quad(P(x0, y0, z0), P(x0, y1, z0), P(x0, y1, z1), P(x0, y0, z1), v3(-1, 0, 0));
    if (!skip.includes('py')) this.quad(P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1), v3(0, 1, 0));
    if (!skip.includes('ny')) this.quad(P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1), v3(0, -1, 0));
    if (!skip.includes('pz')) this.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), v3(0, 0, 1));
    if (!skip.includes('nz')) this.quad(P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0), v3(0, 0, -1));
  }

  /** A box centred on (cx, cy, cz). */
  block(cx, cy, cz, sx, sy, sz, skip) { this.box(cx - sx / 2, cy - sy / 2, cz - sz / 2, cx + sx / 2, cy + sy / 2, cz + sz / 2, skip); }

  /** A round bar from a to b (no caps). */
  tube(a, b, radius, segments = 8) {
    const axis = _e1.subVectors(b, a).clone();
    const helper = Math.abs(axis.y) < 0.9 * axis.length() ? v3(0, 1, 0) : v3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(axis, helper).normalize();
    const w = new THREE.Vector3().crossVectors(axis, u).normalize();
    const ring = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments * Math.PI * 2;
      ring.push(u.clone().multiplyScalar(Math.cos(t)).addScaledVector(w, Math.sin(t)));
    }
    for (let i = 0; i < segments; i++) {
      const n0 = ring[i], n1 = ring[i + 1];
      const a0 = a.clone().addScaledVector(n0, radius), a1 = a.clone().addScaledVector(n1, radius);
      const b0 = b.clone().addScaledVector(n0, radius), b1 = b.clone().addScaledVector(n1, radius);
      this.triSmooth(a0, a1, b1, n0, n1, n1);
      this.triSmooth(a0, b1, b0, n0, n1, n0);
    }
  }

  /** A flat polygon with holes, drawn in a plane: `map(u, v)` places 2D points, `facing` is the side it shows. */
  plane2D(contour, holes, map, facing, uvOf) {
    const points = [contour, ...holes].flat();
    const faces = THREE.ShapeUtils.triangulateShape(contour.map(([u, v]) => new THREE.Vector2(u, v)), holes.map(hole => hole.map(([u, v]) => new THREE.Vector2(u, v))));
    const world = points.map(([u, v]) => map(u, v));
    for (const [i, j, k] of faces) this.tri(world[i], world[j], world[k], facing, uvOf?.(points[i]), uvOf?.(points[j]), uvOf?.(points[k]));
  }

  /** The walls of the openings in a panel (window rubbers, door jambs, arch liners): from `outer(u, v)` to `inner(u, v)`. */
  reveal(loop, outer, inner, closed = true) {
    const n = loop.length;
    // the reveal faces into the opening: away from the loop's centre
    let cu = 0, cv = 0;
    for (const [u, v] of loop) { cu += u / n; cv += v / n; }
    const centre = outer(cu, cv);
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const [u0, v0] = loop[i], [u1, v1] = loop[(i + 1) % n];
      const a = outer(u0, v0), b = outer(u1, v1), c = inner(u1, v1), d = inner(u0, v0);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      this.quad(a, b, c, d, centre.clone().sub(mid));
    }
  }

  /**
   * A body of revolution about the x axis (a tyre, a rim): `profile` is [[radius, x], ...] in order, `inside` = [radius, x] a point
   * inside the solid: every segment's normal faces away from it.
   */
  lathe(cx, cy, cz, profile, segments, inside = [0, 0]) {
    const segmentNormals = [];
    for (let i = 0; i < profile.length - 1; i++) {
      const [r0, x0] = profile[i], [r1, x1] = profile[i + 1];
      let nr = -(x1 - x0), nx = r1 - r0;
      const length = Math.hypot(nr, nx) || 1;
      nr /= length; nx /= length;
      if (nr * ((r0 + r1) / 2 - inside[0]) + nx * ((x0 + x1) / 2 - inside[1]) < 0) { nr = -nr; nx = -nx; }
      segmentNormals.push([nr, nx]);
    }
    const normals = profile.map((_, i) => {
      const a = segmentNormals[Math.max(0, i - 1)], b = segmentNormals[Math.min(segmentNormals.length - 1, i)];
      // a sharp corner (> 50 degrees) keeps the segment's own normal on each side
      return a[0] * b[0] + a[1] * b[1] > 0.64 ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null;
    });
    const at = (r, x, t) => v3(cx + x, cy + r * Math.cos(t), cz + r * Math.sin(t));
    const normal = ([nr, nx], t) => v3(nx, nr * Math.cos(t), nr * Math.sin(t)).normalize();
    for (let s = 0; s < segments; s++) {
      const t0 = s / segments * Math.PI * 2, t1 = (s + 1) / segments * Math.PI * 2;
      for (let i = 0; i < profile.length - 1; i++) {
        const [r0, x0] = profile[i], [r1, x1] = profile[i + 1];
        const n0 = normals[i] ?? segmentNormals[i], n1 = normals[i + 1] ?? segmentNormals[i];
        const a = at(r0, x0, t0), b = at(r0, x0, t1), c = at(r1, x1, t1), d = at(r1, x1, t0);
        const na = normal(n0, t0), nb = normal(n0, t1), nc = normal(n1, t1), nd = normal(n1, t0);
        this.triSmooth(a, b, c, na, nb, nc);
        this.triSmooth(a, c, d, na, nc, nd);
      }
    }
  }

  geometry() {
    const geometry = new THREE.BufferGeometry();
    const { a } = this;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(a.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(a.normal, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(a.color, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(a.uv, 2));
    geometry.setAttribute('busAccent', new THREE.Float32BufferAttribute(a.busAccent, 1));
    geometry.setAttribute('busGlow', new THREE.Float32BufferAttribute(a.busGlow, 1));
    geometry.setAttribute('busLamp', new THREE.Float32BufferAttribute(a.busLamp, 1));
    geometry.setAttribute('busDoor', new THREE.Float32BufferAttribute(a.busDoor, 2));
    geometry.setAttribute('busHub', new THREE.Float32BufferAttribute(a.busHub, 3));
    geometry.setAttribute('busShade', new THREE.Float32BufferAttribute(a.busShade, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

// ---- layout ---------------------------------------------------------------------------------------------------------------

/** Where the windows, doors and arches are, from the spec: everything the levels of detail share. */
export function busLayout(spec = CITY_BUS_12M) {
  const L = spec.length, hz = L / 2, hw = spec.width / 2;
  const doors = spec.doors.map(door => ({ z0: door.z - door.width / 2, z1: door.z + door.width / 2, z: door.z, width: door.width }));
  const inDoor = (z0, z1) => doors.some(door => z1 > door.z0 - 0.05 && z0 < door.z1 + 0.05);
  // window bays: ~1.35 m apart, 8 cm pillars, broken by the doors on the kerb side; the driver's side window runs to the front corner
  const bays = side => {
    const list = [];
    const ends = [-hz + 0.25, hz - 0.15];
    const stops = side === spec.kerbSide ? [...doors].sort((p, q) => p.z - q.z).flatMap(door => [door.z0 - 0.1, door.z1 + 0.1]) : [];
    const spans = [];
    let from = ends[0];
    for (let i = 0; i < stops.length; i += 2) {
      const [a, b] = [stops[i], stops[i + 1]].sort((p, q) => p - q);
      spans.push([from, a]); from = b;
    }
    spans.sort((p, q) => p[0] - q[0]);
    spans.push([from, ends[1]]);
    for (const [a, b] of spans) {
      const length = b - a;
      if (length < 0.3) continue;
      const count = Math.max(1, Math.round(length / 1.38));
      const step = length / count;
      for (let i = 0; i < count; i++) list.push([a + i * step + (i ? 0.04 : 0), a + (i + 1) * step - (i < count - 1 ? 0.04 : 0)]);
    }
    return list;
  };
  return {
    L, hz, hw, doors, inDoor,
    windows: { [spec.kerbSide]: bays(spec.kerbSide), [-spec.kerbSide]: bays(-spec.kerbSide) },
    glassBottom: spec.sill + 0.05, glassTop: spec.band - 0.05,
    windscreen: { x: hw - 0.1, y0: 0.98, y1: spec.band - 0.05 },
    rearWindow: { x: hw - 0.3, y0: 1.82, y1: spec.band - 0.06 },
    doorTop: spec.band - 0.07,
  };
}

// ---- the body -------------------------------------------------------------------------------------------------------------

const LEVELS = [
  { wheel: 24, arc: 5, interior: 'full', openings: true, mirrors: 'full', glass: true, details: true },
  { wheel: 16, arc: 3, interior: 'simple', openings: true, mirrors: 'simple', glass: true, details: true },
  { wheel: 10, arc: 2, interior: 'none', openings: false, mirrors: 'simple', glass: false, details: false },
  { wheel: 8, arc: 1, interior: 'none', openings: false, mirrors: 'none', glass: false, details: false, far: true },
];

/** One side wall (x = side * hw): the painted lower panel with arch and door notches, the black window band with its openings. */
function sideWall(b, spec, layout, side, level) {
  const { hz, hw, doors } = layout;
  const x = side * hw;
  const kerb = side === spec.kerbSide;
  const facing = v3(side, 0, 0);
  const at = inset => (z, y) => v3(side * (hw - inset), y, z);
  const outer = at(0), inner = at(0.05);
  const archR = spec.archRadius, hubY = spec.wheelRadius;
  // lower panel outline (z, y), walked along the bottom from the back: arches and door notches cut up into it
  const notches = [
    ...spec.axles.map(z => ({ z0: z - archR, z1: z + archR, arch: z })),
    ...(kerb ? doors.map(door => ({ z0: door.z0, z1: door.z1, door: true })) : []),
  ].sort((p, q) => p.z0 - q.z0);
  const bottom = [[-hz, spec.skirt]];
  for (const notch of notches) {
    if (notch.arch !== undefined) {
      const lift = Math.sqrt(Math.max(0, archR * archR - (spec.skirt - hubY) ** 2));
      bottom.push([notch.arch - lift, spec.skirt]);
      const steps = level.arc * 3 + 2;
      const a0 = Math.atan2(spec.skirt - hubY, -lift), a1 = Math.atan2(spec.skirt - hubY, lift);
      // over the top of the arch: from the back (angle near pi) to the front (angle near 0)
      for (let i = 1; i < steps; i++) {
        const t = (a0 < 0 ? a0 + 2 * Math.PI : a0) + ((a1) - (a0 < 0 ? a0 + 2 * Math.PI : a0)) * (i / steps);
        bottom.push([notch.arch + Math.cos(t) * archR, hubY + Math.sin(t) * archR]);
      }
      bottom.push([notch.arch + lift, spec.skirt]);
    } else {
      bottom.push([notch.z0, spec.skirt], [notch.z0, spec.sill], [notch.z1, spec.sill], [notch.z1, spec.skirt]);
    }
  }
  bottom.push([hz, spec.skirt]);
  const lowerContour = [...bottom, [hz, spec.sill], [-hz, spec.sill]];
  const stripe = [0.8, 0.95];
  // the panel in three horizontal bands (skirt rubbing strip, paint, accent stripe, paint) by clipping the contour per band
  const bands = [[spec.skirt, 0.4, 'skirt', 0], [0.4, stripe[0], 'paint', 0], [stripe[0], stripe[1], 'paint', 1], [stripe[1], spec.sill, 'paint', 0]];
  for (const [y0, y1, name, accent] of bands) {
    const clipped = clipBand(lowerContour, y0, y1);
    for (const polygon of clipped) {
      b.with({ color: name === 'paint' ? hex(spec.paint) : name, accent }, () => b.plane2D(polygon, [], (z, y) => outer(z, y), facing));
    }
  }
  if (level.openings) {
    // the back of the panel (the saloon's lining) and the arch liners
    b.with({ color: 'lining', glow: 0.28 }, () => b.plane2D(lowerContour, [], inner, facing.clone().negate()));
    for (const notch of notches) {
      if (notch.arch !== undefined) b.with({ color: 'liner' }, () => {
        const arc = lowerContour.filter(([z, y]) => z > notch.z0 - 1e-6 && z < notch.z1 + 1e-6 && y > spec.skirt + 1e-6);
        // liner: from the outer face in to the wheel's inner side
        for (let i = 0; i < arc.length - 1; i++) {
          const [z0, y0] = arc[i], [z1, y1] = arc[i + 1];
          const p = [v3(x, y0, z0), v3(x, y1, z1), v3(side * (hw - WELL), y1, z1), v3(side * (hw - WELL), y0, z0)];
          b.quad(...p, v3(0, hubY - (y0 + y1) / 2, notch.arch - (z0 + z1) / 2));
        }
      });
    }
  } else {
    // far levels: the arches are dark wells under a closed body
    b.with({ color: 'liner' }, () => {
      const xw = side * (hw - 0.3);
      for (const z of spec.axles) b.quad(v3(xw, spec.skirt, z - archR), v3(xw, spec.skirt, z + archR), v3(xw, hubY + archR, z + archR), v3(xw, hubY + archR, z - archR), facing);
    });
  }
  // the window band: black, with the glass openings (and a door notch on the kerb side)
  const windows = layout.windows[side];
  const bandTop = spec.band;
  const doorTop = layout.doorTop;
  const cuts = [
    ...(level.openings ? windows.map(([z0, z1]) => [z0, z1, layout.glassBottom, layout.glassTop]) : []),
    ...(kerb ? doors.map(door => [door.z0, door.z1, spec.sill - 1, doorTop]) : []),
  ];
  const holes = level.openings ? windows.map(([z0, z1]) => [[z0, layout.glassBottom], [z1, layout.glassBottom], [z1, layout.glassTop], [z0, layout.glassTop]]) : [];
  // the band as rectangles round its openings (a triangulation with holes beside the door notches left stray triangles)
  const panel = (map, face) => {
    for (const [z0, z1, y0, y1] of panelRects(-hz, hz, spec.sill, bandTop, cuts)) b.quad(map(z0, y0), map(z1, y0), map(z1, y1), map(z0, y1), face);
  };
  b.with({ color: 'band' }, () => panel(outer, facing));
  if (level.openings) {
    b.with({ color: 'lining', glow: 0.24 }, () => panel(inner, facing.clone().negate()));
    b.with({ color: 'band' }, () => {
      for (const hole of holes) b.reveal(hole, outer, inner);
      if (kerb) for (const door of doors) b.reveal([[door.z0, spec.skirt], [door.z0, doorTop], [door.z1, doorTop], [door.z1, spec.skirt]], outer, inner, false);
    });
    // the door sills: a yellow nosing at the edge of the low floor
    if (kerb) b.with({ color: 'nosing', glow: 0.3 }, () => {
      for (const door of doors) b.box(Math.min(side * (hw - 0.05), side * hw), spec.floor - 0.04, door.z0, Math.max(side * (hw - 0.05), side * hw), spec.floor, door.z1, 'ny');
    });
  } else {
    // opaque far windows: dark panes that glow warm when the saloon is lit
    b.with({ color: 'farWindow', glow: -0.9 }, () => {
      for (const [z0, z1] of windows) b.quad(v3(x + side * 0.004, layout.glassBottom, z0), v3(x + side * 0.004, layout.glassBottom, z1), v3(x + side * 0.004, layout.glassTop, z1), v3(x + side * 0.004, layout.glassTop, z0), facing);
    });
  }
}

/**
 * A rectangle [z0, z1] x [y0, y1] minus axis-aligned cut-outs [z0, z1, y0, y1], as rectangles: split at every cut edge along z,
 * then each column is the free y spans between the cuts it crosses (neighbouring columns with the same spans are merged).
 */
export function panelRects(z0, z1, y0, y1, cuts) {
  const zs = [...new Set([z0, z1, ...cuts.flatMap(c => [c[0], c[1]]).filter(z => z > z0 && z < z1)])].sort((a, b) => a - b);
  const columns = [];
  for (let i = 0; i + 1 < zs.length; i++) {
    const za = zs[i], zb = zs[i + 1], mid = (za + zb) / 2;
    const blocked = cuts.filter(c => c[0] < mid && c[1] > mid).map(c => [Math.max(y0, c[2]), Math.min(y1, c[3])]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
    const free = [];
    let y = y0;
    for (const [a, b] of blocked) { if (a > y + 1e-6) free.push([y, a]); y = Math.max(y, b); }
    if (y1 > y + 1e-6) free.push([y, y1]);
    const last = columns.at(-1);
    if (last && last.zb === za && JSON.stringify(last.free) === JSON.stringify(free)) last.zb = zb;
    else columns.push({ za, zb, free });
  }
  return columns.flatMap(({ za, zb, free }) => free.map(([a, b]) => [za, zb, a, b]));
}

/** Clips a simple polygon to the horizontal band y0 <= y <= y1 (Sutherland-Hodgman twice); returns [] or [polygon]. */
function clipBand(polygon, y0, y1) {
  const clip = (points, keep, cross) => {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      const ina = keep(a), inb = keep(b);
      if (ina) out.push(a);
      if (ina !== inb) out.push(cross(a, b));
    }
    return out;
  };
  const at = y => (a, b) => [a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y];
  let points = clip(polygon, p => p[1] >= y0 - 1e-9, at(y0));
  points = clip(points, p => p[1] <= y1 + 1e-9, at(y1));
  return points.length >= 3 ? [points] : [];
}

/** The roof: rounded shoulders swept the length of the bus, end caps, the roof pods. */
function roof(b, spec, layout, level, { withRoof = true } = {}) {
  const { hz, hw } = layout;
  const radius = 0.3;
  const profile = [[hw, spec.band]];
  const arc = Math.max(1, level.arc);
  profile.push([hw, spec.roof - radius]);
  for (let i = 1; i <= arc; i++) {
    const t = i / arc * Math.PI / 2;
    profile.push([hw - radius + Math.cos(t) * radius, spec.roof - radius + Math.sin(t) * radius]);
  }
  const full = [...profile, ...profile.slice().reverse().map(([x, y]) => [-x, y])];
  const normalOf = i => {
    const [x, y] = full[i];
    if (Math.abs(x) >= hw - 1e-6) return v3(Math.sign(x), 0, 0);
    if (Math.abs(x) <= hw - radius + 1e-6) return v3(0, 1, 0);
    return v3(x - Math.sign(x) * (hw - radius), y - (spec.roof - radius), 0).normalize();
  };
  if (withRoof) b.with({ color: 'roof' }, () => {
    for (let i = 0; i < full.length - 1; i++) {
      const [x0, y0] = full[i], [x1, y1] = full[i + 1];
      if (Math.abs(x0 - x1) < 1e-6 && Math.abs(y0 - y1) < 1e-6) continue;
      const n0 = normalOf(i), n1 = normalOf(i + 1);
      const a = v3(x0, y0, -hz), bq = v3(x1, y1, -hz), c = v3(x1, y1, hz), d = v3(x0, y0, hz);
      // the lowest strip (band to shoulder) carries the paint, not the roof white
      b.triSmooth(a, bq, c, n0, n1, n1);
      b.triSmooth(a, c, d, n0, n1, n0);
    }
  });
  // end caps: the front one is the black display surround, the rear one paint
  const cap = full.map(([x, y]) => [x, y]);
  b.with({ color: 'band' }, () => b.plane2D(cap, [], (x, y) => v3(x, y, hz), v3(0, 0, 1)));
  b.with({ color: hex(spec.paint) }, () => b.plane2D(cap, [], (x, y) => v3(x, y, -hz), v3(0, 0, -1)));
  if (!withRoof) return;
  // roof pods: the air-conditioning unit over the middle and the cooling pack over the engine
  b.with({ color: 'roof' }, () => {
    pod(b, 0, spec.roof, -0.3, 1.9, 0.13, 4.1, level);
    pod(b, 0, spec.roof, -5.0, 1.7, 0.09, 1.2, level);
  });
  if (level.details) b.with({ color: 'vent' }, () => {
    for (const z of [-1.4, -0.6, 0.2, 0.8]) b.box(-0.7, spec.roof + 0.13, z, 0.7, spec.roof + 0.135, z + 0.3, 'ny');
  });
}

/** A low box with a chamfered top (two stacked boxes). */
function pod(b, cx, y0, cz, width, height, length, level) {
  const w = width / 2, l = length / 2, c = level.details ? 0.05 : 0;
  b.box(cx - w, y0, cz - l, cx + w, y0 + height - c, cz + l, 'ny');
  if (c) b.box(cx - w + c, y0 + height - c, cz - l + c, cx + w - c, y0 + height, cz + l - c, 'ny');
}

/** Front face: bumper, lamps, the windscreen opening, wipers, the destination display, mirrors. */
function front(b, spec, layout, level) {
  const { hz, hw, windscreen: ws } = layout;
  const z = hz;
  const facing = v3(0, 0, 1);
  const at = inset => (x, y) => v3(x, y, z - inset);
  const contour = [[-hw, spec.skirt], [hw, spec.skirt], [hw, spec.band], [-hw, spec.band]];
  const hole = [[-ws.x, ws.y0], [ws.x, ws.y0], [ws.x, ws.y1], [-ws.x, ws.y1]];
  const lowerBands = [[spec.skirt, 0.5, 'bumper', 0], [0.5, 0.8, 'paint', 0], [0.8, 0.95, 'paint', 1], [0.95, ws.y0, 'paint', 0]];
  for (const [y0, y1, name, accent] of lowerBands) {
    b.with({ color: name === 'paint' ? hex(spec.paint) : name, accent }, () => b.quad(v3(-hw, y0, z), v3(hw, y0, z), v3(hw, y1, z), v3(-hw, y1, z), facing));
  }
  if (level.openings) {
    b.with({ color: 'band' }, () => {
      b.plane2D([[-hw, ws.y0], [hw, ws.y0], [hw, spec.band], [-hw, spec.band]], [hole], at(0), facing);
      b.reveal(hole, at(0), at(0.06));
    });
    b.with({ color: 'lining', glow: 0.25 }, () => b.plane2D(contour, [hole], at(0.06), facing.clone().negate()));
  } else {
    b.with({ color: 'band' }, () => b.plane2D([[-hw, ws.y0], [hw, ws.y0], [hw, spec.band], [-hw, spec.band]], [hole], at(0), facing));
    b.with({ color: 'farWindow', glow: -0.6 }, () => b.quad(v3(-ws.x, ws.y0, z + 0.004), v3(ws.x, ws.y0, z + 0.004), v3(ws.x, ws.y1, z + 0.004), v3(-ws.x, ws.y1, z + 0.004), facing));
  }
  // lamps: a dark housing per side with the headlamp, the daytime strip above it and the amber indicator outboard
  for (const s of [-1, 1]) {
    const x0 = s * 0.7, x1 = s * 1.2;
    b.with({ color: 'housing' }, () => b.box(Math.min(x0, x1), 0.53, z, Math.max(x0, x1), 0.79, z + 0.03, 'nz'));
    const lens = (xa, xb, y0, y1, lamp, name) => b.with({ color: name, lamp }, () =>
      b.quad(v3(s * xa, y0, z + 0.032), v3(s * xb, y0, z + 0.032), v3(s * xb, y1, z + 0.032), v3(s * xa, y1, z + 0.032), facing));
    lens(0.78, 1.02, 0.57, 0.73, 1, 'head');
    lens(0.74, 1.16, 0.75, 0.775, 5, 'head');
    lens(1.04, 1.16, 0.57, 0.73, 4, 'amber');
  }
  if (level.details) {
    b.with({ color: 'plate' }, () => b.box(-0.26, 0.31, z + 0.02, 0.26, 0.43, z + 0.03, 'nz'));
    b.with({ color: 'grille' }, () => { for (const y of [0.36, 0.42]) b.box(-0.9, y, z + 0.005, -0.4, y + 0.025, z + 0.012, 'nz'); });
  }
  // the destination display, flush in the black band over the windscreen (lamp 6: drawn from the sign atlas)
  b.with({ color: 'sign', lamp: 6 }, () => b.quad(v3(-0.98, 2.52, z + 0.004), v3(0.98, 2.52, z + 0.004), v3(0.98, 2.82, z + 0.004), v3(-0.98, 2.82, z + 0.004),
    facing, [[0, 0], [1, 0], [1, 1], [0, 1]]));
  if (level.openings && level.details) b.with({ color: 'mirror' }, () => {
    // wipers parked along the bottom of the screen
    b.box(-0.95, ws.y0 + 0.03, z + 0.01, -0.05, ws.y0 + 0.05, z + 0.03, 'nz');
    b.box(0.1, ws.y0 + 0.03, z + 0.01, 1.0, ws.y0 + 0.05, z + 0.03, 'nz');
  });
  // rams-horn mirrors: an arm from the roof corner forward and down, a tall head ahead of the screen
  if (level.mirrors !== 'none') b.with({ color: 'mirror' }, () => {
    for (const s of [-1, 1]) {
      const a = v3(s * (hw - 0.05), spec.band + 0.12, z - 0.05), m = v3(s * (hw + 0.1), spec.band + 0.1, z + 0.35), e = v3(s * (hw + 0.16), spec.band - 0.08, z + 0.5);
      if (level.mirrors === 'full') { b.tube(a, m, 0.025, 6); b.tube(m, e, 0.025, 6); } else b.block(s * (hw + 0.05), spec.band + 0.06, z + 0.25, 0.05, 0.05, 0.55);
      b.block(s * (hw + 0.19), spec.band - 0.28, z + 0.5, 0.07, 0.42, 0.24);
    }
  });
}

/** Rear: engine cover with grille, tail lamp columns, rear window, route number display, the high brake lamp. */
function rear(b, spec, layout, level) {
  const { hz, hw, rearWindow: rw } = layout;
  const z = -hz;
  const facing = v3(0, 0, -1);
  const at = inset => (x, y) => v3(x, y, z + inset);
  const bands = [[spec.skirt, 0.5, 'bumper', 0], [0.5, 0.8, 'paint', 0], [0.8, 0.95, 'paint', 1], [0.95, rw.y0 - 0.1, 'paint', 0]];
  for (const [y0, y1, name, accent] of bands) b.with({ color: name === 'paint' ? hex(spec.paint) : name, accent }, () => b.quad(v3(-hw, y0, z), v3(hw, y0, z), v3(hw, y1, z), v3(-hw, y1, z), facing));
  const hole = [[-rw.x, rw.y0], [rw.x, rw.y0], [rw.x, rw.y1], [-rw.x, rw.y1]];
  const band = [[-hw, rw.y0 - 0.1], [hw, rw.y0 - 0.1], [hw, spec.band], [-hw, spec.band]];
  if (level.openings) {
    b.with({ color: 'band' }, () => { b.plane2D(band, [hole], at(0), facing); b.reveal(hole, at(0), at(0.06)); });
    b.with({ color: 'lining', glow: 0.25 }, () => b.plane2D(band, [hole], at(0.06), facing.clone().negate()));
  } else {
    b.with({ color: 'band' }, () => b.plane2D(band, [hole], at(0), facing));
    b.with({ color: 'farWindow', glow: -0.6 }, () => b.quad(v3(-rw.x, rw.y0, z - 0.004), v3(rw.x, rw.y0, z - 0.004), v3(rw.x, rw.y1, z - 0.004), v3(-rw.x, rw.y1, z - 0.004), facing));
  }
  if (level.details) b.with({ color: 'grille' }, () => {
    for (let i = 0; i < 7; i++) b.box(-0.75, 1.0 + i * 0.085, z - 0.012, 0.75, 1.03 + i * 0.085, z, 'pz');
  });
  for (const s of [-1, 1]) {
    b.with({ color: 'housing' }, () => b.box(Math.min(s * 0.98, s * 1.24), 0.52, z - 0.03, Math.max(s * 0.98, s * 1.24), 1.62, z, 'pz'));
    const lens = (y0, y1, lamp, name) => b.with({ color: name, lamp }, () =>
      b.quad(v3(s * 1.01, y0, z - 0.032), v3(s * 1.21, y0, z - 0.032), v3(s * 1.21, y1, z - 0.032), v3(s * 1.01, y1, z - 0.032), facing));
    lens(0.56, 1.12, 2, 'tail');
    lens(1.15, 1.32, 4, 'amber');
    lens(1.35, 1.58, 2, 'tail');
  }
  b.with({ color: 'tail', lamp: 3 }, () => b.quad(v3(-0.4, spec.band + 0.04, z - 0.004), v3(0.4, spec.band + 0.04, z - 0.004), v3(0.4, spec.band + 0.09, z - 0.004), v3(-0.4, spec.band + 0.09, z - 0.004), facing));
  // the route number on the back: the left quarter of the sign row
  b.with({ color: 'sign', lamp: 6 }, () => b.quad(v3(-0.3, spec.band + 0.14, z - 0.004), v3(0.3, spec.band + 0.14, z - 0.004), v3(0.3, spec.band + 0.4, z - 0.004), v3(-0.3, spec.band + 0.4, z - 0.004),
    facing, [[0.25, 0], [0, 0], [0, 1], [0.25, 1]]));
  if (level.details) b.with({ color: 'plate' }, () => b.box(-0.26, 0.31, z - 0.03, 0.26, 0.43, z - 0.02, 'pz'));
}

/** The wheels: tyre, steel rim, hub; the rear axle's twin shows its inner tyre on the near level. They turn about `busHub`. */
function wheels(b, spec, layout, level) {
  const r = spec.wheelRadius, w = spec.tyreWidth, hw = layout.hw;
  const seg = level.wheel;
  spec.axles.forEach((z, axle) => {
    for (const s of [-1, 1]) {
      const cx = s * (hw - 0.04 - w / 2);
      const o = s * w / 2;
      b.with({ color: 'tyre', hub: [r, z] }, () => {
        if (level.far) {
          b.lathe(cx, r, z, [[r, -o], [r, o], [0, o]], seg, [r / 2, 0]);
          return;
        }
        // tyre section: bead, sidewall, rounded shoulder, tread, and back down the inner sidewall
        b.lathe(cx, r, z, [[0.31, o * 0.92], [r - 0.05, o], [r - 0.012, o * 0.86], [r, o * 0.55], [r, -o * 0.55], [r - 0.012, -o * 0.86], [r - 0.05, -o], [0.31, -o * 0.92]],
          seg, [0.4, 0]);
      });
      if (level.far) continue;
      const face = s * (w / 2 - 0.035); // the rim's face, set into the tyre
      b.with({ color: 'rim', hub: [r, z] }, () => {
        const rim = level.details ? [[0.31, face], [0.27, face - s * 0.01], [0.24, face - s * 0.035], [0.13, face - s * 0.035], [0.1, face - s * 0.02]] : [[0.31, face], [0.1, face - s * 0.02]];
        b.lathe(cx, r, z, rim, seg, [0.2, -s * 0.2]);
      });
      b.with({ color: 'hub', hub: [r, z] }, () => {
        b.lathe(cx, r, z, [[0.1, face - s * 0.02], [0.07, face + s * 0.03], [0.0, face + s * 0.045]], Math.max(8, seg >> 1), [0.0, -s * 0.2]);
        // ten wheel nuts read the turn of the wheel on the near level
        if (level.interior === 'full') for (let i = 0; i < 10; i++) {
          const t = i / 10 * Math.PI * 2;
          b.block(cx + face - s * 0.02, r + Math.cos(t) * 0.155, z + Math.sin(t) * 0.155, 0.03, 0.035, 0.035);
        }
      });
      // vent holes in the rim
      if (level.details) b.with({ color: 'liner', hub: [r, z] }, () => {
        const xv = cx + face - s * 0.034;
        for (let i = 0; i < 8; i++) {
          const t = (i + 0.5) / 8 * Math.PI * 2;
          const cy = r + Math.cos(t) * 0.205, cz = z + Math.sin(t) * 0.205;
          b.quad(v3(xv, cy - 0.035, cz - 0.035), v3(xv, cy + 0.035, cz - 0.035), v3(xv, cy + 0.035, cz + 0.035), v3(xv, cy - 0.035, cz + 0.035), v3(s, 0, 0));
        }
      });
      if (axle === 1 && level.interior === 'full') b.with({ color: 'tyre', hub: [r, z] }, () => {
        b.lathe(cx - s * (w + 0.03), r, z, [[0.31, o], [r - 0.03, o], [r, o * 0.5], [r, -o * 0.5], [r - 0.03, -o]], seg, [0.4, 0]);
      });
    }
  });
}

/** Side details: marker lamps along the skirt, the side route display behind the first window past the front door. */
function sideDetails(b, spec, layout, level) {
  const { hw } = layout;
  for (const s of [-1, 1]) for (const z of [-4.6, -1.2, 2.0, 5.2]) b.with({ color: 'amber', lamp: 4 }, () =>
    b.box(Math.min(s * hw, s * (hw + 0.012)), 0.44, z - 0.05, Math.max(s * hw, s * (hw + 0.012)), 0.47, z + 0.05));
  if (!level.openings) return;
  // inside the glass, facing out on the kerb side, just behind the front door
  const s = spec.kerbSide;
  const door = layout.doors.reduce((p, q) => (q.z > p.z ? q : p));
  // clear of the door leaf, which slides 0.56 m back along the body when the door opens; about 0.88 x 0.22 m
  const z1 = door.z0 - (door.width / 2 - 0.04) - 0.06, z0 = z1 - 0.88;
  const x = s * (hw - 0.058);
  b.with({ color: 'sign', lamp: 6 }, () => b.quad(v3(x, 2.07, z0), v3(x, 2.07, z1), v3(x, 2.29, z1), v3(x, 2.29, z0), v3(s, 0, 0),
    s < 0 ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[1, 0], [0, 0], [0, 1], [1, 1]]));
  b.with({ color: 'housing' }, () => b.box(Math.min(x - s * 0.003, x - s * 0.04), 2.03, z0 - 0.03, Math.max(x - s * 0.003, x - s * 0.04), 2.33, z1 + 0.03));
}

/** Door leaves (two per door, plug-sliding: out, then along the body), framed glass on a solid kick panel. */
function doorLeaves(b, spec, layout, glass) {
  const { hw, doorTop } = layout;
  const s = spec.kerbSide;
  const x = s * (hw - 0.01);
  for (const door of layout.doors) {
    const half = door.width / 2;
    for (const leaf of [-1, 1]) {
      const z0 = leaf < 0 ? door.z0 + 0.01 : door.z + 0.005, z1 = leaf < 0 ? door.z - 0.005 : door.z1 - 0.01;
      const open = [s * 0.08, leaf * (half - 0.04)];
      if (glass) {
        glass.with({ color: 'glass', door: open }, () => glass.quad(v3(x + s * 0.012, 0.62, z0 + 0.05), v3(x + s * 0.012, 0.62, z1 - 0.05), v3(x + s * 0.012, doorTop - 0.07, z1 - 0.05), v3(x + s * 0.012, doorTop - 0.07, z0 + 0.05), v3(s, 0, 0)));
        continue;
      }
      b.with({ color: 'band', door: open }, () => {
        const xi = x - s * 0.02, xo = x + s * 0.01;
        const lo = Math.min(xi, xo), hi = Math.max(xi, xo);
        b.box(lo, spec.floor + 0.02, z0, hi, 0.62, z1);       // kick panel
        b.box(lo, doorTop - 0.07, z0, hi, doorTop, z1);       // top rail
        b.box(lo, 0.62, z0, hi, doorTop - 0.07, z0 + 0.05);   // stiles
        b.box(lo, 0.62, z1 - 0.05, hi, doorTop - 0.07, z1);
        b.box(lo, 1.22, z0 + 0.05, hi, 1.26, z1 - 0.05);      // mid rail
      });
      if (b.level?.interior === 'full') b.with({ color: 'pole', door: open }, () => b.tube(v3(x - s * 0.06, 0.95, leaf < 0 ? z1 - 0.1 : z0 + 0.1), v3(x - s * 0.06, 1.75, leaf < 0 ? z1 - 0.1 : z0 + 0.1), 0.016, 6));
    }
  }
}

/** Seat: a moulded shell with a fabric cushion and back; `face` +1 looks forward. */
function seat(b, x, floorY, z, face, simple) {
  const w = 0.43, d = 0.42, h = 0.44;
  if (simple) {
    b.with({ color: 'fabric', glow: 0.3 }, () => {
      b.block(x, floorY + h - 0.04, z, w, 0.1, d);
      b.block(x, floorY + h + 0.3, z - face * (d / 2 - 0.04), w, 0.62, 0.08);
    });
    return;
  }
  b.with({ color: 'shell', glow: 0.25 }, () => {
    b.block(x, floorY + h - 0.1, z, w, 0.05, d);                                       // pan
    b.block(x, floorY + h + 0.32, z - face * (d / 2 + 0.01), w, 0.7, 0.04);           // back shell
    b.block(x, floorY + (h - 0.12) / 2, z - face * 0.05, 0.06, h - 0.12, 0.06);       // pedestal
  });
  b.with({ color: 'fabric', glow: 0.3 }, () => {
    b.block(x, floorY + h - 0.04, z + face * 0.01, w - 0.04, 0.07, d - 0.04);          // cushion
    b.block(x, floorY + h + 0.3, z - face * (d / 2 - 0.025), w - 0.05, 0.56, 0.05);   // back pad
  });
  b.with({ color: 'rail', glow: 0.3 }, () => b.block(x, floorY + h + 0.69, z - face * (d / 2 - 0.02), w - 0.06, 0.03, 0.03)); // grab handle
}

/** The saloon: floors, the step to the rear deck, wheel housings, seats, poles and rails, the cab, the ceiling with light strips. */
function interior(b, spec, layout, level, { withRoof = true } = {}) {
  if (level.interior === 'none') return;
  const { hz, hw } = layout;
  const simple = level.interior === 'simple';
  const iw = hw - 0.05;
  const step = spec.rearStep, f = spec.floor, rf = spec.rearFloor;
  b.with({ color: 'floor', glow: 0.25 }, () => {
    b.quad(v3(-iw, f, step), v3(iw, f, step), v3(iw, f, hz - 0.06), v3(-iw, f, hz - 0.06), v3(0, 1, 0));
    b.quad(v3(-iw, rf, -hz + 0.06), v3(iw, rf, -hz + 0.06), v3(iw, rf, step), v3(-iw, rf, step), v3(0, 1, 0));
    b.quad(v3(-iw, f, step), v3(iw, f, step), v3(iw, rf, step), v3(-iw, rf, step), v3(0, 0, 1));
  });
  b.with({ color: 'nosing', glow: 0.3 }, () => b.box(-iw, rf - 0.03, step, iw, rf + 0.002, step + 0.04, 'ny'));
  // front wheel housings inside, seats on top
  const housing = 0.66, rearHousing = 1.04;
  b.with({ color: 'lining', glow: 0.26 }, () => {
    for (const s of [-1, 1]) {
      const x0 = Math.min(s * iw, s * (hw - WELL)), x1 = Math.max(s * iw, s * (hw - WELL));
      b.box(x0, f, spec.axles[0] - 0.62, x1, housing, spec.axles[0] + 0.62, 'ny');
      b.box(x0, rf, spec.axles[1] - 0.62, x1, rearHousing, spec.axles[1] + 0.62, 'ny');
    }
  });
  const over = z => Math.abs(z - spec.axles[1]) < 0.85 ? rearHousing : rf;
  const rows = [];
  const kerb = spec.kerbSide, driver = -kerb;
  const pairX = s => [s * (iw - 0.26), s * (iw - 0.7)];
  // driver's side: over the wheel, two rows, the wheelchair bay opposite the middle door, then the rear deck
  for (const z of [spec.axles[0] - 0.05]) rows.push({ side: driver, z, floor: housing });
  for (const z of [2.3, 1.55]) rows.push({ side: driver, z, floor: f });
  for (const z of [-2.15, -2.95, -3.75, -4.55]) rows.push({ side: driver, z, floor: over(z) });
  rows.push({ side: kerb, z: spec.axles[0] - 0.05, floor: housing });
  for (const z of [2.3, 1.55]) rows.push({ side: kerb, z, floor: f });
  for (const z of [-2.15, -2.95, -3.75, -4.55]) rows.push({ side: kerb, z, floor: over(z) });
  for (const row of rows) for (const x of pairX(row.side)) seat(b, x, row.floor, row.z, 1, simple);
  for (let i = 0; i < 5; i++) seat(b, (i - 2) * 0.47, rf, -hz + 0.42, 1, simple);
  // wheelchair bay: a padded lean board on the driver's side wall opposite the middle door
  const middle = layout.doors.reduce((p, q) => (q.z < p.z ? q : p));
  b.with({ color: 'fabric', glow: 0.3 }, () => b.box(Math.min(driver * iw, driver * (iw - 0.1)), 0.75, middle.z0, Math.max(driver * iw, driver * (iw - 0.1)), 1.35, middle.z1));
  // the cab: driver's seat, dashboard, wheel, a screen behind the driver
  const front = layout.doors.reduce((p, q) => (q.z > p.z ? q : p));
  const dx = driver * 0.72;
  b.with({ color: 'dash', glow: 0.15 }, () => {
    b.box(Math.min(driver * 0.1, driver * iw), f, hz - 0.5, Math.max(driver * 0.1, driver * iw), 1.08, hz - 0.08);
    b.block(dx, f + 0.25, front.z - 0.1, 0.5, 0.5, 0.5);
    b.block(dx, f + 0.85, front.z - 0.38, 0.5, 0.75, 0.1);
    b.box(Math.min(driver * 0.2, driver * iw), f, front.z0 - 0.12, Math.max(driver * 0.2, driver * iw), 1.5, front.z0 - 0.08);
  });
  if (!simple) {
    b.with({ color: 'mirror', glow: 0.1 }, () => {
      const c = v3(dx, 1.22, hz - 0.62);
      for (let i = 0; i < 10; i++) {
        const t0 = i / 10 * Math.PI * 2, t1 = (i + 1) / 10 * Math.PI * 2;
        const p = t => v3(c.x + Math.cos(t) * 0.24, c.y + Math.sin(t) * 0.24 * 0.5, c.z + Math.sin(t) * 0.24 * 0.86);
        b.tube(p(t0), p(t1), 0.018, 5);
      }
    });
    // poles at the doors and up the aisle, ceiling rails along both sides
    const ceiling = spec.band - 0.08;
    b.with({ color: 'pole', glow: 0.35 }, () => {
      const poles = [];
      for (const door of layout.doors) poles.push([kerb * (iw - 0.32), door.z0 - 0.08], [kerb * (iw - 0.32), door.z1 + 0.08]);
      for (const z of [2.7, 0.35, -2.55, -4.15]) poles.push([0.24 * (z > 0 ? driver : kerb), z]);
      poles.push([0.24 * driver, step + 0.1], [0.24 * kerb, step + 0.1]);
      for (const [x, z] of poles) b.tube(v3(x, z < step ? rf : f, z), v3(x, ceiling, z), 0.018, 8);
    });
    b.with({ color: 'rail', glow: 0.3 }, () => {
      for (const s of [-1, 1]) b.tube(v3(s * 0.5, 1.95, -hz + 0.8), v3(s * 0.5, 1.95, front.z0 - 0.2), 0.016, 6);
    });
    // stop buttons on the poles at shoulder height
    b.with({ color: '#c41a1a', glow: 0.6 }, () => {
      for (const door of layout.doors) b.block(kerb * (iw - 0.32), 1.45, door.z0 - 0.08, 0.05, 0.08, 0.05);
    });
  }
  if (!withRoof) return;
  const ceiling = spec.band - 0.08;
  b.with({ color: 'ceiling', glow: 0.55 }, () => b.quad(v3(-iw, ceiling, -hz + 0.06), v3(iw, ceiling, -hz + 0.06), v3(iw, ceiling, hz - 0.06), v3(-iw, ceiling, hz - 0.06), v3(0, -1, 0)));
  b.with({ color: 'led', glow: 5 }, () => {
    for (const s of [-1, 1]) b.quad(v3(s * 0.62, ceiling - 0.01, -hz + 0.4), v3(s * 0.52, ceiling - 0.01, -hz + 0.4), v3(s * 0.52, ceiling - 0.01, hz - 0.6), v3(s * 0.62, ceiling - 0.01, hz - 0.6), v3(0, -1, 0));
  });
}

/**
 * A soft dark rectangle on the road under the bus (busShade = 1 + alpha: an opaque-ish core, a ring fading to nothing). The glass
 * carries it blended at LOD 0 and 1; LOD 2 and 3 carry it in the opaque body, which the fleet draws as a dither.
 */
function contactShadow(g, layout, core = 0.62) {
  const { hz, hw } = layout;
  const y = 0.025, inner = [hw - 0.25, hz - 0.5], edge = [hw + 0.35, hz + 0.45];
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const saved = g.style;
  g.with({ color: 'band', shade: 1 + core, glow: 0, lamp: 0, accent: 0, door: [0, 0], hub: null }, () => {
    g.quad(...ring.map(([sx, sz]) => v3(sx * inner[0], y, sz * inner[1])), v3(0, 1, 0));
    const up = v3(0, 1, 0);
    const push = (p, shade) => { g.style.shade = shade; g.vertex(p, up); };
    for (let i = 0; i < 4; i++) {
      const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % 4];
      const a = v3(ax * inner[0], y, az * inner[1]), b = v3(bx * inner[0], y, bz * inner[1]);
      const c = v3(bx * edge[0], y, bz * edge[1]), d = v3(ax * edge[0], y, az * edge[1]);
      _e1.subVectors(b, a); _e2.subVectors(c, a);
      const flip = _n.crossVectors(_e1, _e2).dot(up) < 0;
      g.style = { ...g.style };
      if (!flip) { push(a, 1 + core); push(b, 1 + core); push(c, 1.0001); push(a, 1 + core); push(c, 1.0001); push(d, 1.0001); }
      else { push(a, 1 + core); push(c, 1.0001); push(b, 1 + core); push(a, 1 + core); push(d, 1.0001); push(c, 1.0001); }
    }
  });
  g.style = saved;
}

/** The glass: side windows, windscreen, rear window, driver's window, door panes (they move with the leaves), contact shadow. */
function glassOf(spec, layout, { shadow = true } = {}) {
  const g = new BusMeshBuilder();
  const { hz, hw, windscreen: ws, rearWindow: rw } = layout;
  g.with({ color: 'glass' }, () => {
    for (const s of [-1, 1]) for (const [z0, z1] of layout.windows[s]) {
      const x = s * (hw - 0.01);
      g.quad(v3(x, layout.glassBottom, z0), v3(x, layout.glassBottom, z1), v3(x, layout.glassTop, z1), v3(x, layout.glassTop, z0), v3(s, 0, 0));
    }
    g.quad(v3(-ws.x, ws.y0, hz - 0.01), v3(ws.x, ws.y0, hz - 0.01), v3(ws.x, ws.y1, hz - 0.01), v3(-ws.x, ws.y1, hz - 0.01), v3(0, 0, 1));
    g.quad(v3(-rw.x, rw.y0, -hz + 0.01), v3(rw.x, rw.y0, -hz + 0.01), v3(rw.x, rw.y1, -hz + 0.01), v3(-rw.x, rw.y1, -hz + 0.01), v3(0, 0, -1));
  });
  doorLeaves(null, spec, layout, g);
  if (shadow) contactShadow(g, layout);
  return g.geometry();
}

/**
 * Builds the bus's levels of detail: [{ body, glass }] for LOD 0..3 (LOD 0 and 1 share their glass, LOD 2 and 3 have opaque
 * windows and no glass) and `cutaway`: LOD 0 without the roof and ceiling, for a camera seated inside.
 */
export function buildCityBus(spec = CITY_BUS_12M) {
  const layout = busLayout(spec);
  const make = (index, options = {}) => {
    const level = LEVELS[index];
    const b = new BusMeshBuilder();
    b.level = level;
    for (const side of [-1, 1]) sideWall(b, spec, layout, side, level);
    roof(b, spec, layout, level, options);
    front(b, spec, layout, level);
    rear(b, spec, layout, level);
    wheels(b, spec, layout, level);
    sideDetails(b, spec, layout, level);
    if (level.openings) doorLeaves(b, spec, layout, null);
    else b.with({ color: 'band' }, () => {
      // far levels: the closed doors as dark panels in the kerb side
      const x = spec.kerbSide * (layout.hw + 0.004);
      for (const door of layout.doors) b.quad(v3(x, spec.skirt + 0.04, door.z0), v3(x, spec.skirt + 0.04, door.z1), v3(x, layout.doorTop, door.z1), v3(x, layout.doorTop, door.z0), v3(spec.kerbSide, 0, 0));
    });
    interior(b, spec, layout, level, options);
    // underbody: a dark slab so the road never shows through between the wheels
    b.with({ color: 'liner' }, () => b.box(-layout.hw + 0.02, spec.skirt + 0.02, -layout.hz + 0.02, layout.hw - 0.02, spec.floor - 0.02, layout.hz - 0.02, 'py'));
    if (!level.glass) contactShadow(b, layout, 0.55); // far levels have no glass draw to carry it
    return b.geometry();
  };
  const glass = glassOf(spec, layout);
  const lods = [0, 1, 2, 3].map(index => ({ body: make(index), glass: LEVELS[index].glass ? glass : null }));
  lods.cutaway = { body: make(0, { withRoof: false }), glass };
  lods.layout = layout;
  lods.spec = spec;
  return lods;
}

/** Triangles per level (body + glass), for budgets and reports. */
export function busTriangles(lods) {
  return lods.map(({ body, glass }) => body.attributes.position.count / 3 + (glass ? glass.attributes.position.count / 3 : 0));
}
