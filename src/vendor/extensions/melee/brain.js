import { MOVES } from './controller.js';

/** Spacing and delayed reads inspired by BladeArena's intent brain. All timings and moves are original. */
export function createFightBrain(random, { aggression = .6, guardChance = .46 } = {}) {
  let next = 0, attackAt = 0, seen = null, readAt = 0, guardUntil = 0;
  let side = random() < .5 ? -1 : 1, turnAt = 0;
  return function think(now, { distance, stamina, busy, opponent, canAttack }) {
    if (now < next) return null;
    next = now + .045;
    if (now >= turnAt) {
      side = random() < .5 ? -1 : 1;
      turnAt = now + .75 + random() * .8;
    }
    if (opponent?.id !== seen) {
      seen = opponent?.id;
      readAt = now + .062 + random() * .14;
    }
    const intent = { advance: 0, side: 0, guard: false, move: null };
    if (busy) return intent;
    if (opponent && now >= readAt && readAt !== Infinity && distance < 1.75) {
      readAt = Infinity;
      const roll = random();
      if (roll < guardChance && stamina > 24) guardUntil = now + .25 + random() * .18;
      else if (roll > .89 && stamina > 35) {
        intent.move = 'dodge';
        intent.side = side;
        return intent;
      }
    }
    if (now < guardUntil) { intent.guard = true; return intent; }
    intent.advance = distance > 1.17 ? 1.95 : distance > 1.03 ? .68 : distance < .82 ? -.78 : 0;
    intent.side = distance < 1.6 ? .53 * side : 0;
    if (canAttack && now >= attackAt && distance < 1.38 && stamina >= MOVES.jab.cost) {
      const roll = random();
      const move = distance > 1.18 ? 'kick' : roll < .54 ? 'jab' : roll < .86 ? 'cross' : 'hook';
      if (distance <= MOVES[move].reach && stamina >= MOVES[move].cost) {
        intent.move = move;
        attackAt = now + .76 + random() * (.95 - .45 * aggression);
      }
    }
    return intent;
  };
}
