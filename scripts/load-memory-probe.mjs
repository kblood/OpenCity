// Memory of ONE game load: opens a fresh Chrome, loads the game once at the given tier and samples the memory of every
// process in that Chrome's tree every 2 s until the run ends. Reports the peak total and the peak renderer/GPU process.
//   node scripts/gpu-run.mjs --local -- npx vite build '&&' node scripts/load-memory-probe.mjs --tier=medium [--seconds=40]
// Windows: PrivateBytes and WorkingSet per process. Linux: RSS (PrivateBytes is not available; RSS includes shared pages).
// Writes test-results/load-memory/<name>.json (default <tier>). Real input is not used; the game just runs after boot.
// --params=<extra URL params>, --name=<report name>.
import { slotPort } from './lib/slot-port.mjs';
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = option('tier', 'medium').toLowerCase();
const seconds = Number(option('seconds', 40));
const out = resolve(root, option('out', 'test-results/load-memory'));
// --params=a=1&b=2 adds URL parameters (an A/B on one build, e.g. carMaterials=off); --name names the report file.
const extraParams = option('params', '');
const name = option('name', tier);
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

/** One row per process in the tree under `rootPid`: { pid, type, privateMb, workingMb }. */
function sample(rootPid) {
  if (process.platform === 'win32') {
    const script = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine
$keep = @{}; $keep[${rootPid}] = $true; do { $n = $keep.Count
  foreach ($p in $all) { if ($keep.ContainsKey([int]$p.ParentProcessId)) { $keep[[int]$p.ProcessId] = $true } } } while ($keep.Count -ne $n)
$rows = foreach ($p in $all) { if ($keep.ContainsKey([int]$p.ProcessId)) {
  $g = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if ($g) { [pscustomobject]@{ pid = $p.ProcessId; cmd = $p.CommandLine; priv = $g.PrivateMemorySize64; ws = $g.WorkingSet64 } } } }
$rows | ConvertTo-Json -Compress`;
    const text = execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 30_000 }).trim();
    const rows = text ? [].concat(JSON.parse(text)) : [];
    return rows.map(row => ({ pid: row.pid, type: /--type=([\w-]+)/.exec(row.cmd ?? '')?.[1] ?? 'browser',
      privateMb: row.priv / 1048576, workingMb: row.ws / 1048576 }));
  }
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss=,args='], { encoding: 'utf8' }).split('\n').filter(Boolean)
    .map(line => { const [pid, ppid, rss, ...args] = line.trim().split(/\s+/); return { pid: +pid, ppid: +ppid, rss: +rss, cmd: args.join(' ') }; });
  const keep = new Set([rootPid]);
  for (let grew = true; grew;) { grew = false; for (const row of rows) if (!keep.has(row.pid) && keep.has(row.ppid)) { keep.add(row.pid); grew = true; } }
  return rows.filter(row => keep.has(row.pid)).map(row => ({ pid: row.pid, type: /--type=([\w-]+)/.exec(row.cmd)?.[1] ?? 'browser',
    privateMb: row.rss / 1024, workingMb: row.rss / 1024 }));
}

let server, browser;
const report = { tier, params: extraParams, seconds, platform: process.platform, samples: [], errors: [] };
try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: slotPort(5394), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs(), defaultViewport: { width: 1280, height: 800 } });
  const rootPid = browser.process().pid;
  const page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  const started = Date.now();
  const take = label => {
    const rows = sample(rootPid);
    const sum = key => rows.reduce((total, row) => total + row[key], 0);
    const biggest = type => Math.max(0, ...rows.filter(row => row.type === type).map(row => row.privateMb));
    report.samples.push({ t: Math.round((Date.now() - started) / 1000), label, processes: rows.length,
      totalPrivateMb: Math.round(sum('privateMb')), totalWorkingMb: Math.round(sum('workingMb')),
      rendererPrivateMb: Math.round(biggest('renderer')), gpuPrivateMb: Math.round(biggest('gpu-process')) });
  };
  take('before load');
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1&quality=${tier}${extraParams ? `&${extraParams}` : ''}`, { waitUntil: 'load', timeout: 150_000 });
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 30, { polling: 200, timeout: 150_000 });
  report.renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  report.quality = await page.evaluate(() => window.__opencity.getState().quality);
  for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 2000) { take('running'); await delay(2000); }
  take('end');
  const peak = key => Math.max(...report.samples.map(item => item[key]));
  report.peak = { totalPrivateMb: peak('totalPrivateMb'), totalWorkingMb: peak('totalWorkingMb'),
    rendererPrivateMb: peak('rendererPrivateMb'), gpuPrivateMb: peak('gpuPrivateMb') };
  report.passed = report.errors.length === 0;
  console.log('load-memory', tier, JSON.stringify({ renderer: report.renderer, quality: report.quality, peak: report.peak }));
} catch (error) {
  report.errors.push(String(error.stack ?? error));
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, `${name}.json`), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
}
