import { Vector3 } from 'three';
import { armoryParts, atmParts, repairBayParts } from './locations.js';

export function buildStorefronts({ box, sign, locations }) {
  const place = (origin, [x, y, z]) => new Vector3(origin[0] + x, origin[1] + y, origin[2] + z);
  const parts = (origin, pieces) => {
    for (const { at, size, color } of pieces) box(place(origin, at), size, color);
  };
  const detail = [];
  const decorate = (origin, at, size, color, tier) => detail.push({
    mesh: box(place(origin, at), size, color), tier,
  });

  const { armory, store, atms, respray, homeBay, homeDesk } = locations;
  parts(armory, armoryParts);
  parts(armory, [
    { at: [0, .018, -.01], size: [6.4, .035, 4.68], color: 0x4c4946 },
    { at: [0, 2.51, 2.31], size: [5.1, .63, .11], color: 0x686b55 },
    { at: [-1.25, 2, 2.23], size: [1.32, .12, .17], color: 0x5c4232 },
    { at: [1.1, 1.98, 2.23], size: [1.78, .14, .18], color: 0x353c3c },
    { at: [.65, 1.84, 2.19], size: [.35, .19, .22], color: 0x353c3c },
    { at: [0, 2.91, -.5], size: [2.26, .07, .22], color: 0xeee0aa },
  ]);
  sign('LATCH & LEAD', place(armory, [0, 2.8, -2.54]), 4.9, .56, '#5b3e31');
  sign('FIREARMS / SUPPLIES', place(armory, [0, 1.54, 2.32]), 3.7, .31, '#4d433d');
  for (const [origin, paint] of [[store, 0x5d7464], [armory, 0x786a59]]) {
    const z = origin === store ? 1.58 : 2.22;
    for (const x of [-1.78, 1.78]) {
      decorate(origin, [x, .68, z], [1.04, 1.32, .30], paint, 'LOW');
      for (const [i, color] of [0xbb9857, 0xa66455, 0x829588, 0xd7b68f].entries()) {
        decorate(origin, [x + (i % 2 - .5) * .45, .52 + Math.floor(i / 2) * .5, z - .19],
          [.31, .23 + (i % 2) * .07, .26], color, i < 2 ? 'MEDIUM' : 'HIGH');
      }
    }
  }
  for (const origin of atms) {
    parts(origin, atmParts);
    sign('QUAY CREDIT ATM', place(origin, [0, 1.78, 0]), 1.46, .42, '#244743');
    decorate(origin, [0, 1.14, -.39], [.32, .032, .077], 0x97aaa1, 'LOW');
  }
  parts(respray, repairBayParts);
  box(place(respray, [0, -.006, -6.5]), [4.1, .02, 7.7], 0x535f5b);
  sign('SLANT MOTOR WORKS', place(respray, [0, 3.18, -3.27]), 4.8, .54);
  sign('REPAIR / RESPRAY', place(respray, [0, 3.18, 3.27]), 4.8, .54);

  box(place(homeBay, [.4, 2.94, 0]), [3.9, .17, 5.9], 0x51606b);
  for (const z of [-2.8, 2.8]) box(place(homeBay, [2.25, 1.42, z]), [.18, 2.84, .18], 0x51606b);
  sign('WREN FLAT GARAGE', place(homeBay, [.4, 2.7, -2.97]), 3.9, .43, '#283d48');
  sign('WREN FLAT GARAGE', place(homeBay, [.4, 2.7, 2.97]), 3.9, .43, '#283d48');
  box(place(homeDesk, [.63, .59, 0]), [.54, 1.16, .44], 0x304550);
  sign('CAR SALES', place(homeDesk, [.62, 1.49, 0]), 1.31, .34, '#283d48');
  for (const [origin, color, width] of [[respray, 0xc3a163, 1.6], [homeBay, 0x80b9c9, 1.3]]) {
    const y = origin === homeBay ? -.144 : .035;
    for (const x of [-width, width]) box(place(origin, [x, y, 0]), [.072, .023, 5.08], color);
    if (origin === homeBay) box(place(origin, [width, .018, 0]), [.072, .023, 5.08], color);
  }
  const levels = { MINIMAL: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };
  return tier => {
    for (const { mesh, tier: min } of detail) mesh.visible = levels[tier] >= levels[min];
  };
}
