// Real-size generators (R7-3), registered by archetype id. The legacy GENERATORS (generators.js) are not touched.
import { gasStationReal } from './real-roadside.js';
import { apartmentReal, towerReal } from './real-highrise.js';
import { stripCentreReal, supermarketReal } from './real-retail.js';
import { houseReal } from './real-house.js';
import { lockupRowReal, motelReal, parkingGarageReal, warehouseReal } from './real-structures.js';

export const REAL_GENERATORS = Object.freeze({
  'gas-station-real': gasStationReal,
  'motel-real': motelReal,
  'parking-garage-real': parkingGarageReal,
  'lockup-row-real': lockupRowReal,
  'warehouse-real': warehouseReal,
  'tower-real': towerReal,
  'apartment-real': apartmentReal,
  'strip-centre-real': stripCentreReal,
  'supermarket-real': supermarketReal,
  'house-real': houseReal,
});

/** Generates a real-profile descriptor in lot space. */
export function generateReal(archetype, id, options) {
  const make = REAL_GENERATORS[archetype];
  if (!make) throw new RangeError(`No real-size generator for archetype ${archetype}`);
  return make(id, options);
}
