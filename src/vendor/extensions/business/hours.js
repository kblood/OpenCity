// GameSystems business extension: opening hours. Hours are hours of the day, 0..24 (fractions allowed).
//   { always: true }            open all day
//   { open: 9, close: 17 }      open from 09:00 up to 17:00
//   { open: 18, close: 3 }      overnight: open from 18:00 until 03:00 the next morning
//   close 24 is midnight.
const wrap = h => ((h % 24) + 24) % 24;

export function normaliseHours(hours) {
  if (!hours || hours.always) return { always: true };
  const open = Number(hours.open), close = Number(hours.close);
  if (!Number.isFinite(open) || !Number.isFinite(close) || open < 0 || open > 24 || close < 0 || close > 24) {
    throw new RangeError('Opening hours need open and close between 0 and 24');
  }
  if (open === close) return { always: true };
  return { open, close };
}

export function isOpenAt(hours, hour) {
  if (hours.always) return true;
  const h = wrap(hour), open = wrap(hours.open), close = hours.close === 24 ? 24 : wrap(hours.close);
  return open < close ? h >= open && h < close : h >= open || h < close;
}

/** Hours from `hour` until the next opening (0 when open). */
export function hoursUntilOpen(hours, hour) {
  if (isOpenAt(hours, hour)) return 0;
  return wrap(hours.open - wrap(hour));
}

/** Hours from `hour` until closing (Infinity for always-open, 0 when closed). */
export function hoursUntilClose(hours, hour) {
  if (hours.always) return Infinity;
  if (!isOpenAt(hours, hour)) return 0;
  const close = hours.close === 24 ? 24 : wrap(hours.close);
  return wrap(close - wrap(hour)) || 24;
}

export function formatHours(hours) {
  if (hours.always) return 'Open 24 hours';
  const f = h => { const x = wrap(h === 24 ? 0 : h), hh = Math.floor(x), mm = Math.round((x - hh) * 60); return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };
  return `${f(hours.open)}-${f(hours.close)}`;
}
export function formatClock(hour) {
  const x = wrap(hour), hh = Math.floor(x), mm = Math.floor((x - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
