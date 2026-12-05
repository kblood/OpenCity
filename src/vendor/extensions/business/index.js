// GameSystems business extension (B10): the function layer of every business. Engine-free; binds to the B9 business slot
// contract (gamesystems.business-slot.v1). docs/business_system.md.
//
//   items.js      catalogue: food, drink, medicine, goods, fuel, loot
//   types.js      the type registry (every BUSINESS_TYPE), registerType for other lanes' shops
//   hours.js      opening hours by time of day, overnight spans
//   pricing.js    base * type * district * night surcharge
//   inventory.js  shelf stock and the player's bag
//   vitals.js     eating effects: health, armor, stamina and timed buffs
//   flow.js       customer queue: arriving, queued, served, leaving, fled
//   robbery.js    register, stick-up, cooldown, staff modes
//   fuel.js       pumps, refuelling, pump explosions, placeholder fuel store, car-wash hook
//   bank.js       account, ATM, vault heist
//   lines.js      staff and customer lines, bark categories for the V2 barks scheduler
//   system.js     createBusinessSystem: everything above bound to slots, persistence
export { createBusinessSystem, SLOT_SCHEMA, SAVE_SCHEMA } from './system.js';
export { ITEMS, LOOT, itemDef, isEdible } from './items.js';
export { BUSINESS_TYPES, TYPE_DEFS, registerType, typeDef } from './types.js';
export { normaliseHours, isOpenAt, hoursUntilOpen, hoursUntilClose, formatHours, formatClock } from './hours.js';
export { DEFAULT_DISTRICT_PRICE, districtFactor, priceOf, nightSurcharge } from './pricing.js';
export { createStock, createCarry } from './inventory.js';
export { createVitals, BUFFS } from './vitals.js';
export { createCustomerFlow, FLOW_TIERS } from './flow.js';
export { createRegister, createRobbery, createStaff } from './robbery.js';
export { createFuelService, createPlaceholderFuelStore, createCarWash, FUEL_DEFAULTS } from './fuel.js';
export { createBank, createLedger, createVault, BANK_DEFAULTS } from './bank.js';
export { BUSINESS_BARK_CATEGORIES, LINES, pickLine } from './lines.js';
export const capabilities = Object.freeze({ slotSchema: 'gamesystems.business-slot.v1', saveSchema: 'gamesystems.business.v1' });
