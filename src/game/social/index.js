// V2 social layer: how the city's people notice the player and each other, talk, react and remember for a little while.
// docs/V2_SOCIAL_NOTES.md. Built on three engine-free GameSystems extensions:
//   perception  one shared stimulus channel (sight cone, hearing, salience) under a per-tier ray budget
//   social      temperament and mood, the greet / compliment / insult verbs, witness reactions, conversations,
//               being followed, NPC initiative; short session memory only (long-term consequences go through wanted)
//   barks       voice-pack manifests, voice choice, the bark scheduler (cooldowns, priority, concurrency, falloff,
//               no-repeat) and a lazy, byte-bounded Web Audio player with an amplitude envelope for the head nod
// This file is the OpenCity glue: pedestrians (combat/pedestrians.js `social`), wanted reports, captions, and the
// car system through ./vehicle-adapter.js only.
import { createPerceptionSystem, STIMULUS_KINDS } from '../../vendor/extensions/perception/index.js';
import { createConversation, createFollowTracker, createPerson, endConversation, observeConversation, pickInitiative, respond,
  rollTemperament, spoke, stepConversation, stepMood, updateFollow, witnessReaction } from '../../vendor/extensions/social/index.js';
import { BARK_CATEGORIES, categoryChain, createBarkPlayer, createBarkScheduler, loadVoiceManifest, pickVoice, voiceLines } from '../../vendor/extensions/barks/index.js';
import { createRng } from '../../vendor/extensions/ai/math.js';
import { lookSeed } from '../people/appearance.js';
import { COLLISION } from '../physics.js';
import { createCaptions } from './captions.js';
import { createVehicleAdapter } from './vehicle-adapter.js';
import { createTalk } from './talk.js';
export { TALK_KEY, CHOICE_KEYS, PAD_KEYS, TALK_QUALITY } from './talk.js';

// Tiers change budgets (how many people are considered, how often, how many talk at once), never what a reaction is.
export const SOCIAL_QUALITY = Object.freeze({
  MINIMAL: { hz: 5, radius: 22, people: 10, conversations: 1, followers: 1, initiative: 2, perception: 'minimal', barks: 'minimal' },
  LOW: { hz: 6, radius: 28, people: 14, conversations: 1, followers: 2, initiative: 3, perception: 'low', barks: 'low' },
  MEDIUM: { hz: 8, radius: 34, people: 20, conversations: 2, followers: 3, initiative: 4, perception: 'mid', barks: 'mid' },
  HIGH: { hz: 10, radius: 40, people: 28, conversations: 3, followers: 4, initiative: 6, perception: 'high', barks: 'high' },
});
export const VERB_KEYS = Object.freeze({ Digit4: 'greet', Digit5: 'compliment', Digit6: 'insult' });
const VERB_CATEGORY = { greet: 'greeting', compliment: 'compliment', insult: 'insult' };
// The player's own lines (captions; a pack voice tagged 'player' would voice them). Original text.
const PLAYER_LINES = {
  foot: {
    greet: ['Hey there.', 'Afternoon.', 'How\'s it going?', 'Hi.'],
    compliment: ['Nice jacket.', 'You look sharp today.', 'Great hat.', 'Love the style.'],
    insult: ['Out of my way.', 'Nice outfit. Lose a bet?', 'What are you staring at?', 'Move it, slowpoke.'],
  },
  car: {
    greet: ['Hey! Over here!', 'Morning!', 'Need a lift?'],
    compliment: ['Looking good!', 'Nice day for it!'],
    insult: ['Get off the road!', 'Learn to drive!', 'Move it!'],
  },
};
const LOG_SIZE = 96;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const asPoint = p => Array.isArray(p) ? { x: p[0], y: p[1] ?? 0, z: p[2] } : { x: p.x, y: p.y ?? 0, z: p.z };
const pick = (list, random) => list[Math.floor(random() * list.length) % list.length];

function personLabel(look, police) {
  if (police) return 'Officer';
  const female = look?.sex === 'female', age = look?.age ?? 0.4;
  const noun = female ? 'woman' : 'man';
  return age < 0.22 ? `Young ${noun}` : age > 0.62 ? `Older ${noun}` : female ? 'Woman' : 'Man';
}
function buildOf(look) {
  const s = look?.silhouette;
  if (!s?.width) return 0;
  const base = look.sex === 'male' ? 1.04 : 0.92;
  return Math.max(-1, Math.min(1, (s.width / base - 1) / 0.1));
}

/**
 * deps: { host, scheduler, physics (adapter), vehicles, player, combat, life, parent (HUD element), camera,
 *         subtitles() -> bool, voicesURL, test, timeWeather, riding() -> bool, keyLabel(code), talkHooks (talk.js: clerk, passenger,
 *         directions, rumour, discount, gift, message) }
 */
export function createSocialLayer({ host, scheduler, physics, vehicles, player, combat, life, parent, camera, subtitles = () => true,
  voicesURL = null, seed = 1, test = null, captionsEnabled = true, timeWeather = null, riding = () => false, keyLabel = null, talkHooks = {} }) {
  const people = combat.pedestrians.social;
  const cars = createVehicleAdapter({ vehicles, host, life, scheduler });
  const rng = createRng((seed ^ 0x50c1a1) >>> 0);
  const random = () => rng.next();
  let tier = 'MEDIUM', q = SOCIAL_QUALITY[tier], clock = 0, disposed = false;
  const records = new Map();     // key -> record (session memory, bounded, dropped when the person leaves)
  const near = [], conversations = [], queue = [];
  const playing = new Map();     // bark id -> audio handle
  const log = [], interactions = [];
  /** The debug log of verbs, reactions and reports: the last 48 only (it would otherwise grow all session). */
  function logInteraction(entry) {
    interactions.push(entry);
    if (interactions.length > 48) interactions.shift();
  }
  const stats = { ticks: 0, people: 0, perceivers: 0, notices: 0, verbs: 0, conversations: 0, warned: 0, follows: 0,
    initiatives: 0, reports: 0, nearMisses: 0, ms: 0, maxMs: 0 };
  let manifest = null, manifestError = null, lastMenacing = -Infinity, nextInitiative = 0, nextConversation = 2;
  const me = { x: 0, y: 0, z: 0 }, last = { x: NaN, z: NaN };
  let mySpeed = 0;

  // --- perception: pedestrians and officers share one channel (fauna, C14, registers with profile 'animal'). ---
  const ray = (a, b) => physics.raycast([a.x, a.y, a.z], [b.x, b.y, b.z], { mask: COLLISION.city });
  const perception = createPerceptionSystem({ quality: q.perception, raycast: ray, onPerceive: perceived });

  // --- barks ---
  const captions = captionsEnabled ? createCaptions(parent) : createCaptions(null);
  const audio = createBarkPlayer({
    context: () => combat.voiceBus?.()?.context ?? null,
    output: () => combat.voiceBus?.()?.input ?? null,
    maxBytes: 6 * 1024 * 1024,
  });
  let pairHint = null;
  const barks = createBarkScheduler({
    quality: q.barks, random, noRepeat: 4, refDistance: 3,
    resolve(voiceId, chain) {
      const found = voiceLines(manifest, voiceId, chain);
      if (pairHint && found.category === 'smalltalk' && found.lines.length) {
        const paired = found.lines.filter(line => line.pair === pairHint.pair && line.role === pairHint.role);
        const role = paired.length ? paired : found.lines.filter(line => line.role === pairHint.role);
        if (role.length) return { category: found.category, lines: role };
      }
      return found;
    },
    onStart: started, onEnd: ended,
  });

  if (voicesURL) {
    loadVoiceManifest(voicesURL, url => fetch(url).then(r => { if (!r.ok) throw new Error(`voices ${r.status}`); return r.json(); }))
      .then(m => {
        if (disposed) return;
        manifest = m;
        for (const rec of records.values()) rec.voice = voiceFor(rec);
      }, error => { manifestError = error.message; });
  }

  function voiceFor(rec) {
    if (!manifest) return null;
    return pickVoice(manifest, { sex: rec.look?.sex ?? null, age: rec.look?.age ?? 0.4, build: buildOf(rec.look),
      tag: rec.kind === 'police' ? 'police' : null, seed: rec.seed });
  }

  function started(bark) {
    const rec = records.get(bark.speakerId);
    const label = bark.self ? 'You' : rec?.label ?? 'Someone';
    // Talk lines are always captioned: the talk is read as much as heard.
    if (subtitles() || bark.data?.caption) captions.show(bark.id, label, bark.text, clock, bark.self);
    let handle = null;
    if (bark.line?.url) {
      handle = audio.play({ url: bark.line.url, gain: bark.gain, pan: panOf(bark), onDuration: seconds => barks.setDuration(bark.id, seconds) });
    }
    playing.set(bark.id, handle);
    const entry = { t: Math.round(clock * 100) / 100, id: bark.id, speaker: label, key: bark.speakerId, category: bark.category,
      requested: bark.requested, text: bark.text, voice: bark.voice, line: bark.line?.id ?? null, audio: Boolean(bark.line?.url),
      distance: Math.round(bark.distance * 10) / 10, gain: Math.round(bark.gain * 100) / 100, why: bark.data?.why ?? null };
    log.push(entry);
    if (log.length > LOG_SIZE) log.shift();
    host.emit('social:bark', entry);
  }
  function ended(bark) {
    playing.get(bark.id)?.stop();
    playing.delete(bark.id);
    captions.end(bark.id, clock);
    const convo = conversations.find(c => c.bark === bark.id);
    if (convo) { convo.bark = null; spoke(convo.state, Math.max(0.4, bark.end - bark.start)); }
  }
  function panOf(bark) {
    if (bark.self || !camera) return 0;
    const dx = bark.x - me.x, dz = bark.z - me.z, d = Math.hypot(dx, dz);
    if (d < 0.5) return 0;
    const e = camera.matrixWorld.elements;      // camera right vector (x axis) in world space
    const rx = e[0], rz = e[2], rl = Math.hypot(rx, rz) || 1;
    return Math.max(-0.85, Math.min(0.85, (dx * rx + dz * rz) / (d * rl)));
  }

  /** Ask `rec` to say a category at `at`. Returns the scheduler's answer. */
  function say(rec, category, at, { interrupt = false, delay = 0, text, why = null, force = false, caption = false } = {}) {
    if (!BARK_CATEGORIES[category]) return { ok: false, reason: 'category' };
    return barks.request({ speakerId: rec.key, voice: rec.voice, category, x: at.x, y: (at.y ?? 0) + 1.6, z: at.z,
      interrupt, delay, text, force, data: { why, caption } });
  }

  // --- records: who someone is for this session (temperament, mood, short memory, voice) ---
  function record(actor) {
    const key = `p${actor.id}`;
    let rec = records.get(key);
    if (rec && rec.generation !== actor.generation) { forget(rec); rec = null; }
    if (!rec) {
      const look = actor.look ?? null, police = Boolean(actor.guard) || look?.role === 'police';
      const s = lookSeed(actor.id, actor.generation ?? 0);
      const r = createRng(s ^ 0x7e3a);
      rec = { key, id: actor.id, generation: actor.generation, kind: police ? 'police' : 'ped', look, seed: s,
        person: createPerson(rollTemperament(() => r.next(), { age: look?.age ?? 0.4, build: buildOf(look) })),
        label: personLabel(look, police), voice: null, follow: createFollowTracker(), seen: clock, busyUntil: 0, convo: null,
        beggar: !police && s % 29 === 0, initiativeAt: 0 };
      rec.voice = voiceFor(rec);
      records.set(key, rec);
    }
    return rec;
  }
  function driverRecord(carId) {
    const key = `car:${carId}`;
    let rec = records.get(key);
    if (!rec) {
      const look = cars.driverLook(carId), s = lookSeed(carId, 0xd1);
      const r = createRng(s ^ 0x51);
      rec = { key, id: carId, generation: 0, kind: 'driver', look, seed: s, label: 'Driver', voice: null, seen: clock, busyUntil: 0,
        person: createPerson(rollTemperament(() => r.next(), { age: look?.age ?? 0.4, build: buildOf(look) })) };
      rec.voice = voiceFor(rec);
      records.set(key, rec);
    }
    rec.seen = clock;
    return rec;
  }
  /** V1: someone the player talks to who is not a pedestrian body: a clerk behind a counter, a fellow passenger. */
  function virtualRecord(kind, id, info = {}) {
    const key = `${kind}:${id}`;
    let rec = records.get(key);
    if (!rec) {
      const look = info.look ?? null, s = lookSeed(typeof id === 'number' ? id : [...String(id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7), 0xc1);
      const r = createRng(s ^ 0x3c);
      const sexSeed = look?.sex ?? (s & 1 ? 'female' : 'male');
      rec = { key, id, generation: 0, kind, virtual: true, look: look ?? { sex: sexSeed, age: 0.25 + (s % 50) / 100 }, seed: s,
        label: info.name ?? (kind === 'clerk' ? 'Clerk' : 'Passenger'), voice: null, seen: clock, busyUntil: 0,
        person: createPerson(rollTemperament(() => r.next(), { age: look?.age ?? 0.4, build: 0 })) };
      rec.voice = voiceFor(rec);
      records.set(key, rec);
    }
    rec.bizId = info.bizId ?? rec.bizId ?? null;
    rec.position = info.position ? asPoint(info.position) : rec.position ?? { ...me };
    rec.seen = clock;
    return rec;
  }
  function forget(rec) {
    if (rec.convo) finishConversation(rec.convo, 'left');
    perception.removePerceiver(rec.key);
    barks.stop(rec.key, 'left');
    records.delete(rec.key);
  }
  const alive = rec => {
    const actor = rec.kind === 'driver' || rec.virtual ? null : people.get(rec.id);
    return actor && actor.generation === rec.generation ? actor : null;
  };

  function report(type, rec, at, delay = 2.4) {
    const witness = rec.kind === 'driver' || rec.virtual ? { id: rec.key, official: true, delay: delay + 1 } : { id: rec.id, generation: rec.generation, delay };
    if (life.wanted.crime(type, { x: at.x, y: at.y ?? 0, z: at.z }, [witness], life.time)) {
      stats.reports++;
      logInteraction({ t: clock, report: type, by: rec.label });
    }
  }

  // --- witness reactions (perception notices) ---
  function perceived({ perceiver, stimulus, strength }) {
    stats.notices++;
    const rec = records.get(perceiver.id);
    const actor = rec && alive(rec);
    if (!actor) return;
    const at = actor.agent.position, from = { x: stimulus.x, y: stimulus.y, z: stimulus.z };
    const fromPlayer = stimulus.sourceId === 'player';
    if (rec.kind === 'police') {
      if (fromPlayer && ['aim', 'weapon', 'gunshot', 'assault', 'carjack'].includes(stimulus.kind)) {
        people.look(rec.id, from, clock + 3);
        say(rec, 'police_orders', at, { why: stimulus.kind });
      }
      return;
    }
    if (stimulus.kind === 'presence' && (rec.convo || clock < rec.busyUntil)) return;
    const kind = STIMULUS_KINDS[stimulus.kind];
    const reaction = witnessReaction(rec.person, { kind: stimulus.kind, threat: stimulus.threat ?? kind.threat, strength,
      crime: stimulus.crime, sourceId: stimulus.sourceId }, { sourceIsPlayer: fromPlayer }, clock, random);
    switch (reaction.action) {
      case 'flee': if (rec.convo) finishConversation(rec.convo, 'fled'); people.flee(rec.id, from, clock); break;
      case 'cower': if (rec.convo) finishConversation(rec.convo, 'fled'); people.cower(rec.id, clock, 4); break;
      case 'call_police': people.hold(rec.id, 4.5, clock, from, 'phone'); break;
      case 'step_aside': people.hurry(rec.id, 1.45, clock + 6); break;
      default: break;
    }
    if (reaction.look) people.look(rec.id, from, clock + 2.5);
    if (reaction.bark) say(rec, reaction.bark, at, { why: stimulus.kind });
    if (reaction.action !== 'none' && reaction.action !== 'look') logInteraction({ t: clock, witness: reaction.action, stimulus: stimulus.kind, by: rec.label });
    rec.busyUntil = clock + 2.5;
    if (stimulus.kind === 'aim' && fromPlayer && clock - lastMenacing > 25 && flat(at, from) < 16) {
      lastMenacing = clock;
      report('menacing', rec, from, 2.2);
    }
  }

  // --- the player's verbs: greet, compliment, insult (on foot to whoever they face; from a car, a yell) ---
  function target(car) {
    let best = null, bestScore = Infinity;
    const range = car ? 14 : 5.5;
    near.length = 0;
    people.near(me.x, me.z, range, near);
    const facing = car ? car.heading : player.facing;
    for (const actor of near) {
      if (actor.reserved && actor.scripted) continue;
      const at = actor.agent.position, d = flat(at, me);
      const toward = Math.atan2(at.x - me.x, at.z - me.z) - facing;
      const angle = Math.abs(Math.atan2(Math.sin(toward), Math.cos(toward)));
      if (!car && angle > 1.3 && d > 1.7) continue;
      const score = d + (car ? 0 : 3 * angle);
      if (score < bestScore) { best = { actor, distance: d }; bestScore = score; }
    }
    if (best || !car) return best;
    for (const other of cars.trafficNear(me.x, me.z, 14)) {
      const d = flat(other, me);
      if (d > 1.5 && d < bestScore) { best = { car: other, distance: d }; bestScore = d; }
    }
    return best;
  }

  function act(code) {
    const verb = VERB_KEYS[code];
    if (!verb || disposed) return false;
    const car = cars.playerCar();
    if (car && !car.rules.yell) return false; // nobody outside hears you from a helicopter or plane
    syncPlayer(car);
    stats.verbs++;
    const line = pick(PLAYER_LINES[car ? 'car' : 'foot'][verb], random);
    barks.request({ speakerId: 'player', category: VERB_CATEGORY[verb], self: true, force: true, interrupt: true, text: line,
      x: me.x, y: me.y, z: me.z, data: { why: verb } });
    if (car) perception.emit({ kind: 'yell', x: me.x, y: me.y, z: me.z, sourceId: 'player' });
    else if (verb === 'insult') perception.emit({ kind: 'insult', x: me.x, y: me.y, z: me.z, sourceId: 'player' });
    const found = target(car);
    const entry = { t: clock, verb, inVehicle: Boolean(car), target: null, outcome: null, state: null, reason: null };
    logInteraction(entry);
    if (!found) return true;
    const rec = found.car ? driverRecord(found.car.id) : record(found.actor);
    entry.target = rec.label;
    if (!found.car) people.look(rec.id, me, clock + 1.5);
    const ctx = { by: 'player', armed: combat.selectedWeapon !== 'fists' && !car, aiming: Boolean(combat.aiming), inVehicle: Boolean(car),
      wanted: life.wanted.stars ?? 0, distance: found.distance };
    queue.push({ at: clock + 0.55 + random() * 0.35, run() {
      const result = respond(rec.person, verb, ctx, clock, random);
      Object.assign(entry, { outcome: result.outcome, state: result.state, reason: result.reason, report: result.report });
      if (rec.kind === 'driver') return driverOutcome(rec, found.car, result);
      const actor = alive(rec);
      if (!actor) return;
      outcome(rec, actor, result);
    } });
    return true;
  }

  function outcome(rec, actor, result) {
    const at = actor.agent.position, from = { x: me.x, y: me.y, z: me.z };
    if (rec.convo && result.outcome !== 'ignore') finishConversation(rec.convo, 'interrupted');
    switch (result.outcome) {
      case 'flee': people.flee(rec.id, from, clock); break;
      case 'fight': people.fight(rec.id, clock, 13); break;
      case 'cower': people.cower(rec.id, clock, result.hold || 4); break;
      case 'call_police': people.hold(rec.id, result.hold || 5, clock, from, 'phone'); break;
      case 'ignore': break;
      default: if (result.hold > 0) people.hold(rec.id, result.hold, clock, from, 'talk');
    }
    if (result.outcome !== 'flee') people.look(rec.id, from, clock + Math.max(2, result.hold ?? 0));
    if (result.bark) say(rec, result.bark, at, { interrupt: true, why: result.outcome });
    if (result.report) report(result.report, rec, from);
    rec.busyUntil = clock + Math.max(3, result.hold ?? 0);
  }

  function driverOutcome(rec, car, result) {
    const at = { x: car.x, y: 0.8, z: car.z };
    if (['flee', 'cower', 'call_police'].includes(result.outcome)) cars.react(car.id, 'flee', 10);
    if (result.bark) say(rec, result.bark, at, { interrupt: true, why: result.outcome });
    if (result.report) report(result.report, rec, me);
  }

  // --- conversations between two people (overheard; "mind your business" when the player lingers) ---
  function finishConversation(convo, reason) {
    if (convo.done) return;
    convo.done = true;
    endConversation(convo.state, reason);
    for (const rec of [convo.a, convo.b]) {
      if (rec.convo === convo) rec.convo = null;
      if (reason !== 'fled' && alive(rec)) people.hold(rec.id, 0, clock);
      barks.stop(rec.key, 'ended');
    }
    conversations.splice(conversations.indexOf(convo), 1);
  }
  function startConversations(list) {
    if (conversations.length >= q.conversations || clock < nextConversation) return;
    nextConversation = clock + 4 + random() * 4;
    for (const a of list) {
      const ra = records.get(`p${a.id}`);
      if (!idle(a, ra) || flat(a.agent.position, me) > 24) continue;
      for (const b of list) {
        if (b === a || flat(a.agent.position, b.agent.position) > 2.8) continue;
        const rb = records.get(`p${b.id}`);
        if (!idle(b, rb)) continue;
        // Walkers only stop for each other now and then; people already standing together (plaza talk spots) always chat.
        const standing = a.mode === 'talk' && b.mode === 'talk';
        if (!standing && random() > 0.35) continue;
        const state = createConversation(ra.key, rb.key, { random, turns: 4 + Math.floor(random() * 5) });
        const convo = { a: ra, b: rb, state, bark: null, done: false, started: clock };
        ra.convo = rb.convo = convo;
        const hold = 30;
        people.hold(a.id, hold, clock, b.agent.position, 'talk');
        people.hold(b.id, hold, clock, a.agent.position, 'talk');
        conversations.push(convo);
        stats.conversations++;
        return;
      }
    }
  }
  const idle = (actor, rec) => rec && rec.kind === 'ped' && !rec.convo && !actor.scripted && !actor.reserved && !actor.guard &&
    actor.fleeUntil <= clock && actor.fightUntil <= clock && clock >= rec.busyUntil && !actor.crossing &&
    ['wander', 'idle', 'talk', 'phone'].includes(actor.mode) && rec.person.state !== 'afraid';

  function stepConversations(dt) {
    for (const convo of [...conversations]) {
      const a = alive(convo.a), b = alive(convo.b);
      if (!a || !b || a.fleeUntil > clock || b.fleeUntil > clock || a.fightUntil > clock || b.fightUntil > clock) {
        finishConversation(convo, 'fled');
        continue;
      }
      const mid = { x: (a.agent.position.x + b.agent.position.x) / 2, z: (a.agent.position.z + b.agent.position.z) / 2 };
      const event = observeConversation(convo.state, flat(mid, me), mySpeed, dt,
        { a: convo.a.person.temperament, b: convo.b.person.temperament });
      if (event?.type === 'warn') {
        stats.warned++;
        const by = event.by === 'a' ? convo.a : convo.b;
        barks.stop(convo.a.key, 'noticed');
        barks.stop(convo.b.key, 'noticed');
        convo.bark = null;
        convo.state.speaking = false;
        for (const rec of [convo.a, convo.b]) people.look(rec.id, me, clock + 4);
        const actor = by === convo.a ? a : b;
        people.hold(by.id, 6, clock, me, 'talk');
        say(by, 'mind_your_business', actor.agent.position, { interrupt: true, force: true, why: 'eavesdrop' });
        logInteraction({ t: clock, event: 'mind_your_business', by: by.label });
      } else if (event?.type === 'leave') {
        const bold = convo.a.person.temperament.boldness >= convo.b.person.temperament.boldness ? convo.a : convo.b;
        const hot = bold.person.temperament.temper > 0.6;
        finishConversation(convo, 'eavesdropper');
        logInteraction({ t: clock, event: hot ? 'confront' : 'leave', by: bold.label });
        if (hot) {
          const actor = alive(bold);
          people.hold(bold.id, 3, clock, me, 'talk');
          if (actor) say(bold, 'threaten', actor.agent.position, { interrupt: true, why: 'eavesdrop' });
        }
        continue;
      }
      if (convo.state.ended) { finishConversation(convo, convo.state.endReason); continue; }
      if (convo.bark) continue;
      const turn = stepConversation(convo.state, dt);
      if (!turn) continue;
      const rec = turn.speaker === convo.a.key ? convo.a : convo.b;
      const actor = rec === convo.a ? a : b;
      pairHint = { pair: turn.pair, role: turn.role };
      const result = say(rec, 'smalltalk', actor.agent.position, { why: `pair${turn.pair}${turn.role}` });
      pairHint = null;
      if (result.ok) convo.bark = result.bark.id;
      else spoke(convo.state, 1.6 + random() * 1.4);   // out of earshot: the talk goes on, unheard
    }
  }

  // --- being followed ---
  function stepFollowing(list, dt, car) {
    let checked = 0;
    for (const actor of list) {
      if (checked >= q.followers) break;
      const rec = records.get(`p${actor.id}`);
      if (!rec || rec.kind !== 'ped' || rec.convo || rec.talking || actor.scripted || actor.reserved || actor.fleeUntil > clock || actor.fightUntil > clock) continue;
      checked++;
      const at = actor.agent.position;
      const event = updateFollow(rec.follow, { x: at.x, z: at.z, yaw: actor.yaw, speed: actor.groundSpeed ?? 0 },
        { x: me.x, z: me.z, speed: mySpeed, inVehicle: Boolean(car) }, dt, rec.person.temperament, random);
      if (!event) continue;
      stats.follows++;
      logInteraction({ t: clock, follow: event.phase, action: event.action ?? null, by: rec.label });
      people.look(rec.id, me, clock + (event.phase === 'glance' ? 1.4 : 3));
      if (event.phase === 'uneasy') {
        rec.person.mood.suspicion = Math.min(1, rec.person.mood.suspicion + 0.4);
        people.hurry(rec.id, 1.45, clock + 20);
        say(rec, event.bark ?? 'following_suspicion', at, { why: 'followed' });
      } else if (event.phase === 'react') {
        if (event.action === 'flee') people.flee(rec.id, me, clock);
        else if (event.action === 'call_police') { people.hold(rec.id, 5, clock, me, 'phone'); report('harassment', rec, me, 3); }
        else people.hold(rec.id, 3.5, clock, me, 'talk');
        say(rec, event.bark ?? (event.action === 'call_police' ? 'call_police' : 'following_suspicion'), at, { interrupt: true, force: true, why: 'followed' });
      }
    }
  }

  // --- things people start themselves (a comment, begging, small talk about the rain, trouble) ---
  function stepInitiative(list, dt, car) {
    if (clock < nextInitiative) return;
    let checked = 0;
    const armed = combat.selectedWeapon !== 'fists';
    for (const actor of list) {
      if (checked >= q.initiative) break;
      const rec = records.get(`p${actor.id}`);
      if (!rec || rec.kind !== 'ped' || rec.convo || clock < rec.busyUntil || actor.scripted || actor.fleeUntil > clock) continue;
      checked++;
      const at = actor.agent.position, d = flat(at, me);
      const toward = Math.atan2(me.x - at.x, me.z - at.z) - actor.yaw;
      const facing = Math.abs(Math.atan2(Math.sin(toward), Math.cos(toward))) < 0.9;
      const pickResult = pickInitiative(rec.person, { distance: d, facing, armed: armed && !car, inVehicle: Boolean(car),
        carSpeed: car?.speed ?? 0, rain: rain() > 0.3, wanted: life.wanted.stars ?? 0, beggar: rec.beggar }, dt, random);
      if (!pickResult) continue;
      nextInitiative = clock + 7 + random() * 6;
      stats.initiatives++;
      logInteraction({ t: clock, initiative: pickResult.kind, by: rec.label });
      people.look(rec.id, me, clock + 3);
      if (pickResult.approach) people.hold(rec.id, 4, clock, me, 'talk');
      say(rec, pickResult.bark, at, { why: pickResult.kind });
      rec.busyUntil = clock + 6;
      return;
    }
  }
  let rain = () => 0;

  // --- player stimuli: presence, a drawn weapon, aiming; and a car passing too close ---
  function syncPlayer(car) {
    const p = car ?? vehicles.target;
    me.x = p.x; me.y = p.y ?? 0; me.z = p.z;
  }
  function playerStimuli(car, dt) {
    if (car) {
      if (!car.rules.nearMiss || car.speed < car.rules.nearMissSpeed) return;
      near.length = 0;
      people.near(me.x, me.z, 4.2, near);
      for (const actor of near) {
        if (actor.guard) continue;
        const rec = records.get(`p${actor.id}`);
        if (!rec || clock - (rec.nearMissAt ?? -Infinity) < 6) continue;
        rec.nearMissAt = clock;
        stats.nearMisses++;
        perception.emit({ kind: 'near_miss', position: actor.agent.position, sourceId: 'player' });
      }
      return;
    }
    const kind = combat.aiming ? 'aim' : combat.selectedWeapon !== 'fists' ? 'weapon' : 'presence';
    perception.emit({ kind, x: me.x, y: me.y, z: me.z, sourceId: 'player', key: `player:${kind}` });
    void dt;
  }

  // --- event hooks (combat, crimes, the car system through the adapter) ---
  const offs = [
    host.on('combat:shot', detail => {
      if (!detail?.position) return;
      perception.emit({ kind: 'gunshot', position: asPoint(detail.position), sourceId: 'player' });
    }),
    host.on('combat:pedestrian-hit', detail => {
      const rec = records.get(`p${detail.id}`);
      const actor = rec && alive(rec);
      if (actor && detail.health) say(rec, 'pain', actor.agent.position, { interrupt: true, force: true, why: 'hit' });
      if (detail.causedByPlayer) perception.emit({ kind: detail.health ? 'assault' : 'body', position: actor?.agent.position ?? me, sourceId: 'player' });
    }),
    host.on('wanted:reported', detail => {
      const rec = records.get(`p${detail.witness}`);
      const actor = rec && alive(rec);
      if (actor && rec.kind === 'ped') say(rec, 'call_police', actor.agent.position, { why: detail.type });
    }),
    cars.on({
      carjacked({ carId, mode, position, look, police }) {
        const at = asPoint(position);
        perception.emit({ kind: 'carjack', position: at, sourceId: 'player' });
        if (police) return;
        const rec = driverRecord(carId);
        if (look) { rec.look = look; rec.label = personLabel(look, false); rec.voice = voiceFor(rec); }
        // A rider yanked off a bike yells in pain; a driver pulled out of a car shouts about the car.
        say(rec, mode === 'knock_off' ? 'pain' : 'carjacked', at, { interrupt: true, force: true, why: `carjack:${mode}` });
      },
      pedestrianHit({ pedestrianId, byPlayer }) {
        const rec = records.get(`p${pedestrianId}`);
        const actor = rec && alive(rec);
        if (actor) say(rec, 'pain', actor.agent.position, { interrupt: true, force: true, why: 'run-over' });
        if (byPlayer && actor) perception.emit({ kind: 'assault', position: actor.agent.position, sourceId: 'player' });
      },
      impact({ point, speed, byPlayer }) {
        if (speed > 6) perception.emit({ kind: 'crash', position: asPoint(point), sourceId: byPlayer ? 'player' : null });
      },
    }),
  ];

  // --- the simulation job ---
  const sortNear = (a, b) => flat(a.agent.position, me) - flat(b.agent.position, me);
  const seen = new Set();
  function update(dt, now) {
    const t0 = performance.now();
    clock = now;
    stats.ticks++;
    const car = cars.playerCar();
    syncPlayer(car);
    mySpeed = car ? car.speed : Number.isFinite(last.x) && dt > 0 ? Math.min(12, flat(me, last) / dt) : 0;
    last.x = me.x; last.z = me.z;
    barks.setListener(me.x, me.y + 1.6, me.z);
    near.length = 0;
    people.near(me.x, me.z, q.radius, near);
    near.sort(sortNear);
    if (near.length > q.people) near.length = q.people;
    const list = near.slice();
    stats.people = list.length;
    seen.clear();
    for (const actor of list) {
      const rec = record(actor);
      rec.seen = clock;
      seen.add(rec.key);
      const { x, y, z } = actor.agent.position;
      if (!perception.move(rec.key, x, y, z, actor.yaw)) perception.addPerceiver(rec.key, { x, y, z, yaw: actor.yaw, profile: rec.kind === 'police' ? 'police' : 'pedestrian' });
      stepMood(rec.person.mood, rec.person.temperament, dt);
      if (rec.person.state !== 'neutral' && clock - rec.person.stateAt > 20) rec.person.state = 'neutral';
    }
    for (const rec of [...records.values()]) {
      if (rec.kind === 'driver' || rec.virtual) { if (clock - rec.seen > 60 && !rec.talking) records.delete(rec.key); continue; }
      if (!seen.has(rec.key)) {
        perception.removePerceiver(rec.key);
        if (clock - rec.seen > 45 && !rec.convo) forget(rec);
      }
    }
    stats.perceivers = perception.stats().perceivers ?? list.length;
    playerStimuli(car, dt);
    perception.step(dt);
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].at <= clock) queue.splice(i, 1)[0].run();
    talk.update(dt);
    startConversations(list);
    stepConversations(dt);
    if (!car || car.speed < 4) stepFollowing(list, dt, car);
    stepInitiative(list, dt, car);
    if (life.wanted.stars > 0) {
      for (const actor of list) {
        if (!actor.guard || flat(actor.agent.position, me) > 30) continue;
        say(records.get(`p${actor.id}`), 'police_orders', actor.agent.position, { why: 'wanted' });
        break;
      }
    }
    barks.step(dt);
    for (const bark of barks.active) {
      const rec = records.get(bark.speakerId);
      const actor = rec && rec.kind !== 'driver' && alive(rec);
      if (actor) { const p = actor.agent.position; barks.move(bark.speakerId, p.x, p.y + 1.6, p.z); }
      playing.get(bark.id)?.setGain(bark.gain, panOf(bark));
    }
    const ms = performance.now() - t0;
    stats.ms += ms;
    stats.maxMs = Math.max(stats.maxMs, ms);
  }
  // --- V1: talking to one person (talk.js; the decisions are GameSystems social/dialogue.js) ---
  const talk = createTalk({
    people, random, parent, hooks: talkHooks, me,
    clock: () => clock, tier: () => tier, keyLabel,
    findTarget() { syncPlayer(null); return target(null); },
    record, virtualRecord, alive,
    say(rec, category, at, options) {
      const result = say(rec, category, at, options);
      return { ...result, text: result.bark?.text ?? BARK_CATEGORIES[category]?.caption ?? null };
    },
    sayPlayer(text, why) {
      barks.request({ speakerId: 'player', category: 'greeting', self: true, force: true, interrupt: true, text,
        x: me.x, y: me.y, z: me.z, data: { why, caption: true } });
    },
    prefetch(rec, category) {
      if (!manifest || !rec.voice) return;
      const { lines } = voiceLines(manifest, rec.voice, categoryChain(BARK_CATEGORIES, category));
      audio.prefetch(lines.map(line => line.url).filter(Boolean));
    },
    report: (type, rec, at) => report(type, rec, at, 2.6),
    finishConversation: (convo, reason) => finishConversation(convo, reason),
    later: (at, run) => queue.push({ at, run }),
    log: entry => logInteraction(entry),
    context() {
      const car = cars.playerCar();
      const health = combat.shop?.health, max = combat.shop?.healthMax;
      return { armed: combat.selectedWeapon !== 'fists' && !car, aiming: Boolean(combat.aiming), wanted: life.wanted.stars ?? 0,
        night: timeWeather ? timeWeather.dark > 0.5 : false, rain: rain() > 0.3, injured: max > 0 && health < 0.45 * max,
        inVehicle: Boolean(car), riding: Boolean(riding()) };
    },
  });

  const unregister = scheduler.register('social', {
    rate: context => context.active ? q.hz : barks.active.length || talk.active ? 4 : 0,
    update,
  });

  return {
    /** Player verb keys (Digit4 greet, Digit5 compliment, Digit6 insult). True when handled. */
    action: code => talk.action(code) || act(code),
    /** V1: the open talk (or null), for the HUD and tests. */
    get talking() { return talk.open; },
    /** Per rendered frame: head nod and gesture from the voice, captions. Cheap when nobody talks. */
    frame(now) {
      clock = now;
      captions.step(now);
      for (const bark of barks.active) {
        const rec = records.get(bark.speakerId);
        if (!rec || rec.kind === 'driver' || rec.virtual || bark.self) continue;
        const handle = playing.get(bark.id);
        const level = handle?.started ? handle.level() : 0.35 + 0.3 * Math.abs(Math.sin(now * 7.3 + bark.id));
        people.talk(rec.id, level, now + 0.2);
      }
    },
    setQuality(next) {
      if (!SOCIAL_QUALITY[next]) return;
      tier = next;
      q = SOCIAL_QUALITY[tier];
      perception.setQuality(q.perception);
      barks.setQuality(q.barks);
      while (conversations.length > q.conversations) finishConversation(conversations.at(-1), 'quality');
      talk.setTier();
      scheduler.invalidate('social');
    },
    setRain(fn) { rain = fn; },
    get perception() { return perception; },
    get active() { return barks.active.length > 0 || conversations.length > 0; },
    stats() {
      return { ...stats, time: clock, tier, records: records.size, conversations: conversations.length, barks: barks.stats(), audio: audio.stats(),
        perception: perception.stats(), captions: captions.lines(), voices: manifest ? manifest.voices.size : 0, voiceLines: manifest?.lines ?? 0,
        manifestError, talk: talk.stats() };
    },
    debug() {
      return {
        log: log.slice(), interactions: interactions.slice(), talk: talk.debug(),
        conversations: conversations.map(c => ({ a: c.a.id, b: c.b.id, turn: c.state.turn, phase: c.state.phase, lingering: c.state.lingering,
          overheard: c.state.overheard })),
        people: [...records.values()].filter(r => r.kind !== 'driver').slice(0, 40).map(r => ({ id: r.id, label: r.label, kind: r.kind,
          temperament: r.person.temperament.label, state: r.person.state, voice: r.voice, follow: r.follow?.phase ?? null,
          followScore: Math.round((r.follow?.score ?? 0) * 10) / 10, mood: Object.fromEntries(Object.entries(r.person.mood)
            .map(([k, v]) => [k, Math.round(v * 100) / 100])), convo: Boolean(r.convo) })),
      };
    },
    /** Test hook: put the person `id` into a conversation with their nearest neighbour (or `other`). */
    converse(id, other = null) {
      const a = people.get(id);
      if (!a) return false;
      near.length = 0;
      people.near(a.agent.position.x, a.agent.position.z, 6, near);
      const b = other != null ? people.get(other) : near.filter(x => x !== a && !x.guard).sort((x, y) => flat(x.agent.position, a.agent.position) - flat(y.agent.position, a.agent.position))[0];
      if (!b) return false;
      const ra = record(a), rb = record(b);
      for (const rec of [ra, rb]) if (rec.convo) finishConversation(rec.convo, 'test');
      const state = createConversation(ra.key, rb.key, { random, turns: 8 });
      const convo = { a: ra, b: rb, state, bark: null, done: false, started: clock };
      ra.convo = rb.convo = convo;
      people.hold(a.id, 40, clock, b.agent.position, 'talk');
      people.hold(b.id, 40, clock, a.agent.position, 'talk');
      conversations.push(convo);
      stats.conversations++;
      return { a: a.id, b: b.id };
    },
    dispose() {
      disposed = true;
      unregister();
      for (const off of offs) off?.();
      talk.dispose();
      barks.stopAll();
      audio.dispose();
      captions.dispose();
      perception.dispose();
      records.clear();
    },
    test,
  };
}
