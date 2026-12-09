// On-foot speeds of the player (m/s). player.js moves the capsule with them; B11 (vehicles/moving-transfer.js) derives
// how fast a car may roll and still be caught on foot, and when leaving one is a step or a dive.
export const WALK_SPEED = 1.95;
export const RUN_SPEED = 4.55; // sprint (Shift)
// The on-foot animator plays the run clip above this ground speed.
export const RUN_GAIT = 2.65;
