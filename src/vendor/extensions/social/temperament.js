// GameSystems social extension: temperament (who someone is) and mood (how they feel right now). Pure.
//
// Temperament is rolled once per person from a seeded random and optional body hints. Traits are 0..1:
//   boldness    stands ground, confronts      nerves      startles, flees early
//   warmth      friendly to strangers         temper      quick to anger, escalates
//   chattiness  talks, comments, small talk
// Mood is short-lived (fear, anger, rapport, suspicion, annoyance, all 0..1) and relaxes towards zero.

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const central = random => (random() + random()) * 0.5;

export const TEMPERAMENT_LABELS = Object.freeze(['timid', 'friendly', 'chatty', 'reserved', 'grumpy', 'tough', 'hothead']);

/**
 * Roll a temperament. random() -> [0, 1). hints: { age 0..1, build -1..1 (slim to heavy or muscular), sex, district }.
 * district (optional) is a host label nudging the mix: 'industrial' / 'docks' bolder, 'park' warmer, 'downtown' reserved.
 */
export function rollTemperament(random, { age = 0.4, build = 0, district = null } = {}) {
  let boldness = central(random) + 0.12 * build - 0.1 * Math.max(0, age - 0.6);
  let nerves = central(random) - 0.1 * build + 0.12 * Math.max(0, age - 0.6);
  let warmth = central(random) + 0.08 * age;
  let temper = central(random) * 0.9 + 0.08 * build - 0.1 * age;
  let chattiness = central(random) + (random() < 0.15 ? 0.25 : 0);
  if (district === 'industrial' || district === 'docks') { boldness += 0.08; temper += 0.06; warmth -= 0.04; }
  else if (district === 'park') { warmth += 0.08; chattiness += 0.05; }
  else if (district === 'downtown') { warmth -= 0.05; chattiness -= 0.04; }
  const t = { boldness: clamp01(boldness), nerves: clamp01(nerves), warmth: clamp01(warmth), temper: clamp01(temper),
    chattiness: clamp01(chattiness), label: 'reserved' };
  t.label = temperamentLabel(t);
  return t;
}

/** The single word that best describes a temperament (for logs, captions and tuning). */
export function temperamentLabel(t) {
  if (t.temper > 0.66 && t.boldness > 0.55) return 'hothead';
  if (t.nerves > 0.64 && t.boldness < 0.5) return 'timid';
  if (t.boldness > 0.66) return 'tough';
  if (t.warmth < 0.34) return 'grumpy';
  if (t.chattiness > 0.66) return 'chatty';
  if (t.warmth > 0.6) return 'friendly';
  return 'reserved';
}

export function createMood() {
  return { fear: 0, anger: 0, rapport: 0, suspicion: 0, annoyance: 0 };
}

const RELAX = { fear: 0.06, anger: 0.05, rapport: 0.004, suspicion: 0.04, annoyance: 0.05 };
/** Relax a mood towards calm over dt seconds. Temper slows the cooling of anger; nerves slow the fading of fear. */
export function stepMood(mood, temperament, dt) {
  mood.fear = Math.max(0, mood.fear - dt * RELAX.fear * (1.4 - temperament.nerves));
  mood.anger = Math.max(0, mood.anger - dt * RELAX.anger * (1.4 - temperament.temper));
  mood.rapport = Math.max(0, mood.rapport - dt * RELAX.rapport);
  mood.suspicion = Math.max(0, mood.suspicion - dt * RELAX.suspicion);
  mood.annoyance = Math.max(0, mood.annoyance - dt * RELAX.annoyance);
  return mood;
}

/**
 * What a perceived stimulus does to a mood: threat x strength frightens (more for the nervous, less for the bold);
 * crimes and weapons also raise suspicion of the source. Returns the mood.
 */
export function moodFromStimulus(mood, temperament, { threat = 0, strength = 1, crime = false } = {}) {
  const scare = threat * strength * (0.55 + 0.9 * temperament.nerves) * (1.25 - 0.6 * temperament.boldness);
  mood.fear = clamp01(mood.fear + scare);
  if (crime || threat > 0.5) mood.suspicion = clamp01(mood.suspicion + 0.4 * threat * strength);
  if (threat > 0.6) mood.rapport *= 0.5;
  return mood;
}
