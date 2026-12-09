// A7h: self and inclusive time under every call of a named function across a CPU profile, grouped by callee.
//   node scripts/a7h-under.mjs <run.cpuprofile> <function name> [depth=1]
import { readFileSync } from 'node:fs';
const [file, name] = process.argv.slice(2);
const profile = JSON.parse(readFileSync(file, 'utf8'));
const nodes = new Map(profile.nodes.map(n => [n.id, n]));
const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const fn = id => { const f = nodes.get(id).callFrame; return `${f.functionName || '(anon)'}@${f.url.split('/').pop()}:${f.lineNumber + 1}`; };
const self = new Map(); let total = 0;
for (let i = 0; i < profile.samples.length; i++) {
  const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
  let id = profile.samples[i], below = null, hit = false;
  for (; id !== undefined; id = parent.get(id)) {
    if (nodes.get(id).callFrame.functionName === name || fn(id).startsWith(name)) { hit = true; break; }
    below = fn(id);
  }
  if (!hit) continue;
  total += dt;
  self.set(below ?? '(self)', (self.get(below ?? '(self)') ?? 0) + dt);
}
console.log(name, 'total', total.toFixed(0), 'ms');
for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(' ', v.toFixed(1), k);
