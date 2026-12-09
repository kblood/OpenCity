// GameSystems business extension: the item catalogue. Pure data. Prices are whole dollars (fuel is per litre).
//   kind     food | drink | medicine | goods | fuel | loot
//   eat      seconds the eating or drinking animation takes (host plays it, the kit only reports it)
//   effects  health, armor, stamina (points) and buffs (ids from BUFFS in vitals.js), applied when the item is used
//   carry    can be carried in the player's inventory (a bag slot each, stack up to `stack`)
// Names are generic or original. No brand, logo or product name from the real world.
const food = (id, name, price, health, stamina, extra = {}) => ({ id, name, kind: 'food', price, eat: 2.2, stack: 6, carry: true,
  effects: { health, stamina }, ...extra });
const drink = (id, name, price, health, stamina, extra = {}) => ({ id, name, kind: 'drink', price, eat: 1.6, stack: 6, carry: true,
  effects: { health, stamina }, ...extra });

export const ITEMS = Object.freeze(Object.fromEntries([
  food('snack_bar', 'Oat snack bar', 2, 4, 14),
  food('crisps', 'Salted crisps', 2, 3, 10),
  food('sandwich', 'Egg and cress sandwich', 5, 14, 22, { eat: 3 }),
  food('hot_dog', 'Hot dog', 4, 12, 18, { eat: 2.6 }),
  food('burger', 'Flame-grilled burger', 7, 20, 26, { eat: 3, effects: { health: 20, stamina: 26, buffs: ['well_fed'] } }),
  food('fries', 'Basket of fries', 3, 8, 16),
  food('nuggets', 'Crispy chicken bites', 5, 14, 20),
  food('pizza_slice', 'Pizza slice', 4, 14, 20, { eat: 2.6 }),
  food('pizza_pie', 'Whole pizza', 14, 45, 50, { eat: 6, stack: 2, effects: { health: 45, stamina: 50, buffs: ['well_fed'] } }),
  food('salad', 'Garden salad', 7, 16, 18, { eat: 3 }),
  food('noodle_bowl', 'Noodle bowl', 8, 24, 30, { eat: 4, effects: { health: 24, stamina: 30, buffs: ['well_fed'] } }),
  food('breakfast_plate', 'Breakfast plate', 10, 34, 36, { eat: 5, stack: 3, effects: { health: 34, stamina: 36, buffs: ['well_fed'] } }),
  food('pancakes', 'Pancake stack', 8, 24, 34, { eat: 4, stack: 3 }),
  food('pastry', 'Custard pastry', 3, 8, 18),
  food('bread_loaf', 'Bread loaf', 3, 12, 14, { stack: 3 }),
  food('apple', 'Orchard apple', 1, 6, 8),
  food('tin_beans', 'Tin of beans', 2, 10, 12, { stack: 8 }),
  drink('water', 'Spring water', 1, 0, 14),
  drink('cola', 'Fizzy cola', 2, 0, 18),
  drink('lemonade', 'Cloudy lemonade', 2, 2, 16),
  drink('coffee', 'Black coffee', 3, 0, 22, { effects: { stamina: 22, buffs: ['second_wind'] } }),
  drink('latte', 'Milky latte', 4, 3, 24, { effects: { health: 3, stamina: 24, buffs: ['second_wind'] } }),
  drink('milkshake', 'Thick shake', 4, 8, 14),
  drink('energy_drink', 'Volt energy drink', 4, 0, 40, { effects: { stamina: 40, buffs: ['second_wind'] } }),
  drink('beer', 'Lager', 4, 0, -6, { alcohol: true, effects: { stamina: -6, buffs: ['tipsy'] } }),
  drink('whisky', 'Single malt', 22, 0, -10, { alcohol: true, stack: 3, effects: { stamina: -10, health: 8, buffs: ['tipsy', 'numb'] } }),
  drink('wine', 'Red wine', 14, 0, -6, { alcohol: true, stack: 3, effects: { stamina: -6, buffs: ['tipsy'] } }),
  { id: 'bandage', name: 'Bandage roll', kind: 'medicine', price: 4, eat: 1.4, stack: 8, carry: true, effects: { health: 15 } },
  { id: 'painkillers', name: 'Painkillers', kind: 'medicine', price: 9, eat: 1.2, stack: 6, carry: true,
    effects: { health: 10, buffs: ['numb'] } },
  { id: 'first_aid', name: 'First-aid kit', kind: 'medicine', price: 24, eat: 3, stack: 3, carry: true, effects: { health: 45 } },
  { id: 'vitamins', name: 'Daily vitamins', kind: 'medicine', price: 8, eat: 1.2, stack: 4, carry: true,
    effects: { stamina: 20, buffs: ['steady'] } },
  { id: 'antiseptic', name: 'Antiseptic spray', kind: 'medicine', price: 6, eat: 1.6, stack: 4, carry: true, effects: { health: 8 } },
  ...[['batteries', 'Battery pack', 7], ['torch', 'Torch', 12], ['phone_charger', 'Phone charger', 15], ['headphones', 'Headphones', 28],
    ['radio_set', 'Pocket radio', 22], ['toolkit', 'Toolkit', 45], ['duct_tape', 'Duct tape', 6], ['rope', 'Rope coil', 14],
    ['paint_tin', 'Paint tin', 18], ['cable', 'Cable reel', 11], ['spark_plugs', 'Spark plugs', 16], ['jerry_can', 'Jerry can', 20],
    ['map_book', 'Road atlas', 9], ['lighter', 'Lighter', 3], ['sunglasses', 'Sunglasses', 16], ['phone_case', 'Phone case', 12]]
    .map(([id, name, price]) => ({ id, name, kind: 'goods', price, stack: 9, carry: true, effects: {} })),
  { id: 'petrol_regular', name: 'Regular petrol', kind: 'fuel', price: 1.55, unit: 'L', fuel: 'petrol', stack: 0, carry: false, effects: {} },
  { id: 'petrol_premium', name: 'Premium petrol', kind: 'fuel', price: 1.85, unit: 'L', fuel: 'petrol', stack: 0, carry: false, effects: {} },
  { id: 'diesel', name: 'Diesel', kind: 'fuel', price: 1.7, unit: 'L', fuel: 'diesel', stack: 0, carry: false, effects: {} },
  { id: 'car_wash_basic', name: 'Basic wash', kind: 'service', price: 8, stack: 0, carry: false, effects: {} },
  { id: 'car_wash_full', name: 'Full wash and wax', kind: 'service', price: 18, stack: 0, carry: false, effects: {} },
].map(item => [item.id, Object.freeze({ ...item, effects: Object.freeze({ ...item.effects }) })])));

export const LOOT = Object.freeze({
  // Things a player can carry out of a robbery or a job and sell at a pawn shop. Base value is what the pawn pays at 100 %.
  watch: { id: 'watch', name: 'Wristwatch', value: 90 }, ring: { id: 'ring', name: 'Gold ring', value: 140 },
  laptop: { id: 'laptop', name: 'Laptop', value: 180 }, console: { id: 'console', name: 'Games console', value: 120 },
  camera: { id: 'camera', name: 'Camera', value: 95 }, phone: { id: 'phone', name: 'Smartphone', value: 70 },
  radio: { id: 'radio', name: 'Car radio', value: 55 }, necklace: { id: 'necklace', name: 'Pearl necklace', value: 160 },
  bag_of_cash: { id: 'bag_of_cash', name: 'Marked bills', value: 0 },
});

export function itemDef(id) { return ITEMS[id] ?? LOOT[id] ?? null; }
export function isEdible(id) {
  const def = ITEMS[id];
  return Boolean(def) && ['food', 'drink', 'medicine'].includes(def.kind);
}
