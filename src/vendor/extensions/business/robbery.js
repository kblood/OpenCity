// GameSystems business extension: the register, the stick-up and the cooldown. The rules are the ones OpenCity's C8 holdup
// already used (an alarm the moment you aim, five seconds to fill the bag, rush for what is in it, a cooldown before the
// business reopens), as an engine-free state machine with a real register behind the payout.
//
//   idle ──aim──▶ filling ──done/rush──▶ robbed (closed, clerk gone) ──cooldown──▶ idle (reopens, register refilled)
//                    └─aim lost──▶ robbed (no payout)
export function createRegister({ range = [120, 420], random = Math.random } = {}) {
  let cash = Math.round(range[0] + random() * (range[1] - range[0]));
  const target = () => Math.round((range[0] + range[1]) / 2);
  return {
    get cash() { return cash; },
    deposit(amount) { cash += Math.max(0, Math.round(amount)); },
    /** Take up to `amount`. */
    withdraw(amount) { const taken = Math.min(cash, Math.max(0, Math.round(amount))); cash -= taken; return taken; },
    refill() { cash = Math.max(cash, target()); },
    set cash(value) { cash = Math.max(0, Math.round(value)); },
  };
}

export function createRobbery({ policy, register, random = Math.random }) {
  let state = 'idle', progress = 0, elapsed = 0, cooldown = 0, alarmIn = null, count = 0, lastPayout = 0;
  const events = [];
  const api = {
    get state() { return state; },
    get progress() { return progress; },
    get cooldown() { return cooldown; },
    get count() { return count; },
    get lastPayout() { return lastPayout; },
    get robbable() { return Boolean(policy.robbable); },
    /**
     * One step. aiming: the player has a weapon on the clerk (in sight, in range); rush: the player demands it now.
     * Returns events: { type: 'alarm' | 'report' | 'progress' | 'payout' | 'cancelled' | 'reopen' }.
     */
    step(dt, { aiming = false, rush = false } = {}) {
      events.length = 0;
      if (alarmIn !== null) {
        alarmIn -= dt;
        if (alarmIn <= 0) { alarmIn = null; events.push({ type: 'report', heat: policy.heat }); }
      }
      if (state === 'robbed') {
        cooldown -= dt;
        if (cooldown <= 0) { state = 'idle'; cooldown = 0; register.refill(); events.push({ type: 'reopen' }); }
        return events;
      }
      if (!policy.robbable) return events;
      if (state === 'idle') {
        if (!aiming) return events;
        state = 'filling'; progress = 0; elapsed = 0;
        alarmIn = policy.alarmDelayS;
        events.push({ type: 'alarm' });
        return events;
      }
      // filling
      elapsed += dt;
      progress = Math.min(1, elapsed / policy.durationS);
      if (!aiming || rush || progress >= 1) {
        const give = aiming ? Math.round(policy.payout[0] + progress * (policy.payout[1] - policy.payout[0])) : 0;
        const paid = register.withdraw(give);
        lastPayout = paid;
        state = 'robbed'; cooldown = policy.cooldownS * (0.9 + random() * 0.25); count++;
        events.push(aiming ? { type: 'payout', amount: paid, progress } : { type: 'cancelled', progress });
        return events;
      }
      events.push({ type: 'progress', progress });
      return events;
    },
    /** A robbery that happened elsewhere (a legacy holdup, a mission) closes this business the same way. */
    markRobbed(seconds = policy.cooldownS) { state = 'robbed'; cooldown = seconds; count++; progress = 0; },
    capture: () => ({ state, cooldown, count, register: register.cash }),
    restore(saved) {
      if (!saved) return;
      if (saved.state === 'robbed' && Number.isFinite(saved.cooldown) && saved.cooldown > 0) { state = 'robbed'; cooldown = saved.cooldown; } else { state = 'idle'; cooldown = 0; }
      progress = 0; elapsed = 0; alarmIn = null;
      count = Number.isFinite(saved.count) ? saved.count : 0;
      if (Number.isFinite(saved.register)) register.cash = saved.register;
    },
  };
  return api;
}

/** The clerk: where they stand and what they are doing, from the business and robbery state. */
export function createStaff({ role, spot, flee, random = Math.random }) {
  let mode = 'idle', timer = 0;
  return {
    get role() { return role; },
    get mode() { return mode; },
    get spot() { return spot; },
    get goal() { return mode === 'fleeing' ? flee : spot; },
    /** idle | serving | hands-up | fleeing | cowering | gone */
    set(next) { if (mode !== next) { mode = next; timer = 0; } },
    step(dt) { timer += dt; return mode; },
    get timer() { return timer; },
    jitter: random,
  };
}
