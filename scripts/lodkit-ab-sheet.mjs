// Numbers table and contact sheets for the LOD-kit A/B (scripts/lodkit-ab.mjs).
//
//   node scripts/lodkit-ab-sheet.mjs --label ab2 --repeats ab3 --out test-results/lodkit-ab/report            numbers only
//   node scripts/gpu-run.mjs -- node scripts/lodkit-ab-sheet.mjs --label ab2 --repeats ab3 --sheets ...        and the sheets
//
// numbers.json averages the runs of --label and each --repeats label (the same job again with the variant order reversed,
// ABBA): per tier, model, band and variant the field's added draw calls, triangles and GPU/CPU ms, and the frame and GPU time
// percentiles with the field. --sheets composes one JPEG per tier in the browser (as scripts/ast0-shots.mjs does, so a
// browser job, run through gpu-run): a row per model and band, columns carkit zoom | kit zoom | carkit field | kit field;
// and per tier <tier>-windscreen.jpg and <tier>-rear.jpg, native-resolution crops of the zoom and rear shots, carkit | kit.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'ab' }, repeats: { type: 'string', default: '' }, sheets: { type: 'boolean' },
  out: { type: 'string', default: 'test-results/lodkit-ab/report' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
} }).values;
const gsCommit = JSON.parse(await readFile(resolve(root, 'vendor.lock.json'), 'utf8')).sources.GameSystems.commit.slice(0, 7);
const labels = [options.label, ...options.repeats.split(',').filter(Boolean)];
const out = resolve(root, options.out);
await mkdir(out, { recursive: true });
const mean = values => { const v = values.filter(x => x != null); return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3) : null; };
const load = async (name, tier) => {
  const path = resolve(root, `test-results/lodkit-ab/${name}/${tier}.json`);
  return existsSync(path) ? JSON.parse(await readFile(path, 'utf8')) : null;
};

const numbers = [], tiers = [];
for (const tier of options.tiers.split(',')) {
  const runs = (await Promise.all(labels.map(name => load(name, tier)))).filter(Boolean);
  if (!runs.length) { console.warn('no runs for', tier); continue; }
  const first = runs[0];
  const shots = first.rows.filter(row => row.band);
  const keys = [...new Set(shots.map(row => `${row.modelId}|${row.band}`))];
  for (const run of runs) for (const row of run.rows) if (!row.band && row.errors?.length) console.warn(tier, row.variant, 'page errors', row.errors);
  for (const key of keys) {
    const [modelId, band] = key.split('|');
    for (const variant of ['carkit', 'kit']) {
      const rows = runs.map(run => run.rows.find(r => r.modelId === modelId && r.band === band && r.variant === variant)).filter(Boolean);
      if (!rows.length) continue;
      const pick = k => mean(rows.map(row => row[k]));
      const pickDelta = k => mean(rows.map(row => row.delta?.[k]));
      numbers.push({ tier, modelId, band, variant, runs: rows.length, distance: rows[0].distance, heroLod: rows[0].heroLod,
        field: rows[0].field, fieldLods: rows[0].fieldLods, fieldCalls: pickDelta('calls'), fieldTriangles: pickDelta('triangles'),
        fieldGpuMs: pickDelta('gpuP50'), fieldCpuMs: pickDelta('cpuP50'), gpuP50: pick('gpuP50'), gpuP95: pick('gpuP95'),
        frameP50: pick('frameP50'), frameP95: pick('frameP95'), calls: pick('calls'), triangles: pick('triangles') });
    }
  }
  tiers.push({ tier, first, keys, adapter: first.rows.find(row => row.adapter)?.adapter ?? '' });
}
await writeFile(resolve(out, 'numbers.json'), JSON.stringify({ labels, numbers }, null, 2) + '\n');
console.table(numbers.map(({ tier, modelId, band, variant, runs, field, fieldCalls, fieldTriangles, fieldGpuMs, gpuP50, gpuP95, frameP50, frameP95 }) =>
  ({ tier, modelId, band, variant, runs, field, fieldCalls, fieldTriangles, fieldGpuMs, gpuP50, gpuP95, frameP50, frameP95 })));

if (options.sheets) {
  const { default: puppeteer } = await import('puppeteer-core');
  const { chromeArgs } = await import('./lib/chrome-args.mjs');
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: chromeArgs() });
  const W = 560, H = 315, LEFT = 150, HEAD = 30;
  // Crop windows in the 1920x1080 shots: the windscreen and A-pillars in the zoom, the rear haunch and arch in the rear shot.
  const CROPS = { windscreen: { shot: 'zoom', x: 560, y: 240, w: 860, h: 420 }, rear: { shot: 'rear', x: 500, y: 230, w: 920, h: 620 } };
  const columns = [['carkit', 'zoom'], ['kit', 'zoom'], ['carkit', 'field'], ['kit', 'field']];
  const escape = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  try {
    for (const { tier, first, keys, adapter } of tiers) {
      const cells = [];
      for (const key of keys) {
        const [modelId, band] = key.split('|');
        const row = variant => first.rows.find(r => r.modelId === modelId && r.band === band && r.variant === variant);
        cells.push(`<div class="side"><b>${escape(modelId)}</b><br>${band}<br>${row('kit')?.distance ?? ''} m</div>`);
        for (const [variant, kind] of columns) {
          const png = resolve(root, `test-results/lodkit-ab/${options.label}/${tier}/${modelId}-${band}-${variant}-${kind}.png`);
          const data = existsSync(png) ? (await readFile(png)).toString('base64') : '';
          const r = row(variant);
          const caption = !r ? '' : kind === 'zoom' ? `${variant} · drawn at level ${r.heroLod}`
            : `${variant} · ${r.field} cars ${JSON.stringify(r.fieldLods).replace(/"/g, '')} · field +${r.delta?.calls} calls, +${Math.round((r.delta?.triangles ?? 0) / 1000)}k tris`;
          // The zoom keeps the middle half of the frame (the car); the field shows the whole frame.
          cells.push(`<div class="tile" style="background-image:url(data:image/png;base64,${data});background-size:${kind === 'zoom' ? '200%' : '100%'}">`
            + `<span>${escape(caption)}</span></div>`);
        }
      }
      const width = LEFT + W * 4;
      const page = await browser.newPage();
      await page.setViewport({ width, height: HEAD * 2 + keys.length * H });
      await page.setContent(`<style>body{margin:0;background:#151515;color:#eee;font:14px Arial,sans-serif}
        .grid{display:grid;grid-template-columns:${LEFT}px repeat(4,${W}px);grid-auto-rows:${H}px}
        .head{height:${HEAD}px;line-height:${HEAD}px;padding-left:8px;font-size:16px}
        .cols{display:grid;grid-template-columns:${LEFT}px repeat(4,${W}px);height:${HEAD}px;line-height:${HEAD}px}
        .side{padding:8px;font-size:14px;line-height:1.5}
        .tile{position:relative;background-position:center;background-repeat:no-repeat}
        .tile span{position:absolute;left:0;right:0;bottom:0;background:rgba(0,0,0,.62);padding:4px 8px;font-size:13px}</style>
        <div class="head">${tier.toUpperCase()} · kit (GameSystems ${gsCommit} lod-kit, ?carLods=kit) vs carkit LOD1/LOD2 · order ${first.order.join(' then ')} · ${escape(adapter)}</div>
        <div class="cols"><div></div>${columns.map(([v, k]) => `<div style="padding-left:8px">${v} ${k}</div>`).join('')}</div>
        <div class="grid">${cells.join('')}</div>`);
      await delay(300);
      await page.screenshot({ path: resolve(out, `${tier}.jpg`), type: 'jpeg', quality: 84, fullPage: true });
      await page.close();
      console.log('sheet', resolve(out, `${tier}.jpg`));
      // Crops at native resolution (1:1 pixels of the 1920x1080 shots, nothing scaled): the windscreen from the zoom, the rear
      // haunch and wheel arch from the rear shot, carkit | kit side by side, a row per model and band.
      for (const [kind, crop] of Object.entries(CROPS)) {
        const rows = [];
        for (const key of keys) {
          const [modelId, band] = key.split('|');
          const row = variant => first.rows.find(r => r.modelId === modelId && r.band === band && r.variant === variant);
          rows.push(`<div class="side"><b>${escape(modelId)}</b><br>${band}<br>${row('kit')?.distance ?? ''} m</div>`);
          for (const variant of ['carkit', 'kit']) {
            const png = resolve(root, `test-results/lodkit-ab/${options.label}/${tier}/${modelId}-${band}-${variant}-${crop.shot}.png`);
            const data = existsSync(png) ? (await readFile(png)).toString('base64') : '';
            const level = row(variant)?.[crop.shot === 'rear' ? 'rearLod' : 'heroLod'];
            rows.push(`<div class="tile" style="background-image:url(data:image/png;base64,${data});background-position:-${crop.x}px -${crop.y}px">`
              + `<span>${variant} · drawn at level ${level ?? '?'}</span></div>`);
          }
        }
        const width = LEFT + crop.w * 2;
        const page = await browser.newPage();
        await page.setViewport({ width, height: HEAD * 2 + keys.length * crop.h, deviceScaleFactor: 1 });
        await page.setContent(`<style>body{margin:0;background:#151515;color:#eee;font:14px Arial,sans-serif}
          .grid{display:grid;grid-template-columns:${LEFT}px repeat(2,${crop.w}px);grid-auto-rows:${crop.h}px}
          .head{height:${HEAD}px;line-height:${HEAD}px;padding-left:8px;font-size:16px}
          .cols{display:grid;grid-template-columns:${LEFT}px repeat(2,${crop.w}px);height:${HEAD}px;line-height:${HEAD}px}
          .side{padding:8px;font-size:14px;line-height:1.5}
          .tile{position:relative;background-repeat:no-repeat;background-size:1920px 1080px;image-rendering:pixelated}
          .tile span{position:absolute;left:0;bottom:0;background:rgba(0,0,0,.62);padding:3px 8px;font-size:13px}</style>
          <div class="head">${tier.toUpperCase()} · ${kind} at 1:1 · kit (GameSystems ${gsCommit}) vs carkit · order ${first.order.join(' then ')}</div>
          <div class="cols"><div></div><div style="padding-left:8px">carkit</div><div style="padding-left:8px">kit</div></div>
          <div class="grid">${rows.join('')}</div>`);
        await delay(300);
        const file = resolve(out, `${tier}-${kind}.jpg`);
        await page.screenshot({ path: file, type: 'jpeg', quality: 92, fullPage: true });
        await page.close();
        console.log('crops', file);
      }
    }
  } finally {
    await browser.close();
  }
}
