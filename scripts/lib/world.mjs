// R7-8b: which world a smoke runs in, and where it stands, by anchor name instead of a legacy coordinate.
//   node scripts/x-smoke.mjs [--world=legacy|real]      (or OPENCITY_WORLD=real; default legacy, the frozen fixture)
//
//   import { WORLD, worldQuery, yardAt, placeAt } from './lib/world.mjs';
//   await page.goto(new URL(`?test=1&debug=1&${worldQuery()}`, base).href);
//   await placeAt(page, 'fixture-yard', { dx: -2, dz: -7.2 });         // the player stands there (the legacy plaza block centre + the offset; the real spawn + the offset)
//   const [x, y, z] = await yardAt(page, { dx: 3, dz: 4 });            // the same point as a position, for a scenario or a fixture
//
// The legacy plaza block centre is [24, 0.16, 24]; an offset that was written as [22, .16, 16.8] is now { dx: -2, dz: -7.2 } from `fixture-yard`.
// The anchors exist in both worlds (src/game/city/anchors.js, tests/anchors.test.js); this file only reads them through the test hooks.
const arg = process.argv.find(value => value.startsWith('--world='));
export const WORLD = arg ? arg.slice('--world='.length) : process.env.OPENCITY_WORLD ?? 'legacy';
if (!['legacy', 'real'].includes(WORLD)) throw new Error(`unknown world ${WORLD} (legacy or real)`);

/** `world=real` for a URL's query string. */
export const worldQuery = () => `world=${WORLD}`;

/** The position of an anchor plus an offset (metres), read from the page's test hooks. */
export const yardAt = (page, { name = 'fixture-yard', dx = 0, dy = 0, dz = 0 } = {}) => page.evaluate((name, dx, dy, dz) => {
  const [x, y, z] = window.__opencityTest.anchor(name, { dx, dz }).position;
  return [x, y + dy, z];
}, name, dx, dy, dz);

/** Teleport the player to an anchor plus an offset. Returns the anchor's record. */
export const placeAt = (page, name, { dx = 0, dz = 0, yaw } = {}) => page.evaluate((name, dx, dz, yaw) => window.__opencityTest.goto(name, { dx, dz, yaw }), name, dx, dz, yaw);

/** Where a script that used to say `[plaza x + dx, y, plaza z + dz]` stands now. */
export const worldPoint = (anchors, dx, dz, name = 'fixture-yard') => {
  const [x, y, z] = anchors[name].position;
  return [x + dx, y, z + dz];
};

/** The generated city of the chosen world, for a smoke that reads the data in node (spawns, blocks, businesses). Legacy: `generateCity(options)`. Real: the real city. */
export async function cityFor(options) {
  if (WORLD === 'real') return (await import('../../src/game/city/real-city.js')).generateRealCity();
  return (await import('../../src/game/city/generate.js')).generateCity(options);
}

/** The city exactly as the game builds it for this world at the default URL (seed 1704, buildings on): the legacy world with its B9 sites,
 *  B10 lots and anchors (`generateLegacyWorld`), or the real city. Use it where a smoke needs anchors, site doors, garages or properties. */
export async function gameCity() {
  if (WORLD === 'real') return (await import('../../src/game/city/real-city.js')).generateRealCity();
  return (await import('../../src/game/city/legacy-world.js')).generateLegacyWorld();
}

/** The SMOKE-FIX econ lane's name for gameCity(). */
export const worldFor = gameCity;
