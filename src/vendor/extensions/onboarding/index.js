// onboarding: teach a game's controls without a manual. Four small pieces, usable on their own:
//   createControlsSheet  a grouped controls list in a modal dialog (opened by a key and from a pause menu), sheet.js
//   createHintSequence   first-run tips that wait for the player to do each thing, skippable, never repeated, hints.js
//   createHintCard       the on-screen card for the current tip, card.js
//   createKeyRow / createPrompt / splitPrompt / keyCaps   key-cap rows for a hint bar and context prompts ("[F] Steal car"), keys.js
// DOM only (a `document` is passed in); no renderer, no physics, no game types. The game owns the words and the rules for
// when a tip is done; this extension owns the order, persistence, skipping and the markup. Docs: docs/onboarding_system.md.
export { createControlsSheet, sectionCards } from './sheet.js';
export { createHintSequence } from './hints.js';
export { createHintCard } from './card.js';
export { createKeyRow, createPrompt, keyCaps, splitPrompt } from './keys.js';
export { ensureStyle } from './style.js';
