import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { webglDevice } from '../src/game/perf-gpu.js';

export const root = fileURLToPath(new URL('../', import.meta.url));
export function options(defaults) {
  return parseArgs({ options: Object.fromEntries(Object.entries(defaults).map(([key, value]) =>
    [key, { type: 'string', default: value }])) }).values;
}
export function integer(value, min, max) {
  const number = Number(value);
  assert.ok(Number.isInteger(number) && number >= min && number <= max, 'Expected an integer between ' + min + ' and ' + max);
  return number;
}

export async function run(lane, name, exercise, { watchdogSeconds = 410 } = {}) {
  const started = Date.now();
  const out = resolve(root, 'test-results/t6a', lane, name + '-' + new Date().toISOString().replaceAll(':', '-'));
  await mkdir(out, { recursive: true });
  const report = { checks: [], pageErrors: [] };
  let server, browser, page;
  const save = () => writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const watchdog = setTimeout(() => {
    report.elapsedMs = Date.now() - started;
    report.failure = 'Runtime exceeded ' + watchdogSeconds + ' seconds';
    console.log('FAIL harness ' + report.failure);
    try { writeFileSync(resolve(out, 'timeout.json'), JSON.stringify(report, null, 2) + '\n'); }
    finally {
      browser?.process()?.kill();
      process.exit(1);
    }
  }, watchdogSeconds * 1000);
  const screenshot = label => page.screenshot({ path: resolve(out, label + '.png') });
  const check = async (label, action) => {
    const start = Date.now();
    const result = { label };
    try {
      result.data = await action();
      result.pass = true;
    } catch (error) {
      result.pass = false;
      result.error = error.stack;
      process.exitCode = 1;
    }
    result.elapsedMs = Date.now() - start;
    report.checks.push(result);
    console.log((result.pass ? 'PASS ' : 'FAIL ') + label + ' (' + (result.elapsedMs / 1000).toFixed(1) + 's)' +
      (result.pass ? '' : ' ' + result.error.split('\n')[0]));
    await save();
    if (page) await screenshot(label);
    return result.pass;
  };
  const wait = async (predicate, ...args) => {
    const handle = await page.waitForFunction(predicate, { polling: 100 }, ...args);
    await handle.dispose();
  };
  const closePage = async () => { if (page) await page.close(); page = undefined; };
  const open = async (query = '') => {
    await closePage();
    page = await browser.newPage();
    page.setDefaultTimeout(14_000);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    await page.goto(new URL('?test=1&debug=1&seed=1704&' + query, server.resolvedUrls.local[0]).href);
    await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
    return page;
  };
  const capture = async () => {
    await page.click('#capture');
    await wait(() => Boolean(document.pointerLockElement));
  };
  const fixture = (name, opts) => page.evaluate((name, opts) => window.__opencityTest.run(name, opts), name, opts);
  try {
    assert.ok(existsSync(resolve(root, 'dist/index.html')), 'Existing dist/index.html required');
    const executablePath = process.env.CHROME_PATH || [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      '/usr/bin/google-chrome', '/usr/bin/chromium',
    ].find(existsSync);
    assert.ok(executablePath, 'Set CHROME_PATH to Chrome or Edge');
    server = await preview({ root, preview: { host: '127.0.0.1', port: Number(process.env.T6A_PORT) || (lane === 'b' ? 5402 : 5403), strictPort: true } });
    browser = await puppeteer.launch({ executablePath, headless: true, timeout: 15_000, protocolTimeout: 15_000,
      args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
      defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
    const gpuPage = await open('quality=minimal&perf=1');
    const hardware = await check('hardware-webgl', async () => {
      await wait(() => window.__opencityPerf?.snapshot().device.renderer);
      report.device = await gpuPage.evaluate(() => window.__opencityPerf.snapshot().device);
      assert.equal(report.device.hardware, true, report.device.renderer);
      return report.device;
    });
    if (hardware) await exercise({ open, capture, check, wait, fixture, screenshot, out, report });
    await check('page-errors', () => assert.deepEqual(report.pageErrors, []));
  } catch (error) {
    report.failure = error.stack;
    console.log('FAIL harness ' + error.message);
    process.exitCode = 1;
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      if (server) {
        server.httpServer.closeAllConnections();
        await new Promise(resolve => server.httpServer.close(resolve));
      }
      report.elapsedMs = Date.now() - started;
      try { await save(); }
      finally { clearTimeout(watchdog); }
      console.log('Report ' + out);
    }
  }
}

export async function carjack({ page, fixture, wait }, variant, record) {
  await page.evaluate(() => {
    window.__t6aEvents = [];
    for (const type of ['vehicle:entry-started', 'vehicle:carjacked', 'vehicle:break-in',
      'combat:player-damaged', 'police:dispatched', 'police:on-foot', 'police:roadblock']) {
      window.__opencity.on(type, detail => {
        window.__t6aEvents.push({ type, atMs: performance.now(), ...detail });
      });
    }
  });
  const { car } = await fixture('carjack', { variant });
  try {
    await page.keyboard.press('f');
    await wait(id => window.__opencityTest.player().car === id, car);
    if (variant === 'police') await wait(() => window.__opencityTest.wanted().stars >= 2);
  } finally {
    Object.assign(record, await page.evaluate(id => ({
      events: window.__t6aEvents, player: window.__opencityTest.player(),
      target: window.__opencityTest.car(id), wanted: window.__opencityTest.wanted(),
    }), car));
  }
  assert.equal(record.target.occupants.driver, 'player');
  assert.ok(record.events.some(event => event.type === 'vehicle:carjacked' && event.id === car &&
    event.police === (variant === 'police')));
  assert.ok(!record.events.some(event => event.type === 'police:on-foot' && event.vehicleId === car));
  return record;
}

export function checkedHardware(renderer) {
  assert.equal(webglDevice({
    UNMASKED_RENDERER_WEBGL: 1,
    VERSION: 2,
    getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 1, UNMASKED_VENDOR_WEBGL: 3 }),
    getParameter: key => key === 1 ? renderer : null,
  }).hardware, false);
}
