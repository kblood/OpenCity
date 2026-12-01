const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'Space']);
const DRIVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight',
  'KeyR', 'KeyC', 'Space']);

export function createDesktopInput({ canvas, button, wake, onQuality, onAction, onStatus }) {
  const keys = new Set();
  const events = new AbortController();
  const options = { signal: events.signal };
  let enabled = true;
  let driving = false;
  let message = '';
  let dx = 0;
  let dy = 0;
  let jump = false;

  function clear() {
    keys.clear();
    dx = dy = 0;
    jump = false;
  }

  function status() {
    onStatus({ locked: document.pointerLockElement === canvas, enabled, message });
    wake();
  }

  function lock() {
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
  document.addEventListener('mousemove', event => {
    if (!enabled || document.pointerLockElement !== canvas) return;
    dx += event.movementX;
    dy += event.movementY;
    wake();
  }, options);
  window.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'KeyQ' && !event.repeat) onQuality();
    if (['KeyF', 'KeyK', 'KeyL'].includes(event.code)) {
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
    get lookBack() { return keys.has('KeyC'); },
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
