// The A3e visual gate's fixed-camera reference set: one car, one wall grind, four cameras (close side, three-quarter front, chase,
// top) per tier, drawn by tools/scratch-lab under the game's daylight. Writes small PNGs and metrics.json (clean-paint A/B digests,
// marked area outside the scrape band, near-white and dot counts, line orientation against the scrape, shimmer in quarter-pixel camera
// steps, lab frame time).
//   node scripts/with-build-lock.mjs -- "node scripts/scratch-reference.mjs [--out=docs/evidence/a3e] [--tiers=HIGH,LOW] [--model=aster_sedan] [--query=env=on]"
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = resolve(root, option('out', 'docs/evidence/a3e'));
const tiers = option('tiers', 'HIGH,LOW').split(',').map(tier => tier.toUpperCase());
const model = option('model', 'aster_sedan');
const port = Number(option('port', 5391));
const extra = option('query', ''); // more lab query, e.g. env=on
const VIEWS = ['side', 'q34', 'chase', 'top'];
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
mkdirSync(out, { recursive: true });

const server = await createServer({ root, server: { port, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1280, height: 800 },
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'] });
const problems = [];
async function open(query) {
  const page = await browser.newPage();
  // (A missing favicon is not a problem.)
  page.on('console', message => {
    if (message.type() === 'error' && !/favicon/.test(message.location()?.url ?? '')) problems.push(`${query}: ${message.text().slice(0, 400)}`);
  });
  page.on('pageerror', error => problems.push(`${query}: ${error.message}`));
  await page.goto(`http://127.0.0.1:${port}/tools/scratch-lab/index.html?model=${model}&${query}${extra && `&${extra}`}`);
  await page.waitForFunction('window.labReady', { timeout: 90000 });
  return page;
}
// Where and by how much two frames differ: pixels, the largest channel step, their box (x, y from the top-left) and the mean step.
function diff(first, second) {
  const a = Buffer.from(first, 'base64'), b = Buffer.from(second, 'base64');
  let pixels = 0, max = 0, sum = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let i = 0; i < a.length; i += 4) {
    const step = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (!step) continue;
    const x = (i / 4) % 1280, y = 799 - Math.floor(i / 4 / 1280);
    pixels++; sum += step; max = Math.max(max, step);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { pixels, maxStep: max, meanStep: pixels ? Math.round(sum / pixels * 100) / 100 : 0, box: pixels ? [x0, y0, x1, y1] : null };
}
const round = value => typeof value === 'number' ? Math.round(value * 1000) / 1000 : value;
const rounded = object => object && Object.fromEntries(Object.entries(object).map(([key, value]) => [key, round(value)]));

const report = { model, generated: new Date().toISOString(), renderer: null, tiers: {} };
try {
  for (const tier of tiers) {
    const entry = report.tiers[tier] = { views: {}, clean: {}, ms: {} };
    // The same car three ways: no scratch system at all, the system on but clean (warmed, blank field), and the wall grind.
    const off = await open(`quality=${tier}&scene=none&system=off`);
    const clean = await open(`quality=${tier}&scene=none`);
    const marked = await open(`quality=${tier}&scene=ref`);
    report.renderer ??= await marked.evaluate(() => {
      const gl = document.querySelector('canvas').getContext('webgl2');
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
    entry.strokes = await marked.evaluate(() => window.lab.strokes.map(({ k, a, b, w, s }) => ({ k, a, b, w, s })));
    for (const view of VIEWS) {
      const [a, b] = await Promise.all([off.evaluate(v => window.lab.digest(v), view), clean.evaluate(v => window.lab.digest(v), view)]);
      entry.clean[view] = { identical: a.all === b.all, rowsDiffering: a.rows.filter((row, i) => row !== b.rows[i]).length };
      if (a.all !== b.all) entry.clean[view].diff = diff(...await Promise.all([off, clean].map(page => page.evaluate(v => window.lab.pixels(v), view))));
      const png = await marked.evaluate(v => window.lab.shot(v), view);
      writeFileSync(resolve(out, `${tier.toLowerCase()}-${view}.png`), Buffer.from(png.split(',')[1], 'base64'));
      entry.views[view] = { ...rounded(await marked.evaluate(v => window.lab.metrics(v), view)),
        shimmer: rounded(await marked.evaluate(v => window.lab.shimmer(v), view)) };
      console.log(tier, view, JSON.stringify(entry.views[view]), 'clean', JSON.stringify(entry.clean[view]));
    }
    for (const view of ['side', 'chase']) {
      entry.ms[view] = { off: round(await off.evaluate(v => window.lab.time(v), view)), marked: round(await marked.evaluate(v => window.lab.time(v), view)) };
    }
    console.log(tier, 'ms/frame', JSON.stringify(entry.ms));
    await Promise.all([off.close(), clean.close(), marked.close()]);
  }
} finally {
  await browser.close();
  await server.close();
}
report.problems = problems;
writeFileSync(resolve(out, 'metrics.json'), JSON.stringify(report, null, 2) + '\n');
if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
console.log('wrote', out);
