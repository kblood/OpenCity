// SIG-1: a signalled junction cycling, as the player sees it on ?world=real: the player stands off the junction and a picture is taken every
// few seconds with the phase read from life.signalProbe(); the log lines up each picture with the stage and interval on screen.
//   node scripts/gpu-run.mjs --lane=sig-1 -- node scripts/sig1-shots.mjs [--at 303.2,252.7] [--tier high] [--hour 14] [--shots 10] [--every 3.5] [--out test-results/sig1/cycle]
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  at: { type: 'string', default: '303.2,252.7' }, from: { type: 'string', default: '10,-20' }, tier: { type: 'string', default: 'high' }, hour: { type: 'string', default: '14' },
  shots: { type: 'string', default: '10' }, every: { type: 'string', default: '3.5' }, port: { type: 'string', default: '5778' }, 'existing-dist': { type: 'boolean' },
  out: { type: 'string', default: 'test-results/sig1/cycle' },
} }).values;
const out = resolve(root, options.out);
const dist = resolve(root, 'node_modules/.cache/sig1-shots-dist');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const [jx, jz] = options.at.split(',').map(Number), [ox, oz] = options.from.split(',').map(Number);
const report = { at: [jx, jz], shots: [], errors: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width: 1600, height: 900 }, args: chromeArgs() });
  const page = await (await browser.createBrowserContext()).newPage();
  page.on('pageerror', error => report.errors.push(error.stack ?? error.message));
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', world: 'real', quality: options.tier.toUpperCase(), hour: options.hour, daySeconds: '1e15', tips: 'off' });
  await page.goto(url.href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, { timeout: 120_000, polling: 100 });
  await page.evaluate(() => window.__opencity.waitForActivation());
  const yaw = Math.atan2(-ox, -oz);
  await page.evaluate(s => window.__opencity.player.teleport(s), { position: [jx + ox, 0.16, jz + oz], yaw });
  await delay(6000);
  await page.click('#capture');
  await page.waitForFunction(() => document.pointerLockElement, { timeout: 10_000 });
  for (let i = 0; i < Number(options.shots); i++) {
    const phase = await page.evaluate((x, z) => window.__opencity.life.signalProbe(x, z, 25), jx, jz);
    const file = `cycle-${String(i).padStart(2, '0')}.png`;
    await page.screenshot({ path: resolve(out, file) });
    report.shots.push({ file, phase });
    console.log(file, JSON.stringify(phase));
    await delay(Number(options.every) * 1000);
  }
} finally {
  await browser?.close();
  await server?.close();
}
await writeFile(resolve(out, 'cycle.json'), JSON.stringify(report, null, 2) + '\n');
console.log('wrote', out);
if (report.errors.length) process.exitCode = 1;
await new Promise(done => setTimeout(done, 3_000));
setTimeout(() => process.exit(), 8_000).unref();
