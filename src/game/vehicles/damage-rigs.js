import { partRig as rig, sideOfLabel as side, WHEEL_LABELS as wheels } from '../../vendor/extensions/vehicle-render/rig.js';

// Per-model damage part descriptors. The generic builder and thresholds live in the GameSystems vehicle-render extension; the node
// names below are this game's models' (the part names each GLB export carries).
const modernLamps = ['L', 'R'].flatMap(label => [
  [`Lamp_Head_${label}`, ['front', side(label)]], [`Lamp_Tail_${label}`, ['rear', side(label)]],
  [`Lamp_Brake_${label}`, ['rear', side(label)]],
]);
const fixedPanes = [['Glass_Windshield', 'front'], ['Glass_Quarter_L', 'left'], ['Glass_Quarter_R', 'right']];
const frontDoors = wheels.slice(0, 2);
export const vehicleDamageRigs = {
  aster_sedan: rig({
    doors: wheels, rear: 'Trunk',
    // The legacy single-node names stay listed: a GLB that still has them keeps working, a split one skips them.
    panes: [['Glass_Windshield', 'front'], ['Glass_Rear', 'rear'], ['Aster_Sedan__Glass_Laminated_Smoke', ['front', 'rear']],
      ...wheels.map(label => [`Door_${label}__Glass_Laminated_Smoke`, side(label)])],
    lamps: [...modernLamps.filter(([node]) => !node.startsWith('Lamp_Brake')),
      ['Aster_Sedan__Lamp_LED_White', 'front'], ['Aster_Sedan__Lamp_LED_Red', 'rear']],
  }),
  vireo_coupe: rig({
    doors: frontDoors, rear: 'Trunk',
    panes: [...fixedPanes, ['Glass_Rear', 'rear'], ...frontDoors.map(label => [`Glass_Door_${label}`, side(label)])],
    lamps: modernLamps,
  }),
  mote_hatch: rig({
    doors: frontDoors, rear: 'Hatch',
    panes: [...fixedPanes, ['Glass_Hatch', 'rear'], ['Glass_Door_L', 'left'], ['Glass_Door_R', 'right']],
    lamps: modernLamps,
  }),
  halden_suv: rig({
    doors: wheels, rear: 'Tailgate',
    panes: [...fixedPanes, ['Glass_Tailgate', 'rear'], ['Glass_Sunroof', ['front', 'rear', 'left', 'right']],
      ...wheels.map(label => [`Glass_Door_${label}`, side(label)])],
    lamps: modernLamps,
  }),
  // The truck authors every breakable as its own node. A hit roll-up door jams part-way up; mirrors fold back on their arms.
  tolvan_box: (() => {
    const truck = rig({
      doors: frontDoors, rear: 'RollDoor',
      panes: [['Glass_Windshield', 'front'], ['Glass_Rear', 'rear'], ...frontDoors.map(label => [`Glass_Door_${label}`, side(label)])],
      lamps: [...modernLamps, ...['FL', 'FR', 'RL', 'RR'].map(label => [`Lamp_Indicator_${label}`,
        [label.startsWith('F') ? 'front' : 'rear', side(label)]])],
    });
    const rollDoor = truck.parts.find(part => part.node === 'RollDoor');
    Object.assign(rollDoor, { angle: -0.28, detach: Infinity });
    truck.parts.push(
      { node: 'Mirror_L', zone: ['front', 'left'], axis: [0, 1, 0], angle: -1.1, kind: 'panel', open: 0.2, detach: 0.55 },
      { node: 'Mirror_R', zone: ['front', 'right'], axis: [0, 1, 0], angle: 1.1, kind: 'panel', open: 0.2, detach: 0.55 },
    );
    return truck;
  })(),
};
