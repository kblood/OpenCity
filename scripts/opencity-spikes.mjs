import { readFile } from 'node:fs/promises';

const path = process.argv[2];
if (!path) throw new Error('Pass the JSON report from opencity-gpu-bench.mjs');
const report = JSON.parse(await readFile(path, 'utf8'));

function timelineGroups(trace, mark) {
  const groups = { gc: [], layout: [], paint: [], audio: [] };
  for (const event of trace) {
    if (event.ph !== 'X' || !event.dur) continue;
    if (/AudioWorklet|AudioOutput|RealtimeAudioDestination/.test(event.name)) groups.audio.push(event);
    if (event.pid !== mark.pid || event.tid !== mark.tid) continue;
    if (event.name === 'MinorGC' || event.name === 'MajorGC' || /^V8\.GC/.test(event.name)) groups.gc.push(event);
    if (event.name === 'Layout' || event.name === 'UpdateLayoutTree') groups.layout.push(event);
    if (event.name === 'Paint' || event.name === 'PrePaint') groups.paint.push(event);
  }
  for (const events of Object.values(groups)) events.sort((a, b) => a.ts - b.ts);
  return groups;
}

function overlap(events, start, end) {
  let duration = 0;
  let previous = start;
  const names = new Set();
  for (const event of events) {
    if (event.ts >= end) break;
    const right = Math.min(end, event.ts + event.dur);
    if (right <= start) continue;
    names.add(event.name);
    duration += Math.max(0, right - Math.max(previous, event.ts));
    previous = Math.max(previous, right);
  }
  return { ms: duration / 1000, events: [...names] };
}

const runs = [];
for (const backend of report.backends) for (const run of backend.runs) {
  const { tier, scenario, timeline, summary, capture: { samples } } = run;
  const trace = timeline ? JSON.parse(await readFile(timeline, 'utf8')).traceEvents : [];
  const mark = trace.find(event => event.name === 'OpenCity capture start');
  if (timeline && !mark) throw new Error(`Missing capture clock marker in ${timeline}`);
  const groups = mark && timelineGroups(trace, mark);
  const spikes = summary.spikes.map(({ index, atMs, ms, events }) => {
    const previous = samples[index - 1];
    return { atMs, ms, events, previous, current: samples[index],
      timeline: mark ? Object.fromEntries(Object.entries(groups).map(([name, timings]) => [name,
        overlap(timings, mark.ts + previous.atMs * 1000, mark.ts + atMs * 1000)])) : null };
  });
  runs.push({ tier, scenario, intervals: summary.frameMs, framesOver25: summary.framesOver25, framesOver33: summary.framesOver33, spikes });
}
process.stdout.write(JSON.stringify(runs, null, 2) + '\n');
