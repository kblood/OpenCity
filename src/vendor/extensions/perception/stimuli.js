// GameSystems perception extension: what can be noticed (stimulus kinds) and who notices (perceiver profiles). Pure data.
//
// A stimulus kind has:
//   radius     m, how far it is heard (0: silent). The perceiver's `hearing` multiplies it.
//   sight      m, how far it is seen inside a perceiver's view cone (0: not visual). Capped by the perceiver's sightRange
//              and scaled by the environment's visibility.
//   salience   0..1, how much it matters when noticed (the strength of a perception is loudness or visibility x salience)
//   threat     0..1, how frightening it is; reactions (social, fauna) read this, perception itself does not
//   duration   s a single emission stays live (continuous stimuli are re-emitted with the same key, which refreshes them)
//   occlude    whether walls muffle it (hearing) - visual checks always need line of sight
//   crime      true when a witness may report it
export const STIMULUS_KINDS = Object.freeze({
  gunshot:    { radius: 60, sight: 30, salience: 1, threat: 1, duration: 0.6, occlude: false, crime: true },
  explosion:  { radius: 95, sight: 80, salience: 1, threat: 1, duration: 1.2, occlude: false, crime: true },
  scream:     { radius: 26, sight: 0, salience: 0.7, threat: 0.6, duration: 0.8, occlude: true },
  crash:      { radius: 34, sight: 40, salience: 0.6, threat: 0.35, duration: 0.8, occlude: true },
  impact:     { radius: 18, sight: 0, salience: 0.35, threat: 0.2, duration: 0.5, occlude: true },
  carjack:    { radius: 14, sight: 30, salience: 0.95, threat: 0.8, duration: 2.5, occlude: true, crime: true },
  assault:    { radius: 12, sight: 26, salience: 0.9, threat: 0.8, duration: 2, occlude: true, crime: true },
  body:       { radius: 0, sight: 22, salience: 0.9, threat: 0.75, duration: 1.2, occlude: true },
  weapon:     { radius: 0, sight: 16, salience: 0.8, threat: 0.65, duration: 0.7, occlude: true },
  aim:        { radius: 0, sight: 28, salience: 1, threat: 0.95, duration: 0.5, occlude: true, crime: true },
  near_miss:  { radius: 10, sight: 12, salience: 0.7, threat: 0.55, duration: 0.8, occlude: true },
  bump:       { radius: 3, sight: 3, salience: 0.45, threat: 0.15, duration: 0.6, occlude: true },
  yell:       { radius: 18, sight: 0, salience: 0.5, threat: 0.25, duration: 0.8, occlude: true },
  insult:     { radius: 7, sight: 0, salience: 0.45, threat: 0.2, duration: 0.8, occlude: true },
  honk:       { radius: 22, sight: 0, salience: 0.3, threat: 0.05, duration: 0.5, occlude: true },
  siren:      { radius: 70, sight: 0, salience: 0.35, threat: 0.1, duration: 1, occlude: false },
  lightning:  { radius: 600, sight: 0, salience: 0.5, threat: 0.25, duration: 1, occlude: false },
  presence:   { radius: 0, sight: 12, salience: 0.2, threat: 0, duration: 0.7, occlude: true },
});

// Who notices. sightRange m, halfAngle deg of the view cone, hearing x the stimulus radius, threshold the weakest
// strength that counts, repeat s before the same continuous stimulus (same key) is reported to this perceiver again.
export const PERCEIVER_PROFILES = Object.freeze({
  pedestrian: { sightRange: 30, halfAngle: 75, hearing: 1, threshold: 0.12, repeat: 4, memory: 6 },
  police:     { sightRange: 42, halfAngle: 85, hearing: 1.15, threshold: 0.08, repeat: 3, memory: 8 },
  animal:     { sightRange: 24, halfAngle: 140, hearing: 1.6, threshold: 0.05, repeat: 2, memory: 4 },
  driver:     { sightRange: 36, halfAngle: 60, hearing: 0.55, threshold: 0.15, repeat: 4, memory: 4 },
});

// Per-tier budgets. Tiers change how quickly everyone is visited (latency), never what a visit decides.
export const PERCEPTION_BUDGETS = Object.freeze({
  minimal: { perceiversPerStep: 6, raysPerStep: 2, maxStimuli: 24 },
  low:     { perceiversPerStep: 10, raysPerStep: 4, maxStimuli: 32 },
  mid:     { perceiversPerStep: 16, raysPerStep: 6, maxStimuli: 48 },
  high:    { perceiversPerStep: 24, raysPerStep: 10, maxStimuli: 64 },
});
