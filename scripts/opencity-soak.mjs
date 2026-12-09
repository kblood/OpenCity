import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { execFileSync } from 'node:child_process';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/edge-soak.json');
const minutes = Number(process.argv.find(arg => arg.startsWith('--minutes='))?.split('=')[1] ?? 10);
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
if (!chrome) throw new Error('Set CHROME_PATH to Chrome/Edge.');

const report = { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  minutes, samples: [], errors: [], browser: null };
let server, browser;
try {
  server = await preview({ root, build: { outDir: 'dist-test' }, preview: { host: '127.0.0.1', port: 5331, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs({ extra: ['--js-flags=--expose-gc'] }) });
  report.browser = await browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const cdp = await page.createCDPSession();
  await cdp.send('Runtime.enable');
  await page.evaluateOnNewDocument(() => {
    const counts = { window: {}, document: {}, elements: {} };
    window.__listenerCounts = counts;
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, ...rest) {
      const bucket = this === window ? counts.window : this === document ? counts.document : counts.elements;
      bucket[type] = (bucket[type] ?? 0) + 1;
      return add.call(this, type, ...rest);
    };
    const activePrograms = new Set();
    window.__webglPrograms = { created: 0, deleted: 0, active: 0 };
    for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      const create = proto.createProgram;
      proto.createProgram = function(...args) {
        const program = create.apply(this, args);
        if (program) { activePrograms.add(program); window.__webglPrograms.created++; window.__webglPrograms.active = activePrograms.size; }
        return program;
      };
      const remove = proto.deleteProgram;
      proto.deleteProgram = function(program) {
        if (activePrograms.delete(program)) { window.__webglPrograms.deleted++; window.__webglPrograms.active = activePrograms.size; }
        return remove.call(this, program);
      };
    }
  });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(new URL('?quality=high&debug=1', server.resolvedUrls.local[0]).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencity?.getState().frames > 0, { timeout: 30_000 });
  const start = Date.now(), duration = minutes * 60_000;
  let tick = 0;
  while (Date.now() - start < duration) {
    const sample = await page.evaluate(() => {
      const state = window.__opencity.getState();
      return { elapsedMs: performance.now(), frames: state.frames, memory: state.memory,
        bodies: state.bodies, webglPrograms: { ...window.__webglPrograms },
        listeners: Object.fromEntries(Object.entries(window.__listenerCounts).map(([k, v]) =>
          [k, Object.values(v).reduce((a, b) => a + b, 0)])), listenerTypes: window.__listenerCounts };
    });
    sample.heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    report.samples.push(sample);
    if (tick++ % 6 === 0) {
      await page.keyboard.press('q');
      await page.waitForFunction(() => window.__opencity.getState().frames > 0);
    }
    const movement = ['w', 'Shift+w', 'a', 'd', 'Space'][tick % 5];
    const keys = movement.split('+');
    for (const pressed of keys) await page.keyboard.down(pressed);
    await new Promise(resolve => setTimeout(resolve, 5_000));
    for (const pressed of keys.reverse()) await page.keyboard.up(pressed);
    await new Promise(resolve => setTimeout(resolve, 5_000));
  }
  await page.evaluate(() => window.gc?.());
  report.final = await page.evaluate(() => {
    const state = window.__opencity.getState();
    return { memory: state.memory, bodies: state.bodies,
      heap: null,
      webglPrograms: window.__webglPrograms,
      listeners: window.__listenerCounts };
  });
  report.final.heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
  report.durationMs = Date.now() - start;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(resolve => server.httpServer.close(resolve)); }
  await mkdir(resolve(root, 'test-results'), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`Soak report: ${out}`);
}
