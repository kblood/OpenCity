// B9 buildings in OpenCity: the kit's runtime (doors, locks, interiors, lights, business hours), the property ledger and the
// multi-car garage registry, wired to the city's physics, vehicles, wallet and HUD. The shells themselves ride the city's
// mass batch and tile colliders (sites.js); view.js draws interiors, glass, lit panels, signs and door leaves.
//
// Garages (docs/B9_BUILDINGS_PLAN.md §7):
//  - Drive into an owned garage, stop, press J (or just get out inside): the car is stored in a free slot and stays the
//    player's. Stored cars stand in their slots while the garage is within the display radius and leave the world
//    beyond it, so a full warehouse costs nothing across town.
//  - Getting into a stored car takes it out. It becomes C8's registered car (`vehicles.ownedId`) for the shops.
//  - At a garage, J opens its page: buy or upgrade, insure a car, have a car delivered here (valet).
//  - A wrecked insured car comes back to its slot after a delay for a fee; an uninsured one is gone.
import { createBuildingRuntime, createPropertyLedger, TIER_RULES } from '../../vendor/extensions/buildings/index.js';
import { createVehicleRegistry } from '../../vendor/extensions/garages/index.js';
import { COLLISION } from '../physics.js';
import { vehicleModel } from '../vehicles/catalog.js';
import { createBuildingsView } from './view.js';

export { applySites, planSites, siteFootprints, SITES, waterfrontSites } from './sites.js';

const SCHEMA = 'opencity.buildings.v1';
const RUNTIME_TIER = { MINIMAL: 'minimal', LOW: 'low', MEDIUM: 'mid', HIGH: 'high' };
/** Stored cars stand in their slots within this distance of the garage (metres); they leave the world 25 m further out. */
export const DISPLAY_RADIUS = Object.freeze({ MINIMAL: 45, LOW: 60, MEDIUM: 75, HIGH: 95 });
/**
 * A garage that comes with a rented room or lock-up (`def.property`) is taken by renting that property, never bought on its
 * own: its tier price is 0, so its garage page used to offer it for free. Until the player rents it, its spot opens the
 * property's rent page; once rented (the parking comes with the rent) it is an ordinary garage.
 */
export const rentalPlace = (def, owned) => (def?.property && !owned ? { kind: 'room', property: def.property } : null);
export const PRICES = Object.freeze({ insurance: 400, claimFee: 250, claimDelay: 90, valetFee: 150, valetDelay: 25 });
const dollars = amount => '$' + Math.round(amount).toLocaleString('en-US');
const BUILD_SCHEMA = 'opencity.vehicle-build.v1';
const buildOf = ({ modelId, paint }) => ({ schema: BUILD_SCHEMA, modelId, paint });
const label = model => vehicleModel(model)?.label ?? model;

function insideBox(center, size, yaw, p, margin = 0) {
  const dx = p[0] - center[0], dz = p[2] - center[2], c = Math.cos(yaw), s = Math.sin(yaw);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.abs(lx) <= size[0] / 2 + margin && Math.abs(lz) <= size[2] / 2 + margin && Math.abs(p[1] - center[1]) <= size[1] / 2 + 1;
}
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

const STYLE = `
.b9-prompt{position:absolute;left:50%;bottom:calc(186px * var(--hud-scale,1));transform:translateX(-50%);padding:5px 12px;border-radius:5px;
  background:#0a0f14cc;color:#f6f1e3;font:600 calc(14px * var(--hud-scale,1))/1.3 system-ui,sans-serif;pointer-events:none;z-index:5;
  white-space:pre-line;text-align:center}
.b9-prompt:empty{display:none}
.shop-dialog .b9-status{font-size:.85em;opacity:.8;margin:0 0 6px}
`;

export function createCityBuildings({ scene, city, physics, vehicles, host, wallet, parent, message = () => {}, pause = () => {},
  timeWeather, tier: startTier = 'HIGH', shopKey = () => 'J', life = null, test = null, facades = null }) {
  const sites = city.buildingSites ?? [];
  const adapter = physics.adapter ?? physics;
  let tier = startTier, clock = 0, days = 0, lastHour = null, pendingBindings = [], doorsMoved = false;

  // --- state: property, garages, building runtime --------------------------------------------------------------------
  const property = createPropertyLedger({ emit: host.emit, today: () => days + (timeWeather?.hour ?? 12) / 24 });
  const registry = createVehicleRegistry({ emit: host.emit, now: () => clock, quality: RUNTIME_TIER[tier] });
  const garages = new Map(); // id → { def, site, cell, label }
  const owns = id => property.owns(id) || (garages.has(id) && registry.garage(id).owned);
  const view = createBuildingsView({ parent: scene, sites, tier, facades });
  const blockers = new Map(); // door id → { handle, at, active }
  const runtime = createBuildingRuntime({
    emit: host.emit, owns, quality: RUNTIME_TIER[tier],
    onDoor(def, openness, passable) {
      view.setDoor(def.id, openness);
      doorsMoved = true;
      const blocker = blockers.get(def.id);
      if (!blocker || blocker.active === !passable) return;
      blocker.active = !passable;
      if (blocker.active) adapter.resumeBody(blocker.handle, { position: blocker.at });
      else adapter.suspendBody(blocker.handle);
    },
    onLight: (id, level) => view.setLevel(id, level),
  });

  for (const site of sites) {
    for (const item of site.properties) property.add(item);
    for (const def of site.garages) {
      registry.addGarage({ id: def.id, kind: def.kind, label: def.label, tiers: def.tiers, owned: def.owned ?? false,
        property: def.property ?? null, position: def.entry ?? def.slots[0].at,
        slots: def.slots.map(slot => ({ id: slot.id, kind: slot.kind, position: slot.at, yaw: slot.yaw })) });
      garages.set(def.id, { def, site, label: def.label, cell: def.cell ? site.cells.find(cell => cell.id === def.cell) : null });
    }
    // Closed doors block (a static box per leaf set); a passable door suspends its blocker.
    for (const door of site.doors) {
      const [w, h, d] = door.size, yaw = door.yaw ?? 0;
      const handle = adapter.addBody([{ type: 'box', size: [w, h, Math.max(d, 0.2)], orientation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] }],
        0, { position: door.at }, { userData: { surface: door.kind === 'roller' ? 'metal' : 'wood' }, contacts: false, group: COLLISION.city });
      blockers.set(door.id, { handle, at: door.at, active: true });
    }
    runtime.add(site);
  }
  const subscriptions = [];
  const on = (name, listener) => subscriptions.push(host.on(name, listener));
  // Ownership changes move locks and lights.
  for (const name of ['property:bought', 'property:rented', 'property:released', 'property:lapsed', 'property:restored',
    'garages:purchased', 'garages:restored']) on(name, () => runtime.refresh());
  // A rented room's parking comes with it.
  on('property:rented', ({ property: id }) => {
    for (const [gid, { def }] of garages) if (def.property === id && !registry.garage(gid).owned) registry.purchase(gid);
  });

  // --- cars -------------------------------------------------------------------------------------------------------------
  const pendingDrops = new Map(); // vehicle id → { position, yaw } while a valet drop waits for a clear kerb
  function register(worldId, garage = null) {
    const ident = vehicles.identity(worldId);
    if (!ident) return { ok: false, reason: 'missing' };
    const known = registry.byWorld(worldId);
    if (known) return { ok: true, id: known.id };
    const result = registry.register({ class: 'car', model: ident.modelId, build: buildOf(ident), status: 'out', worldId, garage });
    if (result.ok) vehicles.keep(worldId, true);
    return result;
  }
  function zoneOf(point, vehicle = false) {
    for (const [id, garage] of garages) {
      const { def, cell } = garage;
      const inside = cell ? insideBox(cell.center, cell.size, cell.yaw ?? 0, point, vehicle ? -0.2 : 0)
        : def.slots.some(slot => flat(slot.at, point) < 2.6 && Math.abs(point[1] - slot.at[1]) < 2);
      if (inside) return { id, garage, inside: true };
      if (!vehicle && def.entry && flat(def.entry, point) < 3.5 && Math.abs(point[1] - def.entry[1]) < 2) return { id, garage, inside: false };
    }
    return null;
  }
  function storeCar(worldId, garageId) {
    if (!registry.garage(garageId).owned) return `${garages.get(garageId).label} is not yours.`;
    const record = registry.byWorld(worldId);
    if (!record && worldId === vehicles.identity()?.id && !vehicles.storable()) return 'This vehicle cannot be stored.';
    if (!record && registry.space('car', garageId) === 0) return 'This garage is full.';
    const registered = register(worldId, garageId);
    if (!registered.ok) return registered.reason === 'no-space' ? 'This garage is full.' : 'This vehicle cannot be stored.';
    const ident = vehicles.identity(worldId);
    const stored = registry.store(registered.id, garageId, null, buildOf(ident));
    if (!stored.ok) return stored.reason === 'full' ? 'This garage is full.' : `Cannot store it here (${stored.reason}).`;
    vehicles.keep(worldId, true);
    if (vehicles.ownedId === worldId) vehicles.setOwned(null);
    return '';
  }
  /** Stands the player on the garage's apron facing the street (storing in a bay whose doors are both blocked). */
  function leaveGarage(garageId) {
    const { def, cell } = garages.get(garageId);
    if (!def.entry) return false;
    const from = cell?.center ?? def.slots[0]?.at ?? def.entry;
    return vehicles.exitTo([def.entry[0], def.entry[1] + 0.05, def.entry[2]], Math.atan2(def.entry[0] - from[0], def.entry[2] - from[2]));
  }
  on('vehicle:seated', ({ vehicleId }) => {
    const record = registry.byWorld(vehicleId);
    if (!record) return;
    if (record.status === 'stored') {
      registry.retrieve(record.id);
      message(`${label(record.model)} out of ${garages.get(record.garage)?.label ?? 'the garage'}.`);
    }
    const owned = vehicles.ownedId;
    if (!owned || registry.byWorld(owned)) vehicles.setOwned(vehicleId);
  });
  on('vehicle:exited', ({ vehicleId, occupantId }) => {
    if (occupantId !== 'player') return;
    const car = vehicles.combatCar(vehicleId);
    if (!car || car.destroyed) return;
    const zone = zoneOf(car.position, true);
    if (!zone?.garage.cell || !registry.garage(zone.id).owned) return;
    const record = registry.byWorld(vehicleId);
    if (record?.status === 'stored') return;
    if (!record && vehicleId !== vehicles.ownedId) return; // a stolen car is stored on purpose (J), never by walking away
    if (!storeCar(vehicleId, zone.id)) message(`${label(car.modelId)} stored in ${zone.garage.label}.`);
  });
  on('vehicle:destroyed', ({ id }) => {
    const record = registry.byWorld(id);
    if (!record) return;
    registry.destroyed(record.id);
    if (record.insured) {
      const paid = wallet.spend(PRICES.claimFee, true);
      registry.claim(record.id, { fee: paid, delay: PRICES.claimDelay });
      message(`Insurance: your ${label(record.model)} goes back to ${garages.get(record.garage)?.label} (${dollars(paid)}).`);
    } else {
      registry.sell(record.id, { reason: 'wrecked' });
      message(`Your ${label(record.model)} was not insured.`);
    }
  });
  on('garages:delivered', ({ id, position, yaw }) => { if (position) pendingDrops.set(id, { position, yaw }); });
  on('city:quick-load', () => {
    for (const [vid, worldId] of pendingBindings) {
      if (!vehicles.combatCar(worldId) || registry.byWorld(worldId)) continue;
      try { registry.bind(vid, worldId); vehicles.keep(worldId, true); } catch { /* the record went away with the save */ }
    }
    pendingBindings = [];
    lastOwned = undefined;
  });

  const inGarage = (id, at) => { const { cell, def } = garages.get(id); return cell ? insideBox(cell.center, cell.size, cell.yaw ?? 0, at, 1)
    : def.slots.some(slot => flat(slot.at, at) < 4); };
  // Stored cars stand in their slots near the garage and leave the world far from it.
  function updateDisplays(at) {
    const near = DISPLAY_RADIUS[tier];
    let changed = false;
    for (const [gid] of garages) {
      const g = registry.garage(gid);
      if (!g.owned) continue;
      const distance = flat(g.position, at);
      if (distance > near && distance < near + 25) continue;
      for (const { slot, vehicle, display } of registry.displaySlots(gid)) {
        if (!vehicle || !display) continue;
        if (distance <= near && vehicle.worldId == null && flat(slot.position, at) > 3.5) {
          const worldId = vehicles.spawnOwned(slot.position, { modelId: vehicle.build?.modelId ?? vehicle.model, paint: vehicle.build?.paint, yaw: slot.yaw });
          if (worldId) { registry.bind(vehicle.id, worldId); changed = true; }
        } else if (distance > near + 25 && vehicle.worldId != null) {
          if (vehicles.despawnKept(vehicle.worldId)) { registry.unbind(vehicle.id); changed = true; }
        } else if (vehicle.worldId != null && !inGarage(gid, at)) {
          // A car stored where the player left it moves to its bay once the player is out of the garage (the next car fits).
          const car = vehicles.combatCar(vehicle.worldId);
          if (car && flat(car.position, slot.position) > 1.2 && flat(car.position, at) > 3.5 && vehicles.despawnKept(vehicle.worldId)) {
            registry.unbind(vehicle.id);
            const worldId = vehicles.spawnOwned(slot.position, { modelId: vehicle.build?.modelId ?? vehicle.model, paint: vehicle.build?.paint, yaw: slot.yaw });
            if (worldId) registry.bind(vehicle.id, worldId);
            changed = true;
          }
        }
      }
    }
    for (const [id, { position, yaw }] of pendingDrops) {
      const record = registry.vehicle(id);
      if (record.status !== 'out' || record.worldId != null) { pendingDrops.delete(id); continue; }
      if (flat(position, at) < 4) continue; // never onto the player
      const worldId = vehicles.spawnOwned(position, { modelId: record.build?.modelId ?? record.model, paint: record.build?.paint, yaw });
      if (!worldId) continue;
      registry.bind(id, worldId);
      pendingDrops.delete(id);
      message(`Your ${label(record.model)} has arrived.`);
      changed = true;
    }
    return changed;
  }

  // --- prompt and the garage / room page ------------------------------------------------------------------------------
  const style = document.createElement('style');
  style.textContent = STYLE;
  const prompt = document.createElement('div');
  prompt.className = 'b9-prompt';
  const dialog = document.createElement('dialog');
  dialog.className = 'shop-dialog b9-dialog';
  dialog.setAttribute('aria-labelledby', 'b9-heading');
  parent?.append(style, prompt, dialog);
  let place = null, status = '', revision = 0;

  function nearbyRoom(at) {
    for (const site of sites) for (const item of site.properties) {
      const door = site.doors.find(d => d.id === item.door);
      if (door && flat(door.at, at) < 2.4 && Math.abs(at[1] - (door.at[1] - door.size[1] / 2)) < 1.6) return { site, item, door };
    }
    return null;
  }
  function whereAmI() {
    const at = vehicles.target, point = [at.x, at.y, at.z];
    if (vehicles.driving) {
      if (!vehicles.canService()) return null;
      const car = vehicles.current;
      if (!car) return null;
      const zone = zoneOf(car.position, true);
      if (zone) return rentalPlace(zone.garage.def, registry.garage(zone.id).owned) ?? { kind: 'store', garage: zone.id };
      // Pulling up at an owned garage's door: only says something when it is full (the door opens otherwise).
      for (const [id, { def }] of garages) {
        if (def.entry && registry.garage(id).owned && flat(def.entry, car.position) < 4.5) return { kind: 'store', garage: id, outside: true };
      }
      return null;
    }
    const room = nearbyRoom(point);
    if (room) return { kind: 'room', property: room.item.id };
    const zone = zoneOf(point);
    return zone ? rentalPlace(zone.garage.def, registry.garage(zone.id).owned) ?? { kind: 'garage', garage: zone.id } : null;
  }
  function promptText(spot) {
    if (!spot) return '';
    const key = shopKey();
    if (spot.kind === 'store') {
      const g = registry.garage(spot.garage), free = registry.space('car', spot.garage);
      if (!g.owned) return `${key} · ${g.label} · for sale`;
      const record = registry.byWorld(vehicles.identity()?.id);
      const fits = free || record?.garage === spot.garage;
      if (spot.outside) return fits ? '' : `${g.label} is full`;
      return record?.status === 'stored' ? '' : fits ? `${key} · Store car · ${g.label}` : `${g.label} is full`;
    }
    if (spot.kind === 'room') {
      const p = property.property(spot.property);
      return `${key} · ${p.label}${p.owned ? '' : ` · ${dollars(p.rentPerDay)}/day`}`;
    }
    const g = registry.garage(spot.garage);
    return `${key} · ${g.label}${g.owned ? '' : ` · ${dollars(registry.quote(spot.garage).price)}`}`;
  }

  function element(tag, text, to = dialog) {
    const node = document.createElement(tag);
    node.textContent = text;
    to.append(node);
    return node;
  }
  function button(to, id, text, run, disabled = false) {
    const node = element('button', text, to);
    node.type = 'button';
    node.dataset.command = id;
    node.disabled = disabled;
    const version = revision;
    node.addEventListener('click', event => {
      if (!dialog.open || version !== revision || event.detail > 1) return;
      status = run() ?? '';
      render(id);
    });
    return node;
  }
  function offer(to, id, title, detail, price, run, disabled = false) {
    const row = element('div', '', to);
    row.className = 'shop-offer';
    const text = element('span', title, row);
    element('small', detail, text);
    return button(row, id, price ? dollars(price) : 'Free', run, disabled || price > wallet.cash);
  }
  const pay = (price, apply) => {
    if (wallet.cash < price) return 'Insufficient cash.';
    const result = apply();
    if (result === false || typeof result === 'string') return result || 'Not possible right now.';
    if (price) wallet.spend(price);
    return price ? `Paid ${dollars(price)}.` : 'Done.';
  };
  const wanted = () => Boolean(life?.wanted?.stars);

  function render(focus) {
    revision++;
    dialog.replaceChildren();
    if (!place) return;
    if (place.kind === 'room') renderRoom(place.property);
    else renderGarage(place.garage);
    const feedback = element('p', status);
    feedback.className = 'shop-feedback';
    feedback.setAttribute('role', 'status');
    const done = element('button', 'Back to city');
    done.type = 'button';
    done.addEventListener('click', close);
    const again = focus && [...dialog.querySelectorAll('button')].find(node => node.dataset.command === focus && !node.disabled);
    (again ?? done).focus();
  }
  function renderRoom(id) {
    const p = property.property(id);
    element('h2', p.label).id = 'b9-heading';
    element('p', `Cash ${dollars(wallet.cash)}`).className = 'shop-balances';
    if (p.owned) element('p', `Paid until day ${Math.floor(p.paidUntil) + 1}${p.current ? ' · your safehouse' : ''}`).className = 'b9-status';
    for (const nights of [1, 3]) {
      offer(dialog, `rent-${nights}`, `${p.owned ? 'Extend' : 'Rent'} · ${nights} day${nights > 1 ? 's' : ''}`, 'Room, bed and one parking stall',
        p.rentPerDay * nights, () => wanted() ? 'Not while the police are after you.' : pay(p.rentPerDay * nights, () => { property.rent(id, { days: nights }); }));
    }
    if (p.owned && p.safehouse && !p.current) button(dialog, 'safehouse', 'Make this my safehouse', () => property.setSafehouse(id) ? 'Safehouse set.' : 'Not possible.');
  }
  function renderGarage(id) {
    const g = registry.garage(id), quote = registry.quote(id);
    element('h2', g.label).id = 'b9-heading';
    element('p', `Cash ${dollars(wallet.cash)}`).className = 'shop-balances';
    element('p', g.owned ? `${g.capacity} of ${g.slots.length} bays · ${registry.space('car', id)} free` : `${g.tiers[0].slots} bays`).className = 'b9-status';
    if (quote.action === 'purchase') {
      offer(dialog, 'buy', `Buy ${g.label}`, `${quote.slots} bays for your cars`, quote.price,
        () => wanted() ? 'Not while the police are after you.' : pay(quote.price, () => registry.purchase(id).ok));
      return;
    }
    if (quote.action === 'upgrade') {
      offer(dialog, 'upgrade', 'Open more bays', `${g.capacity} → ${quote.slots} bays`, quote.price, () => pay(quote.price, () => registry.upgrade(id).ok));
    }
    const here = g.position;
    for (const v of registry.vehicles()) {
      const where = v.status === 'stored' ? (v.garage === id ? 'In this garage' : `At ${garages.get(v.garage)?.label}`)
        : v.status === 'out' ? (v.worldId != null ? 'Out in the city' : 'Parked somewhere in the city') : v.status;
      const row = element('div', '');
      row.className = 'shop-offer';
      const text = element('span', label(v.model), row);
      element('small', `${where}${v.insured ? ' · insured' : ''}`, text);
      if (!v.insured && ['out', 'stored'].includes(v.status)) {
        button(row, `insure-${v.id}`, `Insure · ${dollars(PRICES.insurance)}`, () => pay(PRICES.insurance, () => registry.setInsured(v.id, true)),
          PRICES.insurance > wallet.cash);
      }
      const away = v.status === 'stored' && v.garage !== id || v.status === 'out' && v.worldId == null;
      if (away) {
        button(row, `valet-${v.id}`, `Deliver here · ${dollars(PRICES.valetFee)}`, () => pay(PRICES.valetFee, () => {
          if (v.worldId != null && !vehicles.despawnKept(v.worldId)) return 'That car is in use.';
          if (v.worldId != null) registry.unbind(v.id);
          const result = registry.deliver(v.id, { position: here, yaw: garages.get(id).def.slots[0].yaw ?? 0, delay: PRICES.valetDelay, fee: PRICES.valetFee });
          return result.ok ? undefined : `Cannot deliver it (${result.reason}).`;
        }), PRICES.valetFee > wallet.cash);
      }
    }
  }
  function close() {
    if (!dialog.open) return;
    dialog.close();
    place = null;
    pause(false);
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });

  function action(code) {
    if (code !== 'KeyJ') return false;
    const spot = whereAmI();
    if (!spot) return false;
    // Outside a full garage the door prompt already says so: J is taken (nothing else acts on it here) without a second,
    // identical message stacked on the prompt.
    if (spot.kind === 'store' && spot.outside) return Boolean(promptText(spot));
    if (spot.kind === 'store' && registry.garage(spot.garage).owned) {
      const id = vehicles.identity()?.id;
      if (registry.byWorld(id)?.status === 'stored') return false;
      const refusal = storeCar(id, spot.garage);
      if (refusal) { message(refusal); return true; }
      // Out through a door when one opens; in a full two-car bay neither does, so the player walks out of the garage.
      if (!vehicles.toggle()) leaveGarage(spot.garage);
      message(`${label(vehicles.identity(id).modelId)} stored in ${registry.garage(spot.garage).label}.`);
      return true;
    }
    place = spot.kind === 'store' ? { kind: 'garage', garage: spot.garage } : spot;
    status = '';
    render();
    dialog.showModal();
    pause(true);
    return true;
  }

  // --- save -----------------------------------------------------------------------------------------------------------
  vehicles.registerCheckpoint?.('buildings', {
    capture: () => ({ schema: SCHEMA, days, registry: registry.capture(), property: property.capture(),
      bindings: registry.vehicles().filter(v => v.worldId != null).map(v => [v.id, v.worldId]) }),
    prepareRestore(raw) {
      if (raw != null && (raw.schema !== SCHEMA || !Number.isFinite(raw.days) || !Array.isArray(raw.bindings))) throw new Error('Damaged buildings save');
      const garagesPlan = registry.prepareRestore(raw?.registry ?? null);
      const propertyPlan = property.prepareRestore(raw?.property ?? null);
      return {
        commit() { garagesPlan.commit(); propertyPlan.commit(); days = raw?.days ?? 0; pendingBindings = raw?.bindings ?? []; pendingDrops.clear(); },
        notify() { garagesPlan.notify?.(); propertyPlan.notify?.(); runtime.refresh(); },
      };
    },
  }, null);

  // --- frame ----------------------------------------------------------------------------------------------------------
  let lastOwned, displayAt = -Infinity, promptAt = -Infinity, last;
  function tick(now, running = true) {
    const dt = last === undefined ? 0 : Math.min(0.1, (now - last) / 1000);
    last = now;
    clock = now / 1000;
    const hour = timeWeather?.hour ?? 12;
    if (lastHour != null && hour < lastHour - 12) { days++; }
    if (lastHour == null || Math.floor(hour) !== Math.floor(lastHour)) property.step();
    lastHour = hour;
    const at = vehicles.target;
    const dark = timeWeather?.dark ?? 0;
    runtime.frame({ hour, dark, viewer: [at.x, at.y, at.z], vehicle: vehicles.driving });
    view.setDark(dark);
    doorsMoved = false;
    runtime.step(dt);
    registry.step(clock);
    let changed = doorsMoved || view.updateVisibility(at.x, at.z);
    // C8's registered car joins the registry (and a free slot) as soon as it is the player's.
    if (vehicles.ownedId !== lastOwned) {
      lastOwned = vehicles.ownedId;
      if (lastOwned && !registry.byWorld(lastOwned) && register(lastOwned).ok) message('Car added to your garages.');
    }
    if (clock - displayAt > 0.5) { displayAt = clock; changed = updateDisplays([at.x, at.y, at.z]) || changed; }
    if (clock - promptAt > 0.15) {
      promptAt = clock;
      const text = running && !dialog.open ? promptText(whereAmI()) : '';
      if (prompt.textContent !== text) prompt.textContent = text;
    }
    return view.flush() || changed;
  }

  return {
    runtime, registry, property, view,
    tick,
    action,
    /** True while a door is moving (the frame loop keeps rendering). */
    get active() { return runtime.doors.list().some(def => { const s = runtime.doors.state(def.id); return s.openness !== s.target; }); },
    /** Tier name (MINIMAL…HIGH) and the city's draw distance. */
    setQuality(next, distance) {
      tier = next;
      runtime.setQuality(RUNTIME_TIER[next]);
      registry.setQuality(RUNTIME_TIER[next]);
      const at = vehicles.target;
      view.setQuality(next, distance, at.x, at.z);
    },
    get warmRoots() { return view.warmRoots; },
    /** Business slots (gamesystems.business-slot.v1) for the B10 binder. */
    businesses: filter => runtime.businesses(filter),
    business: id => runtime.business(id),
    publishLocations() {
      for (const g of registry.garages()) if (g.owned) host.emit('map:marker', { id: g.id, position: g.position, kind: 'home-garage' });
    },
    stats() {
      return { ...view.stats(), doors: blockers.size, garages: garages.size, owned: registry.vehicles().length,
        stored: registry.vehicles({ status: 'stored' }).length, displayed: registry.vehicles().filter(v => v.worldId != null).length,
        tierRules: TIER_RULES[RUNTIME_TIER[tier]] };
    },
    test: test ? {
      sites: () => sites.map(site => ({ id: site.id, name: site.name, archetype: site.archetype, lot: site.lot, bounds: site.bounds,
        doors: site.doors.map(d => ({ id: d.id, at: d.at, kind: d.kind })), garages: site.garages.map(g => ({ id: g.id, entry: g.entry, slots: g.slots })),
        cells: site.cells.map(c => ({ id: c.id, center: c.center })), signs: site.signs.map(s => s.text) })),
      doors: () => runtime.doors.list().map(def => runtime.doors.state(def.id)),
      inside: () => runtime.inside(),
      vehicles: () => registry.vehicles(),
      garage: id => registry.garage(id),
      grant: (garageId) => registry.purchase(garageId),
      /** Hold a door open whatever its lock (evidence shots of a lock-up's inside). */
      open: id => runtime.doors.open(id, { force: true }),
      store: garageId => storeCar(vehicles.identity()?.id, garageId),
      lights: () => runtime.lights(),
      place: () => whereAmI(),
      probe: () => ({ driving: vehicles.driving, service: vehicles.canService(), current: vehicles.identity()?.id ?? null,
        owned: vehicles.ownedId ?? null, at: vehicles.current?.position ?? null }),
      prompt: () => prompt.textContent,
      deliver: (id, position) => registry.deliver(id, { position, delay: 0 }),
      days: () => days,
    } : null,
    dispose() {
      close();
      for (const off of subscriptions) off?.();
      for (const { handle } of blockers.values()) adapter.remove(handle);
      blockers.clear();
      runtime.dispose();
      registry.dispose();
      property.dispose();
      view.dispose();
      style.remove(); prompt.remove(); dialog.remove();
    },
  };
}
