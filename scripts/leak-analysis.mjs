// Pure helpers shared by scripts/t6a-b-leak-trace.mjs and tests/leak-analysis.test.js.
// A series is [{ seconds, value }]. Leak-vs-warm-up classification is by 5-minute chunk means and by the least-squares slope
// of everything after the warm-up window, so a curve that climbs early and then flattens is not reported as a leak.

export const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Least-squares slope in value-units per minute, or null when fewer than two distinct times. */
export function slopePerMinute(series) {
  if (series.length < 2) return null;
  const x = series.map(point => point.seconds / 60), y = series.map(point => point.value);
  const xMean = mean(x), yMean = mean(y);
  const variance = x.reduce((sum, value) => sum + (value - xMean) ** 2, 0);
  if (!variance) return null;
  return x.reduce((sum, value, index) => sum + (value - xMean) * (y[index] - yMean), 0) / variance;
}

/** Mean of each consecutive `chunkSeconds` window ([0,300), [300,600) ...; the final sample belongs to the last window). */
export function chunkMeans(series, chunkSeconds = 300) {
  if (!series.length) return [];
  const last = series.at(-1).seconds;
  const count = Math.max(1, Math.ceil(last / chunkSeconds - 1e-9));
  return Array.from({ length: count }, (_, index) => {
    const from = index * chunkSeconds, to = from + chunkSeconds;
    const rows = series.filter(point => point.seconds >= from && (point.seconds < to || (index === count - 1 && point.seconds <= to + 1e-9)));
    return rows.length ? mean(rows.map(point => point.value)) : null;
  });
}

/**
 * Verdict for one metric.
 *  - flat:     the whole run stays within `tolerance` of its starting level
 *  - bounded:  it rises during the first `warmupSeconds`, then the post-warm-up fit projects less than `tolerance`
 *              of further growth over `projectSeconds`
 *  - growing:  the post-warm-up fit projects `tolerance` or more over `projectSeconds`
 * tolerance is absolute, in the metric's unit (e.g. 8 geometries, 1 MiB).
 */
export function classify(series, { warmupSeconds = 300, projectSeconds = 3600, tolerance = 1 } = {}) {
  const warmed = series.filter(point => point.seconds >= warmupSeconds);
  const early = series.filter(point => point.seconds < warmupSeconds);
  const chunks = chunkMeans(series);
  const slope = slopePerMinute(warmed);
  const projected = slope == null ? null : slope * projectSeconds / 60;
  const rise = early.length && warmed.length ? mean(warmed.map(point => point.value)) - early[0].value : 0;
  let verdict;
  if (projected == null) verdict = 'insufficient';
  else if (projected >= tolerance) verdict = 'growing';
  else verdict = Math.abs(rise) >= tolerance ? 'bounded' : 'flat';
  return { verdict, slopePerMinute: slope, projected, warmupRise: rise, chunks };
}
