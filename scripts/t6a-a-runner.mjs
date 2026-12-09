import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function lane(name, suite) {
  const started = Date.now();
  const out = resolve(root, 'test-results/t6a/a', name);
  await mkdir(out, { recursive: true });
  const report = { checks: [], pageErrors: [], passed: false };
  let server, browser, page;
  const shot = label => page.screenshot({ path: resolve(out, label + '.png') });
  const check = async (label, run) => {
    try {
      const evidence = await run();
      report.checks.push({ label, passed: true, evidence });
      console.log('PASS ' + label);
      return true;
    } catch (error) {
      report.checks.push({ label, passed: false, error: error.stack });
      console.log('FAIL ' + label + ' ' + error.message.split('\n')[0]);
      try { await shot('failure-' + report.checks.length); } catch { /* Browser may be unavailable. */ }
      return false;
    }
  };

  const watchdog = setTimeout(async () => {
    console.error('FAIL Lane A runtime exceeded six minutes');
    await writeFile(resolve(out, 'report.json'), JSON.stringify({ ...report, timedOut: true }, null, 2));
    browser?.process()?.kill();
    process.exit(1);
  }, 360_000);

  try {
    const hardwareReady = await check('Hardware Chrome and existing preview build', async () => {
      const chrome = process.env.CHROME_PATH || [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome', '/usr/bin/chromium',
      ].find(existsSync);
      assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
      assert.ok(existsSync(resolve(root, 'dist/index.html')), 'Existing dist/index.html required');
      server = await preview({ root, preview: { host: '127.0.0.1', port: Number(process.env.T6A_PORT) || 5401, strictPort: true } });
      browser = await puppeteer.launch({
        executablePath: chrome, headless: true, protocolTimeout: 25_000,
        args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
        defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
      });
      const cdp = await browser.target().createCDPSession();
      const { gpu } = await cdp.send('SystemInfo.getInfo');
      report.renderer = gpu.auxAttributes?.glRenderer;
      assert.ok(report.renderer && !/swiftshader|llvmpipe|software|basic render/i.test(report.renderer),
        'Expected hardware GPU, got ' + report.renderer);
      return { browser: await browser.version(), renderer: report.renderer };
    });
    if (hardwareReady) {
      const wait = async (fn, ...args) => {
        const handle = await page.waitForFunction(fn, { polling: 'raf', timeout: 14_000 }, ...args);
        await handle.dispose();
      };
      const open = async (tier = 'minimal') => {
        await page?.close();
        page = await browser.newPage();
        page.on('pageerror', error => report.pageErrors.push(error.message));
        await page.goto(new URL('?test=1&debug=1&ambient=off&quality=' + tier, server.resolvedUrls.local[0]).href);
        const load = { tier, readyMs: null };
        (report.loads ??= []).push(load);
        const loaded = performance.now();
        await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
        load.readyMs = Math.round(performance.now() - loaded);
        await page.click('#capture');
        await wait(() => Boolean(document.pointerLockElement));
        return page;
      };
      const test = (method, ...args) => page.evaluate(
        (method, args) => window.__opencityTest[method](...args), method, args);
      const enter = async car => {
        await page.keyboard.press('f');
        await wait(id => window.__opencityTest.player().car === id, car);
      };
      await suite({ check, wait, open, test, enter, shot });
      await check('No uncaught game exceptions', () => assert.deepEqual(report.pageErrors, []));
    }
  } catch (error) {
    await check('Lane execution', () => { throw error; });
  } finally {
    await browser?.close();
    await server?.close();
    clearTimeout(watchdog);
    report.passed = report.checks.every(check => check.passed);
    report.seconds = (Date.now() - started) / 1000;
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log((report.passed ? 'PASS ' : 'FAIL ') + name + ' finished in ' + report.seconds + ' s');
    if (!report.passed) process.exitCode = 1;
  }
}
