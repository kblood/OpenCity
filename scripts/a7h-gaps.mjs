// A7h: list every stall in an a7g-hitch run measured callback start to callback start (not the rAF timestamp delta, which lags a
// stall by up to a frame), and print the functions the CPU profile sampled inside the stall window.
//   node scripts/a7h-gaps.mjs <run.json> [threshold=50]
import { existsSync, readFileSync } from 'node:fs';

const [file, thresholdArg = '50'] = process.argv.slice(2);
const threshold = Number(thresholdArg);
const run = JSON.parse(readFileSync(file, 'utf8'));
const profilePath = file.replace(/\.json$/, '.cpuprofile');
const profile = existsSync(profilePath) ? JSON.parse(readFileSync(profilePath, 'utf8')) : null;
const GENERIC = new Set(['(root)', '(program)', '(idle)', '(garbage collector)', 'render', 'frame', 'onFrame', '', '(anonymous)']);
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
const slim = run.slim;
console.log(file, 'activatedAt', run.summary.activatedAtMs?.toFixed(0), 'startGap', JSON.stringify(run.summary.startGapMs));
const out = [];
for (let i = 1; i < slim.length; i++) {
  const gap = slim[i].at - slim[i - 1].at;
  // A long callback is its own stall; a long gap after a normal callback is work outside the frame.
  const outside = gap - slim[i - 1].cb;
  if (gap < threshold && slim[i].cb < threshold) continue;
  out.push({ i, gap, outside, prevCb: slim[i - 1].cb, cb: slim[i].cb, at: slim[i - 1].at });
}
for (const s of out) {
  console.log(`\n@${(s.at / 1000).toFixed(2)}s start-gap ${s.gap.toFixed(0)} ms (prev callback ${s.prevCb?.toFixed(0)} ms, outside the callback ${s.outside.toFixed(0)} ms), next cb ${s.cb?.toFixed(0)}`);
  if (!profile) continue;
  // A long callback is the stall itself: profile the callback, not the gap before it.
  const longCb = s.cb >= threshold && s.gap < threshold + 1000;
  const start = t0 + (s.cb >= threshold ? slim[s.i].at : s.at), end = t0 + (s.cb >= threshold ? slim[s.i].at + s.cb : s.at + s.gap);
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
