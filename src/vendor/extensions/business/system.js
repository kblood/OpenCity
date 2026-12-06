// GameSystems business extension: the business system. Binds to the B9 business slot contract (gamesystems.business-slot.v1)
// and runs everything a business does: hours, stock, prices, transactions, staff, customer flow, robbery, fuel, bank, drive-thru,
// pawn, eating and persistence. Engine-free: time and randomness are injected, bodies and meshes belong to the host.
import { ITEMS, itemDef, isEdible, LOOT } from './items.js';
import { TYPE_DEFS, typeDef, BUSINESS_TYPES } from './types.js';
import { normaliseHours, isOpenAt, hoursUntilOpen, hoursUntilClose, formatHours } from './hours.js';
import { DEFAULT_DISTRICT_PRICE, districtFactor, priceOf } from './pricing.js';
import { createStock, createCarry } from './inventory.js';
import { createVitals } from './vitals.js';
import { createCustomerFlow, FLOW_TIERS } from './flow.js';
import { createRegister, createRobbery, createStaff } from './robbery.js';
import { createFuelService, createCarWash } from './fuel.js';
import { createBank, createLedger, createVault } from './bank.js';
import { pickLine } from './lines.js';

export const SLOT_SCHEMA = 'gamesystems.business-slot.v1';
export const SAVE_SCHEMA = 'gamesystems.business.v1';
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/**
 * options:
 *   wallet        { cash, spend(amount, partial?) -> paid, credit(amount), bank?, transfer? }; default is a standalone ledger
 *   hour          () => hour of day 0..24 (or a number)
 *   districtPrice table { district: factor } or fn(district) -> factor (OpenCity passes its economy's)
 *   random        () => [0,1)
 *   emit          (event, detail) => void
 *   quality       MINIMAL | LOW | MEDIUM | HIGH (changes how many customers each business sustains, never what happens)
 *   vitals        { onHealth, onArmor, read }  the host's health meter
 */
export function createBusinessSystem({ wallet = createLedger({ cash: 350 }), hour = () => 12, districtPrice = DEFAULT_DISTRICT_PRICE,
  random = Math.random, emit = () => {}, quality = 'MEDIUM', vitals: vitalsOptions = {}, carrySlots = 12 } = {}) {
  const businesses = new Map();
  const hourOf = typeof hour === 'function' ? hour : () => hour;
  const factorOf = district => typeof districtPrice === 'function' ? districtPrice(district) : districtFactor(districtPrice, district);
  const carry = createCarry({ slots: carrySlots });
  const vitals = createVitals(vitalsOptions);
  const bank = createBank({ account: wallet.transfer ? wallet : createLedger({ cash: wallet.cash }), emit });
  const fuel = createFuelService({ wallet, random, emit,
    price: (pumpId) => api.fuelPrice(pumpId) });
  const wash = createCarWash({ wallet, emit });
  let tier = quality, lastHour = hourOf(), time = 0, disposed = false;
  const aims = new Map();
  const active = new Set();

  const alive = () => { if (disposed) throw new Error('Business system is disposed'); };
  function slotErrors(slot) {
    if (!slot || slot.schema !== SLOT_SCHEMA) return 'schema';
    if (typeof slot.id !== 'string' || !slot.id) return 'id';
    if (!BUSINESS_TYPES.includes(slot.type) && !TYPE_DEFS[slot.type]) return 'type';
    return null;
  }
  const staffOf = slot => {
    const list = slot.staff?.length ? slot.staff : (slot.counters ?? []).filter(c => c.staff).map((c, i) => ({ id: `clerk-${i + 1}`, role: 'clerk', position: c.staff, yaw: c.yaw ?? 0 }));
    return list.map(s => ({ id: s.id, role: s.role ?? 'clerk', position: s.position, yaw: s.yaw ?? 0 }));
  };
  function fleeGoal(slot, staff) {
    const counter = slot.counters?.[0]?.position;
    if (!counter) return staff.position;
    const dx = staff.position[0] - counter[0], dz = staff.position[2] - counter[2], len = Math.hypot(dx, dz) || 1;
    return [staff.position[0] + dx / len * 3.2, staff.position[1], staff.position[2] + dz / len * 3.2];
  }

  const api = {
    SLOT_SCHEMA,
    carry, vitals, bank, fuel, wash, wallet,
    /** Bind one slot. overrides: { hours, name, menu, markup, robbery, register }. Returns the business record. */
    register(slot, overrides = {}) {
      alive();
      const bad = slotErrors(slot);
      if (bad) throw new TypeError(`Invalid business slot (${bad}): ${slot?.id}`);
      if (businesses.has(slot.id)) throw new Error(`Business already registered: ${slot.id}`);
      const def = typeDef(slot.type) ?? TYPE_DEFS.convenience;
      const hours = normaliseHours(overrides.hours ?? def.hours ?? slot.hours);
      const menuEntries = (overrides.menu ?? def.menu).map(e => typeof e === 'string' ? { id: e, qty: 8, cap: 8 } : e);
      const reg = createRegister({ range: overrides.register ?? def.register ?? [100, 300], random });
      const policy = { ...def.robbery, ...(overrides.robbery ?? {}) };
      const staffSlots = staffOf(slot);
      const b = {
        id: slot.id, slot, def, type: slot.type, name: overrides.name ?? slot.name ?? def.label, district: slot.district ?? 'downtown',
        hours, override: null, markup: overrides.markup ?? 1,
        stock: createStock(menuEntries), register: reg, robbery: createRobbery({ policy, register: reg, random }),
        staff: staffSlots.map(s => createStaff({ role: s.role, spot: s.position, flee: fleeGoal(slot, s), random })), staffSlots,
        flow: createCustomerFlow({ slot, def: def.flow, random, capacity: FLOW_TIERS[tier] ?? 3,
          pick: rnd => { const ids = menuEntries.map(e => e.id); return ids.length ? ids[Math.floor(rnd() * ids.length) % ids.length] : null; } }),
        vault: def.vault ? createVault({ ...def.vault, anchors: { entry: slot.entrances?.[0]?.position, vault: slot.robbery?.safe ?? slot.robbery?.register,
          alarm: slot.robbery?.alarm, getaway: slot.robbery?.getaway ?? slot.entrances?.[0]?.position }, random, emit }) : null,
        driveThru: null, wasOpen: null, scared: 0, soldToNpcs: 0, visits: 0,
      };
      const service = slot.service ?? [];
      if (service.some(s => s.kind === 'drive-thru' || s.kind === 'window')) b.driveThru = createDriveThru(b);
      for (const s of service.filter(s => s.kind === 'pump')) fuel.addPump({ id: `${slot.id}/${s.id}`, business: slot.id, position: s.position, radius: s.radius ?? 2.2 });
      businesses.set(b.id, b);
      b.wasOpen = api.isOpen(b.id);
      emit('business:registered', { id: b.id, type: b.type, name: b.name, open: b.wasOpen });
      return b;
    },
    unregister(id) {
      const b = businesses.get(id);
      if (!b) return false;
      fuel.removePumps(id);
      businesses.delete(id); active.delete(id); aims.delete(id);
      return true;
    },
    get: id => businesses.get(id) ?? null,
    list: () => [...businesses.values()],
    byType: type => [...businesses.values()].filter(b => b.type === type),
    /** The nearest business with a service of `kind` within `radius` of the point, with the service. */
    nearestService(point, kind, radius = 3) {
      let best = null;
      for (const b of businesses.values()) for (const s of b.slot.service ?? []) {
        if (s.kind !== kind) continue;
        const d = dist2(point, s.position);
        if (d <= (s.radius ?? radius) + 0.01 && (!best || d < best.distance)) best = { business: b, service: s, distance: d };
      }
      return best;
    },
    nearestCounter(point, radius = 2.4) {
      let best = null;
      for (const b of businesses.values()) for (const c of b.slot.counters ?? []) {
        const d = dist2(point, c.position);
        if (d <= radius && (!best || d < best.distance)) best = { business: b, counter: c, distance: d };
      }
      return best;
    },
    // --- hours and state ---
    get hour() { return hourOf(); },
    setHours(id, hours) { const b = need(id); b.hours = normaliseHours(hours); },
    /** Force a business open/closed (a mission, a lockdown); null returns it to its hours. */
    setOpenOverride(id, value) { need(id).override = value; },
    isOpen(id, at = hourOf()) {
      const b = need(id);
      if (b.robbery.state === 'robbed' || (b.vault && ['alarmed', 'drilling', 'open', 'looting', 'looted'].includes(b.vault.phase))) return false;
      if (b.override !== null) return b.override;
      return isOpenAt(b.hours, at);
    },
    status(id, at = hourOf()) {
      const b = need(id);
      const open = api.isOpen(id, at);
      let state = open ? 'open' : 'closed', reason = open ? 'open' : 'hours';
      if (b.robbery.state === 'robbed') { state = 'robbed'; reason = 'robbed'; }
      else if (b.vault && !['closed'].includes(b.vault.phase)) { state = 'heist'; reason = 'heist'; }
      else if (b.override === false) reason = 'locked';
      return { open, state, reason, hours: formatHours(b.hours), opensIn: open ? 0 : hoursUntilOpen(b.hours, at), closesIn: hoursUntilClose(b.hours, at), cooldown: b.robbery.cooldown };
    },
    // --- menus, prices, buying ---
    fuelPrice(pumpId, fuelId = 'petrol_regular') {
      const pump = fuel.pump(pumpId);
      const b = pump && businesses.get(pump.business);
      if (!b) return ITEMS[fuelId].price;
      return priceOf(ITEMS[fuelId], b.def, { district: factorOf(b.district), hour: hourOf(), markup: b.markup });
    },
    price(id, itemId) {
      const b = need(id), item = ITEMS[itemId];
      if (!item) return 0;
      return priceOf(item, b.def, { district: factorOf(b.district), hour: hourOf(), markup: b.markup });
    },
    menu(id) {
      const b = need(id);
      return b.stock.ids().map(itemId => {
        const item = ITEMS[itemId];
        return item && { id: itemId, name: item.name, kind: item.kind, price: api.price(id, itemId), stock: b.stock.count(itemId), effects: item.effects, eat: item.eat };
      }).filter(Boolean);
    },
    quote(id, itemId, qty = 1) { return api.price(id, itemId) * qty; },
    /**
     * Buy at a counter. options: { consume: true } eats it at once (eat-in); otherwise it goes to the bag.
     * Returns { ok, reason, paid, item, qty, applied? }.
     */
    buy(id, itemId, qty = 1, { consume = false } = {}) {
      alive();
      const b = need(id), item = ITEMS[itemId];
      if (!Number.isSafeInteger(qty) || qty < 1) return fail('qty');
      if (!item || !b.stock.has(itemId)) return fail('not-sold');
      const status = api.status(id);
      if (!status.open) return fail(status.state === 'robbed' ? 'robbed' : 'closed');
      if (b.stock.count(itemId) < qty) return fail('sold-out');
      const total = api.quote(id, itemId, qty);
      if (wallet.cash < total) return { ok: false, reason: 'cash', price: total };
      if (consume) { if (!isEdible(itemId) || qty !== 1) return fail('not-edible'); if (!vitals.wouldHelp(item.effects)) return { ok: false, reason: 'not-hungry' }; }
      else if (!carry.canAdd(itemId, qty) && item.carry) return fail('bag-full');
      const paid = wallet.spend(total);
      if (paid === 0 && total > 0) return { ok: false, reason: 'cash', price: total };
      b.stock.take(itemId, qty);
      b.register.deposit(paid);
      let applied = null;
      if (consume) applied = vitals.apply(item.effects);
      else if (item.carry) carry.add(itemId, qty);
      b.visits++;
      emit('business:purchase', { business: id, item: itemId, qty, paid, consume });
      return { ok: true, paid, item: itemId, qty, applied, seconds: consume ? item.eat : 0 };
    },
    /** Eat or use an item from the bag. */
    use(itemId) {
      const item = ITEMS[itemId];
      if (!item || !isEdible(itemId)) return { ok: false, reason: 'not-edible' };
      if (carry.count(itemId) < 1) return { ok: false, reason: 'none' };
      if (!vitals.wouldHelp(item.effects)) return { ok: false, reason: 'not-hungry' };
      carry.remove(itemId, 1);
      const applied = vitals.apply(item.effects);
      emit('business:eat', { item: itemId, applied });
      return { ok: true, applied, seconds: item.eat };
    },
    /** The first thing in the bag worth using now (most healing first), or null. */
    bestToEat() {
      return carry.list().filter(e => isEdible(e.id) && vitals.wouldHelp(ITEMS[e.id].effects))
        .sort((a, b) => (ITEMS[b.id].effects.health ?? 0) - (ITEMS[a.id].effects.health ?? 0) || (ITEMS[b.id].effects.stamina ?? 0) - (ITEMS[a.id].effects.stamina ?? 0))[0]?.id ?? null;
    },
    // --- pawn ---
    pawnQuote(id, itemId, { stolen = false } = {}) {
      const b = need(id), def = LOOT[itemId] ?? ITEMS[itemId];
      if (!def || !b.def.pawn) return 0;
      const base = LOOT[itemId] ? LOOT[itemId].value : ITEMS[itemId].price * 0.6;
      return Math.round(base * (stolen ? b.def.pawn.fenceRate : b.def.pawn.buyRate) * factorOf(b.district) ** -0.5);
    },
    sell(id, itemId, qty = 1, { stolen = true } = {}) {
      const b = need(id);
      if (!b.def.pawn) return { ok: false, reason: 'not-a-pawn' };
      const status = api.status(id);
      if (!status.open) return { ok: false, reason: status.state === 'robbed' ? 'robbed' : 'closed' };
      if (carry.count(itemId) < qty) return { ok: false, reason: 'none' };
      const offer = api.pawnQuote(id, itemId, { stolen }) * qty;
      if (offer <= 0) return { ok: false, reason: 'worthless' };
      const paid = b.register.withdraw(offer);
      if (paid < offer) { b.register.deposit(paid); return { ok: false, reason: 'till-empty', offer }; }
      carry.remove(itemId, qty);
      wallet.credit(paid);
      emit('business:sold', { business: id, item: itemId, qty, paid });
      return { ok: true, paid };
    },
    grantLoot(itemId, qty = 1) { return carry.add(itemId, qty); },
    // --- staff, customers, robbery ---
    say(id, situation) {
      const b = need(id);
      const style = ['hands-up', 'alarm', 'gunfire'].includes(situation.replace('shop_', '')) ? 'robbery' : b.def.lines ?? 'retail';
      return pickLine(style, situation, random);
    },
    staff(id) { return need(id).staffSlots.map((s, i) => ({ id: s.id, role: s.role, position: s.position, yaw: s.yaw, mode: need(id).staff[i].mode, goal: need(id).staff[i].goal })); },
    setActive(ids) { active.clear(); for (const id of ids) if (businesses.has(id)) active.add(id); },
    get activeCount() { return active.size; },
    setQuality(next) {
      if (!(next in FLOW_TIERS)) return;
      tier = next;
      for (const b of businesses.values()) b.flow.setCapacity(FLOW_TIERS[next]);
    },
    get quality() { return tier; },
    /** What the player is doing to the business this step: aiming at the clerk and whether they demand the money now. */
    aim(id, { aiming = false, rush = false } = {}) { aims.set(id, { aiming, rush }); },
    robbery: id => need(id).robbery,
    flow: id => need(id).flow,
    vault: id => need(id).vault,
    driveThru: id => need(id).driveThru,
    /** Gunfire or a violent act near the business: staff cower, customers run, shops stay open unless robbed. */
    threat(id, point = null, { severity = 1 } = {}) {
      const b = need(id);
      b.scared = Math.max(b.scared, 6 + severity * 4);
      for (const s of b.staff) if (s.mode === 'idle' || s.mode === 'serving') s.set('cowering');
      b.flow.scatter(point);
      emit('business:threat', { business: id, point, severity });
    },
    /** A robbery began elsewhere (a legacy holdup) — mirror it: the business closes and its clerk flees. */
    robbedElsewhere(id, seconds) {
      const b = need(id);
      b.robbery.markRobbed(seconds ?? b.def.robbery.cooldownS);
      for (const s of b.staff) s.set('fleeing');
      b.flow.scatter();
    },
    // --- time ---
    /** Advance everything (`sprinting`: the player is running, which drains stamina). Returns the pump explosions of this step. */
    update(dt, { sprinting = false } = {}) {
      alive();
      time += dt;
      const h = hourOf();
      const crossed = (from, to, at) => from <= to ? from < at && to >= at : at > from || at <= to;
      const restock = crossed(lastHour, h, 5), newDay = h < lastHour;
      lastHour = h;
      if (newDay) bank.newDay();
      vitals.step(dt, { sprinting });
      for (const b of businesses.values()) {
        if (restock) { b.stock.restock(); b.register.refill(); }
        const open = api.isOpen(b.id);
        if (open !== b.wasOpen) { b.wasOpen = open; emit('business:open-changed', { id: b.id, open, state: api.status(b.id).state }); }
        const aim = aims.get(b.id);
        const events = b.robbery.step(dt, aim ?? {});
        for (const e of events) handleRobbery(b, e);
        b.vault?.update(dt);
        if (b.driveThru) b.driveThru.update(dt);
        if (b.scared > 0) b.scared = Math.max(0, b.scared - dt);
        if (b.robbery.state === 'idle' && b.scared <= 0) for (const s of b.staff) if (s.mode === 'cowering' || s.mode === 'fleeing' || s.mode === 'hands-up') s.set('idle');
        for (const s of b.staff) s.step(dt);
        if (active.has(b.id) || b.flow.customers.length) {
          const evs = b.flow.step(dt, { open: open && b.robbery.state !== 'robbed', hour: h, scared: b.scared > 0 || b.robbery.state === 'filling' });
          for (const e of evs) handleFlow(b, e);
        }
        const serving = b.flow.serving;
        for (const s of b.staff.slice(0, 1)) if (s.mode === 'idle' && serving) s.set('serving'); else if (s.mode === 'serving' && !serving) s.set('idle');
      }
      aims.clear();
      const blasts = fuel.update(dt);
      if (fuel.session) { /* the host steps the session with the trigger state; nothing here */ }
      wash.step(dt);
      return blasts;
    },
    /** A pump burns or blows because the host said so (a burning car beside it, a shot). */
    pumpDamage(pumpId, amount, cause) { return fuel.damage(pumpId, amount, cause); },
    // --- persistence (checkpoint contract: capture / prepareRestore -> { commit }) ---
    capture() {
      return {
        schema: SAVE_SCHEMA, version: 1, time,
        businesses: Object.fromEntries([...businesses.values()].map(b => [b.id, {
          override: b.override, hours: b.hours.always ? null : b.hours, stock: b.stock.capture(), robbery: b.robbery.capture(), visits: b.visits,
          ...(b.vault ? { vault: b.vault.capture() } : {}),
        }])),
        pumps: fuel.capture(), bank: bank.capture(), carry: carry.capture(), vitals: vitals.capture(),
      };
    },
    prepareRestore(saved) {
      if (saved === undefined || saved === null) return { commit() { api.reset(); } };
      if (saved.schema !== SAVE_SCHEMA || typeof saved.businesses !== 'object' || saved.businesses === null) throw new Error('Invalid saved businesses');
      const carryPlan = carry.prepareRestore(saved.carry), vitalsPlan = vitals.prepareRestore(saved.vitals);
      return {
        commit() {
          carryPlan.commit(); vitalsPlan.commit();
          for (const [id, s] of Object.entries(saved.businesses)) {
            const b = businesses.get(id);
            if (!b || !s || typeof s !== 'object') continue;
            b.override = typeof s.override === 'boolean' ? s.override : null;
            if (s.hours && Number.isFinite(s.hours.open) && Number.isFinite(s.hours.close)) b.hours = normaliseHours(s.hours);
            b.stock.restore(s.stock); b.robbery.restore(s.robbery); b.vault?.restore(s.vault);
            b.visits = Number.isFinite(s.visits) ? s.visits : 0;
            b.flow.clear();
            for (const st of b.staff) st.set(b.robbery.state === 'robbed' ? 'gone' : 'idle');
            b.wasOpen = api.isOpen(id);
          }
          fuel.restore(saved.pumps); bank.restore(saved.bank);
          time = Number.isFinite(saved.time) ? saved.time : 0;
        },
      };
    },
    restore(saved) { api.prepareRestore(saved).commit(); },
    reset() {
      carry.clear();
      for (const b of businesses.values()) { b.stock.restock(); b.robbery.restore(null); b.flow.clear(); b.override = null; b.register.refill(); }
    },
    dispose() { disposed = true; businesses.clear(); fuel.clear(); },
  };

  function need(id) { const b = businesses.get(id); if (!b) throw new Error(`Unknown business ${id}`); return b; }
  function fail(reason) { return { ok: false, reason }; }

  function handleRobbery(b, e) {
    if (e.type === 'alarm') {
      for (const s of b.staff) s.set('hands-up');
      b.flow.scatter();
      emit('business:alarm', { id: b.id, position: b.slot.robbery?.alarm ?? b.slot.robbery?.register ?? b.slot.entrances?.[0]?.position, line: api.say(b.id, 'shop_alarm') });
      emit('business:line', { id: b.id, situation: 'shop_hands_up', text: api.say(b.id, 'shop_hands_up') });
    } else if (e.type === 'report') emit('business:report', { id: b.id, heat: e.heat, position: b.slot.robbery?.register ?? b.slot.entrances?.[0]?.position });
    else if (e.type === 'payout') {
      wallet.credit(e.amount);
      for (const s of b.staff) s.set(b.def.robbery.clerkFlees ? 'fleeing' : 'cowering');
      emit('business:robbed', { id: b.id, amount: e.amount, progress: e.progress, cooldown: b.robbery.cooldown });
      emit('business:open-changed', { id: b.id, open: false, state: 'robbed' });
      b.wasOpen = false;
    } else if (e.type === 'cancelled') {
      for (const s of b.staff) s.set('fleeing');
      emit('business:robbed', { id: b.id, amount: 0, progress: e.progress, cooldown: b.robbery.cooldown });
      emit('business:open-changed', { id: b.id, open: false, state: 'robbed' });
      b.wasOpen = false;
    } else if (e.type === 'reopen') {
      for (const s of b.staff) s.set('idle');
      emit('business:reopened', { id: b.id });
    }
  }

  function handleFlow(b, e) {
    if (e.type === 'sale') {
      const item = e.item && ITEMS[e.item];
      if (item && b.stock.take(e.item, 1)) {
        const paid = api.price(b.id, e.item);
        b.register.deposit(paid); b.soldToNpcs++;
        emit('business:npc-sale', { id: b.id, item: e.item, paid });
      }
    }
    emit('business:customer', { id: b.id, type: e.type, customer: e.customer.id, phase: e.customer.phase, reason: e.reason });
  }

  /** The drive-thru order: order board, kitchen, window. Used from a car. */
  function createDriveThru(b) {
    let phase = 'idle', cart = [], prep = 0, atWindow = false;
    const orderPoint = (b.slot.service.find(s => s.kind === 'drive-thru') ?? b.slot.service.find(s => s.kind === 'window')).position;
    const windowPoint = (b.slot.service.find(s => s.kind === 'window') ?? b.slot.service.find(s => s.kind === 'drive-thru')).position;
    const totalOf = () => cart.reduce((sum, e) => sum + api.price(b.id, e.id) * e.qty, 0);
    const dt = {
      orderPoint, windowPoint,
      get phase() { return phase; },
      get cart() { return cart.map(e => ({ ...e, name: ITEMS[e.id].name })); },
      get total() { return totalOf(); },
      get prepLeft() { return Math.max(0, prep); },
      /** A car pulled up to the board. */
      open() {
        const status = api.status(b.id);
        if (!status.open) return { ok: false, reason: status.state === 'robbed' ? 'robbed' : 'closed' };
        if (phase !== 'idle') return { ok: false, reason: phase };
        phase = 'ordering'; cart = [];
        emit('business:drive-thru', { id: b.id, phase });
        return { ok: true, line: api.say(b.id, 'drive_thru') };
      },
      add(itemId, qty = 1) {
        if (phase !== 'ordering') return { ok: false, reason: 'not-ordering' };
        if (!b.stock.has(itemId) || !ITEMS[itemId]) return { ok: false, reason: 'not-sold' };
        const line = cart.find(e => e.id === itemId);
        if (line) line.qty += qty; else cart.push({ id: itemId, qty });
        return { ok: true, total: totalOf() };
      },
      remove(itemId) { cart = cart.filter(e => e.id !== itemId); return totalOf(); },
      /** Confirm the order: the kitchen starts. */
      place() {
        if (phase !== 'ordering') return { ok: false, reason: 'not-ordering' };
        if (!cart.length) return { ok: false, reason: 'empty' };
        const items = cart.reduce((n, e) => n + e.qty, 0);
        prep = (b.def.prep?.base ?? 3) + (b.def.prep?.each ?? 1.5) * items;
        phase = 'preparing'; atWindow = false;
        emit('business:drive-thru', { id: b.id, phase, total: totalOf(), prep });
        return { ok: true, prep, total: totalOf() };
      },
      /** The car is at the pick-up window (or left it). */
      setAtWindow(value) { atWindow = Boolean(value); },
      /** Pay and take the food. The food goes into the bag (or is eaten if `consume`). */
      collect({ consume = false } = {}) {
        if (phase !== 'ready' || !atWindow) return { ok: false, reason: phase === 'preparing' ? 'preparing' : 'not-ready' };
        const total = totalOf();
        if (wallet.cash < total) { phase = 'idle'; cart = []; emit('business:drive-thru', { id: b.id, phase: 'declined' }); return { ok: false, reason: 'cash', total }; }
        if (!consume) for (const e of cart) if (ITEMS[e.id].carry && !carry.canAdd(e.id, e.qty)) return { ok: false, reason: 'bag-full' };
        const paid = wallet.spend(total, true);
        b.register.deposit(paid);
        const given = [];
        for (const e of cart) {
          b.stock.take(e.id, e.qty);
          if (consume && isEdible(e.id)) { for (let i = 0; i < e.qty; i++) vitals.apply(ITEMS[e.id].effects); }
          else if (ITEMS[e.id].carry) carry.add(e.id, e.qty);
          given.push({ id: e.id, qty: e.qty });
        }
        phase = 'idle'; cart = [];
        emit('business:purchase', { business: b.id, drive: true, paid, items: given });
        return { ok: true, paid, items: given, line: api.say(b.id, 'shop_thanks') };
      },
      cancel() { phase = 'idle'; cart = []; prep = 0; atWindow = false; },
      update(delta) {
        if (phase === 'preparing') { prep -= delta; if (prep <= 0) { phase = 'ready'; emit('business:drive-thru', { id: b.id, phase }); } }
        if (phase !== 'idle' && b.robbery.state === 'robbed') { phase = 'idle'; cart = []; }
      },
    };
    return dt;
  }
  return api;
}
