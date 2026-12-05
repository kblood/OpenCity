// R3 diagnostic (not committed): load the game N times in one tab at one tier and log the renderer's JS heap against
// V8's limit, to see whether Mint's renderer deaths are a heap limit. Runs on a farm runner (the lock is held there).
//   node scripts/r3-mem-probe.mjs --tier=MEDIUM --loads=6 --out=test-results/r3probe
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = arg('tier', 'MEDIUM').toUpperCase();
const loads = Number(arg('loads', 6));
const dwell = Number(arg('dwell', 20)); // seconds per load
const extra = arg('flags', '').split(',').filter(Boolean); // extra Chrome flags, e.g. --js-flags=--no-wasm-trap-handler
const out = resolve(arg('out', 'test-results/r3probe'));
const executablePath = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
const mb = bytes => Math.round(bytes / 1048576);
const samples = [];
const log = entry => { samples.push(entry); console.log(JSON.stringify(entry)); };

await mkdir(out, { recursive: true });
const server = await preview({ build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: 5691, strictPort: true } });
const browser = await puppeteer.launch({ executablePath, headless: true, protocolTimeout: 60_000,
  args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-precise-memory-info', ...extra], defaultViewport: { width: 1280, height: 800 } });
let crashed = null;
let code = 0;
try {
  const page = await browser.newPage();
  page.on('error', error => { crashed = error.message; });
  const cdp = await page.createCDPSession();
  await cdp.send('Performance.enable');
  // Linux: the renderer processes' virtual size and RSS, and their address-space / data limits (the sandbox sets them).
  const browserCdp = await browser.target().createCDPSession();
  const procs = async () => {
    if (process.platform !== 'linux') return null;
    const info = await browserCdp.send('SystemInfo.getProcessInfo').catch(() => ({ processInfo: [] }));
    return info.processInfo.filter(p => p.type === 'renderer').map(p => {
      try {
        const status = readFileSync(`/proc/${p.id}/status`, 'utf8');
        const limits = readFileSync(`/proc/${p.id}/limits`, 'utf8');
        const kb = name => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(status)?.[1] ?? 0);
        const limit = name => new RegExp(`^${name}\\s+(\\S+)`, 'm').exec(limits)?.[1];
        return { pid: p.id, vmGb: +(kb('VmSize') / 1048576).toFixed(1), peakGb: +(kb('VmPeak') / 1048576).toFixed(1), rssMb: Math.round(kb('VmRSS') / 1024),
          asLimit: limit('Max address space'), dataLimit: limit('Max data size') };
      } catch { return { pid: p.id }; }
    });
  };
  const sample = async (load, phase) => {
    const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const memory = await page.evaluate(() => { const m = performance.memory; return { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit }; });
    log({ load, phase, t: new Date().toISOString().slice(11, 19), heapUsedMb: mb(memory.used), heapTotalMb: mb(memory.total), limitMb: mb(memory.limit),
      cdpUsedMb: mb(metrics.JSHeapUsedSize), cdpTotalMb: mb(metrics.JSHeapTotalSize), nodes: metrics.Nodes, documents: metrics.Documents, renderers: await procs() });
  };
  for (let load = 1; load <= loads && !crashed; load += 1) {
    await page.goto(`http://127.0.0.1:5691/?debug=1&test=1&seed=1704&hour=12&ambient=off&quality=${tier}`);
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 60_000 });
    await sample(load, 'booted');
    try {
      await page.click('#capture');
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.keyboard.down('w');
    } catch (error) { log({ load, phase: 'walk-start-failed', error: error.message }); }
    for (let i = 0; i < dwell / 2 && !crashed; i += 1) { await delay(2000); await sample(load, `t${(i + 1) * 2}s`); }
    await page.keyboard.up('w').catch(() => {});
  }
} catch (error) {
  log({ phase: 'failed', error: error.message.slice(0, 300), crashed });
  code = 1;
}
if (crashed) { log({ phase: 'renderer-crashed', crashed }); code = 1; }
await writeFile(resolve(out, `probe-${tier.toLowerCase()}.json`), JSON.stringify(samples, null, 1));
await browser.close().catch(() => {});
await server.close();
process.exitCode = code;
