#!/usr/bin/env node
/*
 * Shares of the time in profiles of the web version (build with names).
 *
 *   node scripts/bevy-web-share.mjs <file.cpuprofile> [...] [--top=30] [--of=<part of a system's name>]
 *
 * Every sample is given to the innermost Bevy system on its stack. Per system
 * the table says its share of the busy time (idle left out), and how much of
 * that is spent inside the browser's own graphics calls.
 * --of lists what lies directly under that system instead, by inclusive time.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const args = process.argv.slice(2);
const flag = (n, d) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const files = args.filter((a) => !a.startsWith('--')), top = +flag('top', 30), of = flag('of');

// Rust names carry each crate's hash; without it, and without type arguments
// inside, they can be read.
const plain = (s) => s.replace(/\[[0-9a-f]{8,}\]/g, '');
function bare(s) { let out = '', deep = 0; for (const c of s) { if (c === '<') deep++; else if (c === '>') deep--; else if (!deep) out += c; } return out; }
function system(name) {
  const s = plain(name).replace(/->/g, '');
  if (!/System<fn/.test(s) && !/FunctionSystem</.test(s)) return null;
  // The function itself is the last type argument of the system.
  const inside = s.slice(s.indexOf('FunctionSystem<') + 15);
  let deep = 0, last = 0, end = inside.length;
  for (let i = 0; i < inside.length; i++) {
    const c = inside[i];
    if ('<(['.includes(c)) deep++; else if ('>)]'.includes(c)) { if (!deep) { end = i; break; } deep--; } else if (c === ',' && !deep) last = i + 1;
  }
  const f = inside.slice(last, end).trim();
  return (bare(f).replace(/^::/, '') || f.slice(0, 90)).trim();
}
const all = {};
for (const file of files) {
  const p = JSON.parse(readFileSync(file)), by = new Map(p.nodes.map((n) => [n.id, n]));
  for (const n of p.nodes) for (const c of n.children ?? []) by.get(c).up = n;
  for (const n of p.nodes) { n.name = n.callFrame.functionName; n.system = system(n.name); }
  const time = new Map();
  p.samples.forEach((id, i) => time.set(id, (time.get(id) ?? 0) + (p.timeDeltas[i + 1] ?? 0)));
  let busy = 0, idle = 0, gl = 0; const sys = new Map(), calls = new Map(), under = new Map();
  for (const [id, t] of time) {
    const n = by.get(id);
    if (/^\((idle|program|root)\)$/.test(n.name)) { idle += t; if (n.name === '(program)') calls.set('(program)', (calls.get('(program)') ?? 0) + t); continue; }
    busy += t;
    const native = !n.callFrame.url && n.callFrame.lineNumber < 0 && !n.name.startsWith('(');
    let s = n; const path = []; while (s && !s.system) { path.push(s); s = s.up; }
    const key = s?.system ?? '(outside any system)', e = sys.get(key) ?? { t: 0, gl: 0 };
    e.t += t; if (native) { e.gl += t; gl += t; calls.set(n.name, (calls.get(n.name) ?? 0) + t); } sys.set(key, e);
    if (of && key.includes(of)) for (const x of new Set(path.map((x) => plain(x.name).slice(0, 200)))) under.set(x, (under.get(x) ?? 0) + t);
  }
  all[basename(file, '.cpuprofile')] = { busy, idle, gl, sys, calls, under };
}
const names = Object.keys(all), pc = (x, b) => (100 * x / b).toFixed(1).padStart(6);
const table = (title, pick, cell) => {
  const keys = new Set(names.flatMap((n) => [...pick(all[n]).keys()]));
  const rows = [...keys].map((k) => [k, Math.max(...names.map((n) => cell.weigh(pick(all[n]).get(k)) / all[n].busy))]).sort((a, b) => b[1] - a[1]).slice(0, top);
  console.log(`\n${title}\n${names.map((n) => n.padStart(12)).join('')}`);
  for (const [k] of rows) console.log(names.map((n) => cell.show(pick(all[n]).get(k), all[n].busy).padStart(12)).join('') + `  ${k}`);
};
console.log(names.map((n) => `${n}: busy ${(all[n].busy / 1e6).toFixed(2)} s, idle ${(all[n].idle / 1e6).toFixed(2)} s, in the browser's own calls ${pc(all[n].gl, all[n].busy)} %`).join('\n'));
if (of) table(`Under ${of}, inclusive, % of busy`, (a) => a.under, { weigh: (e) => e ?? 0, show: (e, b) => pc(e ?? 0, b) });
else {
  table('Systems, % of busy (of which in the browser\'s calls)', (a) => a.sys, { weigh: (e) => e?.t ?? 0, show: (e, b) => `${pc(e?.t ?? 0, b).trim()} (${pc(e?.gl ?? 0, b).trim()})` });
  table('The browser\'s own calls, % of busy', (a) => a.calls, { weigh: (e) => e ?? 0, show: (e, b) => pc(e ?? 0, b) });
}
