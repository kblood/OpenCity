export const SAVE_VERSION = 1;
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
    write(slot, world, profile) {
      storage.setItem(prefix + slot, JSON.stringify({ version: SAVE_VERSION, world, profile, savedAt: Date.now() }));
    },
  };
}
