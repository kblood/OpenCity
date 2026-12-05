export function economyLocations(city) {
  const { x, z } = city.blocks.find(block => block.plaza);
  const homeStreet = city.coordinates[Math.floor(city.grid.blocks / 2) - 1];
  return {
    store: [x - 3, 0.16, z + 5],
    armory: [x + 11.25, 0.16, z + 5],
    atms: [[x - 6, 0.16, z - 16.5], [x + 15.8, 0.16, z + 13]],
    respray: city.repairLot,
    homeBay: [homeStreet + 6.35, 0.16, homeStreet + 12],
    homeDesk: [homeStreet + 7.3, 0.16, homeStreet + 7.5],
    station: { position: [x - 16.8, 0.16, z - 10], yaw: Math.PI },
  };
}

export const storeParts = [
  { at: [0, 1.35, 1.8], size: [5, 2.7, 0.18], color: 0x325650 },
  { at: [-2.4, 1.35, 0], size: [0.18, 2.7, 3.6], color: 0x325650 },
  { at: [2.4, 1.35, 0], size: [0.18, 2.7, 3.6], color: 0x325650 },
  { at: [0, 2.78, 0], size: [5, 0.22, 3.85], color: 0xdfa454 },
  { at: [0, 0.51, 0], size: [3.65, 1.02, 0.67], color: 0xa5815b },
  { at: [0, 1.04, 0], size: [3.8, 0.09, 0.8], color: 0x32403e },
];

export const armoryParts = [
  { at: [0, 1.55, 2.45], size: [6.8, 3.1, 0.2], color: 0x343b47 },
  { at: [-3.3, 1.55, 0], size: [0.2, 3.1, 4.9], color: 0x343b47 },
  { at: [3.3, 1.55, 0], size: [0.2, 3.1, 4.9], color: 0x343b47 },
  { at: [0, 3.1, 0], size: [6.9, 0.2, 5.2], color: 0x685649 },
  { at: [-2.4, 1.32, -2.45], size: [1.8, 2.64, 0.2], color: 0x343b47 },
  { at: [2.4, 1.32, -2.45], size: [1.8, 2.64, 0.2], color: 0x343b47 },
  { at: [0, 0.51, 1.03], size: [4.1, 1.02, 0.82], color: 0x735242 },
  { at: [0, 1.04, 1.03], size: [4.25, 0.09, 0.9], color: 0xb48a63 },
];

export const atmParts = [
  { at: [0, 0.8, 0], size: [0.8, 1.6, 0.54], color: 0x244743 },
  { at: [0, 1.42, -0.29], size: [0.48, 0.32, 0.05], color: 0xc3ebd5 },
  { at: [0, 1.08, -0.28], size: [0.48, 0.17, 0.15], color: 0x131f23 },
];

export const repairBayParts = [
  { at: [0, 3.37, 0], size: [4.9, .19, 6.55], color: 0x4d635c },
  { at: [-2.26, 1.65, 2.65], size: [.18, 3.3, .18], color: 0x466056 },
  { at: [-2.26, 1.65, -2.65], size: [.18, 3.3, .18], color: 0x466056 },
  { at: [2.25, 1.65, 2.65], size: [.18, 3.3, .18], color: 0x466056 },
  { at: [2.25, 1.65, -2.65], size: [.18, 3.3, .18], color: 0x466056 },
];

export function shopCollisionLayout(city) {
  const { store, armory, atms, respray } = economyLocations(city);
  const boxes = (origin, parts) => parts.map(({ at, size }) => ({
    center: at.map((coordinate, i) => coordinate + origin[i]), size,
  }));
  return [
    { origin: store, boxes: [...boxes(store, storeParts), ...boxes(armory, armoryParts),
      ...atms.flatMap(origin => boxes(origin, [atmParts[0]]))] },
    { origin: respray, boxes: boxes(respray, repairBayParts) },
  ];
}
