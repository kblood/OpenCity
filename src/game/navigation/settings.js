export const actions = {
  KeyW: 'Forward', KeyS: 'Back / brake', KeyA: 'Left', KeyD: 'Right',
  Space: 'Jump / handbrake', ShiftLeft: 'Sprint', KeyF: 'Enter / exit vehicle',
  KeyE: 'Vehicle panel / feed or pet an animal', KeyC: 'Takedown / look back', KeyR: 'Reload / reverse',
  KeyH: 'Horn', KeyB: 'Switch fire mode', KeyG: 'Recover vehicle',
  KeyN: 'Kick', Comma: 'Sidestep / previous radio station', KeyI: 'Pistol-whip', Period: 'Switch melee target / next radio station', Digit3: 'Fists',
  KeyO: 'Phone', KeyJ: 'Mission / shop / safehouse',
  KeyV: 'Crash replay', KeyZ: 'Photo mode',
  Digit4: 'Greet / call out', Digit5: 'Compliment', Digit6: 'Insult / yell', Digit7: 'Talk to someone / end the talk',
};

const storageKey = 'opencity.settings';
const defaults = {
  quality: 'AUTO', sensitivity: 1, invertY: false, fov: 59, shake: true,
  reducedMotion: false, subtitles: true, hudScale: 1, accessibleColors: false, bindings: {},
};

export function loadSettings() {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(storageKey)) }; }
  catch { return { ...defaults }; }
}

export function saveSettings(settings) {
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); }
  catch { /* The session still retains its settings. */ }
}

export function resolveKey(code, bindings) {
  return Object.keys(actions).find(action => (bindings[action] ?? action) === code)
    ?? (code in actions ? null : code);
}

export function keyLabel(code) {
  return ({ Comma: ',', Period: '.' })[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Shift(Left|Right)$/, 'Shift');
}
