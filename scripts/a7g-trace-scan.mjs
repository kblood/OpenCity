// A7g: streams a (possibly >512 MB) Chrome trace and prints the long complete events and their longest children.
//   node scripts/a7g-trace-scan.mjs <trace.json> [--min=150] [--child=20]
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt, positionals } = parseArgs({ allowPositionals: true,
  options: { min: { type: 'string', default: '150' }, child: { type: 'string', default: '20' } } });
const min = Number(opt.min) * 1000, childMin = Number(opt.child) * 1000;
const events = [], threads = new Map(), processes = new Map();
let depth = 0, inString = false, escape = false, start = -1, carry = '';

function take(text) {
  let event;
  try { event = JSON.parse(text); } catch { return; }
  if (event.ph === 'M') {
    if (event.name === 'thread_name') threads.set(`${event.pid}:${event.tid}`, event.args?.name);
    if (event.name === 'process_name') processes.set(event.pid, event.args?.name);
    return;
  }
  if (event.ph === 'X' && event.dur >= childMin) events.push({ name: event.name, cat: event.cat, ts: event.ts, dur: event.dur,
    pid: event.pid, tid: event.tid, args: event.args && JSON.stringify(event.args).slice(0, 160) });
}

for await (const chunk of createReadStream(positionals[0], { encoding: 'utf8', highWaterMark: 1 << 22 })) {
  const text = carry + chunk;
  let base = 0;
  for (let i = carry.length ? carry.length : 0, n = text.length; i < n; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (escape) escape = false;
      else if (c === 92) escape = true;
      else if (c === 34) inString = false;
      continue;
    }
    if (c === 34) inString = true;
    else if (c === 123) { depth++; if (depth === 2) start = i; }
    else if (c === 125) { if (depth === 2 && start >= 0) { take(text.slice(start, i + 1)); start = -1; base = i + 1; } depth--; }
  }
  if (start >= 0) { carry = text.slice(start); start = 0; }
  else carry = '';
}

const t0 = Math.min(...events.map(e => e.ts));
const where = e => `${processes.get(e.pid) ?? e.pid}/${threads.get(`${e.pid}:${e.tid}`) ?? e.tid}`;
console.log('span', ((Math.max(...events.map(e => e.ts + e.dur)) - t0) / 1e6).toFixed(1), 's', events.length, 'events');
const leafy = /D3DCompile|MainLinkLoadEvent|GetVertexExecutable|GetPixelExecutable|GetGeometryExecutable|SwapBuffers|Present|WaitForGetOffset|FireAnimationFrame|v8.gc|MajorGC|MinorGC|V8.GC|ParseHTML|EvaluateScript|TimerFire|FunctionCall|RunMicrotasks|GPUTask|TexImage|TexSubImage|BufferData|CompileShader|LinkProgram|Decode|EventDispatch/;
for (const e of events.filter(e => e.dur >= min && leafy.test(e.name)).sort((a, b) => a.ts - b.ts))
  console.log(`${((e.ts - t0) / 1e6).toFixed(2)}s ${(e.dur / 1000).toFixed(0)}ms ${where(e)} ${e.name} ${e.name === 'D3DCompile' ? '' : (e.args ?? '').slice(0, 120)}`);
