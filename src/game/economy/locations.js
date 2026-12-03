export function economyLocations(city) {
  const { x, z } = city.blocks.find(block => block.plaza);
  return {
    store: [x - 3, 0.16, z + 5],
    respray: [x - 13.5, 0.17, z - 10],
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
