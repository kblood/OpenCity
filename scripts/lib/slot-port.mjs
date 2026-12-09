// Farm scheduling, stage 1: the port a smoke's preview server listens on, per slot. Two jobs that run at the same time
// on one machine must not both bind 5564: slot k (OPENCITY_SLOT, 0..3, set by the slot pool) shifts every migrated
// default by 10000 × k. Slot 0, and a machine that never sets OPENCITY_SLOT, keep today's ports exactly.
// OPENCITY_SMOKE_PORT still wins in slot 0 (and with no slot), as it did for the smokes that read it; in slots 1-3 it is
// ignored, or every slot would bind the one port (the slot pool also drops it from a job's env).
//   import { slotPort } from './lib/slot-port.mjs';
//   preview: { host: '127.0.0.1', port: slotPort(5564), strictPort: true }
export const SLOT_STRIDE = 10_000;
export const MAX_SLOTS = 4;

/** The slot this process runs in (OPENCITY_SLOT), 0 when unset. Throws on a value outside 0..3. */
export function slotIndex(env = process.env) {
  const raw = env?.OPENCITY_SLOT;
  if (raw === undefined || raw === '') return 0;
  const slot = Number(raw);
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS) throw new Error(`OPENCITY_SLOT=${raw}: expected 0..${MAX_SLOTS - 1}`);
  return slot;
}

/** `def` shifted to this process's slot, or OPENCITY_SMOKE_PORT when that is set and the slot is 0. */
export function slotPort(def, env = process.env) {
  const slot = slotIndex(env);
  const override = Number(env?.OPENCITY_SMOKE_PORT);
  if (slot === 0 && Number.isInteger(override) && override > 0 && override < 65_536) return override;
  return Number(def) + SLOT_STRIDE * slot;
}

/** The port `def` becomes in slot `slot` (what a scheduler compares; no env involved). */
export const portInSlot = (def, slot) => Number(def) + SLOT_STRIDE * slot;
