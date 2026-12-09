export const SAVE_VERSION = 1;
// A slot may carry `appearance` (C16, people/look-save.js: the player's look and owned clothes). It is optional and
// decoded tolerantly by the wardrobe: a slot without one (or with an unreadable one) loads with the preset look.
export const emptyProfile = () => ({ completed: {}, playTime: 0, hours: 9 });

export function decodeSave(text) {
  const data = JSON.parse(text);
  if (data.schema === 'gamesystems.checkpoint.v1') {
    return { version: SAVE_VERSION, world: data, profile: emptyProfile(), savedAt: null };
  }
  if (data.version !== SAVE_VERSION || data.world?.schema !== 'gamesystems.checkpoint.v1' ||
      !Number.isFinite(data.savedAt) || !Number.isFinite(data.profile?.playTime) ||
      data.profile.playTime < 0 || !Number.isFinite(data.profile.hours) ||
      !data.profile.completed || Array.isArray(data.profile.completed) ||
      typeof data.profile.completed !== 'object' ||
      Object.values(data.profile.completed).some(count => !Number.isSafeInteger(count) || count < 0)) {
    throw new Error('Unsupported or damaged save file.');
  }
  if (data.appearance !== undefined && (!data.appearance || typeof data.appearance !== 'object' || Array.isArray(data.appearance))) {
    const { appearance: _dropped, ...rest } = data;
    return rest;
  }
  return data;
}

export function createSaveSlots(storage, seed) {
  const prefix = `opencity:slots:${seed}:`;
  let active = Number(storage.getItem(prefix + 'active'));
  if (![1, 2, 3].includes(active)) active = 1;
  return {
    get active() { return active; },
    set active(slot) { storage.setItem(prefix + 'active', slot); active = slot; },
    read(slot) {
      const text = storage.getItem(prefix + slot) ?? (slot === 1 ? storage.getItem(`opencity:quicksave:${seed}`) : null);
      return text === null ? null : decodeSave(text);
    },
    write(slot, world, profile, appearance = null) {
      storage.setItem(prefix + slot, JSON.stringify({ version: SAVE_VERSION, world, profile, savedAt: Date.now(),
        ...(appearance ? { appearance } : {}) }));
    },
  };
}
