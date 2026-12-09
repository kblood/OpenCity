import { resolveKey } from './navigation/settings.js';
import { installTestPointerLock } from './test-pointer-lock.js';

installTestPointerLock();

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'Space']);
const DRIVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
  'KeyR', 'KeyC', 'Space']);

export function createDesktopInput({ canvas, button, wake, onQuality, onAction, onStatus, onGesture, onClear, preferences, onPause, onKeyboard }) {
  const keys = new Set();
  const events = new AbortController();
  const options = { signal: events.signal };
  let enabled = true;
  let pad = {}, wasPadActive = false;
  let hadLock = false;
  const codeOf = event => resolveKey(event.code, preferences.bindings);
  let driving = false;
  let sprintAllowed = () => true; // B10: the business kit's stamina can stop a sprint
  let message = '';
  let dx = 0;
  let dy = 0;
  let jump = false;
  let aiming = false;
  let firing = false;
  let pressed = false;
  const locked = () => document.pointerLockElement === canvas;

  function clear() {
    keys.clear();
    pad = {};
    dx = dy = 0;
    jump = false;
    aiming = firing = pressed = false;
    onClear?.();
  }

  function status() {
    onStatus({ locked: document.pointerLockElement === canvas, enabled, message });
    wake();
  }

  function lock() {
    onGesture?.();
    if (!enabled || document.pointerLockElement === canvas) return;
    message = '';
    const rejected = () => {
      message = 'Mouse capture unavailable. Click to retry.';
      status();
    };
    try { canvas.requestPointerLock()?.catch(rejected); }
    catch { rejected(); }
  }

  button.addEventListener('click', lock, options);
  canvas.addEventListener('click', lock, options);
  document.addEventListener('pointerlockchange', () => {
    const hasLock = locked();
    if (!hasLock) clear();
    if (hadLock && !hasLock && enabled && document.hasFocus() && !document.hidden) onPause();
    hadLock = hasLock;
    status();
  }, options);
  document.addEventListener('pointerlockerror', () => {
    message = 'Mouse capture unavailable. Click to retry.';
    status();
  }, options);
  window.addEventListener('blur', () => { clear(); wake(); }, options);
  document.addEventListener('contextmenu', event => {
    if (locked() || event.target === canvas) event.preventDefault();
  }, options);
  document.addEventListener('mousedown', event => {
    if (!locked() || !enabled || driving) return;
    if (event.button === 2) aiming = true;
    else if (event.button === 0) pressed = firing = true;
    else return;
    onGesture?.();
    wake();
  }, options);
  document.addEventListener('mouseup', event => {
    if (event.button === 2) aiming = firing = pressed = false;
    else if (event.button === 0) firing = false;
    else return;
    wake();
  }, options);
  document.addEventListener('wheel', event => {
    if (!locked() || !enabled || driving || !event.deltaY) return;
    event.preventDefault();
    onAction('SwitchWeapon');
  }, { ...options, passive: false });
  document.addEventListener('mousemove', event => {
    if (!enabled || document.pointerLockElement !== canvas) return;
    if (event.movementX || event.movementY) onKeyboard();
    dx += event.movementX;
    dy += event.movementY;
    wake();
  }, options);
  window.addEventListener('keydown', event => {
    if (!enabled || event.target?.closest?.('dialog')) return;
    if (event.code === 'Escape' && !event.repeat) {
      event.preventDefault();
      onPause();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    onKeyboard();
    const code = codeOf(event);
    if (code === 'KeyQ' && !event.repeat) onQuality();
    if (['KeyE', 'KeyF', 'KeyG', 'KeyJ', 'KeyO', 'KeyK', 'KeyL', 'KeyT', 'KeyX', 'KeyH', 'KeyM', 'KeyY', 'KeyV', 'KeyZ', 'Digit4', 'Digit5', 'Digit6', 'Digit7'].includes(code)) {
      // F is also read as held: holding it in a moving car bails out (B1)
      if (code === 'KeyF') keys.add(code);
      if (!event.repeat) onAction(code, event.shiftKey);
      return;
    }
    // V1: in a seat (a car or a ride), 1-3 still reach the talk choices; combat ignores them while driving.
    if (driving && ['Digit1', 'Digit2', 'Digit3'].includes(code)) {
      if (!event.repeat) onAction(code);
      return;
    }
    // In a car, the sidestep and melee-target keys tune the radio (previous and next station); B switches a bus to the driver's view.
    if (driving && (code === 'Comma' || code === 'Period' || code === 'KeyB')) {
      if (!event.repeat) onAction(code);
      return;
    }
    if (!driving && enabled && ['Digit1', 'Digit2', 'Digit3', 'KeyR', 'KeyB', 'KeyN', 'KeyI', 'KeyC', 'Comma', 'Period'].includes(code)) {
      if (code === 'KeyC') keys.add(code); // C15: C is also held: it dives while swimming
      if (!event.repeat) onAction(code);
      return;
    }
    if (driving ? !DRIVE_KEYS.has(code) : !enabled || !KEYS.has(code) ||
        event.target === button && event.code === 'Space') return;
    event.preventDefault();
    keys.add(code);
    if (!driving && code === 'Space' && !event.repeat) jump = true;
    wake();
  }, options);
  window.addEventListener('keyup', event => {
    if (keys.delete(codeOf(event))) wake();
  }, options);

  return {
    updateGamepad(x, y, state) {
      if (!enabled || document.hidden) return;
      pad = state;
      dx += x;
      dy += y;
      jump ||= !driving && state.jump;
      pressed ||= !driving && state.shot;
      if (x || y || state.x || state.y || state.throttle || state.brake || state.jump ||
          state.handbrake || state.back || state.aim || state.fire || wasPadActive) wake();
      wasPadActive = Boolean(state.x || state.y || state.throttle || state.brake || state.back || state.handbrake);
    },
    drivingControls() {
      return {
        forward: keys.has('KeyW') || keys.has('ArrowUp') || pad.throttle > .13,
        brake: keys.has('KeyS') || keys.has('ArrowDown') || pad.brake > .13,
        steer: Number(keys.has('KeyA') || keys.has('ArrowLeft')) - Number(keys.has('KeyD') || keys.has('ArrowRight')) - (pad.x || 0),
        reverse: keys.has('KeyR'), handbrake: keys.has('Space') || pad.handbrake,
      };
    },
    get lookBack() { return enabled && (keys.has('KeyC') || pad.back); },
    /** A key is held now (the bail-out hold on F). */
    held(code) { return enabled && keys.has(code); },
    get locked() { return locked(); },
    get aiming() { return enabled && (aiming || pad.aim); },
    get firing() { return enabled && (firing || pad.fire); },
    takeFire() { const value = pressed; pressed = false; return value; },
    setDriving(value) { driving = value; clear(); },
    get forward() { return Number(keys.has('KeyW')) - Number(keys.has('KeyS')) - (pad.y || 0); },
    get side() { return Number(keys.has('KeyD')) - Number(keys.has('KeyA')) + (pad.x || 0); },
    get sprint() { return sprintAllowed() && (keys.has('ShiftLeft') || keys.has('ShiftRight') || pad.sprint); },
    /** B10: `allowed()` returns false when the player is too tired to sprint. */
    setSprintGate(allowed) { sprintAllowed = allowed ?? (() => true); },
    takeJump() { const pressed = jump; jump = false; return pressed; },
    takeLook(out) { out.set(dx * preferences.sensitivity, dy * preferences.sensitivity * (preferences.invertY ? -1 : 1)); dx = dy = 0; },
    capture: lock,
    clear,
    setEnabled(value) {
      enabled = Boolean(value);
      clear();
      if (!enabled && document.pointerLockElement === canvas) document.exitPointerLock();
      status();
    },
    dispose() {
      events.abort();
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      clear();
    },
  };
}
