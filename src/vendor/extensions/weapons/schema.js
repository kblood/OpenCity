// Catalog validation for the weapons extension (gamesystems.weapons.v1). Engine-free: no three.js, DOM or Node APIs.
// The same rules gate every consumer: a catalog that loads here also exports cleanly for Godot (tools/godot-catalog.mjs).

export const SCHEMA = 'gamesystems.weapons.v1';
export const FIRE_MODES = Object.freeze(['semi', 'burst', 'auto']);
export const ACTIONS = Object.freeze(['semi-auto', 'double-action', 'select-fire', 'pump', 'bolt', 'open-bolt']);
export const FEEDS = Object.freeze(['magazine', 'cylinder', 'tube', 'belt']);
export const SLOTS = Object.freeze(['optic', 'muzzle', 'under', 'side', 'mag', 'stock']);
export const LICENCES = Object.freeze(['MIT', 'CC0-1.0', 'CC-BY-4.0']);
export const ANIM_CLASSES = Object.freeze(['pistol', 'rifle', 'smg', 'shotgun', 'knife', 'bat', 'sword', 'throwable']);
export const HOLSTERS = Object.freeze(['hip-right', 'back', 'belt-left', 'thigh-right']);
export const MODIFIER_OPS = Object.freeze(['mul', 'add', 'set']);
// Gunshot mechanics a sound profile may name (GameSystems gunshot-audio banks: audio/gunshots/mech_<name>_NN.ogg).
export const SOUND_MECHANISMS = Object.freeze(['slide', 'carrier', 'cylinder', 'pump', 'bolt', 'none']);
// Stats an attachment may change. Paths are relative to a weapon's firearm block.
export const MODIFIABLE = Object.freeze(['range', 'reload', 'damage', 'interval',
  'spread.hip', 'spread.aim', 'spread.perShot', 'spread.max',
  'recoil.vertical', 'recoil.horizontal', 'recoil.recovery', 'recoil.kick',
  'handling.aimTime', 'handling.swapTime', 'handling.moveSpeed',
  'sound.loudness', 'flash.energy', 'flash.duration']);
// Real makes, models and accessory brands. A name containing one of these words is rejected, so a fictional catalog stays
// fictional. Calibre words (9 mm, gauge, magnum) are generic and allowed.
export const TRADEMARK_WORDS = Object.freeze(['glock', 'colt', 'beretta', 'sig', 'sauer', 'smith', 'wesson', 'remington',
  'mossberg', 'winchester', 'kalashnikov', 'ak47', 'ak-47', 'ar15', 'ar-15', 'm16', 'm4a1', 'uzi', 'mp5', 'heckler', 'koch',
  'scar', 'steyr', 'barrett', 'ruger', 'walther', 'benelli', 'springfield', 'kimber', 'taurus', 'eagle', 'fnh', 'galil',
  'tavor', 'famas', 'thompson', 'browning', 'luger', 'mauser', 'saiga', 'vepr', 'izhmash', 'aimpoint', 'eotech', 'trijicon',
  'surefire', 'streamlight', 'vortex', 'leupold', 'magpul', 'holosun', 'nightforce', 'zeiss', 'swarovski', 'bushnell',
  'kriss', 'vector', 'p90', 'dragunov', 'makarov', 'tokarev', 'stoner', 'armalite', 'daniel', 'noveske', 'cz', 'bren']);

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const inRange = (value, min, max) => isNumber(value) && value >= min && value <= max;

function words(text) {
  return String(text).toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
}

/** Denylisted words in `text`, whole or as a part of a hyphenated word ("Glock-style" hits "glock"). */
export function trademarkHits(text) {
  const found = words(text).flatMap(word => [word, ...word.split('-')]).filter(word => TRADEMARK_WORDS.includes(word));
  return [...new Set(found)];
}

function checkProvenance(entry, label, errors) {
  if (!LICENCES.includes(entry.licence)) errors.push(`${label}: licence must be one of ${LICENCES.join(', ')}`);
  const provenance = entry.provenance;
  if (!provenance || typeof provenance !== 'object') errors.push(`${label}: provenance is required`);
  else {
    if (provenance.origin !== 'original') errors.push(`${label}: provenance.origin must be "original"`);
    if (!provenance.source) errors.push(`${label}: provenance.source is required`);
  }
  for (const word of trademarkHits(`${entry.name} ${entry.description ?? ''}`)) {
    errors.push(`${label}: "${word}" reads as a real make or model`);
  }
}

function checkFirearm(weapon, catalog, label, errors) {
  const f = weapon.firearm;
  if (!catalog.ammo?.[f.ammo]) errors.push(`${label}: unknown ammo ${f.ammo}`);
  if (!Number.isSafeInteger(f.capacity) || f.capacity < 1 || f.capacity > 200) errors.push(`${label}: capacity must be a whole number from 1 to 200`);
  if (f.extendedCapacity !== undefined && (!Number.isSafeInteger(f.extendedCapacity) || f.extendedCapacity <= f.capacity)) {
    errors.push(`${label}: extendedCapacity must be a whole number above capacity`);
  }
  if (!FEEDS.includes(f.feed)) errors.push(`${label}: feed must be one of ${FEEDS.join(', ')}`);
  const unit = axis => Array.isArray(axis) && axis.length === 3 && axis.every(isNumber) && Math.abs(Math.hypot(...axis) - 1) < 1e-3;
  if (!unit(f.mechanism_axis_local)) errors.push(`${label}: mechanism_axis_local must be a unit vector`);
  if ((f.feed === 'magazine' || f.feed === 'belt') && !unit(f.magazine_insertion_axis_local)) errors.push(`${label}: magazine_insertion_axis_local must be a unit vector`);
  if (!ACTIONS.includes(f.action)) errors.push(`${label}: action must be one of ${ACTIONS.join(', ')}`);
  if (!Array.isArray(f.modes) || !f.modes.length) errors.push(`${label}: modes must list at least one fire mode`);
  else {
    if (new Set(f.modes).size !== f.modes.length) errors.push(`${label}: repeated fire mode`);
    for (const mode of f.modes) if (!FIRE_MODES.includes(mode)) errors.push(`${label}: unknown fire mode ${mode}`);
    if (!f.modes.includes(f.defaultMode)) errors.push(`${label}: defaultMode must be one of its modes`);
    if (f.modes.includes('burst') && !(Number.isSafeInteger(f.burst) && f.burst >= 2 && f.burst <= 5)) {
      errors.push(`${label}: burst mode needs a burst count from 2 to 5`);
    }
  }
  if (!inRange(f.interval, 0.03, 2)) errors.push(`${label}: interval must be 0.03 to 2 s`);
  if (!inRange(f.reload, 0.2, 6)) errors.push(`${label}: reload must be 0.2 to 6 s`);
  if (!inRange(f.damage, 1, 400)) errors.push(`${label}: damage must be 1 to 400`);
  if (!Number.isSafeInteger(f.pellets) || f.pellets < 1 || f.pellets > 16) errors.push(`${label}: pellets must be 1 to 16`);
  if (!inRange(f.range, 5, 600)) errors.push(`${label}: range must be 5 to 600 m`);
  if (!inRange(f.falloff, 0, 1)) errors.push(`${label}: falloff must be 0 to 1`);
  for (const key of ['vehicleDamage', 'tireDamage', 'impulse']) if (!inRange(f[key], 0, 20)) errors.push(`${label}: ${key} must be 0 to 20`);
  for (const key of ['hip', 'aim', 'perShot', 'max']) if (!inRange(f.spread?.[key], 0, 0.2)) errors.push(`${label}: spread.${key} must be 0 to 0.2 rad`);
  if (f.spread && f.spread.aim > f.spread.hip) errors.push(`${label}: aimed spread cannot exceed hip spread`);
  for (const key of ['vertical', 'horizontal', 'kick']) if (!inRange(f.recoil?.[key], 0, 0.2)) errors.push(`${label}: recoil.${key} must be 0 to 0.2`);
  if (!inRange(f.recoil?.recovery, 0.01, 5)) errors.push(`${label}: recoil.recovery must be 0.01 to 5 rad/s`);
  if (!inRange(f.handling?.aimTime, 0.05, 2) || !inRange(f.handling?.swapTime, 0.05, 3) || !inRange(f.handling?.moveSpeed, 0.5, 1.2)) {
    errors.push(`${label}: handling needs aimTime, swapTime and moveSpeed in range`);
  }
  if (!f.sound?.kind || !inRange(f.sound?.loudness, 1, 200)) errors.push(`${label}: sound needs a kind and a loudness radius`);
  if (!inRange(f.flash?.duration, 0, 0.5) || !inRange(f.flash?.energy, 0, 10)) errors.push(`${label}: flash needs duration and energy`);
}

function checkSoundProfiles(catalog, errors) {
  const profiles = catalog.soundProfiles;
  if (profiles === undefined) return;
  if (!profiles || typeof profiles !== 'object') { errors.push('soundProfiles must be an object'); return; }
  for (const [kind, p] of Object.entries(profiles)) {
    const label = `sound profile ${kind}`;
    if (!/^[a-z0-9-]+$/.test(p?.bank ?? '')) errors.push(`${label}: bank must be a lower-case kebab name`);
    if (!SOUND_MECHANISMS.includes(p?.mechanism)) errors.push(`${label}: mechanism must be one of ${SOUND_MECHANISMS.join(', ')}`);
    for (const key of ['crack', 'body', 'mech', 'tail']) if (!inRange(p?.[key], 0, 2)) errors.push(`${label}: ${key} gain must be 0 to 2`);
    for (const key of ['pitch', 'gain']) if (!inRange(p?.[key], 0, 0.3)) errors.push(`${label}: ${key} jitter must be 0 to 0.3`);
    if (!inRange(p?.farPop, 200, 8000)) errors.push(`${label}: farPop must be 200 to 8000 Hz`);
  }
}

function checkMelee(weapon, label, errors) {
  const m = weapon.melee;
  if (!['blade', 'blunt'].includes(m.kind)) errors.push(`${label}: melee.kind must be blade or blunt`);
  for (const key of ['length', 'mass', 'damage', 'reach', 'speed']) if (!inRange(m[key], 0, 3)) errors.push(`${label}: melee.${key} must be 0 to 3`);
}

/** Validate a catalog object. Returns { ok, errors } and never throws on malformed input. */
export function validateCatalog(catalog) {
  const errors = [];
  if (!catalog || typeof catalog !== 'object') return { ok: false, errors: ['catalog must be an object'] };
  if (catalog.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA}`);
  if (catalog.units !== 'metres' || catalog.up !== '+Y' || catalog.forward !== '-Z') errors.push('catalog axes must be metres, +Y up, -Z forward');
  if (!Array.isArray(catalog.weapons) || !Array.isArray(catalog.attachments)) return { ok: false, errors: [...errors, 'weapons and attachments must be arrays'] };
  const attachments = new Map();
  for (const [index, attachment] of catalog.attachments.entries()) {
    const label = `attachment ${attachment?.id ?? index}`;
    if (!attachment?.id || !/^[a-z0-9-]+$/.test(attachment.id)) { errors.push(`${label}: id must be lower-case kebab`); continue; }
    if (attachments.has(attachment.id)) errors.push(`${label}: duplicate id`);
    attachments.set(attachment.id, attachment);
    if (!SLOTS.includes(attachment.slot)) errors.push(`${label}: unknown slot ${attachment.slot}`);
    if (!attachment.name || !attachment.category) errors.push(`${label}: name and category are required`);
    if (!Array.isArray(attachment.modifiers)) errors.push(`${label}: modifiers must be an array`);
    else for (const modifier of attachment.modifiers) {
      if (!MODIFIABLE.includes(modifier.stat)) errors.push(`${label}: cannot modify ${modifier.stat}`);
      if (!MODIFIER_OPS.includes(modifier.op) || !isNumber(modifier.value)) errors.push(`${label}: modifier needs op and a finite value`);
      if (modifier.op === 'mul' && !(modifier.value > 0 && modifier.value <= 4)) errors.push(`${label}: mul must be in (0, 4]`);
    }
    if (attachment.slot === 'optic' && !inRange(attachment.optic?.magnification, 1, 16)) errors.push(`${label}: optic magnification must be 1 to 16`);
    if (attachment.slot === 'side' && !['flashlight', 'laser', 'combo'].includes(attachment.light?.kind)) errors.push(`${label}: side attachments need a light kind`);
    if (!Number.isSafeInteger(attachment.value) || attachment.value < 0) errors.push(`${label}: value must be a whole number`);
    checkProvenance({ ...attachment, provenance: { origin: 'original', ...attachment.provenance } }, label, errors);
    if (attachment.suppressor && catalog.soundProfiles && !catalog.soundProfiles[attachment.suppressor.sound]) {
      errors.push(`${label}: no sound profile for ${attachment.suppressor.sound}`);
    }
  }
  checkSoundProfiles(catalog, errors);
  const finishSets = catalog.finishes ?? {};
  for (const [set, list] of Object.entries(finishSets)) {
    if (!Array.isArray(list) || !list.some(finish => finish.id === 'factory')) errors.push(`finish set ${set} needs a factory finish`);
    for (const finish of list ?? []) {
      for (const [role, look] of Object.entries(finish.roles ?? {})) {
        if (!catalog.materialRoles?.[role]) errors.push(`finish ${finish.id}: unknown material role ${role}`);
        if (!/^#[0-9a-f]{6}$/i.test(look.color) || !inRange(look.metalness, 0, 1) || !inRange(look.roughness, 0, 1)) {
          errors.push(`finish ${finish.id}: ${role} needs a #rrggbb colour, metalness and roughness`);
        }
      }
    }
  }
  const ids = new Set();
  for (const [index, weapon] of catalog.weapons.entries()) {
    const label = `weapon ${weapon?.id ?? index}`;
    if (!weapon?.id || !/^[a-z0-9_]+$/.test(weapon.id)) { errors.push(`${label}: id must be lower-case snake`); continue; }
    if (ids.has(weapon.id)) errors.push(`${label}: duplicate id`);
    ids.add(weapon.id);
    const kind = catalog.classes?.[weapon.class];
    if (!kind) { errors.push(`${label}: unknown class ${weapon.class}`); continue; }
    if (!weapon.name) errors.push(`${label}: name is required`);
    if (!ANIM_CLASSES.includes(weapon.animClass)) errors.push(`${label}: animClass must be one of ${ANIM_CLASSES.join(', ')}`);
    if (weapon.hands !== 1 && weapon.hands !== 2) errors.push(`${label}: hands must be 1 or 2`);
    if (!HOLSTERS.includes(weapon.holster)) errors.push(`${label}: holster must be one of ${HOLSTERS.join(', ')}`);
    if (!weapon.model?.lod0 || !weapon.model?.lod1) errors.push(`${label}: model needs lod0 and lod1 files`);
    const d = weapon.dimensions;
    if (!inRange(d?.length, 0.02, 2) || !inRange(d?.height, 0.01, 0.5) || !inRange(d?.width, 0.005, 0.3) || !inRange(d?.mass, 0.05, 15)) {
      errors.push(`${label}: dimensions need length, height, width (m) and mass (kg) in a real-world range`);
    }
    const blocks = ['firearm', 'melee', 'throwable'].filter(key => weapon[key]);
    if (blocks.length !== 1) errors.push(`${label}: exactly one of firearm, melee or throwable`);
    const melee = weapon.class.startsWith('melee');
    if (melee && !weapon.melee) errors.push(`${label}: melee classes need a melee block`);
    if (weapon.class === 'throwable' && !weapon.throwable) errors.push(`${label}: throwables need a throwable block`);
    if (!melee && weapon.class !== 'throwable' && !weapon.firearm) errors.push(`${label}: firearm classes need a firearm block`);
    if (weapon.firearm) checkFirearm(weapon, catalog, label, errors);
    if (weapon.firearm?.sound?.kind && catalog.soundProfiles && !catalog.soundProfiles[weapon.firearm.sound.kind]) {
      errors.push(`${label}: no sound profile for ${weapon.firearm.sound.kind}`);
    }
    if (weapon.melee) checkMelee(weapon, label, errors);
    if (weapon.throwable && !catalog.ammo?.[weapon.throwable.ammo]) errors.push(`${label}: unknown throwable ammo`);
    for (const [slot, list] of Object.entries(weapon.slots ?? {})) {
      if (!weapon.firearm) { errors.push(`${label}: only firearms take attachments`); break; }
      if (!SLOTS.includes(slot)) errors.push(`${label}: unknown slot ${slot}`);
      for (const id of list) {
        const attachment = attachments.get(id);
        if (!attachment) { errors.push(`${label}: unknown attachment ${id}`); continue; }
        if (attachment.slot !== slot) errors.push(`${label}: ${id} mounts on ${attachment.slot}, not ${slot}`);
        if (attachment.fits?.ammo && !attachment.fits.ammo.includes(weapon.firearm.ammo)) errors.push(`${label}: ${id} does not fit ${weapon.firearm.ammo}`);
        if (id === 'extmag' && !weapon.firearm.extendedCapacity) errors.push(`${label}: extmag needs extendedCapacity`);
      }
    }
    for (const [slot, id] of Object.entries(weapon.defaults ?? {})) {
      if (!weapon.slots?.[slot]?.includes(id)) errors.push(`${label}: default ${id} is not offered on ${slot}`);
    }
    if (weapon.finishes && !finishSets[weapon.finishes]) errors.push(`${label}: unknown finish set ${weapon.finishes}`);
    checkProvenance(weapon, label, errors);
  }
  return { ok: errors.length === 0, errors };
}

/** Throw with every problem listed when a catalog is invalid; return it otherwise. */
export function assertCatalog(catalog) {
  const { ok, errors } = validateCatalog(catalog);
  if (!ok) throw new Error(`Invalid weapon catalog:\n- ${errors.join('\n- ')}`);
  return catalog;
}
