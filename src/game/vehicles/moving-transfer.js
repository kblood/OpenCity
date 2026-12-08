// B11: getting into and out of MOVING cars. Every threshold comes from the player's own on-foot speeds
// (player-speeds.js), so a faster or slower player changes them all together:
//   catch     a car can be boarded while the player can keep up with it: up to sprint speed, plus MATCH_TOLERANCE
//             because the grab and the leap close the last few tenths of a metre per second (5.0 m/s, 18 km/h)
//   step out  up to halfway between walk and sprint (3.25 m/s, 11.7 km/h) the player steps off and keeps running
//   dive      faster than that the player jumps clear, tumbles and rolls; below sprint speed a dive costs nothing
//             (the body runs it off), above it the damage grows with the square of the excess speed (the energy)
import { RUN_SPEED, WALK_SPEED } from '../player-speeds.js';

export const MATCH_TOLERANCE = 0.1;
export const ENTER_MAX = RUN_SPEED * (1 + MATCH_TOLERANCE);
/** A car that speeds past this during the run-up has got away; the seat may still be claimed up to it (the door is
 *  already in the player's hand). */
export const ESCAPE_SPEED = ENTER_MAX * (1 + MATCH_TOLERANCE);
/** At or below this the car counts as stopped (interaction.js `stopped`): the ordinary walk-up entry and exit. */
export const STOPPED_SPEED = 0.5;
export const STEP_OUT_MAX = (WALK_SPEED + RUN_SPEED) / 2;
/** A step-out leaves the car with half a walking pace sideways, away from the door, so the car rolls on clear of the
 *  player's legs. */
export const STEP_AWAY = WALK_SPEED / 2;
/** Damage per (m/s)^2 above sprint speed, and the most one dive costs. */
export const DIVE_DAMAGE_K = 0.35;
export const DIVE_DAMAGE_MAX = 80;
/** A carjacked driver who floors it to shake the attacker off (B11: about one in three). */
export const SHAKE_CHANCE = 0.35;

const kmh = mps => mps * 3.6;

/** Health lost diving out at `speed` m/s (0 up to sprint speed). */
export function diveDamage(speed) {
  const over = Math.max(0, Math.abs(speed) - RUN_SPEED);
  return Math.min(DIVE_DAMAGE_MAX, Math.round(DIVE_DAMAGE_K * over * over));
}

/** How the player leaves a car moving at `speed` m/s: 'exit' (stopped), 'step' (step out and run on) or 'dive'. */
export function exitChoice(speed) {
  const v = Math.abs(speed);
  return v <= STOPPED_SPEED ? 'exit' : v <= STEP_OUT_MAX ? 'step' : 'dive';
}

/** How the player boards a car moving at `speed` m/s: 'stopped', 'walk', 'run' (sprint alongside) or 'too-fast'. */
export function entryChoice(speed) {
  const v = Math.abs(speed);
  return v <= STOPPED_SPEED ? 'stopped' : v <= WALK_SPEED ? 'walk' : v <= ENTER_MAX ? 'run' : 'too-fast';
}

/** The thresholds with their km/h values (HUD, debug and the B11 report). */
export const THRESHOLDS = Object.freeze({
  enterMax: { mps: ENTER_MAX, kmh: kmh(ENTER_MAX) },
  stepOutMax: { mps: STEP_OUT_MAX, kmh: kmh(STEP_OUT_MAX) },
  stopped: { mps: STOPPED_SPEED, kmh: kmh(STOPPED_SPEED) },
  diveSafe: { mps: RUN_SPEED, kmh: kmh(RUN_SPEED) },
});
