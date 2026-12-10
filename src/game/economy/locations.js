export function economyLocations(city) {
  if (city.economy) return city.economy.locations;   // R7-6: the real city places the shops, then names where they stand (by unit id)
  const { x, z } = city.blocks.find(block => block.plaza);
  const homeStreet = city.coordinates[Math.floor(city.grid.blocks / 2) - 1];
  return {
    store: [x - 3, 0.16, z + 5],
    armory: [x + 11.25, 0.16, z + 5],
    // Behind the plaza block's sidewalk (its outer 2.45 m), facing the street (-z): the B10 booth round each machine (2.3 m wide, 2.2 m
    // deep, open to the front) once stood on the walk strip, and ambient walkers walked into its walls and stalled there.
    atms: [[x - 6, 0.16, z - 13.4], [x + 14.2, 0.16, z + 13]],
    respray: city.repairLot,
    homeBay: [homeStreet + 6.35, 0.16, homeStreet + 12],
    homeDesk: [homeStreet + 7.3, 0.16, homeStreet + 7.5],
    station: { position: [x - 16.8, 0.16, z - 10], yaw: Math.PI },
    // C16: the clothes store and the barber, on the plaza's north row with the market and the armory. Both open to -z;
    // the mirror is on the back wall (+z) and the fitting spot faces it.
    outfitter: [x - 10.5, 0.16, z + 5],
    barber: [x + 5, 0.16, z + 5],
  };
}

/** C16 fitting spot (shop-local, the player faces +z into the mirror) and the walk-in area (local x half-width, z range). */
export const fittingRooms = {
  outfitter: { spot: [0, 0, -0.35], halfWidth: 1.75, from: -2.6, to: 1.2 },
  barber: { spot: [0, 0, -0.2], halfWidth: 1.45, from: -2.6, to: 1.2 },
};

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

// C16 kiosks: the market's shell (back and side walls, roof) with clothes racks along the sides, and a narrower barber.
export const outfitterParts = [
  { at: [0, 1.35, 1.8], size: [5, 2.7, 0.18], color: 0x4a3f57 },
  { at: [-2.4, 1.35, 0], size: [0.18, 2.7, 3.6], color: 0x4a3f57 },
  { at: [2.4, 1.35, 0], size: [0.18, 2.7, 3.6], color: 0x4a3f57 },
  { at: [0, 2.78, 0], size: [5, 0.22, 3.85], color: 0xc98f6a },
  { at: [-2.02, 0.75, 0.25], size: [0.44, 1.5, 2.5], color: 0x5b4f66 },
  { at: [2.02, 0.75, 0.25], size: [0.44, 1.5, 2.5], color: 0x5b4f66 },
  { at: [1.85, 0.5, -1.35], size: [0.9, 1.0, 0.55], color: 0x7a5a44 },
];

export const barberParts = [
  { at: [0, 1.35, 1.8], size: [4, 2.7, 0.18], color: 0x2f4a5a },
  { at: [-1.9, 1.35, 0], size: [0.18, 2.7, 3.6], color: 0x2f4a5a },
  { at: [1.9, 1.35, 0], size: [0.18, 2.7, 3.6], color: 0x2f4a5a },
  { at: [0, 2.78, 0], size: [4, 0.22, 3.85], color: 0xe6e0d4 },
  { at: [0, 0.47, 1.52], size: [1.7, 0.94, 0.38], color: 0x6e5a48 },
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
  const { store, armory, atms, respray, outfitter, barber } = economyLocations(city);
  const gone = city.replacedKiosks ?? new Set();
  const boxes = (origin, parts) => parts.map(({ at, size }) => ({
    center: at.map((coordinate, i) => coordinate + origin[i]), size,
  }));
  return [
    // B10: kiosks that business/plaza.js replaced with walk-in storefronts collide through the city's own structures instead
    { origin: store, boxes: [...(gone.has('store') ? [] : boxes(store, storeParts)), ...(gone.has('armory') ? [] : boxes(armory, armoryParts)),
      ...atms.flatMap(origin => boxes(origin, [atmParts[0]])), ...(gone.has('outfitter') ? [] : boxes(outfitter, outfitterParts)),
      ...(gone.has('barber') ? [] : boxes(barber, barberParts))] },
    { origin: respray, boxes: boxes(respray, repairBayParts) },
  ].filter(entry => !(entry.origin === respray && gone.has('respray')));   // R7-6b: the real city's respray bay is a building unit, not a fixture (a compound needs a shape)
}
