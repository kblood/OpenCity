// GameSystems business extension: the bank. A player account with deposit and withdraw, ATM use, a short statement, and the
// vault a heist works against. Money lost to death or arrest comes from the wallet only: `penalty()` never touches the account.
//
// account: { cash, bank, transfer(direction, amount) } (the host's wallet). createLedger() is a standalone one for hosts
// without a wallet (and for tests).
export function createLedger({ cash = 0, bank = 0 } = {}) {
  let c = cash, b = bank;
  return {
    own: true,
    get cash() { return c; }, get bank() { return b; },
    credit(n) { if (Number.isSafeInteger(n) && n > 0) c += n; },
    spend(n, partial = false) {
      if (!Number.isSafeInteger(n) || n <= 0 || (!partial && n > c)) return 0;
      const paid = Math.min(n, c); c -= paid; return paid;
    },
    transfer(direction, n) {
      if (!Number.isSafeInteger(n) || n <= 0) return false;
      if (direction === 'deposit' && n <= c) { c -= n; b += n; return true; }
      if (direction === 'withdraw' && n <= b) { b -= n; c += n; return true; }
      return false;
    },
    capture: () => ({ cash: c, bank: b }),
    restore(saved) { c = saved.cash; b = saved.bank; },
  };
}

export const BANK_DEFAULTS = Object.freeze({ atmFee: 0, foreignAtmFee: 2, atmLimit: 800, counterLimit: 25000, statement: 12 });

export function createBank({ account, emit = () => {}, config = {} } = {}) {
  const cfg = { ...BANK_DEFAULTS, ...config };
  const statement = [];
  let atmToday = 0;
  const note = (kind, amount, where) => {
    statement.unshift({ kind, amount, where, balance: account.bank });
    if (statement.length > cfg.statement) statement.pop();
  };
  const api = {
    cfg,
    get cash() { return account.cash; },
    get balance() { return account.bank; },
    statement: () => statement.map(row => ({ ...row })),
    deposit(amount, { where = 'counter' } = {}) {
      if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: 'amount' };
      if (amount > account.cash) return { ok: false, reason: 'cash' };
      if (!account.transfer('deposit', amount)) return { ok: false, reason: 'full' };
      note('deposit', amount, where);
      emit('business:deposit', { amount, where, balance: account.bank });
      return { ok: true, amount, balance: account.bank };
    },
    /** ATM withdrawals are limited per day and carry the foreign fee when `network` is false. */
    withdraw(amount, { where = 'counter', atm = false, network = true } = {}) {
      if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: 'amount' };
      const fee = atm ? (network ? cfg.atmFee : cfg.foreignAtmFee) : 0;
      if (amount + fee > account.bank) return { ok: false, reason: 'funds' };
      if (atm && atmToday + amount > cfg.atmLimit) return { ok: false, reason: 'limit', left: Math.max(0, cfg.atmLimit - atmToday) };
      if (!atm && amount > cfg.counterLimit) return { ok: false, reason: 'limit' };
      if (!account.transfer('withdraw', amount)) return { ok: false, reason: 'full' };
      if (fee) account.spend(fee, true);
      if (atm) atmToday += amount;
      note('withdraw', amount, where);
      emit('business:withdraw', { amount, fee, where, balance: account.bank });
      return { ok: true, amount, fee, balance: account.bank };
    },
    /** A new day: the ATM limit resets. */
    newDay() { atmToday = 0; },
    get atmLeft() { return Math.max(0, cfg.atmLimit - atmToday); },
    /**
     * What dying or being arrested costs. Wallet cash only: the account is untouched. kind: 'death' | 'arrest' | 'mugging'.
     */
    penalty(kind, amount) {
      const paid = account.spend(Math.max(1, Math.round(amount)), true);
      emit('business:penalty', { kind, paid });
      return paid;
    },
    capture: () => ({ atmToday, statement: statement.map(row => ({ ...row })), ...(account.own ? account.capture() : {}) }),
    restore(saved) {
      atmToday = Number.isFinite(saved?.atmToday) ? saved.atmToday : 0;
      statement.length = 0;
      for (const row of saved?.statement ?? []) if (row && Number.isFinite(row.amount)) statement.push({ kind: String(row.kind), amount: row.amount, where: String(row.where ?? ''), balance: row.balance ?? 0 });
      if (account.own && Number.isSafeInteger(saved?.cash) && Number.isSafeInteger(saved?.bank)) account.restore(saved);
    },
  };
  return api;
}

/**
 * The vault a heist works against: arm it (the alarm sounds at once), drill for `drillS` seconds, then take bundles up to the bag.
 *   closed -> alarmed -> drilling -> open -> (looting) -> done        or: failed (the crew left or was caught)
 * `anchors` are the mission hooks (entry, vault door, getaway), taken from the slot's robbery block.
 */
export function createVault({ cash = 38000, drillS = 18, bagCap = 24000, cooldownS = 900, anchors = {}, random = Math.random, emit = () => {} } = {}) {
  let phase = 'closed', drilled = 0, vaultCash = cash, bag = 0, cooldown = 0;
  const api = {
    anchors,
    get phase() { return phase; },
    get cash() { return vaultCash; },
    get bag() { return bag; },
    get drilled() { return Math.min(1, drilled / drillS); },
    get cooldown() { return cooldown; },
    /** Start the heist: the alarm goes off now (the host raises the police report). */
    begin({ crew = 1 } = {}) {
      if (phase !== 'closed' || cooldown > 0) return { ok: false, reason: cooldown > 0 ? 'cooldown' : phase };
      phase = 'alarmed'; drilled = 0; bag = 0; api.crew = crew;
      emit('business:heist', { phase: 'alarm', anchors, crew });
      return { ok: true };
    },
    crew: 1,
    /** Drill the vault door for dt seconds. A larger crew drills faster (up to 3). */
    drill(dt) {
      if (phase === 'alarmed') phase = 'drilling';
      if (phase !== 'drilling') return api.drilled;
      drilled += dt * (1 + 0.45 * (Math.min(3, api.crew) - 1));
      if (drilled >= drillS) { phase = 'open'; emit('business:heist', { phase: 'open', anchors }); }
      return api.drilled;
    },
    /** Take cash from the open vault. Returns what went into the bag this call. */
    loot(dt, ratePerSecond = 600) {
      if (phase !== 'open' && phase !== 'looting') return 0;
      phase = 'looting';
      const take = Math.min(vaultCash, bagCap - bag, Math.round(ratePerSecond * dt));
      vaultCash -= take; bag += take;
      if (vaultCash <= 0 || bag >= bagCap) { phase = 'looted'; emit('business:heist', { phase: 'looted', bag, anchors }); }
      return take;
    },
    /** The player left with the bag: it becomes dirty cash the host credits. */
    escape() {
      if (!['looting', 'looted', 'open'].includes(phase)) return 0;
      const amount = bag; bag = 0; phase = 'done'; cooldown = cooldownS * (0.9 + random() * 0.2);
      emit('business:heist', { phase: 'escaped', amount, anchors });
      return amount;
    },
    /** Caught, killed or left empty-handed. */
    fail() { if (phase === 'closed') return; bag = 0; phase = 'failed'; cooldown = cooldownS; emit('business:heist', { phase: 'failed', anchors }); },
    update(dt) {
      if (cooldown > 0) { cooldown -= dt; if (cooldown <= 0) { cooldown = 0; if (phase === 'done' || phase === 'failed') { phase = 'closed'; vaultCash = Math.max(vaultCash, cash * 0.6); } } }
    },
    capture: () => ({ phase: phase === 'closed' ? 'closed' : phase === 'done' || phase === 'failed' ? phase : 'closed', cash: vaultCash, cooldown }),
    restore(saved) {
      if (!saved) return;
      vaultCash = Number.isFinite(saved.cash) ? Math.max(0, saved.cash) : cash;
      cooldown = Number.isFinite(saved.cooldown) ? Math.max(0, saved.cooldown) : 0;
      phase = (saved.phase === 'done' || saved.phase === 'failed') && cooldown > 0 ? saved.phase : 'closed';
      drilled = 0; bag = 0;
    },
  };
  return api;
}
