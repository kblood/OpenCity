// B10 businesses: the OpenCity adapter for the GameSystems business kit (extensions/business, docs/business_system.md).
// The kit holds every rule (hours, stock, prices, transactions, eating, customer flow, robbery, fuel, bank). This file gives it a body:
// slots from B9 (or the provisional lots in lots.js), staff figures, customers from the pedestrian system, prompts and dialogs, the
// vehicle fuel store, the explosion and fire of a burning pump, the police response to a stick-up, and saving with the wallet.
import * as THREE from 'three';
import { createBusinessSystem } from '../../vendor/extensions/business/index.js';
import { COLLISION } from '../physics.js';
import { DISTRICT_PRICE } from '../economy/model.js';
import { requireVendor } from '../vendor-capabilities.js';
import { createCaptions } from './captions.js';
import { createStaffFigures } from './staff.js';
import { STICKUP, createStickup } from './stickup.js';
import { buildSigns } from './signs.js';
import { buildDecor } from './decor.js';
import { createBusinessUI, say } from './ui.js';

const ACTIVE_RADIUS = 72, DECOR_RADIUS = 110, FLOOR = 0.16;
const CUSTOMER_BODIES = { MINIMAL: 2, LOW: 4, MEDIUM: 8, HIGH: 12 };
const dollars = n => '$' + Math.round(n).toLocaleString('en-US');
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const lamp = { open: new THREE.MeshBasicMaterial({ color: 0x59e08a }), closed: new THREE.MeshBasicMaterial({ color: 0xd8483b }), robbed: new THREE.MeshBasicMaterial({ color: 0xf2a53a }) };

function mulberry(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

export function createCityBusinesses({ scene, camera, city, physics, vehicles, combat, life, host, wallet, parent, message, input, wake, pause,
  timeWeather, shopKey = () => 'J', subtitles = () => true, buildings = null, tier: startTier = 'HIGH', test = null }) {
  const random = mulberry((city.seed ?? 1) ^ 0xb10b);
  const events = [];
  const biz = requireVendor('business', createBusinessSystem({
    wallet, random, quality: startTier, districtPrice: DISTRICT_PRICE,
    hour: () => timeWeather.hour,
    emit(name, detail) { events.push({ name, detail }); host.emit(name, detail); },
    vitals: {
      onHealth(points) {
        const room = Math.max(0, combat.shop.healthMax - combat.shop.health), got = Math.min(room, points);
        if (got > 0) combat.shop.useAid('health', got);
        return got;
      },
      onArmor(points) {
        const room = Math.max(0, combat.shop.armorMax - combat.shop.armor), got = Math.min(room, points);
        if (got > 0) combat.shop.useAid('armor', got);
        return got;
      },
      read: () => ({ health: combat.shop.health, healthMax: combat.shop.healthMax, armor: combat.shop.armor, armorMax: combat.shop.armorMax }),
    },
  }));
  const slots = buildings?.businesses?.() ?? city.businessLots?.slots ?? [];
  for (const slot of slots) biz.register(slot);
  wallet.attach?.('business', { capture: () => biz.capture(), prepareRestore: saved => biz.prepareRestore(saved) });

  const root = new THREE.Group();
  root.name = 'Businesses';
  scene.add(root);
  const staff = createStaffFigures({ parent: root });
  const figures = new Map(), lamps = new Map(), shutters = new Map(), pumpMarks = new Map();
  const plazaUnits = city.plazaUnits?.units ?? [];
  const signs = [...(city.businessLots?.lots ?? []), ...plazaUnits].flatMap(lot => lot.signs);
  const signMesh = buildSigns(root, signs);
  // storefront decor: glass, awnings, shelf goods, ceiling lights (decor.js); a few merged meshes per unit, culled by distance
  const decorUnits = [...(city.businessLots?.lots ?? []).map(lot => ({ unit: lot.decor, at: [lot.frame.cx, 0, lot.frame.cz] })),
    ...plazaUnits.map(unit => ({ unit: unit.decor, at: unit.center }))].filter(entry => entry.unit);
  const decor = buildDecor({ parent: root, units: decorUnits.map(entry => entry.unit), tier: startTier });
  let decorNear = '', decorLamps = null;
  const captions = createCaptions(parent);
  const ui = createBusinessUI({ parent, biz, wallet, pause });
  const lampGeometry = new THREE.BoxGeometry(0.5, 0.2, 0.06);
  const charGeometry = new THREE.BoxGeometry(0.74, 1.64, 0.56);
  const charMaterial = new THREE.MeshStandardMaterial({ color: 0x1b1a19, roughness: 1 });

  // --- bodies per business: staff, an open/closed lamp, a shutter in the doorway, a charred stub per pump ---
  for (const b of biz.list()) {
    const slot = b.slot;
    const list = biz.staff(b.id).map((s, i) => staff.add({ businessId: b.id, id: s.id, role: s.role, position: s.position, yaw: s.yaw,
      flee: slot.robbery?.alarm ? [slot.robbery.alarm[0], FLOOR, slot.robbery.alarm[2]] : s.goal ?? s.position }));
    figures.set(b.id, list);
    const door = slot.entrances?.[0];
    if (door) {
      const forward = [Math.sin(door.yaw), Math.cos(door.yaw)];
      const wall = [door.position[0] - forward[0] * 0.3, door.position[2] - forward[1] * 0.3];
      const side = Math.abs(forward[0]) > 0.7;
      const mesh = new THREE.Mesh(lampGeometry, lamp.open);
      mesh.position.set(wall[0] - forward[1] * 1.7, FLOOR + 1.85, wall[1] + forward[0] * 1.7);
      mesh.rotation.y = door.yaw;
      root.add(mesh);
      lamps.set(b.id, mesh);
      const shutter = new THREE.Mesh(new THREE.BoxGeometry(side ? 0.2 : 2.2, 2.4, side ? 2.2 : 0.2), new THREE.MeshStandardMaterial({ color: 0x6b7077, roughness: 0.6, metalness: 0.4 }));
      shutter.position.set(wall[0], FLOOR + 1.2, wall[1]);
      shutter.visible = false;
      root.add(shutter);
      const body = physics.adapter.addBody([{ type: 'box', size: [side ? 0.3 : 2.2, 2.4, side ? 2.2 : 0.3], offset: [0, 0, 0] }], 0, { position: [wall[0], FLOOR + 1.2, wall[1]] },
        { userData: { surface: 'metal' }, contacts: false, group: COLLISION.city });
      physics.adapter.suspendBody(body);
      shutters.set(b.id, { mesh: shutter, body, closed: false });
    }
    for (const service of slot.service ?? []) if (service.kind === 'pump') {
      const mark = new THREE.Mesh(charGeometry, charMaterial);
      mark.position.set(service.position[0], FLOOR + 0.82, service.position[2]);
      mark.visible = false;
      root.add(mark);
      pumpMarks.set(`${slot.id}/${service.id}`, mark);
    }
  }
  const pumpPosition = id => biz.fuel.pump(id)?.position;

  function applyOpen(id) {
    const status = biz.status(id), shutter = shutters.get(id), mesh = lamps.get(id);
    if (mesh) mesh.material = status.state === 'open' ? lamp.open : status.state === 'closed' ? lamp.closed : lamp.robbed;
    if (!shutter) return;
    const closed = status.state !== 'open';
    if (shutter.closed === closed) return;
    shutter.closed = closed;
    shutter.mesh.visible = closed;
    if (closed) physics.adapter.resumeBody(shutter.body, { position: shutter.mesh.position.toArray() });
    else physics.adapter.suspendBody(shutter.body);
  }
  for (const b of biz.list()) applyOpen(b.id);

  // --- state ---
  let tier = startTier, time = 0, last, nextActive = 0, rush = false, pumpHold = null, spoke = new Map();
  let located = null;
  const customers = new Map();    // customer id -> { business, ped, since, fleeing }
  const active = new Set();
  let arrestedNow = false;
  const arrested = () => arrestedNow;
  const stickups = new Map();     // business id -> the clerk's stick-up behaviour (stickup.js)
  const stickupOf = id => { let s = stickups.get(id); if (!s) { s = createStickup({ seed: city.seed ?? 1, id, count: () => biz.get(id)?.robbery.count ?? 0 }); stickups.set(id, s); } return s; };
  const reportStickup = (id, when) => {
    const at = figures.get(id)?.[0]?.group.position;
    if (!at) return;
    message(`${nameOf(id)}: the clerk has called the police${when === 'after' ? '' : ' in secret'}.`);
    life.reportRobbery('storeRobbery', new THREE.Vector3(at.x, 1.4, at.z));
  };
  const sees = (from, to) => !physics.adapter.raycast(from, to, { mask: COLLISION.city });
  input.setSprintGate?.(() => biz.vitals.canSprint);

  const speak = (id, speaker, text) => {
    if (!text || !subtitles() || time - (spoke.get(id) ?? -99) < 3) return;
    spoke.set(id, time);
    const line = `${id}:${time}`;
    captions.show(line, speaker, text, time);
    captions.end(line, time + 2.2);
  };
  const nameOf = id => biz.get(id)?.name ?? 'Clerk';

  function handle({ name, detail }) {
    if (name === 'business:open-changed') applyOpen(detail.id);
    else if (name === 'business:alarm') {
      message(`${nameOf(detail.id)}: the clerk puts their hands up.`);
      speak(detail.id, nameOf(detail.id), detail.line);
    } else if (name === 'business:line') speak(detail.id, nameOf(detail.id), detail.text);
    else if (name === 'business:robbed') {
      message(detail.amount ? `Robbed ${dollars(detail.amount)} from ${nameOf(detail.id)}.` : `${nameOf(detail.id)}: the clerk gave you nothing.`);
      applyOpen(detail.id);
    } else if (name === 'business:reopened') applyOpen(detail.id);
    else if (name === 'business:pump-leak') message('The pump is leaking fuel.');
    else if (name === 'business:pump-fire') {
      const at = pumpPosition(detail.pump);
      if (at) combat.worldFire.start('pump-fire:' + detail.pump, [at[0], at[1] + 1.1, at[2]], 1.5);
    } else if (name === 'business:pump-explode') {
      const at = detail.position;
      combat.worldFire.stop('pump-fire:' + detail.pump);
      combat.worldBlast([at[0], at[1] + 1, at[2]], detail.radius, true, 'pump:' + detail.pump);
      combat.worldFire.start('pump-wreck:' + detail.pump, [at[0], at[1] + 1.0, at[2]], 1.1);
      const mark = pumpMarks.get(detail.pump);
      if (mark) mark.visible = true;
    } else if (name === 'business:pump-repaired') {
      combat.worldFire.stop('pump-wreck:' + detail.pump);
      const mark = pumpMarks.get(detail.pump);
      if (mark) mark.visible = false;
    } else if (name === 'business:fuel-end') {
      if (detail.litres > 0) message(`Fuelled ${detail.litres.toFixed(1)} L · ${dollars(detail.paid)}${detail.reason === 'no-cash' ? ' · out of cash' : detail.reason === 'full' ? ' · tank full' : ''}.`);
    } else if (name === 'business:purchase' && detail.drive) message(`Order collected · ${dollars(detail.paid)}.`);
  }

  // --- host events: gunfire reaches staff and pumps, fires and blasts reach pumps ---
  /** True when the segment from `from` to `to` passes within 0.7 m (flat) of the pump, at a height the pump body occupies. */
  function shotPassesPump(from, to, pump) {
    const dx = to[0] - from[0], dz = to[2] - from[2], len2 = dx * dx + dz * dz;
    const t = len2 < 1e-6 ? 1 : Math.max(0, Math.min(1, ((pump[0] - from[0]) * dx + (pump[2] - from[2]) * dz) / len2));
    const x = from[0] + dx * t, z = from[2] + dz * t, y = from[1] + (to[1] - from[1]) * t;
    return Math.hypot(x - pump[0], z - pump[2]) <= 0.7 && y <= FLOOR + 1.9 && y >= FLOOR - 0.3;
  }
  const near = (point, radius) => biz.list().filter(b => flat(point, b.slot.entrances?.[0]?.position ?? b.slot.interior?.center ?? b.slot.service?.[0]?.position) < radius);
  const subscriptions = [
    host.on('combat:shot', shot => {
      for (const b of near(shot.position, 28)) biz.threat(b.id, shot.position);
      const end = shot.end;
      if (!end) return;
      for (const pump of biz.fuel.pumps()) {
        // R7-8b: the whole shot line is tested, not only where it ended. The real world's pumps have no collider the ray stops on, so a bullet that
        // flew through the pump and landed in the ground behind it used to leave the pump untouched (legacy pumps are solid: the ray ends on them).
        if (!shotPassesPump(shot.position, end, pump.position)) continue;
        if (pump.state === 'leaking') biz.fuel.ignite(pump.id, { heat: 1, cause: 'spark' });
        else biz.pumpDamage(pump.id, 45, 'shot');
      }
    }),
    host.on('combat:engine-fire', detail => {
      const point = detail.point;
      if (!point) return;
      for (const pump of biz.fuel.pumps()) if (Math.hypot(point[0] - pump.position[0], point[2] - pump.position[2]) < 6) biz.fuel.ignite(pump.id, { heat: 3, cause: 'vehicle-fire' });
    }),
    host.on('combat:explosion', detail => {
      if (String(detail.id).startsWith('pump:')) return;
      const point = detail.position;
      for (const pump of biz.fuel.pumps()) if (Math.hypot(point[0] - pump.position[0], point[2] - pump.position[2]) < Math.max(4, detail.radius * 0.7)) biz.fuel.ignite(pump.id, { heat: 3, cause: 'blast' });
    }),
    host.on('city:quick-load', () => { ui.close(); endFuel(); clearCustomers(); }),
  ];
  const controls = new AbortController();
  window.addEventListener('keydown', event => {
    if (event.code === 'KeyU' && !event.repeat && input.locked) { rush = true; wake(); }
  }, { signal: controls.signal });

  // --- customers: a pedestrian per customer while a business is near and the body budget allows, abstract otherwise ---
  const bodyBudget = () => CUSTOMER_BODIES[tier] ?? 4;
  const crime = combat.pedestrians.crime;
  function bodies() { let n = 0; for (const c of customers.values()) if (c.ped) n++; return n; }
  function dropCustomer(id, expire = true) {
    const c = customers.get(id);
    if (!c) return;
    if (c.ped && expire) crime.release(c.ped);
    customers.delete(id);
  }
  function clearCustomers() { for (const id of [...customers.keys()]) dropCustomer(id); for (const b of biz.list()) b.flow.clear(); }
  function stepCustomers(b, dt) {
    const flow = b.flow, door = b.slot.entrances?.[0]?.position;
    for (const c of [...flow.customers]) {
      let body = customers.get(c.id);
      if (!body) {
        body = { business: b.id, ped: null, since: time, goalKey: '', wait: 0 };
        customers.set(c.id, body);
        // a lot with a car lane (drive-thru, pumps) keeps its customers abstract: a walking body in the lane would stall the player's car
        if (door && !b.slot.service?.some(service => service.vehicle) && bodies() < bodyBudget() && flat(door, [camera.position.x, 0, camera.position.z]) < 48) {
          const out = [door[0] + Math.sin(b.slot.entrances[0].yaw) * 6, FLOOR, door[2] + Math.cos(b.slot.entrances[0].yaw) * 6];
          body.ped = crime.script(out, life.time, { role: 'customer', cap: false, speed: 1.35, reach: 0.5 });
        }
      }
      const goal = c.goal;
      const key = `${c.phase}:${goal.x.toFixed(1)}:${goal.z.toFixed(1)}`;
      if (body.ped) {
        const state = crime.state(body.ped);
        if (!state) { body.ped = null; }
        else {
          if (c.phase === 'fled') { if (body.goalKey !== 'fled') { crime.flee(body.ped, { x: door[0], z: door[2] }, life.time); body.goalKey = 'fled'; body.since = time; } }
          else if (body.goalKey !== key) { crime.walk(body.ped, { x: goal.x, z: goal.z }, 1.35); body.goalKey = key; body.since = time; }
          const dx = state.position.x - goal.x, dz = state.position.z - goal.z;
          if (c.phase !== 'fled' && (Math.hypot(dx, dz) < 0.7 || state.arrived || time - body.since > 14)) flow.arrived(c.id);
          if (c.phase === 'fled' && time - body.since > 7) flow.remove(c.id, 'fled');
          continue;
        }
      }
      // abstract customer: arrives after a beat, leaves after a beat
      if (body.goalKey !== key) { body.goalKey = key; body.since = time; }
      const wait = c.phase === 'leaving' || c.phase === 'fled' ? 1.2 : 1.8;
      if (time - body.since > wait) {
        if (c.phase === 'fled') flow.remove(c.id, 'fled'); else flow.arrived(c.id);
      }
    }
    for (const id of customers.keys()) {
      const body = customers.get(id);
      if (body.business === b.id && !flow.customers.some(c => c.id === id)) dropCustomer(id);
    }
  }

  // --- what the player can do here ---
  function nearestService(point, kind) {
    let best = null, bestD = Infinity;
    for (const b of biz.list()) for (const service of b.slot.service ?? []) {
      if (service.kind !== kind) continue;
      const d = flat(point, service.position);
      if (d < bestD) { bestD = d; best = { b, service, d }; }
    }
    return best;
  }
  function carNear(point, radius) {
    let best = null, bestD = radius;
    for (const car of vehicles.combatCars) {
      if (car.destroyed) continue;
      const d = flat(point, car.position);
      if (d < bestD) { bestD = d; best = car; }
    }
    return best;
  }
  function locate() {
    const at = vehicles.target.toArray();
    const driving = vehicles.driving, speed = Math.abs(vehicles.current?.speed ?? 0);
    if (combat.aiming || vehicles.carjack) return null;
    if (driving) {
      const order = nearestService(at, 'drive-thru');
      if (order && order.d <= order.service.radius && speed < 1.5 && order.b.driveThru) {
        const status = biz.status(order.b.id), dt = order.b.driveThru;
        if (dt.phase === 'idle') return { kind: 'drive-thru-order', id: order.b.id, text: status.open ? `Drive-thru · ${order.b.name}` : `${order.b.name} drive-thru · closed (${status.hours})`, usable: status.open };
        return { kind: 'drive-thru-wait', id: order.b.id, text: `Drive on to the window` };
      }
      const window = nearestService(at, 'window');
      if (window && window.d <= window.service.radius && speed < 1.5 && window.b.driveThru) {
        const dt = window.b.driveThru;
        if (dt.phase === 'preparing') return { kind: 'drive-thru-window', id: window.b.id, text: `Order being prepared · ${Math.ceil(dt.prepLeft)}s`, usable: false };
        if (dt.phase === 'ready') return { kind: 'drive-thru-window', id: window.b.id, text: `Collect order · ${dollars(dt.total)}`, usable: true };
      }
      const wash = nearestService(at, 'wash-bay');
      if (wash && wash.d <= wash.service.radius && speed < 1.5) return { kind: 'wash', id: wash.b.id, text: `Car wash · ${dollars(26)}`, usable: biz.status(wash.b.id).open };
      const pump = nearestService(at, 'pump');
      if (pump && pump.d <= pump.service.radius + 1) return { kind: 'pump-hint', id: pump.b.id, text: 'Fuel pump: get out, switch the engine off and open the fuel flap (E), then use the pump.', usable: false };
      return null;
    }
    // on foot
    for (const b of biz.list()) {
      const slot = b.slot, spot = slot.queue?.[0] ?? slot.counters?.[0]?.position, door = slot.entrances?.[0]?.position;
      const status = biz.status(b.id);
      // a shut shop is read from its doorstep: the shutter keeps the player out of the queue spot
      const atDoor = !status.open && door && flat(at, door) < 2.8 && Math.abs(at[1] - door[1]) < 1.6;
      if (!atDoor && (!spot || Math.abs(at[1] - spot[1]) > 1.6 || flat(at, spot) > 2.3)) continue;
      const kind = b.type === 'bank' ? 'bank' : b.def.pawn ? 'pawn' : 'shop';
      if (!status.open) return { kind: 'closed', id: b.id, text: status.state === 'robbed' ? `${b.name} · shut after the robbery` : `${b.name} · closed (${status.hours})`, usable: false };
      return { kind, id: b.id, text: `${kind === 'pawn' ? 'Sell or buy' : kind === 'bank' ? 'Bank' : 'Shop'} · ${b.name} · ${status.hours === '00:00-24:00' ? 'open 24h' : status.hours}` };
    }
    const atm = nearestService(at, 'atm');
    if (atm && atm.d <= atm.service.radius && Math.abs(at[1] - FLOOR) < 1.6) return { kind: 'atm', id: atm.b.id, text: 'Use ATM' };
    const desk = nearestService(at, 'desk');
    if (desk && desk.d <= desk.service.radius && biz.status(desk.b.id).open) return { kind: 'bank', id: desk.b.id, text: `Talk to the teller · ${desk.b.name}` };
    const pump = nearestService(at, 'pump');
    if (pump && pump.d <= 3.2) {
      const car = carNear(pump.service.position, pump.service.radius);
      const pumpId = `${pump.b.id}/${pump.service.id}`, state = biz.fuel.pump(pumpId)?.state;
      if (pumpHold) return { kind: 'pump-stop', id: pumpId, text: `${shopKey()} · Stop fuelling · ${pumpHold.litres.toFixed(1)} L · ${dollars(pumpHold.cost)}` };
      if (state && state !== 'ok') return { kind: 'pump-bad', id: pumpId, text: state === 'leaking' ? 'Pump leaking fuel · stay clear' : 'Pump out of order', usable: false };
      if (!car) return { kind: 'pump-nocar', id: pumpId, text: 'Pull a car up to the pump', usable: false };
      const blocked = vehicles.fuel.blocked(car.id);
      const perL = biz.fuelPrice(pumpId);
      if (blocked) return { kind: 'pump-blocked', id: pumpId, text: { 'engine-on': 'Switch the engine off to fuel (F: get out)', moving: 'Wait for the car to stop', 'flap-closed': 'Open the fuel flap (E) first' }[blocked], usable: false };
      return { kind: 'pump', id: pumpId, car: car.id, text: `Fuel up · ${dollars(perL)}/L` };
    }
    return null;
  }

  function endFuel() {
    if (!biz.fuel.session) { pumpHold = null; return; }
    biz.fuel.end('left');
    pumpHold = null;
  }

  function perform(spot) {
    if (!spot || spot.usable === false) return false;
    if (spot.kind === 'shop' || spot.kind === 'pawn') { ui.show({ kind: spot.kind, id: spot.id }); return true; }
    if (spot.kind === 'bank') { ui.show({ kind: 'bank', id: spot.id }); return true; }
    if (spot.kind === 'atm') { ui.show({ kind: 'bank', id: spot.id, atm: true }); return true; }
    if (spot.kind === 'drive-thru-order') {
      const r = biz.driveThru(spot.id).open();
      if (!r.ok) { message(say(r)); return true; }
      speak(spot.id, nameOf(spot.id), r.line);
      ui.show({ kind: 'drive-thru', id: spot.id });
      return true;
    }
    if (spot.kind === 'drive-thru-window') {
      const dt = biz.driveThru(spot.id);
      dt.setAtWindow(true);
      const r = dt.collect();
      if (!r.ok) message(say(r)); else speak(spot.id, nameOf(spot.id), r.line);
      return true;
    }
    if (spot.kind === 'wash') {
      const r = biz.wash.start(spot.id, { wash: () => message('Squeaky clean.') }, 'car_wash_basic', 26);
      message(r.ok ? 'Washing…' : say(r));
      return true;
    }
    if (spot.kind === 'pump-stop') { endFuel(); return true; }
    if (spot.kind === 'pump') {
      const id = spot.car;
      const target = { state: () => vehicles.fuel.state(id), refill: (liters, kind) => vehicles.fuel.refill(id, liters, kind) };
      const r = biz.fuel.begin(spot.id, target, 'petrol_regular');
      if (!r.ok) { message({ full: 'The tank is already full.', 'wrong-fuel': 'Wrong fuel for this car.', leaking: 'The pump is leaking.', busy: 'Pump in use.' }[r.reason] ?? `Cannot fuel (${r.reason}).`); return true; }
      pumpHold = { litres: 0, cost: 0, since: time };
      return true;
    }
    return false;
  }

  /** The clerk pulls a weapon: one shot at the robber if close enough, the police are called, and the stick-up is over (no payout). */
  function heroStrike(id, b) {
    const fig = figures.get(id)?.[0];
    if (!fig) return;
    const here = vehicles.target;
    const close = flat([here.x, 0, here.z], [fig.group.position.x, 0, fig.group.position.z]) <= STICKUP.heroRangeM;
    message(close ? `${nameOf(id)}: the clerk pulls a gun on you!` : `${nameOf(id)}: the clerk grabs a gun.`);
    if (close) host.emit('player:hurt', { amount: STICKUP.heroDamage, cause: 'shot', source: id });
    reportStickup(id, 'during');
  }

  function aimAtClerk(b) {
    const fig = figures.get(b.id)?.[0];
    if (!fig || fig.gone) return false;
    const target = new THREE.Vector3(fig.group.position.x, fig.group.position.y + 1.4, fig.group.position.z);
    const d = target.distanceTo(camera.position);
    if (d > 9 || !combat.aiming) return false;
    const direction = camera.getWorldDirection(new THREE.Vector3());
    const toClerk = target.clone().sub(camera.position).normalize();
    return direction.dot(toClerk) > 0.992 && sees(camera.position.toArray(), target.toArray());
  }

  const discounts = new Map();   // V1: business id -> { base markup, until (s) } while a clerk's goodwill lasts
  const api = {
    biz,
    ui,
    get located() { return located; },
    setQuality(next) { tier = next; biz.setQuality(next); decor.setTier(next); },
    publishLocations() {
      for (const b of biz.list()) host.emit('map:marker', { id: 'biz-' + b.id, position: b.slot.entrances?.[0]?.position ?? b.slot.interior?.center ?? b.slot.service?.[0]?.position, kind: b.type === 'bank' ? 'atm' : 'store' });
    },
    /** V1 talk: the clerk of the shop the player stands at (on foot, at the counter), or null. */
    talkTarget() {
      if (!located || vehicles.driving || !['shop', 'pawn', 'bank'].includes(located.kind)) return null;
      const b = biz.get(located.id);
      const clerk = b && biz.staff(b.id)[0];
      if (!clerk || biz.status(b.id).state === 'robbed') return null;
      return { id: b.id, bizId: b.id, name: `Clerk · ${b.name}`, position: clerk.position };
    },
    /** V1 talk: the named places a passer-by can send the player to: { id, name, type, x, z }. */
    places() {
      return biz.list().map(b => {
        const p = b.slot.entrances?.[0]?.position ?? b.slot.interior?.center ?? b.slot.service?.[0]?.position;
        return p && { id: b.id, name: b.name, type: b.type, x: p[0], z: p[2] };
      }).filter(Boolean);
    },
    /** V1 talk: a clerk who likes (or fears) the player lowers this shop's prices for a while. Uses the kit's markup. */
    discount(id, factor, seconds) {
      const b = biz.get(id);
      if (!b || !(factor > 0 && factor < 1)) return false;
      const was = discounts.get(id);
      if (was) b.markup = was.base;
      discounts.set(id, { base: b.markup, until: time + seconds });
      b.markup = b.markup * factor;
      return true;
    },
    getBlips() { return biz.list().map(b => { const p = b.slot.entrances?.[0]?.position ?? b.slot.interior?.center ?? b.slot.service?.[0]?.position; return { id: 'biz-' + b.id, kind: 'store', x: p[0], z: p[2] }; }); },
    /** J (the shop key), H (eat). Returns true when it consumed the key. */
    action(code) {
      if (code === 'KeyH' && !vehicles.driving) {
        const food = biz.bestToEat();
        if (!food) return false;
        const r = biz.use(food);
        message(r.ok ? `Ate ${food.replace(/_/g, ' ')} · +${r.applied?.health ?? 0} health${r.applied?.stamina ? `, +${Math.round(r.applied.stamina)} stamina` : ''}.` : say(r));
        return true;
      }
      if (code !== 'KeyJ') return false;
      if (pumpHold) { endFuel(); return true; }
      return perform(located);
    },
    tick(now, enabled, { arrested: isArrested = false } = {}) {
      arrestedNow = isArrested;
      const dt = last === undefined ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      if (combat.dead) {   // a robber who is knocked out or killed has stopped the stick-up: no payout for a dead player
        for (const id of active) {
          if (biz.get(id)?.robbery.state !== 'filling') continue;
          stickupOf(id).step(0, { state: 'filling', robber: { dead: true } });
          biz.aim(id, { aiming: false });
        }
        biz.update(dt, {});
        while (events.length) handle(events.shift());
      }
      if (!enabled || combat.dead) {
        if (ui.open) ui.close();
        endFuel();
        if (located) { located = null; ui.setPrompt(''); }
        return false;
      }
      time += dt;
      for (const [id, d] of discounts) if (time >= d.until) { const b = biz.get(id); if (b) b.markup = d.base; discounts.delete(id); }
      // active set
      if (time >= nextActive) {
        nextActive = time + 0.4;
        const from = vehicles.target.toArray();
        active.clear();
        for (const b of biz.list()) {
          const p = b.slot.entrances?.[0]?.position ?? b.slot.interior?.center ?? b.slot.service?.[0]?.position;
          const isActive = flat(from, p) < ACTIVE_RADIUS;
          if (isActive) active.add(b.id);
          for (const fig of figures.get(b.id) ?? []) fig.group.visible = isActive && !fig.gone;
        }
        biz.setActive([...active]);
        const nearIds = decorUnits.filter(entry => flat(from, entry.at) < DECOR_RADIUS).map(entry => entry.unit.id);
        const key = nearIds.join();
        if (key !== decorNear) { decorNear = key; decor.setNear(new Set(nearIds)); }
        const nightOn = Boolean(timeWeather.lampsOn);
        if (nightOn !== decorLamps) { decorLamps = nightOn; decor.setNight(nightOn ? 1 : 0); }
        for (const b of biz.list()) if (!active.has(b.id) && b.flow.customers.length) { for (const c of b.flow.customers) dropCustomer(c.id); b.flow.clear(); }
      }
      // robbery aim and rush
      const useRush = rush;
      rush = false;
      for (const id of active) {
        const b = biz.get(id);
        if (!b.def.robbery?.robbable) continue;
        const state = b.robbery.state;
        // R7-8b: see stickup.js. The stick-up starts once the clerk has been held in the sights for a moment; after that the clerk complies (or calls
        // the police, or plays hero) whether or not the gun stays pointed, and it ends early only if the robber is knocked out, arrested or runs off.
        const stick = stickupOf(id);
        const fig = figures.get(id)?.[0];
        const here = vehicles.target;
        const result = stick.step(dt, { state, aimed: !vehicles.driving && aimAtClerk(b),
          robber: { dead: combat.dead, arrested: arrested(), distance: fig && !vehicles.driving ? flat([here.x, 0, here.z], [fig.group.position.x, 0, fig.group.position.z]) : 0 } });
        for (const e of result.events) {
          if (e.type === 'call-police') reportStickup(id, e.when);
          else if (e.type === 'hero') heroStrike(id, b);
          else if (e.type === 'stopped') message(`${nameOf(id)}: the stick-up is over (${e.reason.replace('-', ' ')}).`);
        }
        if (result.aiming || state === 'filling') biz.aim(id, { aiming: result.aiming, rush: useRush && state === 'filling' });
      }
      biz.update(dt, { sprinting: !vehicles.driving && input.sprint });
      while (events.length) handle(events.shift());
      // fuel session
      if (biz.fuel.session) {
        const s = biz.fuel.session, pumpAt = pumpPosition(s.pumpId), at = vehicles.target.toArray();
        const pulling = Boolean(pumpHold) && !vehicles.driving && !combat.aiming && pumpAt && flat(at, pumpAt) < 4.5;
        const result = biz.fuel.step(dt, pulling);
        if (result && !result.reason) { pumpHold.litres = result.litres; pumpHold.cost = result.cost; }
        if (result?.reason) pumpHold = null;
      } else if (pumpHold) pumpHold = null;
      // drive-thru window flag
      if (vehicles.driving) {
        for (const id of active) {
          const b = biz.get(id);
          if (!b.driveThru) continue;
          const win = b.slot.service.find(s => s.kind === 'window');
          b.driveThru.setAtWindow(Boolean(win) && flat(vehicles.target.toArray(), win.position) <= win.radius);
        }
      }
      for (const id of active) {
        const b = biz.get(id);
        if (b.driveThru?.phase === 'ordering' && !ui.open) b.driveThru.cancel();
      }
      // customers and staff
      for (const id of active) {
        stepCustomers(biz.get(id), dt);
        const modes = biz.staff(id), list = figures.get(id);
        list.forEach((fig, i) => staff.pose(fig, modes[i].mode, dt, time));
      }
      // staff greet a newcomer
      located = ui.open ? null : locate();
      if (located && located.kind !== 'closed' && located.id && biz.get(located.id) && !String(located.kind).startsWith('pump') && time - (spoke.get(located.id) ?? -99) > 25) {
        speak(located.id, nameOf(located.id), biz.say(located.id, 'shop_greeting'));
      }
      // prompt
      let text = '';
      if (located) {
        const aim = located.kind === 'closed' || located.kind.endsWith('hint') || located.usable === false || located.kind === 'pump-stop' ? '' : `${shopKey()} · `;
        text = aim + located.text;
      }
      for (const id of active) {
        const b = biz.get(id);
        if (b.robbery.state === 'filling') text = `Clerk filling bag · ${Math.round(b.robbery.progress * 100)}% · U to rush`;
      }
      if (!text) for (const id of active) { const b = biz.get(id); if (b.vault && b.vault.phase !== 'closed') text = `Vault: ${b.vault.phase}`; }
      ui.setPrompt(text);
      const carried = biz.carry.list().filter(e => ['food', 'drink', 'medicine'].includes(e.kind));
      const count = carried.reduce((n, e) => n + e.qty, 0);
      ui.updateHud({ vitals: { stamina: biz.vitals.stamina, buffs: biz.vitals.buffs().map(buff => ({ id: buff.id, left: buff.seconds, name: buff.label })) },
        bag: count ? `H · eat (${count})` : '', fuel: biz.fuel.session ? pumpHold : null });
      captions.step(time);
      return Boolean(text) || Boolean(biz.fuel.session);
    },
    dispose() {
      controls.abort();
      subscriptions.forEach(off => off());
      endFuel();
      clearCustomers();
      for (const { body } of shutters.values()) physics.adapter.suspendBody?.(body);
      ui.dispose();
      captions.dispose();
      signMesh.dispose();
      decor.dispose();
      staff.dispose();
      lampGeometry.dispose();
      charGeometry.dispose();
      charMaterial.dispose();
      root.removeFromParent();
      biz.dispose();
    },
    /** Test and smoke hooks. */
    debug: {
      stickup: id => { const s = stickupOf(id); return { temperament: s.temperament, phase: s.phase, stopped: s.stopped }; },
      forceTemperament: (id, kind) => stickupOf(id).force(kind),
      fuel: id => vehicles.fuel.state(id),
      fuelBlocked: id => vehicles.fuel.blocked(id),
      robbery: id => { const r = biz.get(id).robbery; return { state: r.state, progress: r.progress }; },
      status: id => biz.status(id),
      aimInfo: id => {
        const fig = figures.get(id)?.[0];
        if (!fig) return null;
        const target = new THREE.Vector3(fig.group.position.x, fig.group.position.y + 1.4, fig.group.position.z);
        const toClerk = target.clone().sub(camera.position);
        const direction = camera.getWorldDirection(new THREE.Vector3());
        return { d: toClerk.length(), dot: direction.dot(toClerk.normalize()), aiming: combat.aiming, sees: sees(camera.position.toArray(), target.toArray()) };
      },
      staffAt: id => (figures.get(id) ?? []).map(f => [f.group.position.x, f.group.position.y, f.group.position.z]),
      state: () => ({ located, hour: biz.hour, stamina: biz.vitals.stamina, bag: biz.carry.list(), customers: customers.size, bodies: bodies(), active: [...active],
        pumps: biz.fuel.pumps().map(p => ({ id: p.id, state: p.state })), session: biz.fuel.session && { pump: biz.fuel.session.pumpId, litres: biz.fuel.session.litres } }),
      businesses: () => biz.list().map(b => ({ id: b.id, type: b.type, name: b.name, status: biz.status(b.id), door: b.slot.entrances?.[0]?.position, doorYaw: b.slot.entrances?.[0]?.yaw ?? 0, queue: b.slot.queue?.[0],
        services: (b.slot.service ?? []).map(s => ({ id: s.id, kind: s.kind, position: s.position })) })),
    },
  };
  if (test && typeof window !== 'undefined') window.__opencityBusiness = api;
  return api;
}
