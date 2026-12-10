// V1: talking to one person. The decisions are GameSystems social/dialogue.js (tested there); this covers the OpenCity
// side: the key, the choices and labels, the talk flow with fake bodies, the places a talk points at, the controls sheet
// and that the voice pack answers every talk line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createTalk, choiceLabels, playerLine, TALK_KEY, CHOICE_KEYS, PAD_KEYS, TALK_QUALITY } from '../src/game/social/talk.js';
import { pickPlace, createTalkPlaces } from '../src/game/social/places.js';
import { VERB_KEYS, SOCIAL_QUALITY } from '../src/game/social/index.js';
import { controlSections, GAMEPAD_NOTE } from '../src/game/navigation/controls.js';
import { actions } from '../src/game/navigation/settings.js';
import { createPerson, TALK_CHOICES } from '../src/vendor/extensions/social/index.js';
import { BARK_CATEGORIES, categoryChain, parseVoiceManifest, pickVoice, voiceLines } from '../src/vendor/extensions/barks/index.js';

const T = (over = {}) => ({ boldness: 0.5, nerves: 0.5, warmth: 0.5, temper: 0.5, chattiness: 0.5, label: 'friendly', ...over });

function fakeWorld({ temperament = T({ warmth: 0.9, chattiness: 0.9 }), ctx = {}, hooks = {} } = {}) {
  let now = 0;
  const calls = [];
  const actor = { id: 7, agent: { position: { x: 1, y: 0, z: 1 } }, fleeUntil: 0, fightUntil: 0 };
  const rec = { key: 'p7', id: 7, kind: 'ped', label: 'Woman', person: createPerson(temperament), busyUntil: 0 };
  const people = {
    hold: (...a) => calls.push(['hold', a[1], a[4]]), look: () => {}, flee: () => calls.push(['flee']), cower: () => calls.push(['cower']),
    fight: () => calls.push(['fight']), near: () => [],
  };
  const said = [];
  const me = { x: 0, y: 0, z: 0 };
  const talk = createTalk({
    people, random: () => 0.5, hooks, me, parent: null, clock: () => now, tier: () => 'HIGH',
    findTarget: () => ({ actor, distance: 1.4 }), record: () => rec, virtualRecord: () => null, alive: () => actor,
    say: (r, category) => { said.push(category); return { ok: true, text: BARK_CATEGORIES[category].caption }; },
    sayPlayer: text => said.push(`you: ${text}`), prefetch: () => {}, report: type => calls.push(['report', type]),
    finishConversation: () => {}, later: (at, run) => run(), log: () => {},
    context: () => ({ armed: false, aiming: false, wanted: 0, night: false, rain: false, injured: false, inVehicle: false, riding: false, ...ctx }),
  });
  const advance = seconds => { for (let t = 0; t < seconds; t += 0.1) { now += 0.1; talk.update(0.1); } };
  return { talk, said, calls, advance, rec, me, actor, get now() { return now; } };
}

test('7 starts a talk, the person answers, 1-6 pick, 7 ends it with a goodbye', () => {
  const w = fakeWorld();
  assert.equal(TALK_KEY, 'Digit7');
  assert.equal(w.talk.action('Digit1'), false, 'choice keys are free when nobody is talking');
  assert.equal(w.talk.action(TALK_KEY), true);
  assert.ok(w.said[0].startsWith('you: '));
  w.advance(1);
  assert.equal(w.said[1], 'talk_open_warm');
  assert.deepEqual(w.talk.debug().current.choices, TALK_CHOICES);
  assert.equal(w.rec.talking, true);
  assert.ok(w.rec.busyUntil > 1000, 'ambient talk, initiative and following leave them alone');
  assert.equal(w.talk.action('Digit3'), true, 'small talk');
  w.advance(1);
  assert.equal(w.said.at(-1), 'talk_chat');
  assert.equal(w.talk.action(TALK_KEY), true);
  w.advance(1);
  assert.equal(w.said.at(-1), 'talk_bye_warm');
  w.advance(4);
  assert.equal(w.talk.active, false);
  assert.equal(w.rec.talking, false);
  assert.equal(w.talk.stats().ended.player, 1);
});

test('choices feed existing systems: directions set a waypoint, help gives money, a threat is reported', () => {
  const marked = [], gifts = [];
  const w = fakeWorld({ hooks: { directions: (to, at) => { marked.push(to); return { label: 'Corner shop', point: { x: 40, z: 0 } }; },
    gift: amount => { gifts.push(amount); return true; }, message: () => {} } });
  w.talk.action(TALK_KEY);
  w.advance(1);
  w.talk.action(CHOICE_KEYS[0]);   // directions
  w.advance(1);
  assert.deepEqual(marked, [null]);
  assert.equal(w.talk.debug().current.choices.includes('directions'), false);
  const help = w.talk.debug().current.choices.indexOf('help');
  w.talk.action(CHOICE_KEYS[help]);
  w.advance(1);
  assert.equal(gifts.length, 1);
  assert.ok(gifts[0] >= 5);

  const v = fakeWorld({ temperament: T({ boldness: 0.2, nerves: 0.95, warmth: 0.9 }), ctx: { armed: true } });
  v.talk.action(TALK_KEY);
  v.advance(1);
  assert.equal(v.talk.open, true);
  const threaten = v.talk.debug().current.choices.indexOf('threaten');
  v.talk.action(CHOICE_KEYS[threaten]);
  v.advance(4);
  assert.ok(v.calls.some(c => c[0] === 'report' && c[1] === 'menacing'), 'an armed threat on a nervous person is reported');
  assert.ok(v.calls.some(c => c[0] === 'flee'), 'they comply, then get away');
  v.advance(5);
  assert.equal(v.talk.active, false);
});

test('a frightened or grudging person will not talk; walking off ends a talk; the D-pad drives it too', () => {
  const w = fakeWorld({ ctx: { aiming: true, armed: true } });
  w.talk.action(TALK_KEY);
  w.advance(1);
  assert.equal(w.talk.open, false);
  assert.ok(w.calls.some(c => c[0] === 'cower' || c[0] === 'flee'));
  assert.ok(w.calls.some(c => c[0] === 'report' && c[1] === 'menacing'));
  w.advance(5);
  assert.equal(w.talk.active, false);

  const g = fakeWorld();
  g.talk.action(PAD_KEYS.up);
  g.advance(1);
  assert.equal(g.talk.open, true);
  g.talk.action(PAD_KEYS.down);
  g.talk.action(PAD_KEYS.confirm);   // the second choice: rumour
  g.advance(1);
  assert.ok(['talk_rumour', 'talk_no_info'].includes(g.said.at(-1)));
  g.me.x = 20;                       // walk away
  g.advance(1);
  assert.equal(g.talk.open, false);
  assert.equal(g.talk.stats().ended.walked_off, 1);
});

test('labels and player lines follow role and situation', () => {
  assert.equal(choiceLabels('civilian').directions, 'Ask the way');
  assert.equal(choiceLabels('civilian', { wanted: 2 }).help, 'Ask them to hide you');
  assert.equal(choiceLabels('police', { wanted: 2 }).help, 'Report a problem');
  assert.equal(choiceLabels('clerk').chat, 'How\'s business?');
  for (const role of ['civilian', 'clerk', 'passenger', 'police']) for (const c of TALK_CHOICES) assert.ok(choiceLabels(role)[c], `${role} ${c}`);
  assert.match(playerLine('help', { wanted: 1 }, () => 0), /police|never saw/);
  for (const c of TALK_CHOICES) assert.ok(playerLine(c, {}, () => 0.3).length > 3);
});

test('places: nearest few in range, police station, cash machines, rumours avoid repeats', () => {
  const at = { x: 0, z: 0 };
  const list = [{ id: 'a', x: 5, z: 0 }, { id: 'b', x: 30, z: 0 }, { id: 'c', x: 60, z: 0 }, { id: 'd', x: 900, z: 0 }];
  assert.equal(pickPlace(list, at, { seed: 0 }).id, 'b');
  assert.equal(pickPlace(list, at, { seed: 1 }).id, 'c');
  assert.equal(pickPlace(list, at, { avoid: 'b', seed: 0 }).id, 'c');
  assert.equal(pickPlace([], at), null);
  const waypoints = [];
  const city = { economy: { locations: { station: { position: [100, 0, 0] }, atms: [[0, 0, 50]] } } };
  const shops = [{ id: 1, name: 'Corner Mart', type: 'convenience', x: 40, z: 0 }, { id: 2, name: 'First Bank', type: 'bank', x: 80, z: 0 },
    { id: 3, name: 'Night Pharmacy', type: 'pharmacy', x: 120, z: 0 }];
  const hooks = createTalkPlaces({ city, navigation: { set: p => waypoints.push(p) }, wallet: { credit() {} },
    businesses: () => ({ places: () => shops, discount: () => true, talkTarget: () => null }) });
  assert.equal(hooks.directions('police', at).label, 'Police station');
  assert.deepEqual(waypoints.at(-1), { x: 100, z: 0 });
  assert.match(hooks.directions('atm', at).label, /First Bank|Cash machine/);
  assert.equal(hooks.directions('medical', at).label, 'Night Pharmacy');
  const r1 = hooks.rumour(at), r2 = hooks.rumour(at);
  assert.match(r1.label, /^a tip about /);
  assert.notEqual(r1.label, r2.label);
  assert.equal(hooks.discount(1, 0.9, 60), true);
  assert.equal(hooks.gift(10), true);
});

test('controls: 7 talks, no key conflicts, listed on the controls sheet and in settings; tiers only change budgets', () => {
  assert.ok(!Object.keys(VERB_KEYS).includes(TALK_KEY));
  assert.ok(actions.Digit7);
  const people = controlSections({}).find(s => s.title === 'People');
  assert.ok(people.rows.some(r => r.keys.includes('7')));
  assert.match(GAMEPAD_NOTE, /D-pad up talks/);
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'game', 'input.js'), 'utf8');
  assert.match(src, /'Digit7'/);
  const tiers = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];
  for (const t of tiers) assert.ok(TALK_QUALITY[t] && SOCIAL_QUALITY[t]);
  for (let i = 1; i < tiers.length; i++) assert.ok(TALK_QUALITY[tiers[i]].bystanders >= TALK_QUALITY[tiers[i - 1]].bystanders);
});

const manifestPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'audio', 'voices', 'manifest.json');
test('the voice pack answers every talk line, with audio, for every civilian and police voice', { skip: !existsSync(manifestPath) && 'no voice pack' }, () => {
  const manifest = parseVoiceManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const talkCats = Object.keys(BARK_CATEGORIES).filter(c => c.startsWith('talk_'));
  for (const voice of manifest.voices.values()) {
    const police = voice.tags.includes('police');
    for (const category of talkCats) {
      if (!police && category.startsWith('talk_police_')) continue;
      // An officer only ever says the police lines and a few general ones (see GameSystems social/dialogue.js).
      if (police && !category.startsWith('talk_police_') && !['talk_open', 'talk_no_info', 'talk_refuse', 'talk_bye_warm', 'talk_bye_curt',
        'talk_flirt_yes', 'talk_flirt_maybe', 'talk_flirt_no', 'talk_help_hurt'].includes(category)) continue;
      const { lines } = voiceLines(manifest, voice.id, categoryChain(BARK_CATEGORIES, category));
      assert.ok(lines.length && lines.every(l => l.url), `${voice.id} ${category}`);
    }
  }
  assert.ok(manifest.voices.size >= 9);
  assert.ok(pickVoice(manifest, { sex: 'female', age: 0.8, seed: 2 }));
});
