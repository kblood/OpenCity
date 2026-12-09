import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'test-results/a7f/verified';
const rows = [];
for (let run = 1; run <= 5; run++) {
  for (const mode of ['control', 'candidate']) {
    const folder = join(dir, mode + '-' + run);
    if (!existsSync(folder)) continue;
    const bundles = readdirSync(folder).filter(file => file.endsWith('.json')).sort().reverse();
    const reports = bundles.flatMap(file => {
      try { return [JSON.parse(readFileSync(join(folder, file), 'utf8'))]; } catch { return []; }
    });
    const report = reports.find(candidate => !candidate.errors.length && candidate.backends[0]?.runs.length === 2);
    if (!report) continue;
    for (const { tier, summary } of report.backends[0].runs) rows.push({
      tier, mode, run, draws: summary.renderer.calls.p50, draws95: summary.renderer.calls.p95,
      submit50: summary.cpuMs.renderSubmit.p50, submit95: summary.cpuMs.renderSubmit.p95,
      p95: summary.frameMs.p95, p99: summary.frameMs.p99, max: summary.frameMs.max, over33: summary.framesOver33,
      gpu95: summary.gpuMs?.p95, report: bundles[reports.indexOf(report)],
      bundle: Object.keys(report.build.bundles).find(file => /^index-.*\.js$/.test(file)),
    });
  }
}
const f = number => number.toFixed(1);
const series = [];
for (const tier of ['high', 'medium']) {
  console.log('| ' + tier.toUpperCase() + ' | Build | Draws p50 | Submit p50 / p95 ms | Frame p95 ms | Frame p99 ms | Worst ms | >33 ms |');
  console.log('|---:|---|---:|---:|---:|---:|---:|---:|');
  for (const row of rows.filter(row => row.tier === tier)) {
    const { run, mode, draws, submit50, submit95, p95, p99, max, over33 } = row;
    console.log(`| ${run} | ${mode} | ${draws} | ${f(submit50)} / ${f(submit95)} | ${f(p95)} | ${f(p99)} | ${f(max)} | ${over33} |`);
  }
  for (const mode of ['control', 'candidate']) {
    const list = rows.filter(row => row.tier === tier && row.mode === mode);
    if (!list.length) continue;
    const median = key => list.map(row => row[key]).sort((a, b) => a - b)[Math.floor(list.length / 2)];
    const result = { tier, mode, n: list.length, draws: median('draws'), submit50: median('submit50'), submit95: median('submit95'),
      p95: median('p95'), p99: median('p99'), worst: Math.max(...list.map(row => row.max)),
      over33: list.reduce((sum, row) => sum + row.over33, 0) };
    series.push(result);
    console.log(JSON.stringify(result));
  }
  console.log();
}
writeFileSync(join(dir, 'comparison.json'), JSON.stringify({ series, rows }, null, 2));

