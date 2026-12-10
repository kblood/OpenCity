// R4-3: summarise bench JSON files from scripts/r43-load-bench.mjs into median/mean tables.
//   node scripts/r43-summary.mjs <label>=<glob-prefix>... e.g. base=test-results/r43/fin-legacy-base new=test-results/r43/fin-legacy-new
import fs from 'node:fs';
import path from 'node:path';

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const fmt = (n) => (n / 1000).toFixed(1);

for (const spec of process.argv.slice(2)) {
  const [label, prefix] = spec.split('=');
  const dir = path.dirname(prefix);
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(prefix)) && f.endsWith('.json'));
  const runs = { cold: [], warm: [] };
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const list of Object.values(j.results)) {
      for (const r of list) {
        const kind = / cold /.test(r.label) ? 'cold' : 'warm';
        runs[kind].push({ file: f, ...r });
      }
    }
  }
  for (const kind of ['cold', 'warm']) {
    const r = runs[kind];
    if (!r.length) continue;
    const play = r.map((x) => x.playableMs);
    const first = r.map((x) => x.firstFrameMs);
    console.log(`${label} ${kind} n=${r.length}: playable ${play.map(fmt).join(' / ')} s  mean ${fmt(mean(play))} median ${fmt(median(play))};` +
      ` first frame mean ${fmt(mean(first))} median ${fmt(median(first))};` +
      ` MB@playable ${(mean(r.map((x) => x.bytesAtPlayable)) / 1e6).toFixed(1)} req ${Math.round(mean(r.map((x) => x.requestsAtPlayable)))};` +
      ` longtasks ${Math.round(mean(r.map((x) => x.longTasksBeforePlayable.count)))} (${fmt(mean(r.map((x) => x.longTasksBeforePlayable.totalMs)))} s);` +
      ` hitches>50 ${r.map((x) => x.hitches?.over50 ?? '-').join('/')} >100 ${r.map((x) => x.hitches?.over100 ?? '-').join('/')}`);
  }
}
