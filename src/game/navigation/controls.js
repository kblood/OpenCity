// OpenCity's words for its controls: the full controls sheet (F1 / Tab, and the pause menu's Controls page), the
// context-correct hint bar along the bottom of the screen, the vehicle prompts, and the first-run tips. The onboarding
// extension (GameSystems) draws them; this file only says what they are. Every key goes through the player's bindings, so a
// remapped key shows as remapped.
import { keyLabel } from './settings.js';

export const HELP_KEYS = ['F1', 'Tab'];
export const SKIP_TIPS_KEY = 'Backspace';

/** Key label for an action code after the player's remapping (KeyF -> 'F', or what F was rebound to). */
export function boundKey(bindings, code) {
  return keyLabel(bindings?.[code] ?? code);
}

function keysOf(bindings) {
  const k = code => boundKey(bindings, code);
  return { k, move: [k('KeyW'), k('KeyA'), k('KeyS'), k('KeyD')] };
}

export function controlSections(bindings) {
  const { k, move } = keysOf(bindings);
  return [
    { title: 'On foot', rows: [
      { keys: move, action: 'Walk' },
      { keys: [k('ShiftLeft')], action: 'Sprint (hold)' },
      { keys: [k('Space')], action: 'Jump' },
      { keys: ['Mouse'], action: 'Look around' },
      { keys: [k('KeyJ')], action: 'Use shop, ATM, phone job or safehouse' },
      { keys: [k('KeyO')], action: 'Phone (jobs and contacts)' },
      { keys: [k('KeyH')], action: 'Eat something you carry' },
    ] },
    { title: 'People', rows: [
      { keys: [k('Digit4'), k('Digit5'), k('Digit6')], action: 'Greet / compliment / insult the person in front of you (from a car: call out or yell)' },
      { keys: [k('Digit7')], action: 'Talk to the person in front of you, a clerk at the counter, or a fellow passenger; press again to end it' },
      { keys: ['1', '2', '3', '4', '5', '6'], action: 'While talking: pick what to say (ask the way, news, small talk, flirt, threaten, ask for help)' },
    ], note: 'How people answer depends on who they are, their mood, what they saw you do, a drawn weapon, your wanted level, the time and the weather.' },
    { title: 'Cars', rows: [
      { keys: [k('KeyF')], action: 'Get in a parked car' },
      { keys: [k('KeyF')], action: 'Steal a car: at the driver’s door, F pulls the driver out' },
      { keys: [k('KeyF')], action: 'Sprint alongside a slow car (up to about 18 km/h) to board it or pull its driver out on the move' },
      { keys: ['Shift', k('KeyF')], joiner: ' + ', action: 'Ride as a passenger' },
      { keys: [k('KeyE')], action: 'Open or close a door, hood, trunk or fuel flap' },
      { keys: [k('KeyG')], action: 'Push a tipped car back onto its wheels' },
    ], note: 'Locked cars are broken into with F once they stop. A car faster than a sprint is too fast to catch.' },
    { title: 'Driving', rows: [
      { keys: [k('KeyW')], action: 'Accelerate' },
      { keys: [k('KeyS')], action: 'Brake, then reverse' },
      { keys: [k('KeyA'), k('KeyD')], action: 'Steer' },
      { keys: [k('Space')], action: 'Handbrake' },
      { keys: [k('Comma'), k('Period')], action: 'Radio: previous / next station' },
      { keys: [k('KeyH')], action: 'Horn' },
      { keys: [k('KeyC')], action: 'Look back' },
      { keys: [k('KeyB')], action: 'City bus: view from the driver seat' },
      { keys: [k('KeyF')], action: 'Get out (hold at speed to jump out)' },
    ] },
    { title: 'Bus and metro', rows: [
      { keys: [k('KeyF')], action: 'Board the bus or train at a stop or platform (pays the fare); F again gets off at a stop' },
      { keys: [k('KeyE')], action: 'Riding: skip to the next stop' },
      { keys: [k('KeyF')], action: 'At a station gate: take the lift to the platform' },
      { keys: [k('KeyJ')], action: 'At a stop or platform: drive a bus or train shift (J again ends it)' },
    ] },
    { title: 'Fighting', rows: [
      { keys: ['LMB'], action: 'Punch, or fire a weapon' },
      { keys: ['RMB'], action: 'Block, or aim a weapon' },
      { keys: [k('Digit1'), k('Digit2'), k('Digit3')],
        action: 'Sidearm / long gun / fists (press again: the next one you own; 3 walks melee weapons and grenades; or mouse wheel)' },
      { keys: [k('KeyT')], action: 'Laser or weapon light, while aiming' },
      { keys: [k('KeyR')], action: 'Reload' },
      { keys: [k('KeyB')], action: 'Switch fire mode' },
      { keys: [k('KeyN')], action: 'Kick' },
      { keys: [k('KeyC')], action: 'Takedown from behind' },
      { keys: [k('KeyI')], action: 'Pistol-whip' },
      { keys: [k('Comma'), k('Period')], action: 'Sidestep / next target' },
      { keys: ['U'], action: 'Rob: aim at a clerk or a passer-by, U to hurry' },
    ] },
    { title: 'Game', rows: [
      { keys: ['Esc'], action: 'Pause, map, settings, key remapping' },
      { keys: HELP_KEYS, joiner: ' / ', action: 'This controls list' },
      { keys: [k('KeyV')], action: 'Crash replay' },
      { keys: [k('KeyZ')], action: 'Photo mode' },
      { keys: ['K', 'L'], action: 'Quick save / quick load' },
      { keys: ['M'], action: 'Mute sound' },
      { keys: ['Q'], action: 'Change graphics quality' },
    ] },
  ];
}

export const GAMEPAD_NOTE = 'Gamepad: left stick moves or steers, right stick looks, LT aims or brakes, RT fires or accelerates, '
  + 'A jumps or handbrakes, X gets in or out (hold LB with X to ride as a passenger), Y reloads, LB switches weapon, '
  + 'RB opens vehicle doors and panels, D-pad up talks to someone (up / down pick, right says it, left ends the talk), Menu pauses.';

/**
 * The hint bar under the HUD, for what the player is doing right now: on foot (fists or a gun), driving, a car passenger, or a
 * rider on a bus or train (mode 'rider').
 * Only the keys that matter here; the rest live behind F1.
 */
export function hintBar(bindings, { mode, armed, exit, transferring, weapon }) {
  const { k, move } = keysOf(bindings);
  const help = { keys: [HELP_KEYS[0]], action: 'All controls' };
  // vehicles.hud().transferring (B11): getting in, out or pulling a driver out still holds the car; no keys apply yet.
  if (transferring) return [help];
  // W2: what the mouse does with the held thing (combat.weaponKind); without it, armed means a gun.
  const kind = weapon ?? (armed ? 'firearm' : 'fists');
  const fight = {
    firearm: { keys: ['RMB', 'LMB'], joiner: ' / ', action: 'Aim / fire' },
    throwable: { keys: ['RMB', 'LMB'], joiner: ' / ', action: 'Aim / throw' },
    melee: { keys: ['LMB', 'RMB'], joiner: ' / ', action: 'Swing / block' },
  }[kind] ?? { keys: ['LMB', 'RMB'], joiner: ' / ', action: 'Punch / block' };
  // vehicles.hud().exit (B11): F does whichever way out fits the speed.
  const out = { keys: [k('KeyF')], action: { 'step out': 'Step out', 'jump out': 'Hold to jump out' }[exit] ?? 'Get out' };
  if (mode === 'driver') return [
    { keys: [k('KeyW'), k('KeyS')], action: 'Gas / brake' },
    { keys: [k('KeyA'), k('KeyD')], action: 'Steer' },
    { keys: [k('Space')], action: 'Handbrake' },
    { keys: [k('Comma'), k('Period')], action: 'Radio' },
    { keys: [k('KeyH')], action: 'Horn' },
    out,
    help,
  ];
  if (mode === 'passenger') return [
    out,
    help,
  ];
  // a seat on a bus or a train (transit): the ride's own keys, nothing on foot or for the cars outside
  if (mode === 'rider') return [
    { keys: [k('KeyE')], action: 'Next stop' },
    { keys: [k('KeyF')], action: 'Get off at the stop' },
    { keys: ['Mouse'], action: 'Look around' },
    help,
  ];
  return [
    { keys: move, action: 'Move' },
    { keys: [k('ShiftLeft')], action: 'Sprint' },
    { keys: [k('Space')], action: 'Jump' },
    fight,
    ...(kind === 'firearm' ? [{ keys: [k('KeyR')], action: 'Reload' }] : []),
    { keys: ['1', '2', k('Digit3')], action: 'Weapons' },
    help,
  ];
}

/** The F prompt next to a car, from vehicles.hud().nearby. */
export function vehiclePrompt(bindings, nearby, passenger = null, { rideKeys } = {}) {
  if (!nearby) return null;
  // One car line: a free seat beside an unlocked car folds into its F prompt (main.js then hides the Shift + F line).
  if (nearby === 'enter' && passenger) {
    const ride = rideKeys ?? `Shift + ${boundKey(bindings, 'KeyF')}`;
    return { keys: [boundKey(bindings, 'KeyF')], action: `Get in · ${ride} rides as passenger` };
  }
  // B11: a car rolling faster than a sprint reads '<action> — too fast'. F cannot do it, so no key is shown.
  if (/\s[—-]\s*too fast$/.test(nearby)) return { keys: [], action: 'Too fast: match its speed first' };
  const key = [boundKey(bindings, 'KeyF')];
  return { keys: key, action: {
    enter: 'Get in',
    carjack: 'Steal car (pull the driver out)',
    'break in': 'Break into the car',
    'check vehicle': 'Try the door',
  }[nearby] ?? nearby };
}

/**
 * First-run tips. Each waits until the player has done the thing (or a few seconds pass for the ones that only explain), and
 * the whole run can be skipped; once finished or skipped it never comes back (the onboarding extension stores that).
 * ctx: { moved (metres on foot), sprinted, driving, speed (m/s), radioChanged, aimed }
 */
export function firstRunTips(bindings) {
  const { k, move } = keysOf(bindings);
  return [
    { id: 'move', keys: move, text: 'Walk. Move the mouse to look around.', done: ctx => ctx.moved > 6, maxMs: 25_000 },
    { id: 'sprint', keys: [k('ShiftLeft')], text: 'Hold to sprint.', done: ctx => ctx.sprinted, maxMs: 20_000 },
    { id: 'car', keys: [k('KeyF')], text: 'Walk up to a car’s door and press F to get in. If someone is driving, F pulls them out and the car is yours (sprint alongside to catch a slow one).',
      done: ctx => ctx.driving, maxMs: 90_000 },
    { id: 'drive', keys: [k('KeyW'), k('KeyA'), k('KeyS'), k('KeyD')], text: 'Drive. S brakes, then reverses. Space is the handbrake.',
      skipIf: ctx => !ctx.driving, done: ctx => ctx.speed > 8, minMs: 6000, maxMs: 30_000 },
    { id: 'radio', keys: [k('Comma'), k('Period')], text: 'Change the radio station.', skipIf: ctx => !ctx.driving,
      done: ctx => ctx.radioChanged, maxMs: 20_000 },
    { id: 'exit', keys: [k('KeyF')], text: 'Get out of the car. Hold F at speed to jump out.', skipIf: ctx => !ctx.driving,
      done: ctx => !ctx.driving, maxMs: 45_000 },
    { id: 'weapons', keys: ['1', '2', k('Digit3')], text: 'Pick a weapon (or fists). Hold right mouse to aim, left mouse to fire.',
      skipIf: ctx => ctx.driving, done: ctx => ctx.aimed, maxMs: 30_000 },
    { id: 'help', keys: [HELP_KEYS[0]], text: 'Shows every control. Esc pauses, with the map and settings.', minMs: 6000, maxMs: 9000 },
  ];
}
