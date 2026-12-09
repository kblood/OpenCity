// GameSystems social extension: two people talking to each other, and someone listening in.
//
// A conversation alternates turns between `a` and `b`. Each turn asks the host for a line (the bark scheduler) with
// { speaker, category, pair, role, turn }, and the host reports how long the line lasts with spoke(seconds). Turns
// carry a pair id so a voice pack with question / answer pairs can keep them together.
// observe() tracks an eavesdropper: inside `overhear` m the conversation is audible (and captioned); lingering inside
// `close` m while slow builds `lingering`; past `warnAfter` s one of them says "mind your business", past `leaveAfter` s
// they break it up (or the bolder one squares up).
export const CONVERSATION_DEFAULTS = Object.freeze({
  turns: 6, gap: 0.45, overhear: 9, close: 3.6, slowSpeed: 1.6, warnAfter: 5, leaveAfter: 10, decay: 0.6, pairs: 8,
});

export function createConversation(a, b, { random = Math.random, ...options } = {}) {
  const cfg = { ...CONVERSATION_DEFAULTS, ...options };
  const pair = 1 + Math.floor(random() * cfg.pairs);
  const state = {
    a, b, cfg, pair, turn: 0, speaker: random() < 0.5 ? 'a' : 'b', waiting: 0.6 + random() * 1.2, speaking: false,
    lingering: 0, overheard: false, phase: 'talking', warned: false, ended: false, endReason: null,
  };
  return state;
}

/**
 * Advance a conversation by dt. Returns a line request { speaker, listener, category, pair, role, turn } when it is
 * someone's turn to speak (the host then calls spoke(c, seconds) once it knows the line's length), else null.
 */
export function stepConversation(c, dt) {
  if (c.ended || c.speaking) return null;
  c.waiting -= dt;
  if (c.waiting > 0) return null;
  if (c.turn >= c.cfg.turns) { endConversation(c, 'finished'); return null; }
  const speaker = c[c.speaker], listener = c[c.speaker === 'a' ? 'b' : 'a'];
  c.speaking = true;
  return { speaker, listener, category: 'smalltalk', pair: c.pair, role: c.turn % 2 === 0 ? 'a' : 'b', turn: c.turn };
}

/** The current line lasts `seconds`; the other person answers after it plus a short gap. */
export function spoke(c, seconds) {
  c.speaking = false;
  c.turn++;
  c.waiting = Math.max(0.2, seconds) + c.cfg.gap;
  c.speaker = c.speaker === 'a' ? 'b' : 'a';
  if (c.turn % 2 === 0) c.pair = 1 + ((c.pair + 2) % c.cfg.pairs);
}

/**
 * An eavesdropper at distance `distance` moving at `speed`. Returns null, or an event:
 * { type: 'warn', by: 'a'|'b' } once lingering passes warnAfter, { type: 'leave' } past leaveAfter.
 */
export function observeConversation(c, distance, speed, dt, temperaments = null) {
  if (c.ended) return null;
  c.overheard = distance <= c.cfg.overhear;
  if (distance <= c.cfg.close && speed <= c.cfg.slowSpeed) c.lingering += dt;
  else c.lingering = Math.max(0, c.lingering - dt * c.cfg.decay);
  if (!c.warned && c.lingering >= c.cfg.warnAfter) {
    c.warned = true;
    c.phase = 'noticed';
    const bolder = temperaments && temperaments.b.boldness > temperaments.a.boldness ? 'b' : 'a';
    return { type: 'warn', by: bolder };
  }
  if (c.warned && c.lingering >= c.cfg.leaveAfter) {
    endConversation(c, 'eavesdropper');
    return { type: 'leave' };
  }
  return null;
}

export function endConversation(c, reason = 'ended') {
  if (c.ended) return;
  c.ended = true;
  c.phase = 'ended';
  c.endReason = reason;
  c.speaking = false;
}
