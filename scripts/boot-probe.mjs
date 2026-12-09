// Boot probe: loads the built game on one world/tier and reports whether it becomes playable (frames running and the capture
// button enabled), with the page console tail, failed requests and visible loading text when it stalls.
//   node scripts/gpu-run.mjs --lane=ast0 -- npx vite build '&&' node scripts/boot-probe.mjs --world=real --tier=MINIMAL
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: o } = parseArgs({ options: { world: { type: 'string', default: 'real' }, tier: { type: 'string', default: 'MINIMAL' },
  timeout: { type: 'string', default: '240000' }, extra: { type: 'string', default: '' }, port: { type: 'string', default: '5793' } } });
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
requireGpu('The boot probe');
const log = [], failed = [];
const server = await preview({ root, build: { outDir: resolve(root, 'dist') }, preview: { host: '127.0.0.1', port: Number(o.port), strictPort: true } });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width: 1280, height: 800 }, args: chromeArgs() });
let result = 'ok';
const started = Date.now();
try {
  const page = await browser.newPage();
  page.on('console', m => log.push(`+${Math.round((Date.now() - started) / 1000)}s ${m.type()} ${m.text().slice(0, 240)}`));
  page.on('pageerror', e => log.push(`+${Math.round((Date.now() - started) / 1000)}s PAGEERROR ${String(e.message).slice(0, 240)}`));
  page.on('requestfailed', r => failed.push(`${r.url().slice(-80)} ${r.failure()?.errorText}`));
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', world: o.world, quality: o.tier, seed: '1704', ...Object.fromEntries(new URLSearchParams(o.extra.replaceAll(',', '&'))) });
  await page.goto(url.href, { waitUntil: 'load' });
  try {
    await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled, { timeout: Number(o.timeout), polling: 100 });
    result = `ready in ${Math.round((Date.now() - started) / 1000)} s`;
  } catch (error) {
    result = `STALL after ${Math.round((Date.now() - started) / 1000)} s`;
    const state = await page.evaluate(() => ({
      test: Boolean(window.__opencityTest), frames: window.__opencity?.getFrameCount?.() ?? null,
      captureDisabled: document.getElementById('capture')?.disabled ?? null,
      text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 400),
    })).catch(e => ({ evalError: String(e) }));
    console.log('page state at stall', JSON.stringify(state));
  }
} finally {
  console.log(`BOOT ${o.world} ${o.tier}: ${result}`);
  console.log('console tail:\n' + log.slice(-40).join('\n'));
  console.log('failed requests:\n' + failed.slice(-10).join('\n'));
  await browser.close().catch(() => {});
  await server.close().catch(() => {});
  process.exit(result.startsWith('ready') ? 0 : 1);
}
