// Parked cars as a city service. Slots (kerb runs, aprons, driveways, B9 lots and garages) register into one registry; the
// manager turns the slots near the player into real cars and the far ones back into nothing:
//   - a slot's occupant is a pure function of (city seed, slot id), so the same street holds the same cars every visit;
//   - cars exist (as ordinary vehicle-system cars with a body when close) only inside a tier-sized radius of the viewer, and
//     are retired with their damage kept when the viewer leaves, then rebuilt with the damage when they come back;
//   - a car the player or an NPC drives off, or one that is wrecked, leaves its slot empty, and the city parks a fresh car in
//     some other empty slot out of view later (refill);
//   - cars the player owns are never touched: they are plain vehicles that stand on a slot (claim()) and make it unavailable.
// The manager owns no engine objects. The vehicle layer gives it a host (spawn, inspect, retire, release, ...).
import { createSlotRegistry, occupantOf, refillSlot, stream } from '../../vendor/extensions/parking/index.js';
import { withLODDetail } from '../lod-detail.js';

// radius: how far from the viewer slots hold cars (the car mesh LOD distance, vehicles/parking.js CAR_LOD, plus a margin;
// past it the slot's car is drawn as an impostor from the plan, `farSlots`); hold: how far a car is kept before it is retired; max: live parked cars; perTick: cars built per update (spreads the model and body cost).
// lodDetail balanced (game/lod-detail.js): live cars only out to the balanced mesh LOD (radius stays past CAR_LOD lod2).
export const PARKING_TIERS = withLODDetail({
  HIGH: { radius: 122, hold: 131, max: 190, perTick: 4, refill: 40 },
  MEDIUM: { radius: 97, hold: 108, max: 120, perTick: 3, refill: 60 },
  LOW: { radius: 62, hold: 72, max: 56, perTick: 2, refill: 90 },
  MINIMAL: { radius: 38, hold: 48, max: 22, perTick: 1, refill: 150 },
}, {
  HIGH: { radius: 70, hold: 80, max: 90, perTick: 3 },
  MEDIUM: { radius: 56, hold: 66, max: 60 },
  LOW: { radius: 44, hold: 54, max: 32 },
}, 'parking');
export const MOVED_LIMIT = 2.5;       // metres a car may be shoved before it counts as no longer parked
export const ALARM_SECONDS = 24;
export const FLASH_SECONDS = 0.34;
export const HONK_SECONDS = 0.62;
const DAMAGE_MEMORY = 240;
const REOCCUPY_AFTER = 180;           // a slot emptied by a theft is not refilled for this long

export function createParking({ seed = 0, host, pick, registry = createSlotRegistry(), quality = 'HIGH', rebake }) {
  const live = new Map();            // slot id -> { id, alarmed, locked }
  const ids = new Map();             // slot id -> the car id that slot used last (a respawn keeps its id)
  const damage = new Map();          // slot id -> damage snapshot kept while the car is not in the world
  const emptied = new Map();         // slot id -> time the planned occupant left (stolen, driven off, wrecked)
  const forced = new Map();          // slot id -> occupant added by a refill
  const claimed = new Map();         // slot id -> car id of an owned car that stands there
  const alarms = new Map();          // car id -> { slot, until, flashAt, honkAt, on, byPlayer }
  const exclusions = new Map();      // owner -> list
  let tier = quality, lastView = null, scanDirty = true, nextRefill = Infinity, owed = 0, refilled = 0, taken = 0;
  const stats = { spawned: 0, retired: 0, released: 0, wrecked: 0, refills: 0, alarms: 0 };

  registry.onChange(change => {
    scanDirty = true;
    if (change.type === 'registered') for (const slot of change.slots) if (slot.lane) host.curbLane?.(slot.lane);
    if (change.type === 'unregistered') for (const slot of change.slots) { forced.delete(slot.id); damage.delete(slot.id); emptied.delete(slot.id); }
  });

  const occupancy = slot => {
    if (claimed.has(slot.id)) return null;
    if (forced.has(slot.id)) return forced.get(slot.id);
    if (emptied.has(slot.id)) return null;
    return occupantOf(slot, { seed, pick });
  };
  const position = slot => {
    const occupant = occupancy(slot);
    const [x, y, z] = slot.position;
    const yaw = slot.yaw + (occupant?.yawJitter ?? 0);
    const lateral = occupant?.lateralJitter ?? 0;
    // Jitter sideways across the car's heading (its own right-hand side).
    return { occupant, yaw, position: [x + Math.cos(yaw) * lateral, y, z - Math.sin(yaw) * lateral] };
  };

  function vacate(slot, now, why) {
    emptied.set(slot.id, now);
    forced.delete(slot.id);
    damage.delete(slot.id);
    live.delete(slot.id);
    owed++;
    taken++;
    stats[why === 'wrecked' ? 'wrecked' : 'released']++;
  }

  function scan(now) {
    for (const [slotId, entry] of [...live]) {
      const slot = registry.get(slotId);
      if (!slot) { host.retire(entry.id); live.delete(slotId); continue; }
      const info = host.inspect(entry.id);
      if (!info) { live.delete(slotId); continue; }
      if (info.gone) {
        live.delete(slotId);
        if (info.gone === 'restore' || info.gone === 'retired') continue;
        vacate(slot, now, 'taken');
        continue;
      }
      const dx = info.position[0] - slot.position[0], dz = info.position[2] - slot.position[2];
      if (info.occupied || info.driver || Math.hypot(dx, dz) > MOVED_LIMIT || info.upset) {
        host.release(entry.id);
        alarms.delete(entry.id);
        vacate(slot, now, 'taken');
      } else if (info.destroyed && !entry.wrecked) {
        // A wreck stays where it burnt out, but the street gets a replacement car elsewhere.
        entry.wrecked = true;
        owed++;
        stats.wrecked++;
      }
    }
    // Cars the player owns: a stopped, empty one standing on a slot claims it (so nothing is built or refilled under it); a
    // claim ends when the car has moved away. The owned car itself is an ordinary vehicle and never touched here.
    const owned = host.ownedCars?.() ?? [];
    for (const [slotId, carId] of claimed) {
      const car = owned.find(candidate => candidate.id === carId);
      if (car && !isNear(registry.get(slotId), car.position)) claimed.delete(slotId);
    }
    for (const car of owned) {
      if (!car.parked) continue;
      const found = registry.near(car.position[0], car.position[2], 3.2)[0];
      if (found && !claimed.has(found.slot.id)) claimed.set(found.slot.id, car.id);
    }
  }
  const isNear = (slot, point, limit = 3.2) => slot && Math.hypot(slot.position[0] - point[0], slot.position[2] - point[2]) < limit;

  function retire(slotId, entry) {
    if (alarms.has(entry.id)) return false;
    const snapshot = host.retire(entry.id);
    if (snapshot === false) return false;
    if (snapshot) {
      damage.set(slotId, snapshot);
      if (damage.size > DAMAGE_MEMORY) damage.delete(damage.keys().next().value);
    }
    live.delete(slotId);
    stats.retired++;
    return true;
  }

  function materialise(observer, limits, now) {
    const budget = { left: limits.perTick };
    const near = registry.near(observer.x, observer.z, limits.radius);
    for (const { slot } of near) {
      if (budget.left <= 0 || live.size >= limits.max) break;
      if (live.has(slot.id) || claimed.has(slot.id)) continue;
      const { occupant, yaw, position: at } = position(slot);
      if (!occupant) continue;
      if (host.loaded && !host.loaded(at[0], at[2])) continue;
      if (host.blocked(at, slot)) continue;
      const hint = ids.get(slot.id);
      const id = host.spawn({ slot, id: hint, modelId: occupant.modelId, paint: occupant.paint, position: at, yaw,
        locked: occupant.locked, damage: damage.get(slot.id) });
      if (!id) continue;
      ids.set(slot.id, id);
      damage.delete(slot.id);
      live.set(slot.id, { id, alarmed: occupant.alarmed, locked: occupant.locked, wrecked: false });
      stats.spawned++;
      budget.left--;
    }
    return budget.left < limits.perTick;
  }

  function doRefill(observer, limits, now) {
    if (!owed || now < nextRefill) return;
    const occupied = new Set();
    for (const slot of registry.all()) if (live.has(slot.id) || claimed.has(slot.id) || occupancy(slot)) occupied.add(slot.id);
    const random = stream(seed, `refill#${stats.refills}`);
    const slot = refillSlot(registry.all(), { occupied, viewers: [[observer.x, observer.z]], minDistance: limits.hold + 12, random,
      accept: candidate => candidate.public !== false && !(now - (emptied.get(candidate.id) ?? -Infinity) < REOCCUPY_AFTER) });
    nextRefill = now + limits.refill * (0.7 + random() * 0.6);
    if (!slot) return;
    const made = occupantOf(slot, { seed: seed + 1 + stats.refills, pick, density: 1 });
    if (!made) return;
    forced.set(slot.id, made);
    emptied.delete(slot.id);
    damage.delete(slot.id);
    owed--;
    refilled++;
    stats.refills++;
  }

  function flash(now) {
    for (const [id, alarm] of alarms) {
      const info = host.inspect(id);
      const gone = !info || info.gone || info.destroyed || now >= alarm.until || (info.driver && now - alarm.since > 4);
      if (gone) {
        alarms.delete(id);
        if (info && !info.gone) host.setLights?.(id, null);
        host.emit?.('vehicle:alarm-end', { id });
        continue;
      }
      if (now >= alarm.flashAt) {
        alarm.on = !alarm.on;
        alarm.flashAt = now + FLASH_SECONDS;
        host.setLights?.(id, alarm.on);
      }
      if (now >= alarm.honkAt) {
        alarm.honkAt = now + HONK_SECONDS;
        host.emit?.('vehicle:alarm-pulse', { id, position: info.position });
      }
    }
  }

  return {
    registry,
    PARKING_TIERS,
    /** Register a source's slots (a garage, a lot, a driveway). Replaces that owner's earlier list. */
    registerSlots: (owner, list) => registry.register(owner, list),
    unregisterSlots(owner) {
      for (const slot of registry.ownedBy(owner)) {
        const entry = live.get(slot.id);
        if (entry) { host.retire(entry.id); live.delete(slot.id); }
        ids.delete(slot.id);
      }
      return registry.unregister(owner);
    },
    /** Areas the kerb must keep clear (bus stops, loading zones). The list is read by `exclusions()` for the next bake. */
    registerExclusions(owner, list) {
      exclusions.set(owner, list);
      if (rebake) registry.register('kerb', rebake([...exclusions.values()].flat()));
      scanDirty = true;
    },
    unregisterExclusions(owner) {
      exclusions.delete(owner);
      if (rebake) registry.register('kerb', rebake([...exclusions.values()].flat()));
      scanDirty = true;
    },
    exclusions: () => [...exclusions.values()].flat(),
    /** An owned car stands on a slot: nothing spawns there and the slot is never refilled. */
    claim(slotId, carId) { if (!registry.has(slotId)) return false; claimed.set(slotId, carId); return true; },
    claimNear(carId, point, limit = 3.2) {
      const found = registry.near(point[0], point[2], limit)[0];
      return found ? this.claim(found.slot.id, carId) && found.slot.id : null;
    },
    release(carId) { for (const [slotId, id] of claimed) if (id === carId) claimed.delete(slotId); },
    occupantAt: slotId => { const slot = registry.get(slotId); return slot ? occupancy(slot) : null; },
    carAt: slotId => live.get(slotId)?.id ?? null,
    slotOf(carId) { for (const [slotId, entry] of live) if (entry.id === carId) return registry.get(slotId); return null; },
    /** Is this car one the parking layer manages right now? */
    manages: carId => [...live.values()].some(entry => entry.id === carId),
    /** The player (or a thief) broke into a parked car. Returns true when the alarm went off. */
    brokeIn(carId, now, { byPlayer = true } = {}) {
      const entry = [...live.values()].find(candidate => candidate.id === carId);
      if (!entry || !entry.alarmed || alarms.has(carId)) return false;
      entry.alarmed = false;
      alarms.set(carId, { until: now + ALARM_SECONDS, since: now, flashAt: now, honkAt: now, on: false, byPlayer });
      stats.alarms++;
      host.emit?.('vehicle:alarm', { id: carId, position: host.inspect(carId)?.position, byPlayer, duration: ALARM_SECONDS });
      return true;
    },
    alarming: carId => alarms.has(carId),
    /** The vehicle layer lost every parked car at once (a quick load): rebuild from the plan. */
    reset() {
      live.clear(); alarms.clear(); damage.clear(); emptied.clear(); forced.clear(); ids.clear();
      owed = 0; refilled = 0; lastView = null; scanDirty = true; nextRefill = Infinity;
    },
    /** True while the manager has work between viewer moves (alarms flashing, cars still queued to build). */
    get busy() { return alarms.size > 0 || scanDirty; },
    update(observer, quality, now) {
      if (quality !== tier) { tier = quality; scanDirty = true; }
      const limits = PARKING_TIERS[tier] ?? PARKING_TIERS.HIGH;
      if (alarms.size) flash(now);
      const moved = !lastView || Math.hypot(observer.x - lastView.x, observer.z - lastView.z) > 4;
      // Watching the live cars is cheap (a few dozen lookups) and catches theft and damage; the spatial work waits for the viewer.
      scan(now);
      if (!moved && !scanDirty && !(owed && now >= nextRefill)) return;
      for (const [slotId, entry] of [...live]) {
        const slot = registry.get(slotId);
        if (slot && Math.hypot(slot.position[0] - observer.x, slot.position[2] - observer.z) > limits.hold) retire(slotId, entry);
      }
      const built = materialise(observer, limits, now);
      if (owed && !Number.isFinite(nextRefill)) nextRefill = now + limits.refill * 0.5;
      doRefill(observer, limits, now);
      lastView = moved || built ? { x: observer.x, z: observer.z } : lastView;
      // Keep scanning (without the viewer moving) until the radius is built out.
      scanDirty = built;
    },
    stats() {
      const byDistrict = {};
      for (const slotId of live.keys()) { const d = registry.get(slotId)?.district ?? 'none'; byDistrict[d] = (byDistrict[d] ?? 0) + 1; }
      return { slots: registry.size, live: live.size, damaged: damage.size, emptied: emptied.size, forced: forced.size, claimed: claimed.size,
        owed, refilled, taken, alarms: alarms.size, byDistrict, ...stats };
    },
    /**
     * Occupied slots between `inner` and `outer` metres of the viewer that hold no car right now (not built yet, or past the
     * parking radius), with the car the plan puts there: the vehicle layer draws these as impostors. Damaged slots are left out.
     */
    farSlots(observer, inner, outer) {
      const out = [];
      for (const { slot, distance } of registry.near(observer.x, observer.z, outer)) {
        if (distance < inner || live.has(slot.id) || claimed.has(slot.id) || damage.has(slot.id)) continue;
        const { occupant, yaw, position: at } = position(slot);
        if (occupant) out.push({ slot: slot.id, distance, modelId: occupant.modelId, paint: occupant.paint, position: at, yaw });
      }
      return out;
    },
    liveCars: () => [...live].map(([slotId, entry]) => ({ slot: slotId, id: entry.id, locked: entry.locked, alarmed: entry.alarmed })),
  };
}
