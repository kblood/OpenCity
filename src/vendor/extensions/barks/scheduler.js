// GameSystems barks extension: who gets to speak, and which line. Pure: inject random and resolve; time advances by
// step(dt). No audio here; a player (web-audio.js or the host's own) plays what onStart hands it.
//
// Rules, in order, for request():
//   1. unknown category                         -> rejected 'category'
//   2. speaker already talking                  -> rejected 'speaking' (unless interrupt: true, which cuts the old line)
//   3. city-wide category cooldown              -> 'cooldown'
//   4. per-speaker cooldown for that category   -> 'speaker-cooldown'
//   5. beyond the category range from listener  -> 'range' (the listener's own lines, `self: true`, ignore range)
//   6. concurrency full                         -> preempt the lowest-priority active bark below this priority, else 'busy'
// Line choice avoids the last `noRepeat` lines of that voice and category, and the last few texts anyone said.
// Gain falls off with distance: 1 inside `refDistance`, to 0 at the category range (smoothstep).
import { BARK_CATEGORIES, categoryChain } from './categories.js';

export const BARK_TIERS = Object.freeze({ minimal: 1, low: 2, mid: 3, high: 4 });

/**
 * Options: categories (merged over BARK_CATEGORIES), resolve(voiceId, chain) -> { category, lines } (manifest lookup;
 * default: no lines, captions only), random, maxConcurrent (or quality), noRepeat, refDistance, onStart(bark), onEnd(bark),
 * captionSeconds(text) for caption-only lines.
 */
export function createBarkScheduler({ categories = {}, resolve = null, random = Math.random, quality = 'mid', maxConcurrent = null,
  noRepeat = 4, refDistance = 3, onStart = null, onEnd = null, captionSeconds = text => 0.6 + 0.055 * (text?.length ?? 12) } = {}) {
  const CATS = { ...BARK_CATEGORIES, ...categories };
  let limit = maxConcurrent ?? BARK_TIERS[quality] ?? 3;
  let clock = 0, nextId = 0;
  const active = [], pending = [];
  const categoryAt = new Map(), speakerAt = new Map(), recent = new Map(), recentTexts = [];
  const listener = { x: 0, y: 0, z: 0 };
  const stats = { requested: 0, started: 0, ended: 0, preempted: 0, rejected: {} };
  const reject = reason => { stats.rejected[reason] = (stats.rejected[reason] ?? 0) + 1; return { ok: false, reason }; };

  function chooseLine(voiceId, chain) {
    const { category, lines } = resolve ? resolve(voiceId, chain) : { category: chain[0], lines: [] };
    if (!lines.length) return { category, line: null };
    const key = `${voiceId}|${category}`;
    const last = recent.get(key) ?? [];
    const avoid = Math.min(noRepeat, lines.length - 1);
    const blocked = new Set(last.slice(-avoid));
    let candidates = lines.filter(l => !blocked.has(l.index) && !(l.text && recentTexts.includes(l.text)));
    if (!candidates.length) candidates = lines.filter(l => !blocked.has(l.index));
    if (!candidates.length) candidates = lines;
    const line = candidates[Math.floor(random() * candidates.length) % candidates.length];
    last.push(line.index);
    if (last.length > noRepeat) last.shift();
    recent.set(key, last);
    return { category, line };
  }

  function falloff(range, d) {
    if (d <= refDistance) return 1;
    const t = Math.min(1, (d - refDistance) / Math.max(0.01, range - refDistance));
    return 1 - t * t * (3 - 2 * t);
  }

  function end(bark, reason = 'done') {
    const i = active.indexOf(bark);
    if (i < 0) return;
    active.splice(i, 1);
    bark.ended = reason;
    stats.ended++;
    onEnd?.(bark);
  }

  function start(req) {
    const spec = CATS[req.category];
    const chain = req.chain ?? categoryChain(CATS, req.category);
    const { category, line } = chooseLine(req.voice ?? '', chain);
    const text = req.text ?? line?.text ?? CATS[category]?.caption ?? spec.caption ?? null;
    const duration = line?.duration ?? captionSeconds(text);
    const d = req.self ? 0 : Math.hypot(req.x - listener.x, req.y - listener.y, req.z - listener.z);
    const bark = { id: ++nextId, speakerId: req.speakerId, voice: req.voice ?? null, category, requested: req.category, line, text,
      priority: req.priority ?? spec.priority, start: clock, end: clock + duration, duration, x: req.x, y: req.y, z: req.z,
      distance: d, gain: (req.self ? 1 : falloff(spec.range, d)) * (line?.gain ?? 1) * (req.gain ?? 1), self: Boolean(req.self),
      data: req.data ?? null, ended: null };
    active.push(bark);
    categoryAt.set(req.category, clock);
    speakerAt.set(`${req.speakerId}|${req.category}`, clock);
    if (text) { recentTexts.push(text); if (recentTexts.length > 6) recentTexts.shift(); }
    stats.started++;
    onStart?.(bark);
    return bark;
  }

  /**
   * Request a bark: { speakerId, voice, category, x, y, z, priority?, self?, interrupt?, delay?, text?, gain?, data? }.
   * Returns { ok: true, bark } (or { ok: true, queued: true } with delay), else { ok: false, reason }.
   */
  function request(req) {
    stats.requested++;
    const spec = CATS[req.category];
    if (!spec) return reject('category');
    if (req.delay > 0) {
      pending.push({ ...req, delay: 0, at: clock + req.delay });
      return { ok: true, queued: true };
    }
    const speaking = active.find(b => b.speakerId === req.speakerId);
    if (speaking && !req.interrupt) return reject('speaking');
    if (!req.force) {
      if (clock - (categoryAt.get(req.category) ?? -Infinity) < spec.cooldown) return reject('cooldown');
      if (clock - (speakerAt.get(`${req.speakerId}|${req.category}`) ?? -Infinity) < spec.speakerCooldown) return reject('speaker-cooldown');
    }
    if (!req.self) {
      const d = Math.hypot((req.x ?? 0) - listener.x, (req.y ?? 0) - listener.y, (req.z ?? 0) - listener.z);
      if (d > spec.range) return reject('range');
    }
    if (speaking) end(speaking, 'interrupted');
    const priority = req.priority ?? spec.priority;
    // The listener's own lines (self) are captions for the player, not NPC voices: they never take a concurrency slot,
    // so on the 1-slot minimal tier a reply can still follow the player's line.
    let voices = 0;
    for (const b of active) if (!b.self) voices++;
    if (!req.self && voices >= limit) {
      let lowest = null;
      for (const b of active) if (!b.self && b.priority < priority && (!lowest || b.priority < lowest.priority || (b.priority === lowest.priority && b.distance > lowest.distance))) lowest = b;
      if (!lowest) return reject('busy');
      end(lowest, 'preempted');
      stats.preempted++;
    }
    return { ok: true, bark: start({ ...req, x: req.x ?? 0, y: req.y ?? 0, z: req.z ?? 0 }) };
  }

  return {
    get quality() { return Object.keys(BARK_TIERS).find(k => BARK_TIERS[k] === limit) ?? null; },
    setQuality(tier) { if (BARK_TIERS[tier] === undefined) throw new RangeError(`Unknown quality: ${tier}`); if (maxConcurrent == null) limit = BARK_TIERS[tier]; },
    get limit() { return limit; },
    set limit(n) { limit = Math.max(1, n | 0); },
    get time() { return clock; },
    get active() { return active; },
    request,
    /** The listener (the player or camera) for range and falloff. */
    setListener(x, y, z) { listener.x = x; listener.y = y; listener.z = z; },
    /** Advance time; ends finished barks and starts due delayed requests. Returns the active list. */
    step(dt) {
      clock += dt;
      for (let i = active.length - 1; i >= 0; i--) if (active[i].end <= clock) end(active[i]);
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i].at > clock) continue;
        const [req] = pending.splice(i, 1);
        request(req);
      }
      for (const b of active) {
        if (b.self) continue;
        b.distance = Math.hypot(b.x - listener.x, b.y - listener.y, b.z - listener.z);
        b.gain = falloff(CATS[b.requested].range, b.distance) * (b.line?.gain ?? 1);
      }
      return active;
    },
    /** Move a speaking speaker (gain follows on the next step). */
    move(speakerId, x, y, z) { for (const b of active) if (b.speakerId === speakerId) { b.x = x; b.y = y; b.z = z; } },
    /** The decoded length is known: correct a line's end (and the manifest line for next time). */
    setDuration(barkId, seconds) {
      const b = active.find(x => x.id === barkId);
      if (!b || !(seconds > 0)) return;
      b.end = b.start + seconds; b.duration = seconds;
      if (b.line && !b.line.duration) b.line.duration = seconds;
    },
    speaking: speakerId => active.find(b => b.speakerId === speakerId) ?? null,
    stop(speakerId, reason = 'stopped') { for (const b of [...active]) if (b.speakerId === speakerId) end(b, reason); for (let i = pending.length - 1; i >= 0; i--) if (pending[i].speakerId === speakerId) pending.splice(i, 1); },
    stopAll() { for (const b of [...active]) end(b, 'stopped'); pending.length = 0; },
    stats: () => ({ ...stats, rejected: { ...stats.rejected }, active: active.length, pending: pending.length, limit }),
  };
}
