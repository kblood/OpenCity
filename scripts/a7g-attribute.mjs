// Print every interval over the threshold in an a7g-hitch run with the per-frame detail and the
// functions the CPU profile sampled inside it.   node scripts/a7g-attribute.mjs <run.json> [threshold]
import { existsSync, readFileSync } from 'node:fs';

const [file, thresholdArg = '50'] = process.argv.slice(2);
const threshold = Number(thresholdArg);
const run = JSON.parse(readFileSync(file, 'utf8'));
const profilePath = file.replace(/\.json$/, '.cpuprofile');
let profile;
if (existsSync(profilePath)) profile = JSON.parse(readFileSync(profilePath, 'utf8'));
const GENERIC = new Set(['(root)', '(program)', '(idle)', 'render', 'frame', 'onFrame', '', '(anonymous)']);

let times = [], nodes, parent, label;
if (profile) {
  nodes = new Map(profile.nodes.map(n => [n.id, n]));
  parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  let at = profile.t0;
  for (const d of profile.timeDeltas) { at += d / 1000; times.push(at); }
  label = id => { const { functionName, url, lineNumber } = nodes.get(id).callFrame;
    return `${functionName || '(anon)'}@${url.split('/').pop()}:${lineNumber + 1}`; };
}
const t0 = profile?.captureT0 ?? 0;
console.log(file, JSON.stringify(run.summary.frameMs), 'activation', JSON.stringify(run.summary.boot?.activation));
for (const s of run.spikes.filter(s => s.frameMs > threshold)) {
  const r = s.row, p = s.prev;
  console.log(`\n@${(r.at / 1000).toFixed(2)}s interval ${s.frameMs.toFixed(1)} ms, idle gap ${s.gapMs.toFixed(1)}, prev cb ${p.callbackMs?.toFixed(1)} gpu ${p.gpuMs?.toFixed?.(1)}, this cb ${r.callbackMs?.toFixed(1)} gpu ${r.gpuMs?.toFixed?.(1)} calls ${r.calls}`);
  console.log('  prev cpu', JSON.stringify(p.cpu), 'delta', JSON.stringify(p.delta), 'progs', JSON.stringify(p.newPrograms?.map(x => x.name)));
  console.log('  this cpu', JSON.stringify(r.cpu), 'delta', JSON.stringify(r.delta), 'progs', JSON.stringify(r.newPrograms?.map(x => x.name)));
  if (p.webgl && Object.keys(p.webgl).length) console.log('  prev gl', JSON.stringify(p.webgl));
  if (r.webgl && Object.keys(r.webgl).length) console.log('  this gl', JSON.stringify(r.webgl));
  if (s.marks.length) console.log('  marks', JSON.stringify(s.marks.map(m => `${m.name}@${(m.at / 1000).toFixed(2)}`)));
  if (!profile) continue;
  // The interval runs from the previous callback start to this callback start.
  const start = t0 + p.at, end = t0 + r.at;
  const self = new Map(), incl = new Map();
  for (let i = 0; i < times.length; i++) {
    if (times[i] < start || times[i] >= end) continue;
    const dt = times[i] - (times[i - 1] ?? times[i]);
    let id = profile.samples[i];
    self.set(label(id), (self.get(label(id)) ?? 0) + dt);
    const seen = new Set();
    for (; id !== undefined; id = parent.get(id)) {
      if (GENERIC.has(nodes.get(id).callFrame.functionName)) continue;
      const k = label(id);
      if (seen.has(k)) continue;
      seen.add(k);
      incl.set(k, (incl.get(k) ?? 0) + dt);
    }
  }
  const top = (m, n = 8) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' | ');
  console.log('  self:', top(self));
  console.log('  incl:', top(incl, 12));
}
