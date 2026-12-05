// GameSystems business extension: the type registry. Every type name is one of the B9 slot contract's BUSINESS_TYPES
// (gamesystems.business-slot.v1). A type says what the business sells, when it trades, who works there, how people queue,
// and how a robbery plays. Other lanes plug in with registerType (clothing, barber, gun-store and mod-shop are core-only:
// they get inventory, pricing, transactions, hours, staff and robbery, and bring their own UI).
export const BUSINESS_TYPES = Object.freeze(['convenience', 'fuel', 'fast-food', 'cafe', 'bakery', 'pizza', 'diner', 'food-truck',
  'supermarket', 'liquor', 'pharmacy', 'hardware', 'electronics', 'phone', 'car-dealer', 'bike-shop', 'laundromat', 'dry-cleaner',
  'nail-salon', 'barber', 'clothing', 'tattoo', 'pet-store', 'pawn', 'gun-store', 'bank', 'post-office', 'hotel', 'motel-office', 'bar',
  'nightclub', 'cinema', 'arcade', 'bowling', 'gym', 'car-wash', 'self-storage', 'mod-shop', 'parking']);

const kitchen = qty => ({ qty: Infinity, cap: qty });
const shelf = (qty = 8) => ({ qty, cap: qty });
const menu = (ids, stock = shelf) => ids.map(id => ({ id, ...stock() }));

const RETAIL_FLOW = { interval: 16, serve: [2.5, 4.5], patience: 28, curve: [[0, .3], [7, .8], [12, 1.1], [17, 1.4], [21, .9], [24, .3]] };
const MEAL_FLOW = { interval: 12, serve: [3.5, 6], patience: 40, curve: [[0, .15], [6, .6], [8, 1], [12, 1.7], [15, .8], [18, 1.8], [21, 1], [24, .25]] };
const QUIET_FLOW = { interval: 30, serve: [3, 6], patience: 40, curve: [[0, 0], [9, 1], [13, 1.2], [17, 1], [24, 0]] };
const ROBBERY = { robbable: true, durationS: 5, cooldownS: 65, payout: [55, 240], alarmDelayS: 1.4, heat: 'storeRobbery', clerkFlees: true };
const BIG_ROBBERY = { robbable: true, durationS: 8, cooldownS: 140, payout: [180, 700], alarmDelayS: 0.6, heat: 'storeRobbery', clerkFlees: false };

export const TYPE_DEFS = {};
export function registerType(def) {
  if (!def?.id || typeof def.id !== 'string') throw new TypeError('A business type needs an id');
  TYPE_DEFS[def.id] = Object.freeze({
    label: def.id, category: 'retail', markup: 1, staffRole: 'clerk', services: ['shop'], menu: [], hours: { always: true },
    flow: RETAIL_FLOW, robbery: ROBBERY, register: [120, 420], lines: 'retail', ...def,
  });
  return TYPE_DEFS[def.id];
}

// --- stores ---
registerType({ id: 'convenience', label: 'Convenience store', hours: { always: true }, nightSurcharge: 1.12, markup: 1.1,
  menu: menu(['water', 'cola', 'lemonade', 'energy_drink', 'coffee', 'snack_bar', 'crisps', 'sandwich', 'hot_dog', 'bandage', 'painkillers',
    'batteries', 'lighter', 'phone_charger']) });
registerType({ id: 'fuel', label: 'Fuel station', staffRole: 'attendant', services: ['shop', 'pumps'], hours: { always: true }, nightSurcharge: 1.1,
  markup: 1.12, menu: menu(['water', 'cola', 'energy_drink', 'coffee', 'snack_bar', 'crisps', 'sandwich', 'hot_dog', 'bandage', 'batteries',
    'jerry_can', 'map_book']), pumps: { fuels: ['petrol_regular', 'petrol_premium', 'diesel'] } });
registerType({ id: 'supermarket', label: 'Grocery', staffRole: 'cashier', hours: { open: 7, close: 23 }, markup: 0.92, register: [300, 900],
  menu: menu(['water', 'cola', 'lemonade', 'bread_loaf', 'apple', 'tin_beans', 'sandwich', 'salad', 'snack_bar', 'crisps', 'bandage',
    'vitamins', 'batteries'], () => shelf(12)) });
registerType({ id: 'liquor', label: 'Liquor store', hours: { open: 10, close: 23 }, markup: 1.05,
  menu: menu(['beer', 'wine', 'whisky', 'cola', 'crisps', 'lighter'], () => shelf(10)) });
registerType({ id: 'pharmacy', label: 'Pharmacy', staffRole: 'clerk', hours: { open: 8, close: 21 }, markup: 1.08, register: [150, 480],
  menu: menu(['bandage', 'painkillers', 'first_aid', 'vitamins', 'antiseptic', 'water', 'energy_drink'], () => shelf(8)) });
registerType({ id: 'hardware', label: 'Hardware store', hours: { open: 7, close: 19 }, markup: 1,
  menu: menu(['toolkit', 'duct_tape', 'rope', 'paint_tin', 'cable', 'batteries', 'torch', 'spark_plugs', 'jerry_can'], () => shelf(6)),
  flow: QUIET_FLOW });
registerType({ id: 'electronics', label: 'Electronics store', hours: { open: 10, close: 20 }, markup: 1.12, register: [220, 700],
  menu: menu(['headphones', 'phone_charger', 'radio_set', 'batteries', 'cable', 'phone_case'], () => shelf(5)), flow: QUIET_FLOW });
registerType({ id: 'phone', label: 'Phone shop', hours: { open: 10, close: 19 }, markup: 1.1, menu: menu(['phone_charger', 'phone_case', 'headphones'], () => shelf(6)), flow: QUIET_FLOW });
registerType({ id: 'pawn', label: 'Pawn shop', hours: { open: 10, close: 19 }, staffRole: 'clerk', services: ['shop', 'pawn'], markup: 0.9,
  register: [400, 1100], pawn: { buyRate: 0.55, fenceRate: 0.35 }, menu: menu(['headphones', 'torch', 'toolkit', 'radio_set'], () => shelf(3)),
  flow: QUIET_FLOW });
registerType({ id: 'bakery', label: 'Bakery', category: 'food', hours: { open: 5, close: 15 }, flow: MEAL_FLOW,
  menu: menu(['pastry', 'bread_loaf', 'sandwich', 'coffee', 'latte', 'milkshake'], () => shelf(10)) });

// --- food ---
registerType({ id: 'fast-food', label: 'Fast food', category: 'food', staffRole: 'cashier', services: ['counter', 'drive-thru'], hours: { open: 6, close: 24 },
  flow: MEAL_FLOW, lines: 'food', register: [250, 800], robbery: { ...ROBBERY, payout: [90, 320] },
  menu: menu(['burger', 'fries', 'nuggets', 'hot_dog', 'cola', 'milkshake', 'coffee', 'water', 'salad'], () => kitchen(99)), prep: { base: 3, each: 1.6 } });
registerType({ id: 'diner', label: 'Diner', category: 'food', staffRole: 'cook', services: ['counter', 'seating'], hours: { open: 6, close: 23 },
  flow: MEAL_FLOW, lines: 'food', markup: 1.05,
  menu: menu(['breakfast_plate', 'pancakes', 'burger', 'fries', 'salad', 'coffee', 'cola', 'milkshake', 'pastry'], () => kitchen(99)), prep: { base: 4, each: 2 } });
registerType({ id: 'cafe', label: 'Cafe', category: 'food', staffRole: 'cashier', hours: { open: 6, close: 18 }, flow: MEAL_FLOW, lines: 'food', markup: 1.1,
  menu: menu(['coffee', 'latte', 'pastry', 'sandwich', 'milkshake', 'water', 'salad'], () => kitchen(99)), prep: { base: 2.5, each: 1.4 } });
registerType({ id: 'pizza', label: 'Pizzeria', category: 'food', staffRole: 'cook', services: ['counter', 'seating'], hours: { open: 11, close: 24 },
  flow: MEAL_FLOW, lines: 'food', menu: menu(['pizza_slice', 'pizza_pie', 'salad', 'cola', 'beer', 'water'], () => kitchen(99)), prep: { base: 3.5, each: 2 } });
registerType({ id: 'food-truck', label: 'Food truck', category: 'food', staffRole: 'cook', hours: { open: 11, close: 22 }, flow: MEAL_FLOW, lines: 'food',
  menu: menu(['hot_dog', 'burger', 'fries', 'cola', 'water'], () => kitchen(99)), prep: { base: 2.5, each: 1.4 }, robbery: { ...ROBBERY, payout: [40, 150] } });
registerType({ id: 'bar', label: 'Bar', category: 'food', staffRole: 'clerk', hours: { open: 17, close: 3 }, flow: MEAL_FLOW, lines: 'food', markup: 1.15,
  menu: menu(['beer', 'wine', 'whisky', 'crisps', 'water'], () => shelf(30)) });

// --- money and services ---
registerType({ id: 'bank', label: 'Bank branch', category: 'finance', staffRole: 'teller', services: ['bank', 'atm'], hours: { open: 9, close: 17 },
  flow: QUIET_FLOW, lines: 'bank', register: [1500, 4000], robbery: BIG_ROBBERY, vault: { cash: 38000, drillS: 18, bagCap: 24000, cooldownS: 900 } });
registerType({ id: 'car-wash', label: 'Car wash', category: 'service', staffRole: 'attendant', services: ['wash-bay'], hours: { open: 7, close: 21 },
  menu: [{ id: 'car_wash_basic', qty: Infinity, cap: 1 }, { id: 'car_wash_full', qty: Infinity, cap: 1 }], flow: QUIET_FLOW, register: [60, 200] });
// Core-only types other lanes build their flow on (inventory, price, transactions, hours, staff and robbery come from here).
registerType({ id: 'clothing', label: 'Clothing store', category: 'plug', plug: 'C12', hours: { open: 10, close: 20 }, register: [250, 800], flow: QUIET_FLOW });
registerType({ id: 'barber', label: 'Barber', category: 'plug', plug: 'C12', staffRole: 'stylist', hours: { open: 9, close: 19 }, register: [100, 300], flow: QUIET_FLOW });
registerType({ id: 'gun-store', label: 'Gun store', category: 'plug', plug: 'W2', hours: { open: 10, close: 19 }, register: [500, 1600], flow: QUIET_FLOW,
  robbery: { ...ROBBERY, payout: [220, 600], cooldownS: 180 } });
registerType({ id: 'mod-shop', label: 'Mod shop', category: 'plug', plug: 'M5', staffRole: 'mechanic', hours: { open: 8, close: 19 }, register: [300, 900], flow: QUIET_FLOW });
registerType({ id: 'car-dealer', label: 'Car dealer', category: 'plug', plug: 'M5', hours: { open: 9, close: 19 }, register: [800, 2400], flow: QUIET_FLOW });
// Everything else in the contract is a plain service unit: it keeps hours, staff and robbery but sells nothing yet.
for (const id of BUSINESS_TYPES) if (!TYPE_DEFS[id]) registerType({ id, category: 'service', hours: { open: 9, close: 18 }, flow: QUIET_FLOW, register: [60, 240] });
// Standalone ATM (the contract carries ATMs as a service kind; this type is for a free-standing machine slot).
registerType({ id: 'atm', label: 'ATM', category: 'finance', staffRole: null, services: ['atm'], hours: { always: true }, register: [0, 0],
  robbery: { robbable: false }, flow: { interval: 40, serve: [4, 7], patience: 20, curve: [[0, .4], [12, 1], [24, .4]] }, lines: 'bank' });

export function typeDef(id) { return TYPE_DEFS[id] ?? null; }
