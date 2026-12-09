import { Vector3 } from 'three';
import { armoryParts, atmParts, barberParts, outfitterParts, repairBayParts } from './locations.js';

export function buildStorefronts({ box, sign, locations, replaced = new Set(), homeShell = false }) {
  const place = (origin, [x, y, z]) => new Vector3(origin[0] + x, origin[1] + y, origin[2] + z);
  const parts = (origin, pieces) => {
    for (const { at, size, color } of pieces) box(place(origin, at), size, color);
  };
  const decorate = (origin, at, size, color, tier) => box(place(origin, at), size, color, tier);

  const { armory, store, atms, respray, homeBay, homeDesk, outfitter, barber } = locations;
  if (!replaced.has('armory')) {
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
  }
  for (const [origin, paint] of [[store, 0x5d7464], [armory, 0x786a59]].filter(([origin]) => !replaced.has(origin === store ? 'store' : 'armory'))) {
    const z = origin === store ? 1.58 : 2.22;
    for (const x of [-1.78, 1.78]) {
      decorate(origin, [x, .68, z], [1.04, 1.32, .30], paint, 'LOW');
      for (const [i, color] of [0xbb9857, 0xa66455, 0x829588, 0xd7b68f].entries()) {
        decorate(origin, [x + (i % 2 - .5) * .45, .52 + Math.floor(i / 2) * .5, z - .19],
          [.31, .23 + (i % 2) * .07, .26], color, i < 2 ? 'MEDIUM' : 'HIGH');
      }
    }
  }
  // C16 outfitter: racks of folded clothes along both sides, a mirror on the back wall, a till at the front.
  if (outfitter && !replaced.has('outfitter')) {
    parts(outfitter, outfitterParts);
    decorate(outfitter, [0, .018, 0], [4.6, .035, 3.5], 0x6b5d52, 'LOW');
    decorate(outfitter, [0, 1.2, 1.69], [1.1, 2.0, .04], 0xb9c7cc, 'MINIMAL');
    decorate(outfitter, [0, 1.2, 1.7], [1.22, 2.12, .03], 0x2c2a2e, 'MINIMAL');
    const folds = [0x9a4a2c, 0x23304a, 0xe9e1cf, 0x4f5634, 0x6b2638, 0xc39a35, 0x3d5f8c, 0x8b8478];
    for (const side of [-1, 1]) {
      for (let row = 0; row < 3; row++) {
        for (let i = 0; i < 4; i++) {
          decorate(outfitter, [side * 1.74, .36 + row * .42, -.62 + i * .58], [.14, .12, .44], folds[(row * 4 + i + (side > 0 ? 3 : 0)) % folds.length],
            row === 1 ? 'LOW' : 'MEDIUM');
        }
      }
    }
    sign('THREAD & TACK', place(outfitter, [0, 2.42, -1.97]), 4.4, .48, '#4a3f57');
  }
  // C16 barber: mirror over a counter, a chair, a striped pole outside.
  if (barber && !replaced.has('barber')) {
    parts(barber, barberParts);
    decorate(barber, [0, .018, 0], [3.6, .035, 3.5], 0xdedad0, 'LOW');
    decorate(barber, [0, 1.5, 1.69], [1.4, 1.0, .04], 0xb9c7cc, 'MINIMAL');
    decorate(barber, [0, .955, 1.5], [1.74, .03, .42], 0xe6e0d4, 'LOW');
    decorate(barber, [-1.25, .45, .55], [.55, .1, .55], 0x7a2a2a, 'LOW');
    decorate(barber, [-1.25, .8, .8], [.55, .6, .1], 0x7a2a2a, 'MEDIUM');
    decorate(barber, [-1.25, .22, .55], [.12, .44, .12], 0x9a9ea4, 'MEDIUM');
    for (let i = 0; i < 4; i++) decorate(barber, [2.12, .7 + i * .3, -1.9], [.14, .15, .14], i % 2 ? 0xf2f2ef : 0xa4282c, 'LOW');
    sign('BRASS COMB BARBERS', place(barber, [0, 2.42, -1.97]), 3.6, .44, '#2f4a5a');
  }
  for (const origin of atms) {
    parts(origin, atmParts);
    sign('QUAY CREDIT ATM', place(origin, [0, 1.78, 0]), 1.46, .42, '#244743');
    decorate(origin, [0, 1.14, -.39], [.32, .032, .077], 0x97aaa1, 'LOW');
  }
  // R7-6b: in the real city the respray bay is a unit of the service row (replaced.has('respray')): no fixture, only its lane stripes.
  if (!replaced.has('respray')) {
    parts(respray, repairBayParts);
    box(place(respray, [0, -.006, -6.5]), [4.1, .02, 7.7], 0x535f5b);
    sign('SLANT MOTOR WORKS', place(respray, [0, 3.18, -3.27]), 4.8, .54);
    sign('REPAIR / RESPRAY', place(respray, [0, 3.18, 3.27]), 4.8, .54);
  }

  // R7-6b: in the real city the home bay is the Wren Flat shell's own garage (replaced.has('home')): its door is the cover, so no carport.
  if (!replaced.has('home')) {
    box(place(homeBay, [.4, 2.94, 0]), [3.9, .17, 5.9], 0x51606b);
    for (const z of [-2.8, 2.8]) box(place(homeBay, [2.25, 1.42, z]), [.18, 2.84, .18], 0x51606b);
    sign('WREN FLAT GARAGE', place(homeBay, [.4, 2.7, -2.97]), 3.9, .43, '#283d48');
    // B9: with the Wren Flat shell standing behind the carport, the back sign would cross the flat's facade.
    if (!homeShell) sign('WREN FLAT GARAGE', place(homeBay, [.4, 2.7, 2.97]), 3.9, .43, '#283d48');
  }
  box(place(homeDesk, [.63, .59, 0]), [.54, 1.16, .44], 0x304550);
  sign('CAR SALES', place(homeDesk, [.62, 1.49, 0]), 1.31, .34, '#283d48');
  for (const [origin, color, width] of [[respray, 0xc3a163, 1.6], [homeBay, 0x80b9c9, 1.3]].filter(([origin]) => origin !== respray || !replaced.has('respray'))) {
    const y = origin === homeBay ? -.144 : .035;
    for (const x of [-width, width]) box(place(origin, [x, y, 0]), [.072, .023, 5.08], color);
    if (origin === homeBay) box(place(origin, [width, .018, 0]), [.072, .023, 5.08], color);
  }
}
