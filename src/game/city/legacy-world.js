// R7-8: the legacy world as the game builds it (city, B9 sites, B10 business lots, plaza units), plus its anchors. The frozen fixture
// world: `?world=legacy` (the default until the R7-9 cutover) and the unit tests build it the same way, through here.
import { generateCity, DEFAULT_SEED } from './generate.js';
import { applySites } from '../buildings/sites.js';
import { reserveBusinessLots } from '../business/lots.js';
import { reservePlazaUnits } from '../business/plaza.js';
import { buildAnchors } from './anchors.js';

/** `buildings: false` is `?buildings=off` (no B9 sites, no B10 lots); `expanded: false` is the 6x6 core map of the tests. */
export function generateLegacyWorld({ seed = DEFAULT_SEED, expanded = true, buildings = true } = {}) {
  const city = generateCity({ seed, expanded });
  if (buildings) applySites(city);
  reserveBusinessLots(city);
  reservePlazaUnits(city);
  city.anchors = buildAnchors(city);
  return city;
}
