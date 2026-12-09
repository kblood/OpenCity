// Shell grammar: the primitives every generator builds with, in lot space (metres, y up, +z faces the street).
// Everything is an axis-aligned box (with optional pitch/yaw), so a host can batch the whole city in one instanced draw
// and collide with the same boxes. Pure and deterministic.

/** An empty descriptor. Generators fill it through `createShell`. */
export function emptyDescriptor(id, archetype) {
  return { id, archetype, name: null, boxes: [], details: [], glass: [], lit: [], pools: [], signs: [], doors: [], ladders: [], cells: [],
    spawns: [], slots: [], businesses: [], lights: [], properties: [], garages: [], footprint: null, height: 0 };
}

const round = v => Math.round(v * 1000) / 1000;
const r3 = v => v.map(round);

const luminance = hex => {
  const v = parseInt(hex.slice(1), 16);
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(v >> 16 & 255) + 0.7152 * lin(v >> 8 & 255) + 0.0722 * lin(v & 255);
};
/** Lettering for a panel colour: navy or cream, whichever has the higher contrast ratio against it. */
export function ink(background) {
  if (!/^#[0-9a-f]{6}$/i.test(background ?? '')) return '#f6efdc';
  const l = luminance(background);
  const onDark = (luminance('#f6efdc') + 0.05) / (l + 0.05), onLight = (l + 0.05) / (luminance('#1d2a36') + 0.05);
  return onLight > onDark ? '#1d2a36' : '#f6efdc';
}

/**
 * The builder. Every method returns the pushed item so a generator can keep ids. `y` is the bottom of a part unless the
 * name says otherwise (`at` arguments are centres).
 */
export function createShell(descriptor) {
  const d = descriptor;
  const part = (list, at, size, color, extra = {}) => {
    if (size.some(v => !(v > 0))) return null;
    const item = { at: r3(at), size: r3(size), color, yaw: 0, pitch: 0, ...extra };
    list.push(item);
    return item;
  };
  const shell = {
    d,
    /** Collidable shell box (walls, slabs, columns, counters). */
    box: (at, size, color, extra) => part(d.boxes, at, size, color, { solid: true, ...extra }),
    /** Visual-only shell box (trims, paint lines, signs' backing): batched with the shell, no collider. */
    trim: (at, size, color, extra) => part(d.boxes, at, size, color, { solid: false, ...extra }),
    /** Interior furnishing: its own batch, dropped by distance per tier; `solid` ones still collide. */
    detail: (at, size, color, extra) => part(d.details, at, size, color, { solid: false, ...extra }),
    /** Emissive panel in light group `light` (`level` is its share of the group's light). */
    lit: (at, size, color, light, extra) => part(d.lit, at, size, color, { light, level: 1, ...extra }),
    /**
     * A light pool: the soft disc a light throws on a surface (`at` is its centre, a few centimetres off the surface), in
     * light group `light`. Hosts draw pools as one additive decal batch, so a lit garage or forecourt reads lit at night
     * without a real light. `radius` is r or [across, along]; `size` is [2 across, 0.02, 2 along]. `surface` says where it
     * lies: 'floor' (the default), 'ceiling' (the halo round a ceiling light, facing down) or 'wall' (a wash up a wall,
     * facing the part's yaw, `along` running up the wall).
     */
    pool(at, radius, color, light, extra) {
      const [across, along] = Array.isArray(radius) ? radius : [radius, radius];
      return part(d.pools, at, [across * 2, 0.02, along * 2], color, { light, level: 1, surface: 'floor', ...extra });
    },
    /**
     * A glass pane: a dark tint by day. Panes are smashable by default; `light` makes it glow with an interior (hosts
     * glow glass in a warm interior colour by its light level, so the tint is only the daytime look).
     */
    pane: (id, at, size, extra) => part(d.glass, at, size, '#41575f', { id, smashable: true, light: null, ...extra }),
    /** Collider only: a solid box the host never draws (a stair side behind an open screen). */
    collider: (at, size) => part(d.boxes, at, size, '#000000', { solid: true, hidden: true }),
    /** A sign panel. Without `color` the lettering takes whichever of navy and cream reads better on `background`. */
    sign(id, text, at, size, { style = 'box', color = null, background = '#24343c', light = null, facing = 0 } = {}) {
      color ??= ink(background);
      const sign = { id, text, at: r3(at), size: r3(size), style, color, background, light, yaw: facing };
      d.signs.push(sign);
      return sign;
    },
    /**
     * A wall from (x0, z0) to (x1, z1) on one axis, `height` tall from `y`, `thickness` thick, with openings
     * [{ from, to, bottom, top }] measured along the wall from its start. Splits into piers, sills and lintels.
     */
    wall(x0, z0, x1, z1, y, height, thickness, color, openings = [], extra = {}) {
      const alongX = Math.abs(z1 - z0) < 1e-6;
      if (!alongX && Math.abs(x1 - x0) > 1e-6) throw new RangeError('walls run along x or z');
      const length = alongX ? Math.abs(x1 - x0) : Math.abs(z1 - z0);
      const sign = alongX ? Math.sign(x1 - x0) || 1 : Math.sign(z1 - z0) || 1;
      const at = (s, yy, h) => alongX ? [x0 + sign * s, yy + h / 2, z0] : [x0, yy + h / 2, z0 + sign * s];
      const size = (len, h) => alongX ? [len, h, thickness] : [thickness, h, len];
      const piece = (a, b, yy, h) => {
        if (b - a < 0.01 || h < 0.01) return;
        const c = at((a + b) / 2, yy, h);
        shell.box(c, size(b - a, h), color, extra);
      };
      const holes = [...openings].sort((a, b) => a.from - b.from);
      let cursor = 0;
      for (const { from, to, bottom = 0, top = height } of holes) {
        piece(cursor, from, y, height);
        piece(from, to, y, bottom);
        piece(from, to, y + top, height - top);
        cursor = to;
      }
      piece(cursor, length, y, height);
    },
    /** A slab with rectangular holes [{ x0, x1, z0, z1 }] (ramp wells, stairwells), split into strips. */
    slab(x0, x1, z0, z1, y, thickness, color, holes = [], extra = {}) {
      const xs = [x0, x1, ...holes.flatMap(h => [h.x0, h.x1])].filter(v => v >= x0 && v <= x1);
      const cuts = [...new Set(xs.map(round))].sort((a, b) => a - b);
      for (let i = 0; i < cuts.length - 1; i++) {
        const a = cuts[i], b = cuts[i + 1], mid = (a + b) / 2;
        const blocked = holes.filter(h => mid > h.x0 && mid < h.x1).sort((p, q) => p.z0 - q.z0);
        let cursor = z0;
        for (const h of blocked) {
          if (h.z0 > cursor) shell.box([mid, y - thickness / 2, (cursor + h.z0) / 2], [b - a, thickness, h.z0 - cursor], color, extra);
          cursor = Math.max(cursor, h.z1);
        }
        if (z1 > cursor) shell.box([mid, y - thickness / 2, (cursor + z1) / 2], [b - a, thickness, z1 - cursor], color, extra);
      }
    },
    /**
     * A straight ramp whose top surface runs from (z0, y0) to (z1, y1) at x, `width` wide and `thickness` thick.
     * Expressed as one pitched box, so a host's box batch and box colliders take it as is.
     */
    ramp(x, width, z0, y0, z1, y1, thickness, color, extra = {}) {
      const [za, ya, zb, yb] = z0 < z1 ? [z0, y0, z1, y1] : [z1, y1, z0, y0];
      const dz = zb - za, dy = yb - ya, length = Math.hypot(dz, dy);
      const pitch = -Math.atan2(dy, dz);
      const normal = [0, Math.cos(pitch), Math.sin(pitch)];
      const mid = [x, (ya + yb) / 2, (za + zb) / 2];
      const at = mid.map((v, i) => v - normal[i] * thickness / 2);
      return shell.box(at, [width, thickness, length], color, { pitch: round(pitch), ...extra });
    },
    /** A run of stairs as a pitched slab (walkable as a ramp) plus visual treads. */
    stairs(x, width, z0, y0, z1, y1, color, treadColor) {
      shell.ramp(x, width, z0, y0, z1, y1, 0.25, color);
      const steps = Math.max(2, Math.round(Math.abs(y1 - y0) / 0.18));
      for (let i = 0; i < steps; i++) {
        const t = (i + 0.5) / steps;
        shell.trim([x, y0 + (y1 - y0) * t + 0.01, z0 + (z1 - z0) * t], [width, 0.03, Math.abs(z1 - z0) / steps * 0.35], treadColor);
      }
    },
    /** Low parapet or railing along an edge. */
    rail(x0, z0, x1, z1, y, height, color, thickness = 0.12) { shell.wall(x0, z0, x1, z1, y, height, thickness, color); },
    door(id, options) {
      const door = { id, kind: 'hinge', lock: 'never', auto: true, radius: 2.4, openAngle: 1.75, yaw: 0, ...options };
      door.at = r3(door.at); door.size = r3(door.size);
      d.doors.push(door);
      return door;
    },
    ladder: (id, bottom, top, yaw = 0) => { const l = { id, bottom: r3(bottom), top: r3(top), yaw }; d.ladders.push(l); return l; },
    /** An interior volume; `extra.light` names the light group that lights it (a host can fill its furnishings by it). */
    cell(id, center, size, portals = [], extra = {}) {
      const c = { id, center: r3(center), size: r3(size), yaw: 0, portals, ...extra };
      d.cells.push(c);
      return c;
    },
    spawn: (id, role, at, yaw = 0, extra = {}) => { const s = { id, role, at: r3(at), yaw, ...extra }; d.spawns.push(s); return s; },
    slot: (id, kind, at, yaw = 0, extra = {}) => { const s = { id, kind, at: r3(at), yaw, ...extra }; d.slots.push(s); return s; },
    light: (id, kind, extra = {}) => { const l = { id, kind, ...extra }; d.lights.push(l); return l; },
    business(slot) { d.businesses.push(slot); return slot; },
  };
  return shell;
}
