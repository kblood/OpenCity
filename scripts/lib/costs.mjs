// Farm scheduling, stage 1: the learned cost table, ~/.opencity/gpu-farm/costs.json:
//   { version: 1, keys: { "<script|world|tier|os>": { samples: [{ vramMb, commitMb, sharedMb, at, ranAlone, source }] } } }
// The last 20 samples per key count; scripts/lib/job-class.mjs costFor turns them into a cost once there are 3.
// Writes go through a temp file and a rename, so a reader never sees half a file.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_COSTS = join(homedir(), '.opencity', 'gpu-farm', 'costs.json');
export const KEEP = 20;

/** The cost table, or an empty one when the file is missing or unreadable. */
export function loadCosts(file = DEFAULT_COSTS) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data.keys === 'object' && data.keys ? data : { version: 1, keys: {} };
  } catch { return { version: 1, keys: {} }; }
}

/** Appends samples ([{ key, sample }]) and keeps the last 20 per key. Never throws; true when written. */
export function appendCosts(file = DEFAULT_COSTS, entries = []) {
  if (!entries.length) return true;
  try {
    const data = loadCosts(file);
    for (const { key, sample } of entries) {
      const slot = data.keys[key] ?? { samples: [] };
      slot.samples = [...(slot.samples ?? []), sample].slice(-KEEP);
      data.keys[key] = slot;
    }
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}
