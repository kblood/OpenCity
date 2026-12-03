const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'Space']);
const DRIVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
  'KeyR', 'KeyC', 'Space']);

export function createDesktopInput({ canvas, button, wake, onQuality, onAction, onStatus, onGesture, onClear }) {
  const keys = new Set();
  const events = new AbortController();
  const options = { signal: events.signal };
  let enabled = true;
  let driving = false;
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
    if (document.pointerLockElement !== canvas) clear();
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
    else if (event.button === 0 && aiming) pressed = firing = true;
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
    dx += event.movementX;
    dy += event.movementY;
    wake();
  }, options);
  window.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'KeyQ' && !event.repeat) onQuality();
    if (['KeyE', 'KeyF', 'KeyG', 'KeyK', 'KeyL', 'KeyT', 'KeyX', 'KeyH', 'KeyM'].includes(event.code)) {
      if (!event.repeat) onAction(event.code, event.shiftKey);
      return;
    }
    if (!driving && enabled && ['Digit1', 'Digit2', 'KeyR', 'KeyB'].includes(event.code)) {
      if (!event.repeat) onAction(event.code);
      return;
    }
    if (driving ? !DRIVE_KEYS.has(event.code) : !enabled || !KEYS.has(event.code) ||
        event.target === button && event.code === 'Space') return;
    event.preventDefault();
    keys.add(event.code);
    if (!driving && event.code === 'Space' && !event.repeat) jump = true;
    wake();
  }, options);
  window.addEventListener('keyup', event => {
    if (keys.delete(event.code)) wake();
  }, options);

  return {
    drivingControls() {
      return {
        forward: keys.has('KeyW') || keys.has('ArrowUp'),
        brake: keys.has('KeyS') || keys.has('ArrowDown'),
        steer: Number(keys.has('KeyA') || keys.has('ArrowLeft')) - Number(keys.has('KeyD') || keys.has('ArrowRight')),
        reverse: keys.has('KeyR'), handbrake: keys.has('Space'),
      };
    },
    get lookBack() { return enabled && keys.has('KeyC'); },
    get locked() { return locked(); },
    get aiming() { return aiming; },
    get firing() { return firing; },
    takeFire() { const value = pressed; pressed = false; return value; },
    setDriving(value) { driving = value; clear(); },
    get forward() { return Number(keys.has('KeyW')) - Number(keys.has('KeyS')); },
    get side() { return Number(keys.has('KeyD')) - Number(keys.has('KeyA')); },
    get sprint() { return keys.has('ShiftLeft') || keys.has('ShiftRight'); },
    takeJump() { const pressed = jump; jump = false; return pressed; },
    takeLook(out) { out.set(dx, dy); dx = dy = 0; },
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
