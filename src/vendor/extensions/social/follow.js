// GameSystems social extension: noticing that someone is following you.
//
// The follower counts as following while they are behind the person (inside `behindHalfAngle` of the person's back),
// between minDistance and maxDistance, and keeping pace (moving, or still while the person is still). A follow that began while
// the person walked carries on through their stops at the full range; near someone who has been standing still all along, only
// lurking within `lurkDistance` counts, so a bystander waiting near a bus queue or a bench is not following anyone. Following time
// builds `score` (faster when close); anything else lets it decay. Phases, each reported once:
//   glance  (score >= glanceAt)  look back over the shoulder
//   uneasy  (score >= uneasyAt)  a suspicious remark and a faster walk
//   react   (score >= reactAt)   by temperament: confront, flee, or call the police
// After `react` the tracker rests for `cooldown` s. On foot only by default; a car crawling behind counts too when
// `vehicles` is true.
export const FOLLOW_DEFAULTS = Object.freeze({
  minDistance: 1.5, maxDistance: 14, behindHalfAngle: 70, glanceAt: 4, uneasyAt: 9, reactAt: 16, decay: 0.8,
  cooldown: 30, vehicles: true, maxFollowerSpeed: 7, lurkDistance: 4.5,
});

export function createFollowTracker(options = {}) {
  return { cfg: { ...FOLLOW_DEFAULTS, ...options }, score: 0, phase: 'calm', rest: 0, followedFor: 0, trailing: false };
}

/**
 * person: { x, z, yaw, speed }; follower: { x, z, speed, inVehicle }; temperament for the react choice.
 * Returns null or { phase: 'glance' | 'uneasy' | 'react', action?: 'confront' | 'flee' | 'call_police', bark? }.
 */
export function updateFollow(tracker, person, follower, dt, temperament = null, random = Math.random) {
  const c = tracker.cfg;
  if (tracker.rest > 0) { tracker.rest -= dt; return null; }
  const dx = follower.x - person.x, dz = follower.z - person.z, d = Math.hypot(dx, dz);
  // Behind: the direction to the follower points against the person's forward.
  const back = d < 1e-6 ? 1 : -(dx * Math.sin(person.yaw) + dz * Math.cos(person.yaw)) / d;
  const behind = back > Math.cos(c.behindHalfAngle * Math.PI / 180);
  const pacing = person.speed > 0.3 ? follower.speed > 0.25 && follower.speed < c.maxFollowerSpeed : follower.speed < 1.2;
  const range = person.speed <= 0.3 && !tracker.trailing ? c.lurkDistance : c.maxDistance;
  const eligible = (!follower.inVehicle || c.vehicles) && d >= c.minDistance && d <= range && behind && pacing;
  if (eligible) {
    if (person.speed > 0.3) tracker.trailing = true;
    const closeness = 1 + 0.8 * (1 - (d - c.minDistance) / (c.maxDistance - c.minDistance));
    tracker.score += dt * closeness;
    tracker.followedFor += dt;
  } else {
    tracker.score = Math.max(0, tracker.score - dt * c.decay);
    if (!tracker.score) { tracker.followedFor = 0; tracker.trailing = false; }
  }
  const previous = tracker.phase;
  const next = tracker.score >= c.reactAt ? 'react' : tracker.score >= c.uneasyAt ? 'uneasy' : tracker.score >= c.glanceAt ? 'glance' : 'calm';
  if (next === previous || rank(next) < rank(previous)) {
    if (next === 'calm' && previous !== 'calm' && tracker.score === 0) tracker.phase = 'calm';
    return null;
  }
  tracker.phase = next;
  if (next === 'glance') return { phase: 'glance' };
  if (next === 'uneasy') return { phase: 'uneasy', bark: 'following_suspicion' };
  tracker.rest = c.cooldown;
  tracker.score = 0;
  tracker.trailing = false;
  tracker.phase = 'calm';
  const t = temperament ?? { boldness: 0.5, nerves: 0.5, temper: 0.5 };
  const r = random();
  let action;
  if (t.boldness > 0.6 && t.boldness >= t.nerves) action = r < 0.75 ? 'confront' : 'call_police';
  else if (t.nerves > 0.6) action = r < 0.6 ? 'flee' : 'call_police';
  else action = r < 0.4 ? 'call_police' : r < 0.7 ? 'confront' : 'flee';
  const bark = action === 'confront' ? (t.temper > 0.6 ? 'threaten' : 'mind_your_business') : action === 'flee' ? 'flee' : 'call_police';
  return { phase: 'react', action, bark };
}

const rank = phase => phase === 'calm' ? 0 : phase === 'glance' ? 1 : phase === 'uneasy' ? 2 : 3;
