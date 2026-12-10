// Traffic signals: an actuated (semi-actuated) controller per junction. Engine-agnostic; the game builds the detector readings
// from its own lanes and reads the phase back for traffic, pedestrians and the signal heads. See docs/traffic_signals.md.
export { createSignalController, normalizePlan } from './controller.js';
