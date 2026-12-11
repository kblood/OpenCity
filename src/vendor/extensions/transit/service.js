// Time-of-day service: which period (night / day / peak) the clock is in, the headway each line runs in it, and how many
// people want to travel. Headways are in simulation seconds; the hour only chooses the period and the demand.

export const DEFAULT_PERIODS = Object.freeze([
  { id: 'night', from: 22, to: 5 },
  { id: 'peak', from: 7, to: 9.5 },
  { id: 'peak', from: 16, to: 18.5 },
]);

const within = (hour, from, to) => from <= to ? hour >= from && hour < to : hour >= from || hour < to;

/** 'night' | 'peak' | 'day' for an hour (0-24, wrapping). */
export function periodAt(hour, periods = DEFAULT_PERIODS) {
  const h = ((hour % 24) + 24) % 24;
  for (const p of periods) if (within(h, p.from, p.to)) return p.id;
  return 'day';
}

/**
 * Headway in seconds for a line at an hour, or null when the line does not run. `service` is { day, night, peak }:
 * a number is a headway, null/0 means no service in that period, a missing key falls back to `day`.
 */
export function headwayAt(service, hour, periods = DEFAULT_PERIODS) {
  const period = periodAt(hour, periods);
  const value = Object.hasOwn(service, period) ? service[period] : service.day;
  return value ? value : null;
}

const bump = (hour, centre, width) => {
  const d = Math.min(Math.abs(hour - centre), 24 - Math.abs(hour - centre));
  return Math.exp(-(d * d) / (2 * width * width));
};

/** Relative demand 0.06..~1.5: quiet at night, commuter peaks at ~8 and ~17.3, a midday plateau. */
export function demandAt(hour) {
  const h = ((hour % 24) + 24) % 24;
  return 0.06 + 0.2 * bump(h, 13, 4.5) + 1.0 * bump(h, 8, 1.2) + 1.05 * bump(h, 17.3, 1.5) + 0.35 * bump(h, 12.5, 1.6) + 0.25 * bump(h, 21, 1.5);
}
