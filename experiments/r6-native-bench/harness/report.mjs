// Aggregates results/runs/*.json: per target, the median across runs and the spread (min-max) of each metric.
// Writes results/summary.json and results/summary.md (the tables in docs/research/R6_BROWSER_VS_NATIVE.md).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'results', 'runs');
const runs = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))).filter(r => !r.error);
const ORDER = ['chrome-headed', 'electron', 'native-dx12', 'native-vulkan', 'wasm-webgl', 'wasm-webgpu', 'chrome-headed-pptr', 'chrome-headless',
  'chrome-headless-poll', 'chrome-headless-uncapped', 'chrome-headless-swiftshader'];
const median = xs => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const METRICS = {
  fps: r => r.page.fps,
  simMean: r => r.page.simMs.mean,
  simP95: r => r.page.simMs.p95,
  renderMean: r => r.page.renderMs.mean,
  renderP95: r => r.page.renderMs.p95,
  mainMean: r => r.page.cpuMainMs.mean,
  mainP95: r => r.page.cpuMainMs.p95,
  gpuTimerP50: r => r.page.gpuMs?.p50 ?? NaN,
  gpuUtilPct: r => r.gpuUtil.meanPct ?? NaN,
  gpuEstMs: r => r.gpuUtil.estMsPerFrame ?? NaN,
  treeCpuMsPerFrame: r => r.tree.cpuMsPerFrame,
  cores: r => r.tree.cores,
  machinePct: r => r.tree.machinePct,
  wsMB: r => r.tree.wsMB,
  privMB: r => r.tree.privMB,
  firstFrameMs: r => r.startup.launchToFirstFrameMs,
  harnessCpuMsPerS: r => r.harness.cpuMsPerS,
  processes: r => r.tree.processes,
};
const summary = {};
for (const target of [...new Set(runs.map(r => r.target))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))) {
  const list = runs.filter(r => r.target === target);
  const row = { target, runs: list.length, renderer: list[0].page.renderer, drawCalls: list[0].page.drawCalls, checksum: list[0].page.checksum,
    affinities: [...new Set(list.flatMap(r => r.tree.affinities))], names: [...new Set(list.flatMap(r => r.tree.names))] };
  for (const [key, fn] of Object.entries(METRICS)) {
    const xs = list.map(fn).filter(Number.isFinite);
    row[key] = xs.length ? { median: median(xs), min: Math.min(...xs), max: Math.max(...xs) } : null;
  }
  summary[target] = row;
}
writeFileSync(join(root, 'results', 'summary.json'), JSON.stringify(summary, null, 2));

const f = (cell, digits = 2) => cell == null ? '—' : `${cell.median.toFixed(digits)} (${cell.min.toFixed(digits)}–${cell.max.toFixed(digits)})`;
const lines = ['| Target | Runs | FPS | Sim ms (mean) | Render submit ms (mean) | Main thread ms (p95) | GPU ms (timer p50) | GPU util % | CPU ms/frame, all processes | % of machine (16 threads) | Working set MB | Private MB | Launch → first frame ms |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
for (const row of Object.values(summary)) {
  lines.push(`| ${row.target} | ${row.runs} | ${f(row.fps, 1)} | ${f(row.simMean)} | ${f(row.renderMean)} | ${f(row.mainP95)} | ${f(row.gpuTimerP50)} | ${f(row.gpuUtilPct, 0)} | ${f(row.treeCpuMsPerFrame, 1)} | ${f(row.machinePct, 1)} | ${f(row.wsMB, 0)} | ${f(row.privMB, 0)} | ${f(row.firstFrameMs, 0)} |`);
}
lines.push('', '| Target | Harness (node) CPU ms per s | Processes in tree | Affinity masks seen | Renderer |', '|---|---|---|---|---|');
for (const row of Object.values(summary)) {
  lines.push(`| ${row.target} | ${f(row.harnessCpuMsPerS, 1)} | ${f(row.processes, 0)} | ${row.affinities.map(a => a == null ? '?' : `0x${a.toString(16)}`).join(', ')} | ${row.renderer} |`);
}
// CPU ms per frame by process type (browser main, GPU process, renderer, utilities; "main" alone for the exe).
const typed = runs.filter(r => r.tree.cpuMsPerFrameByType);
if (typed.length) {
  lines.push('', '| Target | CPU ms/frame by process type, median (min–max) |', '|---|---|');
  for (const row of Object.values(summary)) {
    const list = typed.filter(r => r.target === row.target);
    if (!list.length) continue;
    const types = [...new Set(list.flatMap(r => Object.keys(r.tree.cpuMsPerFrameByType)))];
    const cells = types.map(t => {
      const xs = list.map(r => r.tree.cpuMsPerFrameByType[t] ?? 0);
      return { t, m: median(xs), lo: Math.min(...xs), hi: Math.max(...xs) };
    }).sort((a, b) => b.m - a.m).filter(c => c.m >= 0.05);
    row.cpuByType = Object.fromEntries(cells.map(c => [c.t, { median: c.m, min: c.lo, max: c.hi }]));
    lines.push(`| ${row.target} | ${cells.map(c => `${c.t} ${c.m.toFixed(2)} (${c.lo.toFixed(2)}–${c.hi.toFixed(2)})`).join('; ')} |`);
  }
  writeFileSync(join(root, 'results', 'summary.json'), JSON.stringify(summary, null, 2));
}
writeFileSync(join(root, 'results', 'summary.md'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
