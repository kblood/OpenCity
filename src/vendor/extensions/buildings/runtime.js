import { SYSTEM_TIERS, clamp } from '../host/system.js';
import { LIGHT_KINDS, TIER_RULES } from './catalog.js';
import { lotTransform } from './layout.js';

// The live side of placed buildings: doors (kinematic, with lock rules), interior cells (enter/leave), light groups
// following darkness and trading state, business open state and NPC spawn points per tier. Engine-free: the host
// moves door meshes and blocker bodies from `onDoor`, sets emissive levels from `onLight`, and feeds `frame()` the
// clock and the viewer. Idle cost is a distance check per nearby door and cell; nothing allocates per frame.

const DOOR_SPEED = { hinge: 1.6, slide: 1.8, roller: 0.6 };
const PASS_OPEN = 0.6, PASS_CLOSED = 0.35;
const TIER_ALIAS = { medium: 'mid' };

const wrap = h => ((h % 24) + 24) % 24;
/** Is `hours` ({ always } or { open, close }, 0–24, close below open crossing midnight) open at `hour`? */
export function openAt(hours, hour) {
  if (!hours || hours.always) return true;
  const h = wrap(hour), open = wrap(hours.open), close = hours.close === 24 ? 24 : wrap(hours.close);
  if (open === close) return true;
  return open < close ? h >= open && h < close : h >= open || h < close;
}

/** A light group's level from its kind, darkness (0 day … 1 night) and whether its business is trading. */
export function lightLevel(kind, dark, open = true) {
  const rule = LIGHT_KINDS[kind] ?? LIGHT_KINDS.interior;
  const base = rule.day + (rule.night - rule.day) * clamp(dark, 0, 1);
  if (open || rule.closed >= 1) return base;
  return Math.min(base, rule.closed * clamp(dark, 0, 1)); // a shut business keeps only a faint night glow
}

// Hosts usually pass the viewer at the feet, which stand on the floor or on a slab a few centimetres off it: that counts.
const FOOT = 0.35;
const insideCell = (cell, p, margin) => {
  const local = cell.transform.local(p);
  const [cx, cy, cz] = cell.local;
  const dy = local[1] - cy, half = cell.size[1] / 2 + margin;
  return Math.abs(local[0] - cx) <= cell.size[0] / 2 + margin && dy >= -half - FOOT && dy <= half
    && Math.abs(local[2] - cz) <= cell.size[2] / 2 + margin;
};

/**
 * @param {object} options
 * @param {(type: string, detail: object) => void} [options.emit]
 * @param {(door: object, openness: number, passable: boolean) => void} [options.onDoor]
 * @param {(id: string, level: number) => void} [options.onLight]
 * @param {(propertyId: string) => boolean} [options.owns]  who may open `lock: 'owner'` doors
 */
export function createBuildingRuntime({ emit = () => {}, onDoor = () => {}, onLight = () => {}, owns = () => false, quality = 'high' } = {}) {
  let tier = TIER_ALIAS[quality] ?? quality;
  if (!SYSTEM_TIERS.includes(tier)) throw new RangeError(`Unknown quality: ${quality}`);
  const buildings = new Map(), doors = new Map(), cells = new Map(), lights = new Map(), businesses = new Map();
  const context = { hour: 12, dark: 0, viewer: null, vehicle: false };
  let inside = null, disposed = false, lastHour = null;

  const businessOpen = id => {
    const b = businesses.get(id);
    if (!b) return true;
    return b.override ?? openAt(b.slot.hours, context.hour);
  };
  const doorLocked = door => {
    if (door.manualLock != null) return door.manualLock;
    switch (door.def.lock) {
      case 'always': return true;
      case 'hours': return door.def.business ? !businessOpen(door.def.business) : false;
      case 'owner': return !owns(door.def.property);
      default: return false;
    }
  };

  function add(placed) {
    if (disposed) throw new Error('Buildings runtime is disposed');
    if (!placed?.lot) throw new Error('add() takes a placed descriptor (see placeDescriptor)');
    if (buildings.has(placed.id)) throw new Error(`Duplicate building ${placed.id}`);
    const transform = lotTransform(placed.lot);
    const entry = { placed, doors: [], cells: [], lights: [], businesses: [] };
    for (const def of placed.doors) {
      if (doors.has(def.id)) throw new Error(`Duplicate door ${def.id}`);
      const door = { def, building: placed.id, openness: 0, target: 0, held: null, manualLock: null, passable: false, near: false, denied: false };
      doors.set(def.id, door); entry.doors.push(door);
      onDoor(def, 0, false);
    }
    for (const def of placed.cells) {
      const local = transform.local(def.center);
      const cell = { def, building: placed.id, transform, local, size: def.size };
      cells.set(def.id, cell); entry.cells.push(cell);
    }
    for (const slot of placed.businesses) {
      const b = { slot, building: placed.id, override: null, open: null };
      businesses.set(slot.id, b); entry.businesses.push(b);
    }
    for (const def of placed.lights) {
      const light = { def, building: placed.id, level: -1 };
      lights.set(def.id, light); entry.lights.push(light);
    }
    buildings.set(placed.id, entry);
    evaluateLights(true);
    return api;
  }

  function remove(id) {
    const entry = buildings.get(id);
    if (!entry) return false;
    for (const d of entry.doors) doors.delete(d.def.id);
    for (const c of entry.cells) { if (inside === c) { inside = null; emit('building:left', { building: id, cell: c.def.id }); } cells.delete(c.def.id); }
    for (const l of entry.lights) lights.delete(l.def.id);
    for (const b of entry.businesses) businesses.delete(b.slot.id);
    buildings.delete(id);
    return true;
  }

  function evaluateLights(force = false) {
    for (const light of lights.values()) {
      const { def } = light;
      const open = def.business ? businessOpen(def.business) : def.property ? owns(def.property) : true;
      const level = lightLevel(def.kind, context.dark, open);
      if (force || Math.abs(level - light.level) > 0.02) { light.level = level; onLight(def.id, level); }
    }
  }

  function evaluateBusinesses() {
    for (const b of businesses.values()) {
      const open = businessOpen(b.slot.id);
      if (open !== b.open) {
        const first = b.open == null;
        b.open = open;
        if (!first) emit(open ? 'business:opened' : 'business:closed', { business: b.slot.id, building: b.building });
      }
    }
  }

  function stepDoors(dt) {
    const viewer = context.viewer;
    for (const door of doors.values()) {
      const { def } = door;
      let wanted = door.held;
      if (wanted == null) {
        let near = false;
        if (viewer && def.auto !== false) {
          const dx = viewer[0] - def.at[0], dz = viewer[2] - def.at[2];
          const reach = def.radius + (context.vehicle && def.vehicle ? 2 : 0);
          near = dx * dx + dz * dz <= reach * reach && Math.abs(viewer[1] - def.at[1]) < 3 && (!context.vehicle || def.vehicle);
        }
        // Hours and owner locks keep people out, never in: from inside a cell the door serves, it still opens.
        const leaving = def.lock !== 'always' && door.manualLock == null && inside?.def.portals?.includes(def.id);
        const locked = near && !leaving && doorLocked(door);
        if (near && locked && !door.denied) { door.denied = true; emit('door:locked', { door: def.id, building: door.building, lock: def.lock }); }
        if (!near) door.denied = false;
        wanted = near && !locked ? 1 : 0;
      }
      door.target = wanted;
      if (door.openness === door.target) continue;
      const speed = DOOR_SPEED[def.kind] ?? 1.5;
      const before = door.openness;
      door.openness = door.target > before ? Math.min(door.target, before + speed * dt) : Math.max(door.target, before - speed * dt);
      if (before === 0) emit('door:opened', { door: def.id, building: door.building });
      if (door.openness === 0) emit('door:closed', { door: def.id, building: door.building });
      const passable = door.passable ? door.openness > PASS_CLOSED : door.openness >= PASS_OPEN;
      door.passable = passable;
      onDoor(def, door.openness, passable);
    }
  }

  function stepCells() {
    const viewer = context.viewer;
    if (!viewer) return;
    if (inside && insideCell(inside, viewer, 0.3)) return;
    const was = inside;
    inside = null;
    for (const cell of cells.values()) if (insideCell(cell, viewer, 0)) { inside = cell; break; }
    if (was && was !== inside) emit('building:left', { building: was.building, cell: was.def.id });
    if (inside && was !== inside) emit('building:entered', { building: inside.building, cell: inside.def.id });
  }

  const api = {
    add, remove,
    get quality() { return tier; },
    setQuality(value) {
      const next = TIER_ALIAS[value] ?? value;
      if (!SYSTEM_TIERS.includes(next)) throw new RangeError(`Unknown quality: ${value}`);
      tier = next;
    },
    rules: () => TIER_RULES[tier],
    /** Per-frame context. `hour` 0–24 (fractional), `dark` 0 day … 1 night, `viewer` the player's world position. */
    frame({ hour = context.hour, dark = context.dark, viewer = context.viewer, vehicle = false } = {}) {
      context.hour = hour; context.dark = dark; context.viewer = viewer; context.vehicle = !!vehicle;
    },
    step(dt = 0) {
      if (disposed) return;
      const hourChanged = lastHour == null || Math.abs(context.hour - lastHour) > 1 / 60;
      if (hourChanged) { lastHour = context.hour; evaluateBusinesses(); }
      evaluateLights();
      stepDoors(Math.max(0, Math.min(dt, 0.1)));
      stepCells();
    },
    /** The cell the viewer is in, or null. */
    inside: () => inside ? { building: inside.building, cell: inside.def.id } : null,
    building: id => buildings.get(id)?.placed ?? null,
    buildings: () => [...buildings.values()].map(entry => entry.placed),
    /** Business slots (the `gamesystems.business-slot.v1` contract), optionally filtered by type or building. */
    businesses({ type, building } = {}) {
      return [...businesses.values()].filter(b => (!type || b.slot.type === type) && (!building || b.building === building))
        .map(b => ({ ...b.slot, open: businessOpen(b.slot.id) }));
    },
    business: id => { const b = businesses.get(id); return b ? { ...b.slot, open: businessOpen(id) } : null; },
    isOpen: id => businessOpen(id),
    /** Force a business open (true), shut (false) or back to its hours (null). The binder owns trading truth. */
    setOpen(id, open) {
      const b = businesses.get(id);
      if (!b) throw new Error(`Unknown business ${id}`);
      b.override = open == null ? null : !!open;
      evaluateBusinesses(); evaluateLights();
    },
    setHours(id, hours) {
      const b = businesses.get(id);
      if (!b) throw new Error(`Unknown business ${id}`);
      b.slot = { ...b.slot, hours: { ...hours } };
      evaluateBusinesses(); evaluateLights();
    },
    doors: {
      list: building => [...doors.values()].filter(d => !building || d.building === building).map(d => d.def),
      state(id) {
        const d = doors.get(id);
        return d ? { id, openness: d.openness, target: d.target, locked: doorLocked(d), passable: d.passable, held: d.held } : null;
      },
      /** Lock (true) or unlock (false) a door regardless of its rule; null returns it to the rule. */
      lock(id, locked = true) {
        const d = doors.get(id); if (!d) throw new Error(`Unknown door ${id}`);
        d.manualLock = locked == null ? null : !!locked;
      },
      /** Hold a door open; refused (false) while it is locked unless `force`. */
      open(id, { force = false } = {}) {
        const d = doors.get(id); if (!d) throw new Error(`Unknown door ${id}`);
        if (!force && doorLocked(d)) { emit('door:locked', { door: id, building: d.building, lock: d.def.lock }); return false; }
        d.held = 1; return true;
      },
      close(id) { const d = doors.get(id); if (!d) throw new Error(`Unknown door ${id}`); d.held = 0; },
      /** Back to automatic behaviour. */
      release(id) { const d = doors.get(id); if (d) d.held = null; },
      /** Snap a door to a state with no animation (after a load). */
      set(id, openness) {
        const d = doors.get(id); if (!d) throw new Error(`Unknown door ${id}`);
        d.openness = d.target = clamp(openness, 0, 1); d.passable = d.openness >= PASS_OPEN; onDoor(d.def, d.openness, d.passable);
      },
    },
    lights: () => [...lights.values()].map(l => ({ id: l.def.id, kind: l.def.kind, level: l.level })),
    /** Re-read lock and light state after ownership changes (the host calls this from its property events). */
    refresh() { evaluateBusinesses(); evaluateLights(true); },
    /**
     * NPC spawn points for a building at the current tier: staff of open businesses first, then customers and residents,
     * capped by the tier's `npcPerBuilding` (staff always fit, so an open counter is never unattended).
     */
    spawns(buildingId) {
      const entry = buildings.get(buildingId);
      if (!entry) return [];
      const cap = TIER_RULES[tier].npcPerBuilding;
      const staff = [], others = [];
      for (const spawn of entry.placed.spawns) {
        const open = spawn.business ? businessOpen(spawn.business) : true;
        if (!open) continue;
        (spawn.role === 'staff' ? staff : others).push(spawn);
      }
      return [...staff, ...others.slice(0, Math.max(0, cap - staff.length))];
    },
    /** Ladders near a point (the host's climb system takes it from here). */
    ladders(point, radius = 1.5) {
      const out = [];
      for (const entry of buildings.values()) for (const ladder of entry.placed.ladders) {
        if (Math.hypot(point[0] - ladder.bottom[0], point[2] - ladder.bottom[2]) <= radius) out.push(ladder);
      }
      return out;
    },
    dispose() { disposed = true; buildings.clear(); doors.clear(); cells.clear(); lights.clear(); businesses.clear(); inside = null; },
  };
  return api;
}
