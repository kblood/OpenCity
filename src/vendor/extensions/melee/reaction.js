import { createHitReaction, resolveHitReactConfig } from '../hitreact/index.js';

export const MELEE_REACTION = Object.freeze({
  stability: Object.freeze({ destabilizedAt: 1.75, downAt: 3.2, decay: 1.7 }),
  downed: Object.freeze({ drop: .66, pitch: 1.32 }),
});

/** Kinematic stagger, collapse and get-up for hosts without a character hitreact binding. */
export function createMeleeReaction(overrides) {
  return createHitReaction(resolveHitReactConfig(MELEE_REACTION, overrides));
}
