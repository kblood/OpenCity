// Damage part descriptors: the optional extras on top of the generic crumple (vehicle-damage crumple.js finds and crushes every
// body mesh by itself) are named parts that pop open, sag, crack or fall off. A model without a rig still crumples everywhere
// it is hit. The thresholds are fractions of the zone's damage; they become the part schema's `attach` block in schema 3.
export const WHEEL_LABELS = Object.freeze(['FL', 'FR', 'RL', 'RR']);
export const sideOfLabel = label => label.endsWith('L') ? 'left' : 'right';

const panel = (node, zone, axis, angle) => ({ node, zone, axis, angle, kind: 'panel', open: 0.30, detach: 0.79 });
const glass = (node, zone) => ({ node, zone, kind: 'glass', open: 0.26, detach: 0.58 });
const light = (node, zone) => ({ node, zone, kind: 'light', detach: 0.44 });
// Bumpers pivot at their mount centre: they sag (tilt about X) once loose, then fall off.
const bumpers = [['Bumper_Front', 'front', 0.16], ['Bumper_Rear', 'rear', -0.16]];
const bumper = ([node, zone, angle]) => ({ node, zone, axis: [1, 0, 0], angle, kind: 'panel', open: 0.32, detach: 0.62 });

/**
 * The part descriptors of a four-wheeled body: wheels, both bumpers, the doors (by wheel label, `FL` = `Door_FL`), the bonnet, one
 * rear load opening, panes (`[node, zone]`) and lamps (`[node, zone]`).
 */
export function partRig({ doors, rear, panes, lamps }) {
  return {
    parts: [
      ...WHEEL_LABELS.map(wheel => ({ node: `Wheel_${wheel}`, wheel, kind: 'wheel' })),
      ...bumpers.map(bumper),
      ...doors.map(door => panel(`Door_${door}`, sideOfLabel(door), [0, 1, 0], door.endsWith('L') ? 0.75 : -0.75)),
      panel('Hood', 'front', [1, 0, 0], -0.55),
      panel(rear, 'rear', [1, 0, 0], 0.60),
      ...panes.map(([node, zone]) => glass(node, zone)),
      ...lamps.map(([node, zone]) => light(node, zone)),
    ],
  };
}
