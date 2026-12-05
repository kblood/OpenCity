// Parked cars for any engine: a registry of parking slots (kerb, angled, perpendicular, lot, driveway, garage), geometry for
// kerb runs and bay rows with exclusions, and deterministic occupants (model, paint, locked, alarmed) per slot by district.
// Engine-free (no three.js); the game turns slots into cars, keeps damage and refills.
export { SLOT_KINDS, createSlotRegistry } from './slots.js';
export { footprint, blocked, curbRun, bayRow } from './curb.js';
export { DENSITY, SECURITY, unit, stream, densityOf, occupantOf, refillSlot } from './fill.js';
