// GameSystems social extension: how ambient people treat each other and the player. docs/perception_social_barks.md.
// Engine-free and deterministic (inject random); no clock, no three.js, no audio. Pairs with the perception extension
// (what people notice) and the barks extension (what they say).
//
//   temperament.js   rollTemperament, temperamentLabel, createMood, stepMood, moodFromStimulus
//   memory.js        createShortMemory: bounded, session-only memory of who did what (no permanent per-person memory)
//   interaction.js   createPerson, respond (greet / compliment / insult -> outcome, bark, report), witnessReaction
//   conversation.js  createConversation, stepConversation, spoke, observeConversation (overhear, "mind your business")
//   follow.js        createFollowTracker, updateFollow (glance, uneasy, then confront / flee / call the police)
//   initiative.js    pickInitiative (comment, beg, weather small talk, start trouble)
//   dialogue.js      openTalk, talkChoices, answerTalk, stepTalk, closeTalk: a short talk the player starts with one person
export { rollTemperament, temperamentLabel, createMood, stepMood, moodFromStimulus, TEMPERAMENT_LABELS } from './temperament.js';
export { createShortMemory } from './memory.js';
export { createPerson, respond, witnessReaction, PLAYER_VERBS, OUTCOMES } from './interaction.js';
export { createConversation, stepConversation, spoke, observeConversation, endConversation, CONVERSATION_DEFAULTS } from './conversation.js';
export { createFollowTracker, updateFollow, FOLLOW_DEFAULTS } from './follow.js';
export { pickInitiative, INITIATIVE_DEFAULTS } from './initiative.js';
export { openTalk, talkChoices, answerTalk, stepTalk, closeTalk, stanceOf, talkSituation, witnessedBy, TALK_CHOICES, TALK_CHOICE_LABELS,
  TALK_ROLES, TALK_STANCES, TALK_DEFAULTS } from './dialogue.js';
export const capabilities = Object.freeze({ verbs: ['greet', 'compliment', 'insult'], conversations: true, following: true, initiative: true,
  talk: ['directions', 'rumour', 'chat', 'flirt', 'threaten', 'help'] });
