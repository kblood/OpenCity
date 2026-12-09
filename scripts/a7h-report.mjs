// A7h: aggregate a7g-hitch bench output (one JSON per run) into a before/after table.
//   node scripts/a7h-report.mjs <control dir> <candidate dir> [more dirs...]   (each dir holds the per-run .json files)
// Per tier and scenario: runs, frames over 100 ms and over 50 ms and the worst frame, by the A7g definition (the rAF timestamp
// interval, "frame") and by callback start to callback start ("gap"), which also sees a stall that ends before the next rAF stamp.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rows = new Map();
for (const dir of process.argv.slice(2)) {
  for (const name of readdirSync(dir).filter(n => n.endsWith('.json') && n !== 'report.json')) {
    const { summary } = JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
    const scenario = summary.scenario === 'long' ? 'night/rain drive' : `B7 ${summary.case}★`;
    const key = `${summary.tier}|${scenario}`;
    if (!rows.has(key)) rows.set(key, new Map());
    const byDir = rows.get(key);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(summary);
  }
}
const f = (n, d = 0) => n == null ? 'n/a' : n.toFixed(d);
const sum = (list, pick) => list.reduce((a, s) => a + (pick(s) ?? 0), 0);
const max = (list, pick) => Math.max(...list.map(s => pick(s) ?? 0));
console.log('| Tier | Scenario | Build | Runs | Frame >100 | Frame >50 | Frame max ms | Gap >100 | Gap >50 | Gap max ms |');
console.log('|---|---|---|---:|---:|---:|---:|---:|---:|---:|');
const totals = new Map();
for (const [key, byDir] of [...rows].sort()) {
  const [tier, scenario] = key.split('|');
  for (const [dir, list] of byDir) {
    const label = dir.split(/[\/]/).filter(Boolean).slice(-1)[0];
    const row = { runs: list.length, f100: sum(list, s => s.frameMs.over100), f50: sum(list, s => s.frameMs.over50), fmax: max(list, s => s.frameMs.max),
      g100: sum(list, s => s.startGapMs?.over100), g50: sum(list, s => s.startGapMs?.over50), gmax: max(list, s => s.startGapMs?.max) };
    console.log(`| ${tier} | ${scenario} | ${label} | ${row.runs} | ${row.f100} | ${row.f50} | ${f(row.fmax)} | ${row.g100} | ${row.g50} | ${f(row.gmax)} |`);
    const t = totals.get(label) ?? { runs: 0, f100: 0, f50: 0, fmax: 0, g100: 0, g50: 0, gmax: 0 };
    for (const k of ['runs', 'f100', 'f50', 'g100', 'g50']) t[k] += row[k];
    t.fmax = Math.max(t.fmax, row.fmax); t.gmax = Math.max(t.gmax, row.gmax);
    totals.set(label, t);
  }
}
console.log('\n| Build | Runs | Frame >100 | Frame >50 | Frame max ms | Gap >100 | Gap >50 | Gap max ms |\n|---|---:|---:|---:|---:|---:|---:|---:|');
for (const [label, t] of totals) console.log(`| ${label} | ${t.runs} | ${t.f100} | ${t.f50} | ${f(t.fmax)} | ${t.g100} | ${t.g50} | ${f(t.gmax)} |`);
