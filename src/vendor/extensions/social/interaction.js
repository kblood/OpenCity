// GameSystems social extension: what a person does when someone talks to them, and when they witness something.
// Pure and deterministic for a given random(). The host turns an outcome into motion (stop and face, step back, flee,
// fight), a bark category, and when `report` is set, a call to its wanted or police system.
import { createMood, moodFromStimulus } from './temperament.js';
import { createShortMemory } from './memory.js';

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

export const PLAYER_VERBS = Object.freeze(['greet', 'compliment', 'insult']);

/** Outcome -> the attitude it leaves, how long the person stops and faces the speaker, and the default bark. */
export const OUTCOMES = Object.freeze({
  smile:       { state: 'friendly', hold: 3, bark: 'greeting' },
  nod:         { state: 'neutral', hold: 2, bark: 'greeting' },
  ignore:      { state: 'neutral', hold: 0, bark: null },
  brush_off:   { state: 'annoyed', hold: 1.5, bark: 'mind_your_business' },
  retort:      { state: 'annoyed', hold: 3, bark: 'insult_reply' },
  threaten:    { state: 'hostile', hold: 4, bark: 'threaten' },
  fight:       { state: 'hostile', hold: 0, bark: 'threaten' },
  flee:        { state: 'afraid', hold: 0, bark: 'flee' },
  cower:       { state: 'afraid', hold: 4, bark: 'gunfire_panic' },
  call_police: { state: 'afraid', hold: 5, bark: 'call_police' },
});

/** A person's social state: temperament (rolled by the host with rollTemperament), mood and short-term memory. */
export function createPerson(temperament, { memoryLimit = 8, memoryTtl = 180 } = {}) {
  return { temperament, mood: createMood(), memory: createShortMemory({ limit: memoryLimit, ttl: memoryTtl }),
    state: 'neutral', stateAt: -Infinity, lastOutcome: null };
}

/**
 * Respond to a verb ('greet' | 'compliment' | 'insult') from `by` (default 'player').
 * ctx: { by, armed, aiming, inVehicle, night, wanted (stars), district, distance }.
 * Returns { outcome, bark, state, hold, intensity 0..1, report: null | 'harassment' | 'menacing', reason }.
 */
export function respond(person, verb, ctx = {}, now = 0, random = Math.random) {
  if (!PLAYER_VERBS.includes(verb)) throw new RangeError(`Unknown verb: ${verb}`);
  const { temperament: t, mood, memory } = person;
  const by = ctx.by ?? 'player';
  const insults = memory.count('insult', now, { by, within: 90 });
  const compliments = memory.count('compliment', now, { by, within: 90 });
  const greets = memory.count('greet', now, { by, within: 20 });
  memory.note(verb, now, by);
  const threat = ctx.aiming ? 1 : ctx.armed ? (ctx.inVehicle ? 0.25 : 0.6) : 0;
  if (threat) moodFromStimulus(mood, t, { threat, strength: 0.8 });
  if (ctx.wanted >= 2) mood.suspicion = clamp01(mood.suspicion + 0.15);
  const noise = (random() - 0.5) * 0.16;
  let outcome, reason, report = null, intensity = 0.5;

  // Frightened people do not chat: the weapon decides first.
  if (ctx.aiming || mood.fear > 0.7) {
    if (ctx.aiming && t.boldness < 0.75) { outcome = random() < 0.5 + 0.4 * t.nerves ? 'cower' : 'flee'; reason = 'aimed at'; }
    else if (t.boldness > 0.7 && t.temper > 0.55 && !ctx.aiming) { outcome = 'retort'; reason = 'bold despite fear'; intensity = 0.9; }
    else { outcome = 'flee'; reason = 'afraid'; }
    if (ctx.armed || ctx.aiming) report = 'menacing';
  } else if (verb === 'greet') {
    if (greets >= 2) { mood.annoyance = clamp01(mood.annoyance + 0.3); outcome = 'brush_off'; reason = 'greeted again and again'; }
    else {
      const score = t.warmth + 0.5 * mood.rapport - 0.6 * mood.suspicion - mood.annoyance - 0.5 * mood.anger
        - (ctx.night ? 0.1 : 0) - (ctx.armed ? 0.3 : 0) - (insults ? 0.35 : 0) + 0.08 * t.chattiness + noise;
      outcome = score > 0.6 ? 'smile' : score > 0.38 ? 'nod' : score > 0.2 ? 'ignore' : 'brush_off';
      reason = `greet score ${score.toFixed(2)}`;
      intensity = clamp01(score);
      if (outcome === 'smile' || outcome === 'nod') mood.rapport = clamp01(mood.rapport + (outcome === 'smile' ? 0.15 : 0.07));
    }
  } else if (verb === 'compliment') {
    const score = t.warmth + 0.15 + 0.4 * mood.rapport - 0.6 * mood.suspicion - 0.5 * mood.anger - (insults ? 0.45 : 0)
      - (compliments >= 2 ? 0.3 : 0) - (ctx.armed ? 0.25 : 0) + 0.06 * t.chattiness + noise;
    outcome = score > 0.55 ? 'smile' : score > 0.35 ? 'nod' : insults ? 'retort' : 'brush_off';
    reason = `compliment score ${score.toFixed(2)}`;
    intensity = clamp01(score);
    if (outcome === 'smile' || outcome === 'nod') { mood.rapport = clamp01(mood.rapport + (outcome === 'smile' ? 0.25 : 0.12)); mood.anger *= 0.7; }
  } else {
    mood.anger = clamp01(mood.anger + 0.22 + 0.35 * t.temper - 0.1 * t.warmth);
    mood.annoyance = clamp01(mood.annoyance + 0.3);
    mood.rapport = 0;
    const timid = t.nerves > t.boldness + 0.12;
    const escalation = mood.anger + 0.22 * insults + 0.3 * t.temper + 0.3 * t.boldness - 0.5 * mood.fear
      - (ctx.armed ? 0.6 * (1 - t.boldness) : 0) + noise;
    intensity = clamp01(escalation);
    reason = `escalation ${escalation.toFixed(2)} after ${insults} earlier insult(s)`;
    if (timid) {
      if (insults >= 1 && random() < 0.45 + 0.35 * t.nerves) { outcome = 'call_police'; report = 'harassment'; }
      else outcome = insults >= 1 || mood.fear > 0.4 ? 'flee' : 'retort';
      if (outcome === 'retort') intensity = Math.min(intensity, 0.35);
    } else if (ctx.armed) {
      outcome = t.boldness > 0.66 ? 'retort' : 'flee';
      if (outcome === 'flee' && random() < 0.5) report = 'menacing';
    } else if (escalation > 1.15 && insults >= 1) outcome = ctx.inVehicle ? 'threaten' : 'fight';
    else if (escalation > 0.78) outcome = 'threaten';
    else outcome = 'retort';
  }
  return settle(person, outcome, { now, reason, report, intensity });
}

function settle(person, outcome, { now, reason, report = null, intensity = 0.5, bark } = {}) {
  const spec = OUTCOMES[outcome];
  person.state = spec.state;
  person.stateAt = now;
  person.lastOutcome = outcome;
  return { outcome, bark: bark === undefined ? spec.bark : bark, state: spec.state, hold: spec.hold, intensity, report, reason };
}

/**
 * React to something the person perceived (a perception-extension notice). stimulus: { kind, threat, strength, crime,
 * sense, sourceId }; ctx: { sourceIsPlayer, night }. Returns { action, bark, look } where action is one of
 * 'flee' | 'cower' | 'call_police' | 'step_aside' | 'comment' | 'look' | 'none'. Strength and temperament decide; the
 * same weapon on a passer-by makes a nervous person back off and a bold one only stare.
 */
export function witnessReaction(person, stimulus, ctx = {}, now = 0, random = Math.random) {
  const { temperament: t, mood, memory } = person;
  const { kind, threat = 0, strength = 1, crime = false } = stimulus;
  moodFromStimulus(mood, t, { threat, strength, crime });
  memory.note(`saw:${kind}`, now, stimulus.sourceId ?? null);
  const fear = mood.fear;
  const r = random();
  const make = (action, bark, look = true) => ({ action, bark, look });
  switch (kind) {
    case 'gunshot': case 'explosion':
      return fear > 0.3 || t.boldness < 0.7 ? make(r < 0.25 && strength > 0.5 ? 'cower' : 'flee', 'gunfire_panic') : make('look', 'witness_crime');
    case 'aim':
      return make(t.boldness > 0.8 && r < 0.3 ? 'flee' : r < 0.55 ? 'cower' : 'flee', 'gunfire_panic');
    case 'carjack': case 'assault': case 'body':
      if (fear > 0.55 && t.boldness < 0.55) return make('flee', kind === 'body' ? 'witness_crime' : 'flee');
      return t.boldness > 0.45 && r < 0.5 + 0.3 * t.boldness ? make('call_police', 'witness_crime') : make('step_aside', 'witness_crime');
    case 'weapon':
      if (fear > 0.55) return make('flee', 'flee');
      if (t.nerves > 0.55) return make('step_aside', 'comment_armed');
      return make(r < 0.35 + 0.4 * t.chattiness ? 'comment' : 'look', 'comment_armed');
    case 'near_miss':
      return make(t.temper > 0.55 ? 'comment' : 'step_aside', 'near_miss');
    case 'bump':
      return make(t.temper > 0.6 && t.boldness > 0.5 ? 'comment' : 'look', 'bumped');
    case 'crash':
      return make(fear > 0.5 ? 'step_aside' : 'look', r < 0.4 ? 'witness_crime' : null);
    case 'scream':
      return make(fear > 0.45 ? 'flee' : 'look', null);
    case 'presence':
      // An unarmed stranger walking past: the warm and chatty sometimes say hello, the rest at most glance.
      if (!ctx.sourceIsPlayer) return make('none', null, false);
      return t.warmth + 0.4 * t.chattiness - 0.5 * mood.suspicion > 0.85 && r < 0.35 ? make('comment', 'greeting') : make(r < 0.4 ? 'look' : 'none', null, r < 0.4);
    case 'honk': case 'yell': case 'insult':
      return make(t.temper > 0.6 ? 'comment' : 'look', t.temper > 0.6 ? 'insult_reply' : null);
    default:
      return make('look', null);
  }
}
