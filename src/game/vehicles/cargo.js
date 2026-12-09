// The vehicle ledger preserves an item's identifier, dimensions and mass.
// Encode the ammo type and count in the identifier so the box can be unpacked after a load.
const SIZE = [0.26, 0.13, 0.18];
const BOX_KG = 0.4;
// Cartridge mass by weapon; calibers without an entry weigh as a pistol round.
const ROUNDS_KG = { kestrel: 0.012, tern: 0.015 };
const roundKg = weapon => ROUNDS_KG[weapon] ?? 0.012;

function contents(id) {
  const match = /^ammo:([^:]+):(\d+):/.exec(id);
  return match && { weapon: match[1], rounds: Number(match[2]) };
}

export function transferCargo(core, id, inventory, take) {
  const cargo = core.cargoState(id);
  if (!cargo?.accessible) return { ok: false, reason: 'Open the rear panel while the vehicle is stopped.' };
  if (take) {
    const boxes = cargo.items.map(item => ({ item, ammo: contents(item.id) })).filter(({ ammo }) => ammo);
    if (!boxes.length) return { ok: false, reason: 'The cargo hold is empty.' };
    const box = boxes.find(({ ammo }) => inventory.canReceive(ammo));
    if (!box) return { ok: false, reason: 'There’s no room in your ammo reserve for a box.' };
    const result = core.takeCargo(id, box.item.id);
    if (result.ok) inventory.receive(box.ammo);
    return { ...result, rounds: box.ammo.rounds };
  }
  const ammo = inventory.selectedBox();
  if (!ammo.rounds) return { ok: false, reason: 'No reserve ammo for the selected weapon.' };
  const prefix = `ammo:${ammo.weapon}:${ammo.rounds}:${id}:`;
  const used = new Set(cargo.items.map(item => item.id));
  let slot = 1;
  while (used.has(prefix + slot)) slot++;
  const result = core.storeCargo(id, {
    id: prefix + slot, sizeM: SIZE, massKg: BOX_KG + ammo.rounds * roundKg(ammo.weapon),
  });
  if (result.ok) inventory.withdraw(ammo);
  return { ...result, rounds: ammo.rounds };
}
