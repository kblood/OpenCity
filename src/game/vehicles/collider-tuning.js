// The chassis collider the vehicle model ships is two boxes: a short belly box and an upper box that starts 55 % of the way up
// the body. A car that is hit on the side (a T-bone) is struck only by the other car's upper box, above its own centre of mass, with
// nothing under it but the short belly: the struck car is rolled onto its roof, or the rammer is lifted up and rides over it
// (measured: Jolt, 45 km/h, every road model, low to high tier, -1 upright / 1.6 m lift; with this clearance 0.99+ upright on Jolt, < 0.05 m lift).
// Starting the upper box at the top of the belly makes the flank one wall that is hit at, not above, the centre of mass.
// The vendor definitions are not edited: the clearance is a per-car tuning override on top of the model's own value (the box truck
// already ships a lower one).
const CLEARANCE = 0.24; // fraction of the chassis height; equal to the belly box (0.24) so the two boxes meet with no step between them

export function bodyTuning(definition, tuning) {
  const own = definition.dynamics.chassisClearance;
  return own > CLEARANCE ? { chassisClearance: CLEARANCE, ...tuning } : tuning;
}
