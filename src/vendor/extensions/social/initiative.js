// GameSystems social extension: things people start on their own when the player is near. Pure; the host rate-limits
// globally (one initiative every few seconds city-wide is plenty) and turns the result into a bark and motion.
//
// ctx: { distance, facing (person faces the player), armed, inVehicle, carSpeed, night, rain, injured, wanted,
//        animalNear, beggar (the host marks a few people as down on their luck) }
// Returns null or { kind, bark, approach (walk up to the player first), hostile }.
export const INITIATIVE_DEFAULTS = Object.freeze({ range: 7, ratePerSecond: 0.05 });

export function pickInitiative(person, ctx, dt, random = Math.random, options = {}) {
  const cfg = { ...INITIATIVE_DEFAULTS, ...options };
  const { temperament: t, mood } = person;
  if (ctx.distance > cfg.range || mood.fear > 0.4 || person.state === 'afraid') return null;
  // Poisson rate per person, scaled by how talkative they are.
  const rate = cfg.ratePerSecond * (0.4 + 1.2 * t.chattiness);
  if (random() >= 1 - Math.exp(-rate * dt)) return null;
  const options_ = [];
  const add = (weight, item) => { if (weight > 0) options_.push([weight, item]); };
  if (ctx.armed && !ctx.inVehicle) add(1.2 * (1 - t.nerves), { kind: 'comment_armed', bark: 'comment_armed' });
  if (ctx.injured) add(0.8 * t.warmth, { kind: 'concern', bark: 'comment_player' });
  if (ctx.inVehicle && ctx.carSpeed < 3) add(0.5 * t.chattiness, { kind: 'comment_car', bark: 'comment_car' });
  if (ctx.rain) add(0.6 * t.chattiness, { kind: 'weather', bark: 'weather_rain' });
  if (ctx.animalNear) add(1 * t.warmth, { kind: 'animal', bark: 'animal_aww' });
  if (ctx.beggar && !ctx.inVehicle && !ctx.armed) add(2, { kind: 'beg', bark: 'beg', approach: true });
  if (!ctx.inVehicle && !ctx.armed && t.temper > 0.62 && t.boldness > 0.55)
    add((ctx.night ? 0.5 : 0.2) * t.temper * (1 - mood.rapport), { kind: 'trouble', bark: 'trouble', approach: true, hostile: true });
  if (ctx.facing && !ctx.inVehicle) add(0.6 * t.warmth * t.chattiness + 0.3 * mood.rapport, { kind: 'comment', bark: 'comment_player' });
  if (!options_.length) return null;
  let total = 0;
  for (const [w] of options_) total += w;
  let pick = random() * total;
  for (const [w, item] of options_) { pick -= w; if (pick <= 0) return item; }
  return options_[options_.length - 1][1];
}
