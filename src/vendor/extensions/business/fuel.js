// GameSystems business extension: fuel pumps, refuelling, pump hazards and the car-wash hook.
//
// A FuelTarget is anything with the vehicle kit's fuel store shape: state() -> { amountL, capacityL, kind } and
// refill(liters, kind) -> litres taken. The vehicle kit's createFuelStore matches; createPlaceholderFuelStore below is the
// stand-in a host uses for a car whose fuel component has not landed yet. Pump damage: a hit pump leaks, a leak ignites or a
// burning car beside it lights it, and a burning pump blows after a short fuse (the host raises the explosion through its
// fire-fx and thermal layers on the `explode` event; the kit never touches rendering).
export function createPlaceholderFuelStore({ capacityL = 52, amountL = 28, kind = 'petrol' } = {}) {
  let amount = Math.min(amountL, capacityL);
  return {
    reversible: true,
    state: () => ({ amountL: amount, capacityL, kind }),
    consume(liters) { const taken = Math.min(Math.max(0, liters), amount); amount -= taken; return taken; },
    refill(liters, incoming = kind) { if (incoming !== kind) return 0; const taken = Math.min(Math.max(0, liters), capacityL - amount); amount += taken; return taken; },
    capture: () => ({ capacityL, amountL: amount, kind }),
  };
}

export const FUEL_DEFAULTS = Object.freeze({ flowLps: 1.9, hp: 80, fuse: [2.2, 3.8], blastRadius: 9, chainRadius: 5.5, repairS: 240 });

/**
 * createFuelService({ wallet, price(pumpId, fuelId) -> $/L, emit, random, config })
 * wallet: { cash, spend(amount) -> paid (0 if it cannot) }.
 */
export function createFuelService({ wallet, price, emit = () => {}, random = Math.random, config = {} } = {}) {
  const cfg = { ...FUEL_DEFAULTS, ...config };
  const pumps = new Map();
  let session = null;
  const api = {
    cfg,
    addPump({ id, business, position, fuels = ['petrol_regular', 'petrol_premium', 'diesel'], radius = 2.2 }) {
      pumps.set(id, { id, business, position, fuels, radius, state: 'ok', hp: cfg.hp, fuse: 0, repairAt: 0, litresSold: 0 });
    },
    pump: id => pumps.get(id),
    removePumps(business) { for (const [id, p] of pumps) if (p.business === business) pumps.delete(id); },
    pumps: () => [...pumps.values()],
    get session() { return session; },
    /** Start filling `target` (a FuelTarget) with `fuelId` at `pumpId`. Refuses a burning, wrecked or wrong-fuel pump. */
    begin(pumpId, target, fuelId = 'petrol_regular') {
      const pump = pumps.get(pumpId);
      if (!pump) return { ok: false, reason: 'unknown-pump' };
      if (pump.state !== 'ok') return { ok: false, reason: pump.state === 'leaking' ? 'leaking' : 'out-of-order' };
      if (!pump.fuels.includes(fuelId)) return { ok: false, reason: 'no-such-fuel' };
      if (session) return { ok: false, reason: 'busy' };
      const state = target.state();
      const wanted = fuelId === 'diesel' ? 'diesel' : 'petrol';
      if (state.kind && state.kind !== wanted) return { ok: false, reason: 'wrong-fuel', needs: state.kind };
      if (state.amountL >= state.capacityL - 0.05) return { ok: false, reason: 'full' };
      session = { pumpId, target, fuelId, perL: price(pumpId, fuelId), litres: 0, owed: 0, paid: 0, stop: null };
      emit('business:fuel-start', { pump: pumpId, fuel: fuelId });
      return { ok: true, perL: session.perL };
    },
    /**
     * Advance a session. `pull` is the trigger. Charges per whole dollar as the litres flow, so the player pays for what they
     * pumped even when they walk away. Stops on full, on no cash, on a pump hazard.
     */
    step(dt, pull = true) {
      if (!session) return null;
      const s = session, pump = pumps.get(s.pumpId);
      let reason = null;
      if (!pull) reason = 'released';
      else if (pump.state !== 'ok') reason = 'hazard';
      else {
        const st = s.target.state();
        const room = st.capacityL - st.amountL;
        let litres = Math.min(cfg.flowLps * dt, room);
        if (room - litres <= 0.02) litres = room; // top off the last drops so the tank reads exactly full
        // Cash limits what can be bought.
        const afford = s.perL > 0 ? Math.max(0, (wallet.cash - Math.max(0, s.owed - s.paid)) / s.perL) : litres;
        if (afford < litres) { litres = afford; reason = 'no-cash'; }
        const taken = s.target.refill(litres, s.fuelId === 'diesel' ? 'diesel' : 'petrol');
        s.litres += taken; pump.litresSold += taken;
        s.owed += taken * s.perL;
        if (taken < litres - 1e-9 || room - taken <= 0.02) reason ??= 'full';
        const due = Math.floor(s.owed) - s.paid;
        if (due > 0) s.paid += wallet.spend(due, true);
      }
      if (reason) return api.end(reason);
      return { litres: s.litres, cost: s.owed, perL: s.perL };
    },
    /** Finish: settle the cents, emit a receipt. */
    end(reason = 'done') {
      if (!session) return null;
      const s = session;
      session = null;
      const rest = Math.ceil(s.owed - 1e-9) - s.paid;
      if (rest > 0 && s.litres > 0) s.paid += wallet.spend(rest, true);
      const receipt = { pump: s.pumpId, fuel: s.fuelId, litres: Math.round(s.litres * 100) / 100, paid: s.paid, perL: s.perL, reason };
      emit('business:fuel-end', receipt);
      return receipt;
    },
    /** Damage a pump (a bullet, a car). It leaks at zero; a leaking pump may ignite on `ignite()`. */
    damage(pumpId, amount, cause = 'shot') {
      const pump = pumps.get(pumpId);
      if (!pump || pump.state === 'wrecked' || pump.state === 'burning') return false;
      pump.hp -= amount;
      if (session?.pumpId === pumpId) api.end('hazard');
      if (pump.hp <= 0 && pump.state === 'ok') { pump.state = 'leaking'; emit('business:pump-leak', { pump: pumpId, position: pump.position, cause }); }
      return true;
    },
    /** Fire reaches a pump (a spark, a burning car, a thrown flame). Leaking pumps ignite; sound pumps need a lot of heat. */
    ignite(pumpId, { heat = 1, cause = 'fire' } = {}) {
      const pump = pumps.get(pumpId);
      if (!pump || pump.state === 'burning' || pump.state === 'wrecked') return false;
      if (pump.state === 'ok' && heat < 1.5) return false;
      pump.state = 'burning';
      pump.fuse = cfg.fuse[0] + random() * (cfg.fuse[1] - cfg.fuse[0]);
      if (session?.pumpId === pumpId) api.end('hazard');
      emit('business:pump-fire', { pump: pumpId, position: pump.position, cause });
      return true;
    },
    /** Tick fuses and repairs. Returns the explosions that happened. */
    update(dt) {
      const blasts = [];
      for (const pump of pumps.values()) {
        if (pump.state === 'burning') {
          pump.fuse -= dt;
          if (pump.fuse <= 0) {
            pump.state = 'wrecked'; pump.repairAt = cfg.repairS;
            const blast = { pump: pump.id, business: pump.business, position: pump.position, radius: cfg.blastRadius, litres: 4000 };
            blasts.push(blast);
            emit('business:pump-explode', blast);
            for (const other of pumps.values()) {
              if (other === pump || other.state === 'wrecked' || other.state === 'burning') continue;
              const d = Math.hypot(other.position[0] - pump.position[0], other.position[2] - pump.position[2]);
              if (d <= cfg.chainRadius) api.ignite(other.id, { heat: 3, cause: 'chain' });
            }
          }
        } else if (pump.state === 'wrecked') {
          pump.repairAt -= dt;
          if (pump.repairAt <= 0) { pump.state = 'ok'; pump.hp = cfg.hp; emit('business:pump-repaired', { pump: pump.id }); }
        }
      }
      return blasts;
    },
    capture: () => ({ pumps: [...pumps.values()].map(p => ({ id: p.id, state: p.state === 'burning' ? 'wrecked' : p.state, hp: p.hp, repairAt: p.state === 'burning' ? cfg.repairS : p.repairAt, litres: p.litresSold })) }),
    restore(saved) {
      for (const p of saved?.pumps ?? []) {
        const pump = pumps.get(p.id);
        if (!pump || !['ok', 'leaking', 'wrecked'].includes(p.state)) continue;
        pump.state = p.state; pump.hp = Number.isFinite(p.hp) ? p.hp : cfg.hp; pump.repairAt = Number.isFinite(p.repairAt) ? p.repairAt : 0; pump.litresSold = p.litres ?? 0;
      }
    },
    clear() { session = null; pumps.clear(); },
  };
  return api;
}

/** The car-wash hook: price, run time, and a callback so the host cleans the car (decals, dirt, a rain effect). */
export function createCarWash({ wallet, emit = () => {}, config = {} } = {}) {
  const cfg = { seconds: { car_wash_basic: 6, car_wash_full: 10 }, ...config };
  let run = null;
  return {
    get running() { return run; },
    start(businessId, target, serviceId, cost) {
      if (run) return { ok: false, reason: 'busy' };
      if (!(cfg.seconds[serviceId] > 0)) return { ok: false, reason: 'unknown-service' };
      if (wallet.spend(cost) === 0 && cost > 0) return { ok: false, reason: 'cash' };
      run = { businessId, target, serviceId, left: cfg.seconds[serviceId], total: cfg.seconds[serviceId] };
      emit('business:wash-start', { business: businessId, service: serviceId });
      return { ok: true, seconds: run.left };
    },
    step(dt) {
      if (!run) return null;
      run.left -= dt;
      if (run.left > 0) return { progress: 1 - run.left / run.total };
      const done = run;
      run = null;
      done.target?.wash?.(done.serviceId);
      emit('business:wash-done', { business: done.businessId, service: done.serviceId });
      return { done: true, service: done.serviceId };
    },
    cancel() { run = null; },
  };
}
