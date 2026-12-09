// W0: the world-layout editor (GameSystems kit, vendored at src/vendor/extensions/world-layout/editor.html) on the
// full-state layout. Loads it, checks validation and the sections table, selects a district, drags a vertex as a user
// would (wheel zoom, mouse drag), undoes with Ctrl+Z, and screenshots each step. SVG only: no WebGL.
//
//   node scripts/w0-editor-smoke.mjs [--out=test-results/w0-editor] [--port=5672]
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = resolve(arg('out', 'test-results/w0-editor'));
const port = Number(arg('port', 5672));
const root = resolve('.');
const executablePath = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };
const report = { errors: [], checks: {} };
await mkdir(out, { recursive: true });

// Read-only static server for the checkout (the editor and the layout JSON only need plain files).
const server = http.createServer(async (req, res) => {
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(root)) { res.writeHead(403).end(); return; }
  let body;
  try { body = await readFile(path); } catch { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
});
await new Promise(ok => server.listen(port, '127.0.0.1', ok));
const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'], defaultViewport: { width: 1600, height: 900 } });
try {
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error' && !/favicon\.ico/.test(m.location()?.url ?? '')) report.errors.push(m.text()); });
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) report.errors.push(`${r.status()} ${r.url()}`); });
  await page.goto(`http://127.0.0.1:${port}/src/vendor/extensions/world-layout/editor.html?src=/docs/evidence/w0/world-macro.v1.json`);
  await page.waitForFunction(() => document.querySelectorAll('#issues li').length > 0 && document.querySelectorAll('#sections tr').length > 1, { timeout: 30_000 });
  await page.screenshot({ path: resolve(out, 'editor-state.png') });
  const start = await page.evaluate(() => {
    const E = window.worldLayoutEditor, i = E.doc.districts.findIndex(d => d.id === 'garrow-downtown');
    E.select(`districts:${i}`);
    const items = [...document.querySelectorAll('#issues li')];
    return { i, before: JSON.stringify(E.doc.districts[i].poly), errors: items.filter(li => li.classList.contains('err')).map(li => li.textContent),
      warnings: items.filter(li => li.classList.contains('warn')).length, sectionRows: document.querySelectorAll('#sections tr').length,
      districts: document.querySelectorAll('[data-ref^="districts:"]').length };
  });
  report.checks.start = { ...start, before: undefined };
  assert.ok(start.i >= 0, 'garrow-downtown exists');
  assert.deepEqual(start.errors, [], 'the full-state layout validates without errors');
  assert.ok(start.sectionRows >= 11, 'the sections table lists all 10 sections');
  assert.equal(start.districts, 40, 'all 40 districts are drawn');

  // Zoom in with the wheel toward the first vertex handle (it stays under the cursor), then drag it with the mouse.
  const handleBox = async () => {
    const handle = await page.$('circle.handle');
    assert.ok(handle, 'the selected district shows vertex handles');
    return handle.boundingBox();
  };
  for (let k = 0; k < 3; k++) {
    const at = await handleBox();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.wheel({ deltaY: -240 });
    await delay(150);
  }
  const box = await handleBox();
  const view = await page.$eval('#view', el => el.getBoundingClientRect().toJSON());
  assert.ok(box.x > view.x && box.x < view.x + view.width - 70 && box.y > view.y && box.y < view.y + view.height - 50, 'handle is on screen');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 40, { steps: 5 });
  await page.mouse.up();
  await delay(400);
  const moved = await page.evaluate(i => JSON.stringify(window.worldLayoutEditor.doc.districts[i].poly), start.i);
  await page.screenshot({ path: resolve(out, 'editor-edit.png') });
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await delay(200);
  const undone = await page.evaluate(i => JSON.stringify(window.worldLayoutEditor.doc.districts[i].poly), start.i);
  await page.screenshot({ path: resolve(out, 'editor-undo.png') });
  report.checks.moved = moved !== start.before;
  report.checks.undone = undone === start.before;
  assert.ok(report.checks.moved, 'dragging a handle moved the vertex');
  assert.ok(report.checks.undone, 'Ctrl+Z restored the polygon');
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
