// V1: talking to one person (docs/V1_TALK_NOTES.md). The decisions live in the GameSystems social extension
// (dialogue.js: openTalk / answerTalk / stepTalk / closeTalk); this file is the OpenCity side: who you can talk to (the
// person in front of you, a shop clerk at the counter, a fellow passenger on a bus or train), the numbered choices panel,
// the player's own lines, motion through combat.pedestrians.social, and the effects through existing systems only
// (a map waypoint, a business's price markup, the wallet, a report to the wanted system).
//
// Idle cost: nothing runs and no DOM exists until the first talk. The social job steps an open talk at its usual rate.
import { answerTalk, closeTalk, openTalk, stepTalk, talkChoices } from '../../vendor/extensions/social/index.js';

export const TALK_KEY = 'Digit7';
export const CHOICE_KEYS = Object.freeze(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6']);
/** Gamepad: D-pad up talks; while talking up/down pick, right says it, left ends the talk. */
export const PAD_KEYS = Object.freeze({ up: 'DpadUp', down: 'DpadDown', confirm: 'DpadRight', leave: 'DpadLeft' });
/** Tiers change budgets, never what a person answers: how many bystanders turn to look, and the panel's detail. */
export const TALK_QUALITY = Object.freeze({
  MINIMAL: { bystanders: 0, detail: false },
  LOW: { bystanders: 1, detail: true },
  MEDIUM: { bystanders: 2, detail: true },
  HIGH: { bystanders: 3, detail: true },
});

const STANCE_WORDS = { warm: 'friendly', neutral: 'neutral', wary: 'wary', hostile: 'hostile', afraid: 'scared' };
const LABELS = {
  civilian: { directions: 'Ask the way', rumour: 'Heard any news?', chat: 'Small talk', flirt: 'Flirt', threaten: 'Threaten', help: 'Ask for help' },
  passenger: { directions: 'Ask the way', rumour: 'Heard any news?', chat: 'Small talk', flirt: 'Flirt', threaten: 'Threaten', help: 'Ask for help' },
  clerk: { directions: 'Nearest cash machine?', rumour: 'Anything going on around here?', chat: 'How\'s business?', flirt: 'Flirt', threaten: 'Lean on them', help: 'Can you spare something?' },
  police: { directions: 'Ask the way', rumour: 'Anything I should know?', chat: 'Small talk', flirt: 'Flirt', threaten: 'Threaten the officer', help: 'Report a problem' },
};
// The player's own lines (captions). Original text.
const PLAYER = {
  open: ['Excuse me.', 'Got a minute?', 'Hey, can I ask you something?', 'Hi. Quick question.'],
  directions: ['Which way to the nearest shop?', 'I\'m a bit lost. Where am I headed?', 'Can you point me somewhere useful?'],
  rumour: ['Heard anything interesting lately?', 'What\'s the word on the street?', 'Anything going on around here?'],
  chat: ['How\'s your day going?', 'Nice neighbourhood.', 'Crazy city, huh?'],
  flirt: ['Has anyone told you you\'ve got a great smile?', 'I\'d remember a face like yours.', 'Doing anything later?'],
  threaten: ['You don\'t want to make me angry.', 'Do what I say and nobody gets hurt.', 'Look at me. I\'m not asking twice.'],
  help: ['I could really use a hand.', 'Can you help me out?', 'I\'m in a bit of trouble.'],
  helpWanted: ['The police are after me. Help me out?', 'If anyone asks, you never saw me.'],
  helpHurt: ['I\'m hurt. Where can I get patched up?'],
  bye: ['Thanks. See you.', 'Alright, take care.', 'Never mind.'],
};
const pick = (list, random) => list[Math.floor(random() * list.length) % list.length];

/** The labels for a role and situation (pure; tested). */
export function choiceLabels(role, { wanted = 0, injured = false } = {}) {
  const labels = { ...(LABELS[role] ?? LABELS.civilian) };
  if (role !== 'police' && wanted > 0) labels.help = 'Ask them to hide you';
  else if (injured) labels.help = 'Ask for medical help';
  return labels;
}

/** The player's line for a choice (pure). */
export function playerLine(choice, { wanted = 0, injured = false } = {}, random = Math.random) {
  if (choice === 'help' && wanted > 0) return pick(PLAYER.helpWanted, random);
  if (choice === 'help' && injured) return pick(PLAYER.helpHurt, random);
  return pick(PLAYER[choice] ?? PLAYER.open, random);
}

const STYLE = `
.social-talk{position:absolute;left:calc(16px * var(--hud-scale,1));bottom:calc(150px * var(--hud-scale,1));z-index:7;
  width:min(86vw,340px);padding:10px 12px;border-radius:8px;background:rgba(10,13,18,.82);color:#f1efe8;pointer-events:none;
  font:500 calc(14px * var(--hud-scale,1))/1.35 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.35)}
.social-talk header{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:4px}
.social-talk header b{color:#ffd98a;font-weight:650}
.social-talk .mood{font-size:.86em;padding:1px 7px;border-radius:9px;background:#39414d}
.social-talk .mood.warm{background:#2f6b45}.social-talk .mood.wary{background:#7a5a1f}
.social-talk .mood.hostile{background:#8a2f2f}.social-talk .mood.afraid{background:#5a3f86}
.social-talk q{display:block;margin:4px 0 6px;color:#e8e6df;font-style:italic}
.social-talk q.you{color:#9fd6ff;font-style:normal}
.social-talk ol{list-style:none;margin:4px 0 0;padding:0}
.social-talk li{padding:2px 4px;border-radius:4px}
.social-talk li.on{background:rgba(159,214,255,.18)}
.social-talk kbd{display:inline-block;min-width:1.3em;margin-right:6px;padding:0 4px;border-radius:3px;background:#f1efe8;color:#111;
  text-align:center;font:650 .86em system-ui,sans-serif}
.social-talk footer{margin-top:6px;font-size:.86em;color:#b9b6ad}
.social-talk .why{margin-top:4px;font-size:.86em;color:#ffd98a}
`;

function createPanel(parent) {
  let root = null, nodes = null;
  function ensure() {
    if (root || !parent || typeof document === 'undefined') return Boolean(root);
    const style = document.createElement('style');
    style.textContent = STYLE;
    root = document.createElement('div');
    root.className = 'social-talk';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-live', 'polite');
    root.hidden = true;
    root.innerHTML = '<header><b></b><span class="mood"></span></header><q class="you"></q><q class="them"></q><ol></ol><footer></footer><div class="why"></div>';
    nodes = { name: root.querySelector('b'), mood: root.querySelector('.mood'), you: root.querySelector('q.you'), them: root.querySelector('q.them'),
      list: root.querySelector('ol'), footer: root.querySelector('footer'), why: root.querySelector('.why') };
    parent.append(style, root);
    root.style_ = style;
    return true;
  }
  return {
    get visible() { return Boolean(root && !root.hidden); },
    show({ name, stance, temperament, you, them, choices, selected, footer, detail, why }) {
      if (!ensure()) return;
      root.hidden = false;
      nodes.name.textContent = name;
      nodes.mood.className = `mood ${stance}`;
      nodes.mood.textContent = detail && temperament ? `${temperament} · ${STANCE_WORDS[stance] ?? stance}` : STANCE_WORDS[stance] ?? stance;
      nodes.you.textContent = you ?? '';
      nodes.you.hidden = !you;
      nodes.them.textContent = them ?? '…';
      nodes.list.replaceChildren(...choices.map((c, i) => {
        const li = document.createElement('li');
        if (i === selected) li.className = 'on';
        const kbd = document.createElement('kbd');
        kbd.textContent = c.key;
        li.append(kbd, c.label);
        return li;
      }));
      nodes.footer.textContent = footer ?? '';
      nodes.why.textContent = why ?? '';
      nodes.why.hidden = !why;
    },
    hide() { if (root) root.hidden = true; },
    text: () => root && !root.hidden ? root.innerText : '',
    dispose() { root?.style_?.remove(); root?.remove(); root = null; },
  };
}

/**
 * deps (from the social layer): { people, findTarget(), record(actor), virtualRecord(kind, id, info), alive(rec), say(rec, category,
 *   at, opts) -> { ok, text }, sayPlayer(text, why), prefetch(rec, category), report(type, rec, at), finishConversation(convo, reason),
 *   later(at, fn), me, clock(),
 *   random, context() -> { armed, aiming, wanted, night, rain, injured, inVehicle, riding }, hooks, parent, keyLabel(code),
 *   tier(), log(entry) }
 * hooks (optional, from main.js): { clerk() -> { id, name, position } | null, passenger() -> { id, position } | null,
 *   directions(to, at) -> { label, point } | null, rumour(at) -> { label, point } | null, discount(bizId, factor, seconds) -> bool,
 *   gift(amount) -> bool, message(text) }
 */
export function createTalk(deps) {
  const { people, random, hooks = {} } = deps;
  const panel = createPanel(deps.parent);
  let talk = null;   // { rec, session, role, choices, selected, you, them, pending: [{ at, run }], effects: [] }
  const stats = { talks: 0, refused: 0, answers: 0, effects: {}, reports: 0, ended: {} };
  const history = [];
  const remember = entry => { history.push(entry); if (history.length > 24) history.shift(); deps.log?.(entry); };

  const positionOf = rec => {
    if (rec.virtual) return rec.position;
    const actor = deps.alive(rec);
    return actor ? actor.agent.position : null;
  };
  const key = code => deps.keyLabel?.(code) ?? code.replace(/^(Key|Digit)/, '');

  function render() {
    if (!talk) return;
    const q = TALK_QUALITY[deps.tier()] ?? TALK_QUALITY.MEDIUM;
    const labels = choiceLabels(talk.role, talk.ctx);
    const choices = talk.session && !talk.session.ended && !talk.closing
      ? talk.choices.map((c, i) => ({ key: key(CHOICE_KEYS[i]), label: labels[c] })) : [];
    panel.show({ name: talk.rec.label, stance: talk.stance, temperament: talk.rec.person.temperament.label, you: talk.you, them: talk.them,
      choices, selected: talk.pad ? talk.selected : -1, detail: q.detail,
      footer: choices.length ? `${key(TALK_KEY)} Leave` : '', why: talk.note });
  }

  function speak(category, { why, delay = 0, after = null } = {}) {
    if (!category) return;
    const rec = talk.rec;
    deps.prefetch(rec, category);
    const run = () => {
      if (!talk || talk.rec !== rec) return;
      const at = positionOf(rec) ?? deps.me;
      const result = deps.say(rec, category, at, { interrupt: true, force: true, why, caption: true });
      talk.them = result?.text ?? talk.them;
      render();
      after?.(result);
    };
    if (delay > 0) talk.pending.push({ at: deps.clock() + delay, run });
    else run();
  }

  function motion(rec, outcome, hold) {
    if (rec.virtual) return;
    const t = deps.clock(), from = deps.me;
    switch (outcome) {
      case 'flee': people.flee(rec.id, from, t); break;
      case 'cower': people.cower(rec.id, t, 4); break;
      case 'fight': people.fight(rec.id, t, 13); break;
      case 'call_police': people.hold(rec.id, 5, t, from, 'phone'); break;
      case 'comply': people.hold(rec.id, 2.6, t, from, 'talk'); deps.later(t + 2.6, () => deps.alive(rec) && people.flee(rec.id, from, deps.clock())); break;
      case 'threaten': case 'arrest': people.hold(rec.id, 3.5, t, from, 'talk'); break;
      case 'talk': people.hold(rec.id, hold ?? 30, t, from, 'talk'); break;
      default: people.hold(rec.id, 1.6, t, from, 'talk');
    }
    if (outcome !== 'flee') people.look(rec.id, from, t + 3);
  }

  function applyEffect(effect, rec) {
    if (!effect) return null;
    const at = positionOf(rec) ?? deps.me;
    let note = null;
    if (effect.kind === 'directions' || effect.kind === 'rumour') {
      const place = effect.kind === 'directions' ? hooks.directions?.(effect.to, at) : hooks.rumour?.(at);
      if (place) {
        note = effect.kind === 'directions' ? `Marked on your map: ${place.label}` : `Rumour: ${place.label}. Marked on your map.`;
        if (!rec.virtual) people.look(rec.id, { x: place.point.x, y: 1.5, z: place.point.z }, deps.clock() + 2.5);
      }
    } else if (effect.kind === 'discount') {
      if (rec.bizId != null && hooks.discount?.(rec.bizId, effect.factor, effect.seconds)) note = `${Math.round((1 - effect.factor) * 100)}% off here for a while.`;
    } else if (effect.kind === 'gift') {
      if (hooks.gift?.(effect.amount)) note = `+$${effect.amount}`;
    } else if (effect.kind === 'cover') {
      rec.coverUntil = deps.clock() + 120;
      note = 'They won\'t tell anyone they saw you.';
    }
    stats.effects[effect.kind] = (stats.effects[effect.kind] ?? 0) + 1;
    // The note goes on the talk panel (a HUD toast would sit on the captions); without a panel, to the host's messages.
    if (note && talk?.rec === rec) { talk.note = note; render(); }
    else if (note) hooks.message?.(note);
    talk && (talk.effects.push({ ...effect, note }));
    return note;
  }

  function end(reason, bark = null, { goodbye = null, linger = null } = {}) {
    if (!talk) return;
    const current = talk;
    stats.ended[reason] = (stats.ended[reason] ?? 0) + 1;
    remember({ t: deps.clock(), talk: 'end', reason, with: current.rec.label });
    if (goodbye) { deps.sayPlayer(goodbye, 'talk:bye'); current.you = goodbye; current.them = '…'; }
    current.closing = true;
    current.rec.talking = false;
    current.rec.busyUntil = deps.clock() + 4;
    if (bark) speak(bark, { why: `talk:${reason}`, delay: goodbye ? 0.6 : 0 });
    render();
    // The panel stays up long enough to read the last line, then goes.
    current.pending.push({ at: deps.clock() + (linger ?? (bark ? 3.2 : 1.2)), run: () => {
      if (talk !== current) return;
      if (!current.rec.virtual && deps.alive(current.rec) && !['flee', 'fight', 'call_police', 'cower', 'comply'].includes(current.outcome)) people.hold(current.rec.id, 0, deps.clock());
      talk = null;
      panel.hide();
    } });
  }

  function start() {
    const ctx = deps.context();
    if (ctx.inVehicle && !ctx.riding) return false;
    let rec = null, role = 'civilian';
    const clerk = !ctx.riding ? hooks.clerk?.() : null;
    const ride = ctx.riding ? hooks.passenger?.() : null;
    if (clerk) { rec = deps.virtualRecord('clerk', clerk.id, clerk); role = 'clerk'; }
    else if (ride) { rec = deps.virtualRecord('passenger', ride.id, ride); role = 'passenger'; }
    else {
      const found = deps.findTarget();
      if (found) { rec = deps.record(found.actor); role = rec.kind === 'police' ? 'police' : 'civilian'; }
    }
    if (!rec) { hooks.message?.('Nobody close enough to talk to.'); return true; }
    if (rec.convo) deps.finishConversation(rec.convo, 'interrupted');
    const now = deps.clock();
    const full = { ...ctx, role };
    const opened = openTalk(rec.person, full, now, random);
    stats.talks++;
    const you = playerLine('open', full, random);
    deps.sayPlayer(you, 'talk:open');
    talk = { rec, role, ctx: full, session: opened.session, stance: opened.stance, choices: opened.open ? talkChoices(opened.session) : [],
      selected: 0, pad: false, you, them: '…', note: null, pending: [], effects: [], outcome: opened.outcome, closing: false, started: now };
    rec.talking = opened.open;
    rec.busyUntil = now + (opened.open ? 1e6 : 4);
    remember({ t: now, talk: 'open', with: rec.label, role, open: opened.open, stance: opened.stance, outcome: opened.outcome,
      bark: opened.bark, reason: opened.reason, temperament: rec.person.temperament.label });
    if (!rec.virtual) people.look(rec.id, deps.me, now + 3);
    bystanders(rec);
    if (opened.open) {
      motion(rec, 'talk', 30);
      speak(opened.bark, { why: 'talk:open', delay: 0.55 + random() * 0.3 });
      render();
      return true;
    }
    stats.refused++;
    talk.closing = true;
    speak(opened.bark, { why: `talk:${opened.outcome}`, delay: 0.5, after: () => motion(rec, opened.outcome) });
    if (opened.report) report(opened.report, rec);
    end(opened.outcome, null, { linger: 3.6 });
    return true;
  }

  function report(type, rec) {
    if (rec.coverUntil > deps.clock()) return;
    stats.reports++;
    deps.report(type, rec, deps.me);
  }

  function choose(index) {
    if (!talk || talk.closing || !talk.session) return false;
    const choice = talk.choices[index];
    if (!choice) return true;
    const now = deps.clock();
    const ctx = { ...deps.context(), role: talk.role };
    talk.ctx = ctx;
    const r = answerTalk(talk.rec.person, talk.session, choice, ctx, now, random);
    if (!r) return true;
    stats.answers++;
    talk.you = playerLine(choice, ctx, random);
    talk.them = '…';
    talk.note = null;
    deps.sayPlayer(talk.you, `talk:${choice}`);
    talk.stance = r.stance;
    talk.outcome = r.outcome;
    talk.choices = r.end ? [] : talkChoices(talk.session);
    talk.selected = Math.min(talk.selected, Math.max(0, talk.choices.length - 1));
    remember({ t: now, talk: choice, with: talk.rec.label, bark: r.bark, stance: r.stance, outcome: r.outcome, effect: r.effect?.kind ?? null,
      report: r.report, end: r.end, reason: r.reason });
    const rec = talk.rec;
    const delay = 0.6 + random() * 0.3;
    speak(r.bark, { why: `talk:${choice}`, delay, after: () => {
      motion(rec, r.outcome, 30);
      applyEffect(r.effect, rec);
      if (r.report) report(r.report, rec);
    } });
    if (r.end) {
      talk.closing = true;
      const bye = r.endBark;
      talk.pending.push({ at: now + delay + 0.05, run: () => end(r.outcome, null, { linger: bye ? 4.8 : 3.4 }) });
      if (bye) talk.pending.push({ at: now + delay + 2.4, run: () => talk?.rec === rec && speak(bye, { why: 'talk:bye' }) });
    }
    render();
    return true;
  }

  function bystanders(rec) {
    const q = TALK_QUALITY[deps.tier()] ?? TALK_QUALITY.MEDIUM;
    if (!q.bystanders) return;
    const at = positionOf(rec) ?? deps.me;
    const near = people.near(at.x, at.z, 9, []);
    let n = 0;
    for (const actor of near) {
      if (n >= q.bystanders) break;
      if (!rec.virtual && actor.id === rec.id) continue;
      if (actor.guard || actor.scripted) continue;
      people.look(actor.id, at, deps.clock() + 2.5);
      n++;
    }
  }

  return {
    get active() { return Boolean(talk); },
    get open() { return Boolean(talk && !talk.closing); },
    /** Keys: TALK_KEY starts or leaves; CHOICE_KEYS pick while talking; the D-pad does both. True when consumed. */
    action(code) {
      if (code === TALK_KEY || code === PAD_KEYS.up && !talk) {
        if (talk && !talk.closing) {
          const bye = closeTalk(talk.rec.person, talk.session, 'player');
          end('player', bye.bark, { goodbye: playerLine('bye', {}, random) });
          return true;
        }
        if (talk) return true;
        return start();
      }
      if (!talk || talk.closing) return false;
      const index = CHOICE_KEYS.indexOf(code);
      if (index >= 0) return choose(index);
      if (code === PAD_KEYS.up || code === PAD_KEYS.down) {
        talk.pad = true;
        const n = talk.choices.length || 1;
        talk.selected = (talk.selected + (code === PAD_KEYS.up ? n - 1 : 1)) % n;
        render();
        return true;
      }
      if (code === PAD_KEYS.confirm) return choose(talk.selected);
      if (code === PAD_KEYS.leave) return this.action(TALK_KEY);
      return false;
    },
    /** From the social job: run due lines and end the talk when the player walks off or waits too long. */
    update(dt) {
      if (!talk) return;
      const now = deps.clock();
      for (let i = 0; i < talk.pending.length; i++) {
        if (talk.pending[i].at > now) continue;
        const [job] = talk.pending.splice(i--, 1);
        job.run();
        if (!talk) return;
      }
      if (talk.closing) return;
      const at = positionOf(talk.rec);
      const actor = talk.rec.virtual ? null : deps.alive(talk.rec);
      if (!at || (!talk.rec.virtual && (!actor || actor.fleeUntil > now || actor.fightUntil > now))) { end('gone'); return; }
      const step = stepTalk(talk.session, dt, { distance: Math.hypot(at.x - deps.me.x, at.z - deps.me.z) });
      if (step?.end) end(step.reason, step.bark);
      else if (!talk.rec.virtual) people.look(talk.rec.id, deps.me, now + 1);
    },
    stats: () => ({ ...stats, effects: { ...stats.effects }, ended: { ...stats.ended }, active: Boolean(talk) }),
    debug: () => ({
      history: history.slice(),
      current: talk && { with: talk.rec.label, id: talk.rec.id, role: talk.role, stance: talk.stance, temperament: talk.rec.person.temperament.label,
        choices: talk.choices.slice(), closing: talk.closing, you: talk.you, them: talk.them, panel: panel.text() },
    }),
    setTier() { if (talk) render(); },
    dispose() { talk = null; panel.dispose(); },
  };
}
