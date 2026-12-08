// Attribute frame intervals over a threshold to the functions the CPU profile sampled inside them.
// usage: node scripts/opencity-profile-spikes.mjs report.json [threshold-ms] [tier scenario]
import { readFile } from 'node:fs/promises';

const [reportPath, thresholdArg = '25', tierArg, scenarioArg] = process.argv.slice(2);
if (!reportPath) throw new Error('Pass the JSON report from opencity-gpu-bench.mjs (captured with --cpu-profile)');
const threshold = Number(thresholdArg);
const report = JSON.parse(await readFile(reportPath, 'utf8'));
const GENERIC = new Set(['(root)', '(program)', '(idle)', '(garbage collector)', 'render', 'frame', 'onFrame', 'wrapFrame', '', '(anonymous)']);

for (const backend of report.backends) for (const run of backend.runs) {
  if (!run.cpuProfile || (tierArg && run.tier !== tierArg) || (scenarioArg && run.scenario !== scenarioArg)) continue;
  const profile = JSON.parse(await readFile(run.cpuProfile, 'utf8'));
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const times = [];
  let at = profile.pageStartMs;
  for (const delta of profile.timeDeltas) { at += delta / 1000; times.push(at); }
  const label = id => {
    const { functionName, url, lineNumber } = nodes.get(id).callFrame;
    return `${functionName || '(anon)'}@${url.split('/').pop()}:${lineNumber + 1}`;
  };
  const samples = run.capture.samples;
  const windows = [];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].frameMs > threshold) windows.push({ start: samples[i - 1].startMs, end: samples[i].startMs, ms: samples[i].frameMs, at: samples[i].atMs });
  }
  console.log(`== ${run.tier} ${run.scenario}: ${windows.length} intervals over ${threshold} ms`);
  let cursor = 0;
  for (const window of windows) {
    while (cursor > 0 && times[cursor - 1] > window.start) cursor--;
    while (cursor < times.length && times[cursor] < window.start) cursor++;
    const self = new Map(), inclusive = new Map();
    for (let i = cursor; i < times.length && times[i] < window.end; i++) {
      const dt = (times[i] - (times[i - 1] ?? times[i])) ;
      let id = profile.samples[i];
      const name = label(id);
      self.set(name, (self.get(name) ?? 0) + dt);
      const seen = new Set();
      for (; id !== undefined; id = parent.get(id)) {
        const fn = nodes.get(id).callFrame.functionName;
        if (GENERIC.has(fn)) continue;
        const key = label(id);
        if (seen.has(key)) continue;
        seen.add(key);
        inclusive.set(key, (inclusive.get(key) ?? 0) + dt);
      }
    }
    const top = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.TOP ?? 5)).map(([name, ms]) => `${name} ${ms.toFixed(1)}`).join(' | ');
    console.log(`${(window.at / 1000).toFixed(2)}s ${window.ms.toFixed(1)}ms\n   self: ${top(self)}\n   incl: ${top(inclusive)}`);
  }
}
