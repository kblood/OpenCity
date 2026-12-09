// A7h: long busy runs in a CPU profile, independent of the frame samples (whose clock is offset from the profile by tens of ms).
// A run is consecutive non-idle samples; a run over the threshold is a long main-thread task (or several back to back). Prints the
// frames with the most inclusive time, so rAF frames (Ee wrapper) and everything else can be told apart.
//   node scripts/a7h-busy.mjs <run.cpuprofile> <assets dir> [thresholdMs=45] [gapMs=1.5]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [file, assets, thresholdArg = '45', mergeArg = '1.5'] = process.argv.slice(2);
const threshold = Number(thresholdArg), merge = Number(mergeArg);
const profile = JSON.parse(readFileSync(file, 'utf8'));
const sources = new Map();
const lines = name => { if (!sources.has(name)) { try { sources.set(name, readFileSync(resolve(assets, name), 'utf8').split('\n')); } catch { sources.set(name, null); } } return sources.get(name); };
const nodes = new Map(profile.nodes.map(n => [n.id, n]));
const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const key = id => { const f = nodes.get(id).callFrame; return `${f.functionName || '(anon)'}@${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`; };
const idle = id => nodes.get(id).callFrame.functionName === '(idle)';
let at = 0; const times = profile.timeDeltas.map(d => (at += d / 1000));
// The frame wrapper is the most inclusive named function: every rAF frame runs inside it. Work outside it is not frame time.
const inclusive = new Map();
for (let i = 0; i < profile.samples.length; i++) {
  const dt = profile.timeDeltas[i + 1] / 1000 || 0, seen = new Set();
  for (let id = profile.samples[i]; id !== undefined; id = parent.get(id)) { const k = key(id); if (seen.has(k) || k.startsWith('(')) continue; seen.add(k); inclusive.set(k, (inclusive.get(k) ?? 0) + dt); }
}
const wrapper = process.env.FRAME_KEY ?? [...inclusive].sort((a, b) => b[1] - a[1])[0][0];
console.log('frame wrapper', wrapper);
const outside = id => { for (; id !== undefined; id = parent.get(id)) if (key(id) === wrapper) return false; return true; };
const runs = []; let run = null;
for (let i = 0; i < profile.samples.length; i++) {
  const dt = profile.timeDeltas[i + 1] / 1000 || 0;
  if (idle(profile.samples[i]) || !outside(profile.samples[i])) { if (run && times[i] - run.end > merge) { runs.push(run); run = null; } continue; }
  if (!run) run = { start: times[i], end: times[i], idx: [] };
  run.end = times[i] + dt; run.idx.push(i);
}
if (run) runs.push(run);
const base = profile.captureT0 !== undefined ? 0 : 0;
for (const r of runs.filter(r => r.end - r.start >= threshold)) {
  const total = new Map();
  for (const i of r.idx) {
    const dt = profile.timeDeltas[i + 1] / 1000 || 0, seen = new Set();
    for (let id = profile.samples[i]; id !== undefined; id = parent.get(id)) { const k = key(id); if (seen.has(k)) continue; seen.add(k); total.set(k, (total.get(k) ?? 0) + dt); }
  }
  console.log(`\nprofile t=${(r.start / 1000).toFixed(2)}s busy ${(r.end - r.start).toFixed(0)} ms`);
  const top = [...total].filter(([k]) => !k.startsWith('(')).sort((a, b) => b[1] - a[1]).slice(0, 14);
  for (const [k, ms] of top) {
    const m = k.match(/^(.*)@(.*):(d+):(d+)$/) ?? [];
    console.log(`  ${ms.toFixed(1)} ${k}  ${lines(m[2])?.[Number(m[3]) - 1]?.slice(Number(m[4]) - 1, Number(m[4]) + 90) ?? ''}`);
  }
}
console.log(`\n${runs.length} busy runs, longest ${Math.max(...runs.map(r => r.end - r.start)).toFixed(0)} ms`);
