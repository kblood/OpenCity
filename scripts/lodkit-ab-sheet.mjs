// Contact sheets and a numbers table for the LOD-kit A/B (scripts/lodkit-ab.mjs). One JPEG per tier: a row per model and
// band, columns carkit zoom | kit zoom | carkit field | kit field, each labelled with its level, draw calls and GPU time.
//
//   node scripts/lodkit-ab-sheet.mjs --label ab --out docs/lodkit-ab
//
// Reads test-results/lodkit-ab/<label>/<tier>.json and its PNGs; writes <out>/<tier>.jpg and <out>/numbers.json.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'ab' }, out: { type: 'string', default: 'docs/lodkit-ab' },
  tiers: { type: 'string', default: 'high,medium,low,minimal' },
} }).values;
const source = resolve(root, `test-results/lodkit-ab/${options.label}`);
const out = resolve(root, options.out);
await mkdir(out, { recursive: true });
const W = 640, H = 360, HEAD = 34, LEFT = 150;
const escape = text => String(text).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const label = (text, width, height = 26, size = 17) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
  + `<rect width="100%" height="100%" fill="#000" fill-opacity="0.62"/><text x="8" y="${height - 8}" font-family="Arial, sans-serif" `
  + `font-size="${size}" fill="#fff">${escape(text)}</text></svg>`);
const numbers = [];
for (const tier of options.tiers.split(',')) {
  const file = resolve(source, `${tier}.json`);
  if (!existsSync(file)) { console.warn('missing', file); continue; }
  const { rows, order } = JSON.parse(await readFile(file, 'utf8'));
  const shots = rows.filter(row => row.band);
  const runs = rows.filter(row => !row.band);
  const keys = [...new Set(shots.map(row => `${row.modelId}|${row.band}`))];
  const composites = [];
  const columns = [['carkit', 'zoom'], ['kit', 'zoom'], ['carkit', 'field'], ['kit', 'field']];
  composites.push({ input: label(`${tier.toUpperCase()}  ·  order ${order.join(' then ')}  ·  ${runs[0]?.adapter ?? ''}`, LEFT + W * 4, HEAD, 18), left: 0, top: 0 });
  for (const [c, [variant, kind]] of columns.entries()) {
    composites.push({ input: label(`${variant} ${kind}`, W, HEAD, 18), left: LEFT + c * W, top: HEAD });
  }
  for (const [r, key] of keys.entries()) {
    const [modelId, band] = key.split('|');
    const top = HEAD * 2 + r * H;
    composites.push({ input: label(`${modelId}`, LEFT, 26, 14), left: 0, top: top + 4 });
    const pair = Object.fromEntries(['carkit', 'kit'].map(v => [v, shots.find(row => row.modelId === modelId && row.band === band && row.variant === v)]));
    composites.push({ input: label(`${band} @ ${pair.kit?.distance ?? pair.carkit?.distance} m`, LEFT, 26, 14), left: 0, top: top + 34 });
    for (const [c, [variant, kind]] of columns.entries()) {
      const png = resolve(source, tier, `${modelId}-${band}-${variant}-${kind}.png`);
      if (!existsSync(png)) continue;
      // The zoom frames the car in the middle: keep the central half. The field keeps the whole frame.
      const image = kind === 'zoom'
        ? sharp(png).extract({ left: 480, top: 270, width: 960, height: 540 }).resize(W, H)
        : sharp(png).resize(W, H);
      composites.push({ input: await image.toBuffer(), left: LEFT + c * W, top });
      const row = pair[variant];
      if (row) {
        const text = kind === 'zoom' ? `car level ${row.heroLod}`
          : `${row.field} cars ${JSON.stringify(row.fieldLods).replace(/"/g, '')} · ${row.calls} calls · ${Math.round(row.triangles / 1000)}k tris · gpu ${row.gpuP50} ms`;
        composites.push({ input: label(text, W, 26, 15), left: LEFT + c * W, top: top + H - 26 });
      }
    }
    for (const variant of ['carkit', 'kit']) {
      const row = pair[variant];
      if (row) numbers.push({ tier, modelId, band, variant, distance: row.distance, heroLod: row.heroLod, field: row.field, fieldLods: row.fieldLods,
        calls: row.calls, triangles: row.triangles, frameP50: row.frameP50, frameP95: row.frameP95, gpuP50: row.gpuP50, gpuP95: row.gpuP95, cpuP50: row.cpuP50, fps: row.fps });
    }
  }
  const width = LEFT + W * 4, height = HEAD * 2 + keys.length * H;
  await sharp({ create: { width, height, channels: 3, background: '#202020' } }).composite(composites).jpeg({ quality: 82 })
    .toFile(resolve(out, `${tier}.jpg`));
  for (const run of runs) if (run.errors?.length) console.warn(tier, run.variant, 'errors', run.errors);
  console.log('sheet', resolve(out, `${tier}.jpg`));
}
await writeFile(resolve(out, 'numbers.json'), JSON.stringify(numbers, null, 2) + '\n');
console.table(numbers.map(({ tier, modelId, band, variant, heroLod, field, calls, triangles, gpuP50, gpuP95, frameP50, frameP95 }) =>
  ({ tier, modelId, band, variant, heroLod, field, calls, triangles, gpuP50, gpuP95, frameP50, frameP95 })));
