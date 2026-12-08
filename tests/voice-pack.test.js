// V2: the shipped voice pack (the placeholder, or the real one dropped in its place) parses with the barks loader,
// every civilian voice covers the categories the social layer asks for, and every file it names exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BARK_CATEGORIES, categoryChain, createBarkScheduler, parseVoiceManifest, pickVoice, voiceLines } from '../src/vendor/extensions/barks/index.js';
import { CRIME_HEAT } from '../src/systems/wanted/index.js';
import { VERB_KEYS, SOCIAL_QUALITY } from '../src/game/social/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'audio', 'voices');
const manifestPath = join(root, 'manifest.json');

test('voice pack manifest parses and every line file exists', { skip: !existsSync(manifestPath) && 'no voice pack' }, () => {
  const manifest = parseVoiceManifest(JSON.parse(readFileSync(manifestPath, 'utf8')), { baseURL: '' });
  assert.deepEqual(manifest.problems, []);
  assert.ok(manifest.voices.size >= 4, 'at least four voices');
  for (const voice of manifest.voices.values()) {
    for (const lines of voice.categories.values()) for (const line of lines) assert.ok(existsSync(join(root, line.url)), line.url);
  }
});

test('civilian voices cover what the social layer asks for (directly or by fallback)', { skip: !existsSync(manifestPath) && 'no voice pack' }, () => {
  const manifest = parseVoiceManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const asked = ['greeting', 'compliment', 'insult_reply', 'threaten', 'mind_your_business', 'following_suspicion', 'call_police',
    'gunfire_panic', 'flee', 'witness_crime', 'comment_armed', 'near_miss', 'carjacked', 'pain', 'smalltalk', 'trouble', 'beg'];
  for (const sex of ['female', 'male']) {
    for (const age of [0.2, 0.5, 0.85]) {
      const voice = pickVoice(manifest, { sex, age, seed: 7 });
      assert.ok(voice, `${sex} ${age}`);
      for (const category of asked) {
        const { lines } = voiceLines(manifest, voice, categoryChain(BARK_CATEGORIES, category));
        assert.ok(lines.length, `${voice} has ${category}`);
      }
    }
  }
  const officer = pickVoice(manifest, { sex: 'male', age: 0.4, tag: 'police', seed: 3 });
  assert.ok(manifest.voices.get(officer).tags.includes('police'));
  assert.ok(voiceLines(manifest, officer, ['police_orders']).lines.length);
});

test('smalltalk pairs keep question and answer together', { skip: !existsSync(manifestPath) && 'no voice pack' }, () => {
  const manifest = parseVoiceManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
  const voice = pickVoice(manifest, { sex: 'female', age: 0.4, seed: 1 });
  const { lines } = voiceLines(manifest, voice, ['smalltalk']);
  const pairs = new Set(lines.map(line => line.pair));
  for (const pair of pairs) {
    assert.ok(lines.some(line => line.pair === pair && line.role === 'a'));
    assert.ok(lines.some(line => line.pair === pair && line.role === 'b'));
  }
  // The scheduler never repeats a voice's last lines while others are left.
  const scheduler = createBarkScheduler({ resolve: (id, chain) => voiceLines(manifest, id, chain), random: () => 0, noRepeat: 2 });
  const said = [];
  for (let i = 0; i < 3; i++) {
    scheduler.step(5);
    said.push(scheduler.request({ speakerId: 'a', voice, category: 'greeting', x: 0, y: 0, z: 0 }).bark.line.index);
  }
  assert.equal(new Set(said).size, 3);
});

test('social verbs, crimes and tiers are wired', () => {
  assert.deepEqual(Object.values(VERB_KEYS), ['greet', 'compliment', 'insult']);
  assert.ok(CRIME_HEAT.harassment > 0 && CRIME_HEAT.harassment < 20, 'one harassment call stays under a star');
  assert.ok(CRIME_HEAT.menacing >= 20, 'pointing a gun at someone is a star');
  const tiers = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];
  for (let i = 1; i < tiers.length; i++) {
    const [a, b] = [SOCIAL_QUALITY[tiers[i - 1]], SOCIAL_QUALITY[tiers[i]]];
    assert.ok(b.people >= a.people && b.hz >= a.hz && b.radius >= a.radius, `${tiers[i]} budgets at least ${tiers[i - 1]}`);
  }
});
