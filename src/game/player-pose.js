// While a vehicle owns the avatar (animated entry, the seated loop, exit, bail, carjack, extraction) the on-foot capsule stays suspended
// at the door it started from. Anything that asks "where is the player" through `player.getPose()` — the save file, the exit prompt,
// the overturned-car search, the carjack range check — must get the avatar's place in the car instead of that frozen door spot.
//
// `body` is the capsule's pose (feet-level position, velocity, yaw, ...). `rider` is the avatar's world position while a vehicle action
// draws it (null otherwise) and `seat` is the occupied seat's world position (null when nobody sits in a car).
const AT_REST = Object.freeze([0, 0, 0]);

export function resolvePlayerPose(body, { seated = false, rider = null, seat = null } = {}) {
  if (!seated) return body;
  const position = rider ?? seat ?? body.position;
  // A passenger of a moving car is not walking: no stride, no footsteps, no melee, and no leftover run velocity from the walk up.
  return { ...body, position: [position[0], position[1], position[2]], velocity: [...AT_REST], grounded: false, gait: 'idle' };
}
