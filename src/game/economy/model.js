import { groupOf } from '../combat/arsenal.js';
export const PRICES = Object.freeze({ hospital: 75, bail: 150, respray: 120 });
export const STARTING_CASH = 350;
export const PICKUP_CAP = Object.freeze({ HIGH: 20, MEDIUM: 14, LOW: 9, MINIMAL: 5 });
// Shop price factor by district (B10 businesses read it; the downtown is dearest, the industrial estate and the docks are cheap).
export const DISTRICT_PRICE = Object.freeze({ downtown: 1.12, suburbs: 1, docks: 0.95, industrial: 0.9, park: 1.06, highway: 1.22 });

export function createWallet(changed = () => {}, earned = () => {}) {
  let cash = STARTING_CASH;
  let bank = 0;
  const attached = new Map(); // other systems saved with the wallet (B10 businesses: bank statement, stock, bag), each { capture, prepareRestore }
  function set(value, savings = bank) {
    const delta = value - cash;
    cash = value;
    bank = savings;
    if (delta) changed(cash, delta);
  }
  return {
    get cash() { return cash; },
    get bank() { return bank; },
    credit(amount) {
      if (!Number.isSafeInteger(amount) || amount <= 0) return;
      const next = Math.min(Number.MAX_SAFE_INTEGER, cash + amount);
      earned(next - cash);
      set(next);
    },
    spend(amount, partial = false) {
      if (!Number.isSafeInteger(amount) || amount <= 0 || !partial && amount > cash) return 0;
      const paid = Math.min(amount, cash);
      set(cash - paid);
      return paid;
    },
    transfer(direction, amount) {
      if (!Number.isSafeInteger(amount) || amount <= 0) return false;
      if (direction === 'deposit' && amount <= cash && Number.isSafeInteger(bank + amount)) {
        set(cash - amount, bank + amount);
        return true;
      }
      if (direction === 'withdraw' && amount <= bank && Number.isSafeInteger(cash + amount)) {
        set(cash + amount, bank - amount);
        return true;
      }
      return false;
    },
    /** Save `component` inside this wallet's snapshot under `name`; older snapshots without it restore it to its default. */
    attach(name, component) { attached.set(name, component); },
    capture: () => ({ version: 2, cash, bank, ...Object.fromEntries([...attached].map(([name, component]) => [name, component.capture()])) }),
    prepareRestore(saved) {
      const savings = saved?.version === 1 ? 0 : saved?.bank;
      if (![1, 2].includes(saved?.version) || !Number.isSafeInteger(saved.cash) || saved.cash < 0 ||
          !Number.isSafeInteger(savings) || savings < 0) {
        throw new Error('Invalid saved wallet');
      }
      const plans = [...attached].map(([name, component]) => component.prepareRestore(saved[name]));
      return { commit: () => { set(saved.cash, savings); for (const plan of plans) plan.commit(); } };
    },
  };
}

export const ARCHETYPES = Object.freeze([
  { name: 'commuter', cash: 45, armed: 'pay', unarmed: 'report' },
  { name: 'student', cash: 22, armed: 'flee', unarmed: 'flee' },
  { name: 'regular', cash: 32, armed: 'fight', unarmed: 'fight' },
  { name: 'shopper', cash: 61, armed: 'report', unarmed: 'pay' },
]);

export function muggingOutcome(archetype, weapon) {
  // Nobody squares up to a long gun.
  if (weapon && groupOf(weapon) === 'primary' && archetype.armed === 'fight') return 'pay';
  return archetype[weapon ? 'armed' : 'unarmed'];
}

export function createMugging() {
  let encounter;
  return {
    get target() { return encounter?.target; },
    demand(target, weapon, time) {
      if (encounter) return false;
      encounter = { target, outcome: muggingOutcome(target.archetype, weapon), until: time + 0.85 };
      return true;
    },
    cancel() { encounter = undefined; },
    tick(time, valid) {
      if (!encounter || valid && time < encounter.until) return null;
      const result = encounter;
      encounter = undefined;
      return { ...result, outcome: valid ? result.outcome : 'cancel' };
    },
  };
}

export function createHoldup() {
  let started = null;
  let cooldown = 0;
  return {
    tick(time, aiming, rush) {
      if (time < cooldown) return null;
      if (started === null && aiming) {
        started = time;
        return { alarm: true, progress: 0 };
      }
      if (started === null) return null;
      const progress = Math.min(1, (time - started) / 5);
      if (!aiming || rush || progress === 1) {
        started = null;
        cooldown = time + 65;
        return { payout: aiming ? Math.round(55 + progress * 185) : 0 };
      }
      return { progress };
    },
    cancel(time) {
      if (started !== null) cooldown = time + 65;
      started = null;
    },
  };
}

export function arrestEligible({ stars, distance, driving, speed }) {
  return stars > 0 && distance < 2.6 && (!driving || Math.abs(speed) < 1.2);
}
