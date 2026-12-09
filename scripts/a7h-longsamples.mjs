// A7h: the CPU profile's single longest samples (a blocking native call is one sample with a large delta) with the call stack.
//   node scripts/a7h-longsamples.mjs <run.cpuprofile> [minMs=40]
import { readFileSync } from 'node:fs';
const [file, minArg = '40'] = process.argv.slice(2);
const profile = JSON.parse(readFileSync(file, 'utf8'));
const nodes = new Map(profile.nodes.map(n => [n.id, n]));
const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const label = id => { const f = nodes.get(id).callFrame; return `${f.functionName || '(anon)'}@${f.url.split('/').pop()}:${f.lineNumber + 1}`; };
let at = 0;
for (let i = 0; i < profile.samples.length; i++) {
  at += profile.timeDeltas[i] / 1000;
  const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
  if (dt < Number(minArg) || nodes.get(profile.samples[i]).callFrame.functionName === '(idle)') continue;
  const stack = []; for (let id = profile.samples[i]; id !== undefined; id = parent.get(id)) stack.push(label(id));
  console.log(`t=${(at / 1000).toFixed(2)}s ${dt.toFixed(0)} ms  ${stack.slice(0, 9).join(' < ')}`);
}
