// A7h: for each stall window of an a7g-hitch run, print the heaviest call chain (root to leaf, with line:col) and the minified source
// text at the chosen frames, so a stall in a production bundle can be traced to a source function.
//   node scripts/a7h-chain.mjs <run.json> <dist assets dir> [threshold=45]
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const [file, assets, thresholdArg = '45'] = process.argv.slice(2);
const threshold = Number(thresholdArg);
const run = JSON.parse(readFileSync(file, 'utf8'));
const profile = JSON.parse(readFileSync(file.replace(/\.json$/, '.cpuprofile'), 'utf8'));
const sources = new Map();
const source = url => {
  const name = url.split('/').pop();
  if (!sources.has(name)) { try { sources.set(name, readFileSync(resolve(assets, name), 'utf8').split('\n')); } catch { sources.set(name, null); } }
  return sources.get(name);
};
const nodes = new Map(profile.nodes.map(n => [n.id, n]));
const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const times = []; let t = profile.t0;
for (const d of profile.timeDeltas) { t += d / 1000; times.push(t); }
const t0 = profile.captureT0;
const frameOf = id => { const f = nodes.get(id).callFrame; return { key: `${f.functionName || '(anon)'}@${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`, f }; };
const slim = run.slim;
for (let i = 1; i < slim.length; i++) {
  const gap = slim[i].at - slim[i - 1].at;
  if (gap < threshold && slim[i].cb < threshold) continue;
  // The window after the previous callback ended (the stall outside the frame), or the callback itself when it is the long one.
  const longCallback = slim[i].cb >= threshold && gap < threshold;
  const start = t0 + (longCallback ? slim[i].at : slim[i - 1].at + slim[i - 1].cb), end = t0 + (longCallback ? slim[i].at + slim[i].cb : slim[i].at);
  const total = new Map();
  for (let k = 0; k < times.length; k++) {
    if (times[k] < start || times[k] >= end) continue;
    const dt = times[k] - (times[k - 1] ?? times[k]);
    const seen = new Set();
    for (let id = profile.samples[k]; id !== undefined; id = parent.get(id)) {
      const { key } = frameOf(id);
      if (seen.has(key)) continue;
      seen.add(key);
      total.set(key, (total.get(key) ?? 0) + dt);
    }
  }
  console.log(`\n@${(slim[i - 1].at / 1000).toFixed(2)}s gap ${gap.toFixed(0)} ms, window ${(end - start).toFixed(0)} ms`);
  // The frames covering most of the window, in the order of first appearance from the root.
  const chain = [...total].filter(([k, v]) => v > (end - start) * .45 && !k.startsWith('(')).sort((a, b) => b[1] - a[1]).slice(0, 8);
  for (const [key, ms] of chain) {
    const [, , url, line, col] = key.match(/^(.*)@(.+):(\d+):(\d+)$/);
    const text = source(url)?.[Number(line) - 1]?.slice(Number(col) - 1, Number(col) + 140);
    console.log(`  ${ms.toFixed(1)} ms ${key}\n      ${text ?? ''}`);
  }
}
