// GameSystems social extension: a short talk the player starts with one person. They answer by temperament, current mood,
// short memory (what they saw the player do) and the situation (armed, aiming, wanted level, night, rain, injured, and
// the role they are in: a passer-by, a shop clerk, a fellow passenger, a police officer).
//
// Pure and deterministic for a given random(): no clock, no DOM, no audio. The host shows the choices, plays the bark
// category each answer names, and applies the effect with its own systems (a map waypoint, a price, money, a report to
// its wanted system). Nothing here keeps permanent per-person state; a talk only touches the person's mood and the
// session memory every other verb uses.
//
//   openTalk(person, ctx, now, random)                 -> { open, session, stance, bark, outcome, report, reason }
//   talkChoices(session)                               -> the choice ids that still make sense ('directions' ... 'help')
//   answerTalk(person, session, choice, ctx, now, rnd) -> { bark, stance, effect, report, outcome, end, endBark, reason }
//   stepTalk(session, dt, { distance })                -> null, or { end: true, reason, bark } (walked off, or kept waiting)
//   closeTalk(person, session, reason)                 -> { bark } the goodbye (null when they already left)
import { moodFromStimulus } from './temperament.js';

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

export const TALK_CHOICES = Object.freeze(['directions', 'rumour', 'chat', 'flirt', 'threaten', 'help']);
export const TALK_ROLES = Object.freeze(['civilian', 'clerk', 'passenger', 'police']);
export const TALK_STANCES = Object.freeze(['warm', 'neutral', 'wary', 'hostile', 'afraid']);
/** Default player-facing labels; a host may replace them per role. */
export const TALK_CHOICE_LABELS = Object.freeze({
  directions: 'Ask the way', rumour: 'Heard anything?', chat: 'Small talk', flirt: 'Flirt', threaten: 'Threaten', help: 'Ask for help',
});
export const TALK_DEFAULTS = Object.freeze({
  /** Seconds without a choice before the person gives up and leaves. */
  idleTimeout: 14,
  /** Metres: the player walking further away than this ends the talk. */
  leaveDistance: 6,
  /** What counts as "I saw you do it" in the person's short memory (perception stimulus kinds). */
  crimes: Object.freeze(['gunshot', 'assault', 'carjack', 'body', 'explosion', 'aim']),
  /** Seconds a witnessed crime stays on their mind for a talk. */
  witnessedWithin: 180,
});

/** Normalise a host context. ctx: { by, role, armed, aiming, wanted, night, rain, injured, inVehicle, place }. */
export function talkSituation(ctx = {}) {
  return {
    by: ctx.by ?? 'player',
    role: TALK_ROLES.includes(ctx.role) ? ctx.role : 'civilian',
    armed: Boolean(ctx.armed), aiming: Boolean(ctx.aiming), wanted: Math.max(0, ctx.wanted | 0),
    night: Boolean(ctx.night), rain: Boolean(ctx.rain), injured: Boolean(ctx.injured), inVehicle: Boolean(ctx.inVehicle),
    place: ctx.place ?? null,
  };
}

/** Did this person see `by` commit one of the configured crimes recently? Returns the kind or null. */
export function witnessedBy(person, by, now, options = {}) {
  const cfg = { ...TALK_DEFAULTS, ...options };
  for (const kind of cfg.crimes) if (person.memory.count(`saw:${kind}`, now, { by, within: cfg.witnessedWithin }) > 0) return kind;
  return null;
}

/** How the person feels about the player right now, from mood (and the talk so far). */
export function stanceOf(person) {
  const { mood } = person;
  if (mood.fear > 0.62) return 'afraid';
  if (mood.anger > 0.6 || person.state === 'hostile') return 'hostile';
  const score = 0.45 + 0.9 * mood.rapport - 0.8 * mood.suspicion - 0.9 * mood.annoyance - 0.6 * mood.anger - 0.4 * mood.fear;
  return score > 0.7 ? 'warm' : score > 0.32 ? 'neutral' : 'wary';
}

function makeSession(s, stance, patience) {
  return { by: s.by, role: s.role, stance, turns: 0, used: [], patience, idle: 0, ended: false, endReason: null, open: true,
    discounted: false, gave: false };
}

/**
 * The player walks up and starts talking. Decides whether the person talks at all and with what opening line.
 * Returns { open, session (null when they will not talk), stance, bark, outcome, report, reason }.
 * outcome when they refuse: 'refuse' | 'brush_off' | 'threaten' | 'flee' | 'cower' | 'arrest'.
 */
export function openTalk(person, ctx = {}, now = 0, random = Math.random, options = {}) {
  const cfg = { ...TALK_DEFAULTS, ...options };
  const s = talkSituation(ctx);
  const { temperament: t, mood, memory } = person;
  const witnessed = witnessedBy(person, s.by, now, cfg);
  const insults = memory.count('insult', now, { by: s.by, within: 120 }) + memory.count('talk:threaten', now, { by: s.by, within: 180 });
  const talks = memory.count('talk', now, { by: s.by, within: 30 });
  memory.note('talk', now, s.by);
  const threat = s.aiming ? 1 : s.armed ? (s.role === 'police' ? 0.2 : 0.45) : 0;
  if (threat) moodFromStimulus(mood, t, { threat, strength: 0.7 });
  if (s.wanted >= 2 && s.role !== 'police') mood.suspicion = clamp01(mood.suspicion + 0.08 * s.wanted);
  if (witnessed) { mood.suspicion = clamp01(mood.suspicion + 0.35); mood.fear = clamp01(mood.fear + 0.3 * t.nerves); }
  const noise = (random() - 0.5) * 0.12;
  const closed = (outcome, bark, reason, report = null, stance = 'wary') => ({ open: false, session: null, stance, bark, outcome, report, reason });

  if (s.role === 'police') {
    if (s.aiming) return closed('arrest', 'police_orders', 'aimed at an officer', 'menacing', 'hostile');
    if (s.wanted > 0) return closed('arrest', 'talk_police_wanted', `wanted (${s.wanted})`, null, 'hostile');
  }
  // Frightened people do not chat: the weapon decides first.
  if (s.aiming || mood.fear > 0.7) {
    const outcome = s.aiming && t.boldness < 0.75 && random() < 0.5 + 0.4 * t.nerves ? 'cower' : 'flee';
    return closed(outcome, outcome === 'cower' ? 'gunfire_panic' : 'flee', s.aiming ? 'aimed at' : 'afraid', s.armed || s.aiming ? 'menacing' : null, 'afraid');
  }
  if (witnessed && t.nerves > t.boldness) return closed('flee', 'talk_open_witnessed', `saw ${witnessed}, nervous`, null, 'afraid');
  if (talks >= 3) { mood.annoyance = clamp01(mood.annoyance + 0.3); return closed('brush_off', 'mind_your_business', 'pestered'); }
  if (insults || person.state === 'hostile' || mood.anger > 0.5) {
    return t.temper > 0.6 && t.boldness > 0.5 ? closed('threaten', 'threaten', 'holds a grudge', null, 'hostile')
      : closed('refuse', 'talk_refuse', 'holds a grudge');
  }
  const role = { clerk: 0.25, passenger: -0.05, police: 0.1, civilian: 0 }[s.role];
  const score = t.warmth + 0.6 * mood.rapport - 0.7 * mood.suspicion - 0.8 * mood.annoyance - 0.5 * mood.anger + 0.15 * t.chattiness
    - (s.night ? 0.1 : 0) - (s.armed ? 0.3 : 0) - (s.wanted >= 2 ? 0.12 : 0) - (witnessed ? 0.2 : 0) + role + noise;
  const reason = `talk score ${score.toFixed(2)}`;
  if (score <= 0.2 && !witnessed) return closed(s.role === 'clerk' ? 'brush_off' : 'refuse', s.role === 'clerk' ? 'talk_clerk_open' : 'talk_refuse', reason);
  const stance = witnessed ? 'wary' : score > 0.62 ? 'warm' : score > 0.4 ? 'neutral' : 'wary';
  if (stance === 'warm') mood.rapport = clamp01(mood.rapport + 0.05);
  let bark;
  if (s.role === 'police') bark = s.armed ? 'talk_police_armed' : 'talk_police_open';
  else if (witnessed) bark = 'talk_open_witnessed';
  else if (s.role === 'clerk') bark = 'talk_clerk_open';
  else if (s.role === 'passenger') bark = 'talk_passenger_open';
  else if (s.armed) bark = 'talk_open_armed';
  else if (s.wanted >= 2) bark = 'talk_open_wanted';
  else if (stance === 'warm') bark = 'talk_open_warm';
  else if (stance === 'wary') bark = 'talk_open_wary';
  else bark = s.night ? 'talk_open_night' : 'talk_open';
  const patience = Math.max(1, 2 + Math.round(4 * t.chattiness) + (stance === 'warm' ? 1 : 0) - (stance === 'wary' ? 1 : 0));
  return { open: true, session: makeSession(s, stance, patience), stance, bark, outcome: 'talk', report: null, reason };
}

/** The choices that still make sense in this talk (asking the way or for news twice does not). */
export function talkChoices(session) {
  if (!session || session.ended) return [];
  return TALK_CHOICES.filter(c => !((c === 'directions' || c === 'rumour') && session.used.includes(c)));
}

/**
 * The player picks a choice. Returns { choice, bark, stance, effect, report, outcome, end, endBark, reason }.
 *   effect: null | { kind: 'directions', to } | { kind: 'rumour' } | { kind: 'discount', factor, seconds }
 *           | { kind: 'gift', amount } | { kind: 'cover' }   (the host applies it with its own systems)
 *   report: null | 'harassment' | 'menacing'                  (a hint for the host's wanted system)
 *   outcome: 'talk' | 'leave' | 'flee' | 'fight' | 'threaten' | 'comply' | 'call_police' | 'arrest'
 */
export function answerTalk(person, session, choice, ctx = {}, now = 0, random = Math.random) {
  if (!session || session.ended) return null;
  if (!TALK_CHOICES.includes(choice)) throw new RangeError(`Unknown talk choice: ${choice}`);
  const s = talkSituation({ ...ctx, by: session.by, role: session.role });
  const { temperament: t, mood, memory } = person;
  const asked = memory.count(`talk:${choice}`, now, { by: s.by, within: 180 });
  memory.note(`talk:${choice}`, now, s.by);
  session.turns++;
  session.idle = 0;
  if (!session.used.includes(choice)) session.used.push(choice);
  const noise = (random() - 0.5) * 0.12;
  const stance = session.stance;
  const r = { choice, bark: null, stance, effect: null, report: null, outcome: 'talk', end: false, endBark: null, reason: '' };
  const police = s.role === 'police';

  switch (choice) {
    case 'directions': {
      const helpful = stance === 'warm' || stance === 'neutral' || random() < 0.35 + 0.4 * t.warmth;
      if (helpful) {
        r.bark = police ? 'talk_police_directions' : 'talk_directions';
        r.effect = { kind: 'directions', to: police ? 'police' : s.role === 'clerk' ? 'atm' : null };
        mood.rapport = clamp01(mood.rapport + 0.03);
      } else r.bark = 'talk_no_info';
      r.reason = helpful ? 'helpful' : 'wary, keeps it to themselves';
      break;
    }
    case 'rumour': {
      const knows = 0.6 * t.chattiness + 0.5 * mood.rapport + (stance === 'warm' ? 0.2 : 0) + (s.role === 'clerk' || s.role === 'passenger' ? 0.1 : 0)
        - (stance === 'wary' ? 0.2 : 0) + noise;
      if (police) { r.bark = 'talk_police_rumour'; r.reason = 'an officer gives a warning, not gossip'; }
      else if (knows > 0.45) { r.bark = 'talk_rumour'; r.effect = { kind: 'rumour' }; r.reason = `knows ${knows.toFixed(2)}`; }
      else { r.bark = 'talk_no_info'; r.reason = `knows ${knows.toFixed(2)}`; }
      break;
    }
    case 'chat': {
      r.bark = police ? 'talk_police_chat' : s.role === 'clerk' ? 'talk_clerk_chat' : s.role === 'passenger' ? 'talk_passenger_chat'
        : s.rain ? 'talk_chat_rain' : s.night ? 'talk_chat_night' : 'talk_chat';
      if (stance === 'wary' && t.chattiness < 0.4) {
        mood.annoyance = clamp01(mood.annoyance + 0.2);
        r.bark = 'talk_bye_curt'; r.outcome = 'leave'; r.end = true; r.reason = 'not in the mood for small talk';
      } else {
        mood.rapport = clamp01(mood.rapport + 0.04 + 0.08 * t.warmth + 0.04 * t.chattiness - (asked ? 0.04 : 0));
        mood.suspicion = clamp01(mood.suspicion - 0.06);
        r.reason = 'small talk';
      }
      break;
    }
    case 'flirt': {
      const tries = asked + 1;
      const score = 0.55 * t.warmth + 0.8 * mood.rapport + 0.2 * t.chattiness - 0.8 * mood.suspicion - mood.annoyance - (s.armed ? 0.3 : 0)
        - 0.25 * (tries - 1) + (stance === 'warm' ? 0.15 : 0) - (stance === 'wary' ? 0.2 : 0) - (police ? 0.35 : 0) + noise;
      r.reason = `flirt score ${score.toFixed(2)} (try ${tries})`;
      if (score > 0.55) {
        r.bark = 'talk_flirt_yes';
        mood.rapport = clamp01(mood.rapport + 0.25);
        if (s.role === 'clerk' && !session.discounted) { session.discounted = true; r.effect = { kind: 'discount', factor: 0.9, seconds: 600 }; }
      } else if (score > 0.35) {
        r.bark = 'talk_flirt_maybe';
        mood.rapport = clamp01(mood.rapport + 0.08);
      } else {
        r.bark = 'talk_flirt_no';
        mood.annoyance = clamp01(mood.annoyance + 0.3);
        if (tries >= 3 && t.nerves > t.boldness) { r.outcome = 'call_police'; r.report = 'harassment'; r.end = true; r.bark = 'call_police'; }
        else if (tries >= 2) { r.outcome = 'leave'; r.end = true; }
      }
      break;
    }
    case 'threaten': {
      moodFromStimulus(mood, t, { threat: s.armed ? 0.8 : 0.45, strength: 0.8 });
      mood.anger = clamp01(mood.anger + 0.2 + 0.3 * t.temper);
      mood.rapport = 0;
      r.end = true;
      if (police) {
        r.bark = 'talk_police_warn'; r.outcome = 'arrest'; r.report = 'menacing'; r.reason = 'threatened an officer';
      } else if (!s.armed && t.boldness > 0.62 && t.temper > 0.5) {
        r.bark = 'talk_threat_defy';
        r.outcome = t.boldness > 0.72 && t.temper > 0.62 && !s.inVehicle ? 'fight' : 'threaten';
        r.reason = 'not scared of you';
      } else {
        r.bark = 'talk_threat_comply';
        r.outcome = 'comply';
        r.effect = s.role === 'clerk' && !session.discounted ? { kind: 'discount', factor: 0.8, seconds: 300 }
          : s.armed && !session.gave ? { kind: 'gift', amount: 10 + Math.round(30 * random()) } : { kind: 'rumour' };
        if (r.effect.kind === 'discount') session.discounted = true;
        if (r.effect.kind === 'gift') session.gave = true;
        if (random() < 0.35 + 0.5 * t.nerves) r.report = s.armed ? 'menacing' : 'harassment';
        r.reason = `complies${r.report ? ', and reports it' : ''}`;
      }
      break;
    }
    case 'help': {
      if (police) {
        r.bark = s.injured ? 'talk_help_hurt' : 'talk_police_help';
        r.effect = { kind: 'directions', to: s.injured ? 'medical' : 'police' };
        r.reason = 'an officer helps';
      } else if (s.wanted > 0) {
        const hide = t.warmth + 0.8 * mood.rapport - mood.suspicion - 0.3 * t.nerves + noise;
        if (hide > 0.6) { r.bark = 'talk_help_hide'; r.effect = { kind: 'cover' }; }
        else { r.bark = 'talk_help_no'; if (t.nerves > 0.6 && t.boldness < 0.5) { r.outcome = 'flee'; r.end = true; } }
        r.reason = `hide score ${hide.toFixed(2)}`;
      } else if (s.injured) {
        r.bark = 'talk_help_hurt'; r.effect = { kind: 'directions', to: 'medical' }; r.reason = 'you look hurt';
      } else {
        const give = 0.6 * t.warmth + 0.6 * mood.rapport - mood.suspicion - (s.armed ? 0.2 : 0) - 0.3 * asked + noise;
        if (give > 0.48 && !session.gave) {
          session.gave = true;
          r.bark = 'talk_help_yes'; r.effect = { kind: 'gift', amount: 5 + Math.round(15 * t.warmth) };
        } else r.bark = 'talk_help_no';
        r.reason = `give score ${give.toFixed(2)}`;
      }
      break;
    }
  }
  session.stance = r.end && (r.outcome === 'comply' || r.outcome === 'flee' || r.outcome === 'call_police') ? 'afraid' : stanceOf(person);
  if (r.outcome === 'fight' || r.outcome === 'threaten' || r.outcome === 'arrest') session.stance = 'hostile';
  r.stance = session.stance;
  if (!r.end && (session.stance === 'hostile' || session.stance === 'afraid')) { r.end = true; r.outcome = session.stance === 'afraid' ? 'flee' : 'leave'; }
  if (!r.end && session.turns >= session.patience) { r.end = true; r.outcome = 'leave'; r.endBark = goodbye(session); r.reason += '; out of patience'; }
  if (r.end) { session.ended = true; session.endReason = r.outcome; }
  if (r.outcome === 'comply' || r.outcome === 'flee' || r.outcome === 'call_police') person.state = 'afraid';
  else if (r.outcome === 'fight' || r.outcome === 'threaten' || r.outcome === 'arrest') person.state = 'hostile';
  else person.state = session.stance === 'warm' ? 'friendly' : session.stance === 'wary' ? 'annoyed' : 'neutral';
  person.stateAt = now;
  person.lastOutcome = `talk:${r.outcome}`;
  return r;
}

const goodbye = session => session.stance === 'warm' || session.stance === 'neutral' ? 'talk_bye_warm' : 'talk_bye_curt';

/** Advance a talk by dt. Ends it when the player walks off or keeps the person waiting. */
export function stepTalk(session, dt, { distance = 0 } = {}, options = {}) {
  if (!session || session.ended) return null;
  const cfg = { ...TALK_DEFAULTS, ...options };
  session.idle += dt;
  if (distance > cfg.leaveDistance) { session.ended = true; session.endReason = 'walked_off'; return { end: true, reason: 'walked_off', bark: null }; }
  if (session.idle > cfg.idleTimeout) { session.ended = true; session.endReason = 'idle'; return { end: true, reason: 'idle', bark: 'talk_bye_curt' }; }
  return null;
}

/** The player ends the talk. Returns { bark } for the goodbye. */
export function closeTalk(person, session, reason = 'player') {
  if (!session || session.ended) return { bark: null };
  session.ended = true;
  session.endReason = reason;
  return { bark: goodbye(session) };
}
