// R7-8b: the stick-up as people behave in it. The vendored robbery state machine (idle -> filling -> robbed) only knows "aiming or not"; this
// module decides what the robber's aim means to the clerk. Once a robbery has started the clerk assumes they get shot if they do not comply,
// so the bag keeps filling whether or not the gun stays pointed. It stops early only when the robber is knocked out or killed, is arrested,
// or runs off well away from the counter. Each clerk has a temperament, deterministic per business and robbery number: most comply, a few
// secretly call the police while it is happening, a rarer few play hero. Every chance lives in STICKUP below.
export const STICKUP = Object.freeze({
  aimHoldS: 0.35,               // the clerk must be held in the sights this long before a stick-up starts
  policeChance: 0.14,           // the clerk secretly calls the police while the robbery is under way
  heroChance: 0.06,             // the clerk pulls a weapon and fights back
  policeCallS: [1.2, 3.4],      // when a secret call lands, seconds after the stick-up starts
  heroActS: [1.6, 3.2],         // when the hero acts, seconds after the stick-up starts
  afterCallS: [4, 9],           // a compliant clerk calls once the robber has gone, this long after the payout
  runOffM: 16,                  // the robber is "gone" once this far from the clerk (flat metres): the clerk stops filling and calls it in
  heroDamage: 22,               // one shot from the clerk's weapon (hits only inside heroRangeM)
  heroRangeM: 14,
});

/** Integer hash of a string and a number into [0, 1): the same clerk gives the same answer every time. */
export function unit(seed, key, n = 0) {
  let h = (Number(seed) | 0) ^ 0x9e3779b9;
  const text = `${key}#${n}`;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x85ebca6b) ^ (h >>> 13);
  h = Math.imul(h ^ (h >>> 16), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** 'comply' | 'police' | 'hero' for this business's `count`-th robbery. */
export function temperamentOf(seed, id, count = 0, config = STICKUP) {
  const roll = unit(seed, id, count);
  if (roll < config.heroChance) return 'hero';
  if (roll < config.heroChance + config.policeChance) return 'police';
  return 'comply';
}

const between = (range, roll) => range[0] + (range[1] - range[0]) * roll;

/**
 * One business's stick-up. step(dt, { state, aimed, robber }) with the vendor robbery state ('idle' | 'filling' | 'robbed'), whether the robber has a
 * weapon on the clerk right now, and { dead, arrested, distance } for the robber. Returns { aiming, events }: `aiming` is what to hand the vendor
 * robbery (false in 'filling' means "cancelled": no payout); events are { type: 'call-police', when } | { type: 'hero' } | { type: 'stopped', reason }.
 */
export function createStickup({ seed = 0, id = '', count = () => 0, config = STICKUP } = {}) {
  let temperament = null, forced = null, phase = 'idle', on = 0, t = 0, policeAt = null, heroAt = null, afterAt = null, stopped = null;
  const events = [];
  const api = {
    get temperament() { return forced ?? temperament; },
    get phase() { return phase; },
    get stopped() { return stopped; },
    /** Test hook: make this clerk comply / call / fight regardless of the roll. */
    force(next) { forced = next ?? null; },
    step(dt, { state, aimed = false, robber = {} }) {
      events.length = 0;
      if (state === 'idle') {
        phase = 'idle'; stopped = null; policeAt = heroAt = afterAt = null;
        on = aimed ? on + dt : 0;
        return { aiming: on >= config.aimHoldS, events };
      }
      if (state === 'filling') {
        if (phase !== 'active') {
          phase = 'active'; t = 0; stopped = null; afterAt = null;
          temperament = temperamentOf(seed, id, count(), config);
          const kind = api.temperament;
          policeAt = kind === 'police' ? between(config.policeCallS, unit(seed, id + ':call', count())) : null;
          heroAt = kind === 'hero' ? between(config.heroActS, unit(seed, id + ':hero', count())) : null;
        }
        t += dt;
        if (policeAt !== null && t >= policeAt) { policeAt = null; events.push({ type: 'call-police', when: 'during' }); }
        if (!stopped && heroAt !== null && t >= heroAt) { heroAt = null; stopped = 'hero'; events.push({ type: 'hero' }); }
        if (!stopped) {
          const reason = robber.dead ? 'knocked-out' : robber.arrested ? 'arrested' : (robber.distance ?? 0) > config.runOffM ? 'ran-off' : null;
          if (reason) {
            stopped = reason; events.push({ type: 'stopped', reason });
            if (reason === 'ran-off') events.push({ type: 'call-police', when: 'during' });
          }
        }
        return { aiming: !stopped, events };
      }
      // robbed (paid, or cancelled): a clerk who complied calls the police once the robber has gone
      if (phase === 'active') {
        phase = 'done';
        afterAt = !stopped ? between(config.afterCallS, unit(seed, id + ':after', count())) : null;
        t = 0;
      }
      if (afterAt !== null) {
        t += dt;
        if (t >= afterAt) { afterAt = null; events.push({ type: 'call-police', when: 'after' }); }
      }
      return { aiming: false, events };
    },
  };
  return api;
}
