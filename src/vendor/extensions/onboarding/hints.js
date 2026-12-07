// First-run hints: a short, ordered list of tips that each wait for the player to do the thing (or time out), can be skipped
// as a whole, and never come back once finished or skipped. Pure logic: no DOM, no clock of its own, no storage of its own.
//
//   const tips = createHintSequence({ steps, storage: localStorage, key: 'game.onboarding' });
//   each frame: const step = tips.update(context, nowMs);   // the step to show, or null
//
// A step: { id, text, keys?: ['W', 'A', 'S', 'D'], when?(ctx) -> bool, done?(ctx, progress) -> bool, minMs?, maxMs? }
//   when: the step waits (hidden) until this is true, e.g. "near a car". A step without `when` is shown at once.
//   done: the player did it. `progress` is a per-step scratch object (count metres, remember a start position, ...).
//   minMs: shown at least this long, so a tip the player already satisfies is still read (default 2500).
//   maxMs: advance anyway after this long on screen (default: never), for tips that are just information.
// A step that can never become relevant can be given `skipIf(ctx)`: it is passed over without being shown.

const DEFAULT_MIN_MS = 2500;

export function createHintSequence({ steps, storage = null, key = 'onboarding', enabled = true } = {}) {
  if (!Array.isArray(steps) || !steps.length) throw new TypeError('createHintSequence needs at least one step');
  const ids = new Set();
  for (const step of steps) {
    if (!step?.id || typeof step.text !== 'string') throw new TypeError('Every hint step needs an id and a text');
    if (ids.has(step.id)) throw new Error(`Duplicate hint step id: ${step.id}`);
    ids.add(step.id);
  }
  const saved = read();
  let index = saved.finished ? steps.length : steps.findIndex(step => !saved.done?.includes(step.id));
  if (index < 0) index = steps.length;
  const done = new Set(saved.done ?? []);
  let shownAt = null, progress = {}, finished = Boolean(saved.finished) || index >= steps.length, skipped = Boolean(saved.skipped);
  let active = enabled && !finished;

  function read() {
    try { return JSON.parse(storage?.getItem(key) ?? 'null') ?? {}; }
    catch { return {}; }
  }
  function write() {
    try { storage?.setItem(key, JSON.stringify({ finished, skipped, done: [...done] })); }
    catch { /* the session still remembers */ }
  }
  function advance() {
    done.add(steps[index].id);
    index++;
    shownAt = null;
    progress = {};
    if (index >= steps.length) { finished = true; active = false; }
    write();
  }

  return {
    /** The step to show now (null while waiting for a `when`, or once finished). Call once per frame or tick. */
    update(context = {}, now = 0) {
      if (!active) return null;
      while (index < steps.length) {
        const step = steps[index];
        if (shownAt === null && step.skipIf?.(context)) { advance(); continue; }
        if (shownAt === null) {
          if (step.when && !step.when(context)) return null;
          shownAt = now;
        }
        const shown = now - shownAt;
        const did = step.done ? step.done(context, progress) : false;
        if ((did && shown >= (step.minMs ?? DEFAULT_MIN_MS)) || shown >= (step.maxMs ?? Infinity)) { advance(); continue; }
        return step;
      }
      return null;
    },
    /** The player opted out: nothing more is shown, now or in later sessions. */
    skip() {
      skipped = true;
      finished = true;
      active = false;
      write();
    },
    /** Start again from the first tip (a "show tips again" button). */
    restart() {
      done.clear();
      index = 0;
      shownAt = null;
      progress = {};
      finished = skipped = false;
      active = true;
      write();
    },
    /** Hide the tips for now without finishing them (a menu is open, a cut-scene); `resume()` brings the current one back. */
    suspend() { active = false; },
    resume() { active = enabled && !finished; },
    get finished() { return finished; },
    get skipped() { return skipped; },
    get index() { return index; },
    get total() { return steps.length; },
    get current() { return active && shownAt !== null ? steps[index] : null; },
  };
}
