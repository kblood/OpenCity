export const CARJACK_SPEED = 2.2;
export const CARJACK_STOPPED = 0.48;

export function createCarjack({ opened = () => {}, unlock = () => {}, eject = () => {}, takeSeat = () => true,
  cancel = () => {} } = {}) {
  let action = null;
  function abort() {
    if (!action) return false;
    const pending = action;
    action = null;
    cancel(pending);
    return true;
  }
  return {
    begin({ id, door, occupied, locked, speed }) {
      if (action || (!occupied && !locked) || Math.abs(speed) > CARJACK_SPEED) return false;
      action = { id, door, occupied, phase: locked ? 'breaking-in' : 'stopping', elapsed: 0, total: 0 };
      return true;
    },
    tick(dt, { speed, valid = true }) {
      if (!action) return false;
      if (!valid || (action.total += dt) > 4) return abort();
      action.elapsed += dt;
      if (action.phase === 'breaking-in') {
        if (action.elapsed < 0.72) return false;
        unlock(action);
        action.phase = 'stopping';
      }
      if (action.phase === 'stopping') {
        if (Math.abs(speed) > CARJACK_STOPPED) return false;
        opened(action);
        action.phase = 'opening';
        action.elapsed = 0;
      }
      if (action.phase !== 'opening' || action.elapsed < (action.occupied ? 0.43 : 0.22)) return false;
      const pending = action;
      action = null;
      if (pending.occupied) eject(pending);
      if (!takeSeat(pending)) { cancel(pending); return false; }
      return true;
    },
    abort,
    clear() { action = null; },
    get state() { return action && { ...action }; },
  };
}
