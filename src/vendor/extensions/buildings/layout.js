// Placement: lot space → world space. A lot is { x, y, z, yaw }: the lot centre on the ground and the yaw that turns
// lot +z (the street side) to face the street. world = lot + Ry(yaw) · local, and every yaw in the descriptor gains
// `yaw`. Pitch stays local, so a host that rotates boxes with Euler(pitch, yaw, 0, 'YXZ') gets ramps right.

const round = v => Math.round(v * 1000) / 1000;
/** Keys whose three-number arrays are sizes or extents, not points. */
const NOT_POINTS = new Set(['size']);

export function lotTransform({ x = 0, y = 0, z = 0, yaw = 0 } = {}) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return {
    x, y, z, yaw,
    point: ([px, py, pz]) => [round(x + px * c + pz * s), round(y + py), round(z - px * s + pz * c)],
    /** World → lot space (for hit tests against a placed descriptor's local layout). */
    local: ([wx, wy, wz]) => { const dx = wx - x, dz = wz - z; return [dx * c - dz * s, wy - y, dx * s + dz * c]; },
    turn: angle => round(angle + yaw),
  };
}

const isPoint = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

/** Deep-copies `value`, moving every point (a three-number array not under a size key) and turning every `yaw`. */
export function transformDeep(value, t, key = '') {
  if (isPoint(value)) return NOT_POINTS.has(key) ? [...value] : t.point(value);
  if (Array.isArray(value)) return value.map(item => transformDeep(item, t, key));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === 'yaw' && Number.isFinite(v) ? t.turn(v) : transformDeep(v, t, k);
    return out;
  }
  return value;
}

/**
 * Places a descriptor on a lot. Returns a new world-space descriptor with `lot` and `bounds` ({ min: [x, z],
 * max: [x, z] } of the footprint, exact for quarter-turn yaws). Lot-space descriptors are never mutated.
 */
export function placeDescriptor(descriptor, lot) {
  if (descriptor.lot) throw new Error(`${descriptor.id} is already placed`);
  const t = lotTransform(lot);
  const { footprint, ...rest } = descriptor;
  const placed = transformDeep(rest, t);
  placed.footprint = footprint ? { ...footprint } : null;
  placed.lot = { x: t.x, y: t.y, z: t.z, yaw: t.yaw };
  if (footprint) {
    const hw = footprint.width / 2, hd = footprint.depth / 2;
    const corners = [[-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd]].map(t.point);
    placed.bounds = { min: [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[2]))],
      max: [Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[2]))] };
  }
  return placed;
}

/** Does a world-space (x, z) point fall inside a placed descriptor's footprint, grown by `margin`? */
export function insideFootprint(placed, x, z, margin = 0) {
  if (!placed.footprint) return false;
  const [lx, , lz] = lotTransform(placed.lot).local([x, 0, z]);
  return Math.abs(lx) <= placed.footprint.width / 2 + margin && Math.abs(lz) <= placed.footprint.depth / 2 + margin;
}

/** The yaw that turns lot +z towards a compass direction in world space (+x east, +z south in a y-up, -z north frame). */
export const FACING = Object.freeze({ south: 0, east: Math.PI / 2, north: Math.PI, west: -Math.PI / 2 });
