// Automated browsers (puppeteer sets navigator.webdriver) get an emulated pointer lock. Headless Chrome on Windows
// still calls ClipCursor for a real lock, which traps the desktop user's real mouse inside the hidden test window's
// rectangle (top-left of the screen) every time a smoke test clicks the canvas. The emulation keeps the same
// observable API: document.pointerLockElement, pointerlockchange and exitPointerLock().
export function installTestPointerLock(doc = globalThis.document, nav = globalThis.navigator) {
  if (!doc || !nav?.webdriver || doc.__opencityFakePointerLock) return false;
  let element = null;
  const change = () => doc.dispatchEvent(new Event('pointerlockchange'));
  Object.defineProperty(doc, 'pointerLockElement', { configurable: true, get: () => element });
  doc.exitPointerLock = () => {
    if (!element) return;
    element = null;
    queueMicrotask(change);
  };
  Element.prototype.requestPointerLock = function requestPointerLock() {
    if (element !== this) {
      element = this;
      queueMicrotask(change);
    }
    return Promise.resolve();
  };
  // A real lock is released by Escape (the pause menu relies on that); mirror it.
  doc.addEventListener('keydown', event => { if (event.code === 'Escape') doc.exitPointerLock(); }, true);
  doc.__opencityFakePointerLock = true;
  return true;
}
