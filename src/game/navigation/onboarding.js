// OpenCity's onboarding, mounted on the GameSystems onboarding extension: the controls sheet (F1 or Tab, and the pause menu's
// Controls page), the context hint bar along the bottom, the "[F] Steal car" prompt beside a car, and the first-run tips.
// The words live in controls.js; this file decides when each is shown.
import {
  createControlsSheet, createHintCard, createHintSequence, createKeyRow, createPrompt, sectionCards,
} from '../../vendor/extensions/onboarding/index.js';
import {
  GAMEPAD_NOTE, HELP_KEYS, SKIP_TIPS_KEY, controlSections, firstRunTips, hintBar, vehiclePrompt,
} from './controls.js';

const TIPS_STORAGE = 'opencity.tips';

// Gamepad glyphs for the hint bar and the car prompt.
function padBar({ mode, armed }) {
  if (mode === 'driver') return [
    { keys: ['RT', 'LT'], joiner: ' / ', action: 'Gas / brake' }, { keys: ['LS'], action: 'Steer' }, { keys: ['A'], action: 'Handbrake' },
    { keys: ['RS'], action: 'Look back' }, { keys: ['X'], action: 'Get out' }, { keys: ['Menu'], action: 'Pause' },
  ];
  if (mode === 'passenger') return [{ keys: ['X'], action: 'Get out' }, { keys: ['Menu'], action: 'Pause' }];
  if (mode === 'rider') return [
    { keys: ['RB'], action: 'Next stop' }, { keys: ['X'], action: 'Get off at the stop' }, { keys: ['RS'], action: 'Look around' },
    { keys: ['Menu'], action: 'Pause' },
  ];
  return [
    { keys: ['LS'], action: 'Move' }, { keys: ['A'], action: 'Jump' },
    armed ? { keys: ['LT', 'RT'], joiner: ' / ', action: 'Aim / fire' } : { keys: ['LT', 'RT'], joiner: ' / ', action: 'Block / punch' },
    ...(armed ? [{ keys: ['Y'], action: 'Reload' }] : []), { keys: ['LB'], action: 'Weapons' }, { keys: ['Menu'], action: 'Pause' },
  ];
}

/**
 * parent: the HUD root (#game). bar: the hint bar element. prompt: the car prompt element (#vehicle-prompt).
 * preferences: settings with .bindings. pause(paused): pause gameplay. gamepad(): true while the gamepad is in use.
 * tips: false turns the first-run tips off (test pages), storage: where "tips finished" is kept.
 */
export function mountOnboarding({ parent, bar, prompt, preferences, pause, gamepad = () => false, tips = true,
  storage = globalThis.localStorage ?? null, document = globalThis.document }) {
  const bindings = () => preferences.bindings ?? {};
  const row = createKeyRow(bar, { itemClass: 'hint-item' });
  const carPrompt = createPrompt(prompt);
  const sheet = createControlsSheet({
    document, parent: document.body, title: 'Controls',
    intro: 'Everything you can do. Keys follow your remapping (Esc › Controls).',
    sections: controlSections(bindings()), footer: GAMEPAD_NOTE,
    closeKeys: [...HELP_KEYS, 'Escape'],
    className: 'onboarding-sheet controls-sheet',
    onOpen() { pausedBySheet = true; pause(true); },
    onClose() { if (pausedBySheet) { pausedBySheet = false; pause(false); } },
  });
  let pausedBySheet = false;
  const card = createHintCard({ document, parent, footer: [
    { keys: [HELP_KEYS[0]], action: 'all controls' }, { keys: [SKIP_TIPS_KEY], action: 'skip tips' },
  ] });
  let sequence = makeSequence();
  const walked = { x: null, z: null, metres: 0 };
  const flags = { sprinted: false, radioChanged: false, aimed: false };

  function makeSequence() {
    return createHintSequence({ steps: firstRunTips(bindings()), storage, key: TIPS_STORAGE, enabled: tips });
  }

  function onKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (HELP_KEYS.includes(event.code) && !event.repeat) {
      // F1 opens the browser's help and Tab moves focus: both are the game's here, unless a menu or text field has focus.
      if (sheet.open || event.target?.closest?.('dialog, input, select, textarea')) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      sheet.show();
      return;
    }
    if (event.code === SKIP_TIPS_KEY && !card.element.hidden && !event.repeat && !event.target?.closest?.('dialog, input, select, textarea')) {
      event.preventDefault();
      sequence.skip();
      card.show(null);
    }
  }
  const events = new AbortController();
  document.defaultView.addEventListener('keydown', onKey, { signal: events.signal, capture: true });

  return {
    sheet,
    /** Section cards for the pause menu's Controls page (same list as the sheet). */
    cards: () => sectionCards(document, controlSections(bindings())),
    /** Bindings or the gamepad changed: rebuild the words. */
    invalidate() {
      sheet.setSections(controlSections(bindings()));
    },
    restartTips() {
      sequence.restart();
      Object.assign(walked, { x: null, z: null, metres: 0 });
      Object.assign(flags, { sprinted: false, radioChanged: false, aimed: false });
    },
    /** The player turned the radio (for the radio tip). */
    radioChanged() { flags.radioChanged = true; },
    /**
     * Once per rendered frame. state: { mode: 'foot' | 'driver' | 'passenger' | 'rider', armed, nearby and passenger (vehicles.hud()),
     * hidePrompt, position: {x, z}, sprinting, speed, aiming, playing (pointer locked or gamepad, not paused) }.
     */
    update(now, state) {
      const pad = gamepad();
      row.set(pad ? padBar(state) : hintBar(bindings(), state));
      const car = state.hidePrompt ? null : vehiclePrompt(bindings(), state.nearby, state.passenger, { rideKeys: pad ? 'LB + X' : null });
      carPrompt.set(car && pad ? { ...car, keys: ['X'] } : car);
      if (car) prompt.dataset.action = state.nearby;
      else delete prompt.dataset.action;
      if (sequence.finished) { if (!card.element.hidden) card.show(null); return; }
      if (!state.playing) { card.show(null); return; }
      if (state.mode === 'foot' && state.position) {
        if (walked.x !== null) walked.metres += Math.min(2, Math.hypot(state.position.x - walked.x, state.position.z - walked.z));
        walked.x = state.position.x;
        walked.z = state.position.z;
      }
      flags.sprinted ||= Boolean(state.sprinting);
      flags.aimed ||= Boolean(state.aiming);
      const step = sequence.update({
        moved: walked.metres, sprinted: flags.sprinted, driving: state.mode === 'driver', speed: state.speed ?? 0,
        radioChanged: flags.radioChanged, aimed: flags.aimed,
      }, now);
      card.show(step, sequence.index, sequence.total);
    },
    dispose() {
      events.abort();
      sheet.dispose();
      card.dispose();
    },
  };
}
