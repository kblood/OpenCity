import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/t4-active-soak.json');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!chrome) throw new Error('Set CHROME_PATH to Chrome/Edge.');
const minutes = Number(process.argv.find(arg => arg.startsWith('--minutes='))?.split('=')[1] ?? 10);
const report = { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  minutes, samples: [], errors: [], browser: null, renderer: 'ANGLE SwiftShader' };
let server, browser;
try {
  server = await preview({ root, preview: { host: '127.0.0.1', port: 5333, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs({ extra: ['--js-flags=--expose-gc'] }) });
  report.browser = await browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const cdp = await page.createCDPSession();
  await cdp.send('Runtime.enable');
  await page.evaluateOnNewDocument(() => {
    const counts = { window: 0, document: 0, other: 0 };
    window.__listenerCounts = counts;
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, ...rest) {
      counts[this === window ? 'window' : this === document ? 'document' : 'other']++;
      return add.call(this, type, ...rest);
    };
    const active = new Set();
    window.__webglPrograms = { created: 0, deleted: 0, active: 0 };
    for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      const create = proto.createProgram;
      proto.createProgram = function(...args) {
        const program = create.apply(this, args);
        if (program) { active.add(program); window.__webglPrograms.created++; window.__webglPrograms.active = active.size; }
        return program;
      };
      const remove = proto.deleteProgram;
      proto.deleteProgram = function(program) {
        if (active.delete(program)) { window.__webglPrograms.deleted++; window.__webglPrograms.active = active.size; }
        return remove.call(this, program);
      };
    }
  });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(new URL('?test=1&quality=high&debug=1', server.resolvedUrls.local[0]).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { timeout: 36_000 });
  const initialWanted = await page.evaluate(() => window.__opencityTest.run('wanted-level', { stars: 3 }).wanted);
  await page.click('#capture');
  await page.waitForFunction(() => Boolean(document.pointerLockElement));
  report.initialWanted = initialWanted;
  const start = Date.now(), duration = minutes * 60_000;
  let tick = 0;
  while (Date.now() - start < duration) {
    const sample = await page.evaluate(() => {
      const state = window.__opencity.getState();
      const wanted = window.__opencityTest.wanted();
      return { elapsedMs: performance.now(), frames: state.frames, memory: state.memory, bodies: state.bodies,
        traffic: state.traffic, pedestrians: state.combat?.pedestrians, wanted,
        programs: { ...window.__webglPrograms }, listeners: { ...window.__listenerCounts } };
    });
    sample.heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    report.samples.push(sample);
    const movement = ['w', 'Shift+w', 'a', 'd', 'Space'][tick++ % 5];
    for (const key of movement.split('+')) await page.keyboard.down(key);
    await new Promise(resolve => setTimeout(resolve, 5_000));
    for (const key of movement.split('+').reverse()) await page.keyboard.up(key);
    await new Promise(resolve => setTimeout(resolve, 5_000));
    if (tick % 6 === 0) await page.evaluate(() => window.gc?.());
  }
  await page.evaluate(() => window.gc?.());
  report.durationMs = Date.now() - start;
  report.final = await page.evaluate(() => {
    const state = window.__opencity.getState();
    return { memory: state.memory, bodies: state.bodies, traffic: state.traffic,
      pedestrians: state.combat?.pedestrians, wanted: window.__opencityTest.wanted(),
      programs: window.__webglPrograms, listeners: window.__listenerCounts };
  });
  report.final.heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
  await mkdir(resolve(root, 'test-results'), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`Active soak report: ${out}`);
}
