// Combines the summary.json files of chained city-loop runs: outcome mix by type and variant, rule episodes and exposure.
//   node scripts/city-loop-aggregate.mjs test-results/city-loop/<run> [<run> ...]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const runs = process.argv.slice(2).map(dir => JSON.parse(readFileSync(resolve(dir, 'summary.json'), 'utf8')));
if (!runs.length) throw new Error('Pass one or more city-loop run directories');
const add = (table, key, sub, count) => {
  table[key] ??= {};
  table[key][sub] = (table[key][sub] ?? 0) + count;
};
const total = { committed: {}, outcomes: {}, stopped: {}, footChase: {}, pursued: 0, afterPursuit: 0, afterDispatch: 0,
  reasons: {}, parkedRefilled: 0 };
const rules = {};
for (const run of runs) {
  const mix = run.incidentBreakdown;
  if (!mix) continue;
  for (const [key, count] of Object.entries(mix.committed)) total.committed[key] = (total.committed[key] ?? 0) + count;
  for (const name of ['outcomes', 'stopped', 'footChase']) {
    for (const [key, table] of Object.entries(mix[name])) for (const [sub, count] of Object.entries(table)) add(total[name], key, sub, count);
  }
  total.pursued += mix.pursued;
  total.afterPursuit += mix.abandoned.afterPursuit;
  total.afterDispatch += mix.abandoned.afterDispatch;
  for (const [reason, count] of Object.entries(mix.abandoned.reasons)) total.reasons[reason] = (total.reasons[reason] ?? 0) + count;
  total.parkedRefilled += mix.parkedRefilled;
}
for (const run of runs) {
  for (const [rule, result] of Object.entries(run.rules)) {
    rules[rule] ??= { severity: result.severity, count: 0, hours: 0 };
    rules[rule].count += result.count;
    rules[rule].hours += result.hours;
  }
}
console.log(JSON.stringify({
  runs: runs.map(run => ({ tier: run.tier, seed: run.seed, seconds: run.elapsed, passed: run.passed, trips: run.tripsCompleted,
    incidents: run.counts.incident, errors: run.errors, framesP95: run.perf.frameMsP95 })),
  incidents: total,
  rules: Object.fromEntries(Object.entries(rules).filter(([, rule]) => rule.count).map(([name, rule]) =>
    [name, { ...rule, rate: rule.hours ? rule.count / rule.hours : null }])),
}, null, 2));
