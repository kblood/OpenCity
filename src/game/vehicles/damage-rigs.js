const panel = (node, zone, axis, angle) => ({ node, zone, axis, angle, kind: 'panel', open: 0.30, detach: 0.79 });
const glass = (node, zone) => ({ node, zone, kind: 'glass', open: 0.26, detach: 0.58 });
const light = (node, zone) => ({ node, zone, kind: 'light', detach: 0.44 });
// Bumpers pivot at their mount centre: they sag (tilt about X) once loose, then fall off.
const bumpers = [['Bumper_Front', 'front', 0.16], ['Bumper_Rear', 'rear', -0.16]];
const bumper = ([node, zone, angle]) => ({ node, zone, axis: [1, 0, 0], angle, kind: 'panel', open: 0.32, detach: 0.62 });
const wheels = ['FL', 'FR', 'RL', 'RR'];
const side = label => label.endsWith('L') ? 'left' : 'right';

function rig({ body, doors, rear, panes, lamps, paint = 'Paint' }) {
  return {
    body,
    bodyMaterials: [paint],
    parts: [
      ...wheels.map(wheel => ({ node: `Wheel_${wheel}`, wheel, kind: 'wheel' })),
      ...bumpers.map(bumper),
      ...doors.map(door => panel(`Door_${door}`, side(door), [0, 1, 0], door.endsWith('L') ? 0.75 : -0.75)),
      panel('Hood', 'front', [1, 0, 0], -0.55),
      panel(rear, 'rear', [1, 0, 0], 0.60),
      ...panes.map(([node, zone]) => glass(node, zone)),
      ...lamps.map(([node, zone]) => light(node, zone)),
    ],
  };
}

const modernLamps = ['L', 'R'].flatMap(label => [
  [`Lamp_Head_${label}`, ['front', side(label)]], [`Lamp_Tail_${label}`, ['rear', side(label)]],
  [`Lamp_Brake_${label}`, ['rear', side(label)]],
]);
const fixedPanes = [['Glass_Windshield', 'front'], ['Glass_Quarter_L', 'left'], ['Glass_Quarter_R', 'right']];
const frontDoors = wheels.slice(0, 2);
const modernBody = ['Bumper_Front', 'Bumper_Rear', 'Body_Mesh', 'Hood_Mesh', 'Trunk_Mesh', 'Hatch_Mesh', 'Door_FL_Mesh', 'Door_FR_Mesh'];
export const vehicleDamageRigs = {
  aster_sedan: rig({
    body: ['Bumper_Front', 'Bumper_Rear', 'Aster_Sedan__Paint_DeepPetrol_MetallicClearcoat', 'Hood__Paint_DeepPetrol_MetallicClearcoat',
      'Trunk__Paint_DeepPetrol_MetallicClearcoat', ...wheels.map(label => `Door_${label}__Paint_DeepPetrol_MetallicClearcoat`)],
    doors: wheels, rear: 'Trunk', paint: 'Paint_DeepPetrol_MetallicClearcoat',
    // The legacy single-node names stay listed: a GLB that still has them keeps working, a split one skips them.
    panes: [['Glass_Windshield', 'front'], ['Glass_Rear', 'rear'], ['Aster_Sedan__Glass_Laminated_Smoke', ['front', 'rear']],
      ...wheels.map(label => [`Door_${label}__Glass_Laminated_Smoke`, side(label)])],
    lamps: [...modernLamps.filter(([node]) => !node.startsWith('Lamp_Brake')),
      ['Aster_Sedan__Lamp_LED_White', 'front'], ['Aster_Sedan__Lamp_LED_Red', 'rear']],
  }),
  vireo_coupe: rig({
    body: modernBody, doors: frontDoors, rear: 'Trunk',
    panes: [...fixedPanes, ['Glass_Rear', 'rear'], ...frontDoors.map(label => [`Glass_Door_${label}`, side(label)])],
    lamps: modernLamps,
  }),
  mote_hatch: rig({
    body: modernBody, doors: frontDoors, rear: 'Hatch',
    panes: [...fixedPanes, ['Glass_Hatch', 'rear'], ['Glass_Door_L', 'left'], ['Glass_Door_R', 'right']],
    lamps: modernLamps,
  }),
  halden_suv: rig({
    body: ['Bumper_Front', 'Bumper_Rear', 'Body_Exterior', 'Hood_Shell', 'Tailgate_Shell', ...wheels.map(label => `Door_${label}_Shell`)],
    doors: wheels, rear: 'Tailgate',
    panes: [...fixedPanes, ['Glass_Tailgate', 'rear'], ['Glass_Sunroof', ['front', 'rear', 'left', 'right']],
      ...wheels.map(label => [`Glass_Door_${label}`, side(label)])],
    lamps: modernLamps,
  }),
  // The truck authors every breakable as its own node. The cab dents in Paint, the box in Box_Skin, the
  // bumpers in Bumper_Steel. A hit roll-up door jams part-way up; mirrors fold back on their arms.
  tolvan_box: (() => {
    const truck = rig({
      body: ['Body_Exterior', 'Door_FL', 'Door_FR', 'Hood', 'RollDoor', 'Bumper_Front', 'Bumper_Rear'],
      doors: frontDoors, rear: 'RollDoor',
      panes: [['Glass_Windshield', 'front'], ['Glass_Rear', 'rear'], ...frontDoors.map(label => [`Glass_Door_${label}`, side(label)])],
      lamps: [...modernLamps, ...['FL', 'FR', 'RL', 'RR'].map(label => [`Lamp_Indicator_${label}`,
        [label.startsWith('F') ? 'front' : 'rear', side(label)]])],
    });
    truck.bodyMaterials = ['Paint', 'Box_Skin', 'Bumper_Steel'];
    const rollDoor = truck.parts.find(part => part.node === 'RollDoor');
    Object.assign(rollDoor, { angle: -0.28, detach: Infinity });
    truck.parts.push(
      { node: 'Mirror_L', zone: ['front', 'left'], axis: [0, 1, 0], angle: -1.1, kind: 'panel', open: 0.2, detach: 0.55 },
      { node: 'Mirror_R', zone: ['front', 'right'], axis: [0, 1, 0], angle: 1.1, kind: 'panel', open: 0.2, detach: 0.55 },
    );
    return truck;
  })(),
};
