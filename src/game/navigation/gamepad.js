export function createGamepad({ signal, onInput, onChange, onAction, onPause, onMenu }) {
  let index, raf, previous = [], last;
  let using = false;
  const axis = value => Math.abs(value ?? 0) > .16 ? value : 0;
  const state = {};
  function mode(value) {
    if (using === value) return;
    using = value;
    onChange(value);
  }
  function poll(now) {
    const pad = navigator.getGamepads?.()[index];
    if (!pad || signal.aborted) return;
    const dt = Math.min(32, now - (last ?? now));
    last = now;
    const buttons = pad.buttons.map(button => button.pressed);
    const tap = i => buttons[i] && !previous[i];
    const [x, y, rx, ry] = [0, 1, 2, 3].map(i => axis(pad.axes[i]));
    Object.assign(state, {
      x, y, aim: buttons[6], fire: buttons[7], shot: tap(7),
      throttle: pad.buttons[7]?.value ?? 0, brake: pad.buttons[6]?.value ?? 0,
      sprint: buttons[10], handbrake: buttons[0], jump: tap(0), back: buttons[11],
    });
    if (x || y || rx || ry || buttons.some(Boolean)) mode(true);
    if (tap(9)) onPause();
    else if (!onMenu({ up: tap(12), down: tap(13), left: tap(14), right: tap(15),
      accept: tap(0), back: tap(1), clear: tap(2), panX: x, panY: y, zoom: ry, dt })) {
      // V1: the D-pad talks (up starts; while talking up/down pick, right says it, left ends).
      for (const [i, action] of [[2, 'KeyF'], [3, 'KeyR'], [4, 'SwitchWeapon'], [5, 'KeyE'], [12, 'DpadUp'], [13, 'DpadDown'], [14, 'DpadLeft'], [15, 'DpadRight']]) {
        if (tap(i) && !(i === 4 && buttons[2])) onAction(action, i === 2 && buttons[4]);
      }
      onInput(rx * dt * .34, ry * dt * .34, state);
    }
    previous = buttons;
    raf = requestAnimationFrame(poll);
  }
  function connect(pad) {
    if (index !== undefined || pad.mapping !== 'standard') return;
    index = pad.index;
    raf = requestAnimationFrame(poll);
  }
  window.addEventListener('gamepadconnected', event => connect(event.gamepad), { signal });
  window.addEventListener('gamepaddisconnected', event => {
    if (event.gamepad.index !== index) return;
    cancelAnimationFrame(raf);
    index = last = undefined;
    previous = [];
    mode(false);
    for (const key of Object.keys(state)) delete state[key];
    onInput(0, 0, state);
  }, { signal });
  for (const pad of navigator.getGamepads?.() ?? []) if (pad) connect(pad);
  signal.addEventListener('abort', () => cancelAnimationFrame(raf), { once: true });
  return { keyboard: () => mode(false), get using() { return using; } };
}
