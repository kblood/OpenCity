// MINIMAL-tier boot of a built dist: walk, screenshot, network + console log. Usage: node minimal-boot.mjs <dist> <out>
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const root = process.cwd();
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
import { preview } from 'vite';
const dist = process.argv[2] ?? 'dist', out = resolve(process.argv[3] ?? 'test-results/minimal');
await mkdir(out, { recursive: true });
const server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: 5394, strictPort: true } });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium'].find(existsSync), headless: true,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
const report = { errors: [], bad: [], requests: 0 };
let code = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', e => report.errors.push(e.stack ?? e.message));
  page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); });
  page.on('response', r => { report.requests++; if (r.status() >= 400) report.bad.push(r.status() + ' ' + r.url()); });
  await page.goto(`${server.resolvedUrls.local[0]}?quality=minimal&test=1&debug=1`);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 10 && window.__opencityTest, { timeout: 90000, polling: 100 });
  await page.click('#capture');
  await delay(500);
  await page.screenshot({ path: resolve(out, 'minimal-01-spawn.png') });
  const before = await page.evaluate(() => window.__opencityTest.player().position);
  await page.keyboard.down('KeyW'); await delay(1800); await page.keyboard.up('KeyW'); await delay(400);
  const after = await page.evaluate(() => window.__opencityTest.player().position);
  report.quality = (await page.evaluate(() => window.__opencity.getState())).quality;
  report.moved = Math.hypot(after[0] - before[0], after[2] - before[2]);
  await page.screenshot({ path: resolve(out, 'minimal-02-walked.png') });
  if (report.quality !== 'MINIMAL' || report.moved < 1 || report.errors.length || report.bad.length) code = 1;
} catch (e) { report.errors.push(String(e)); code = 1; }
await writeFile(resolve(out, 'minimal-report.json'), JSON.stringify(report, null, 2));
console.log('MINIMAL', JSON.stringify(report));
await browser.close(); await server.close();
process.exit(code);
