// Memory of ONE game load: opens a fresh Chrome, loads the game once at the given tier and samples the memory of every
// process in that Chrome's tree every 2 s until the run ends. Reports the peak total and the peak renderer/GPU process.
//   node scripts/gpu-run.mjs --local -- npx vite build '&&' node scripts/load-memory-probe.mjs --tier=medium [--seconds=40]
// Windows: PrivateBytes and WorkingSet per process. Linux: RSS (PrivateBytes is not available; RSS includes shared pages).
// Writes test-results/load-memory/<name>.json (default <tier>[-<world>]). Real input is not used; the game just runs after boot.
// Also records the JS heap after a full GC, renderer.info.memory and the skinned-mesh bytes in the scene (vertex data vs
// morph targets), and fails over the tier's memory ceilings. --world=real, --params=<extra URL params>, --name=<report name>.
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
import { overBudget } from './lib/memory-budget.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = option('tier', 'medium').toLowerCase();
const seconds = Number(option('seconds', 40));
const out = resolve(root, option('out', 'test-results/load-memory'));
// --world=real loads the real city; --params=a=1&b=2 adds URL parameters (test flags); --name names the report file.
const world = option('world', 'legacy');
const extraParams = option('params', '');
const name = option('name', world === 'legacy' ? tier : `${tier}-${world}`);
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
const report = { tier, world, params: extraParams, seconds, platform: process.platform, samples: [], errors: [] };
try {
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: 5394, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs({ extra: ['--enable-precise-memory-info'] }), defaultViewport: { width: 1280, height: 800 } });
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
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1&quality=${tier}${world === 'real' ? '&world=real' : ''}${extraParams ? `&${extraParams}` : ''}`, { waitUntil: 'load', timeout: 150_000 });
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 30, { polling: 200, timeout: 150_000 });
  report.renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  report.quality = await page.evaluate(() => window.__opencity.getState().quality);
  for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 2000) { take('running'); await delay(2000); }
  take('end');
  // JS heap (after a full GC, so it is what the game retains) and three.js renderer memory.
  const cdp = await page.createCDPSession();
  const heapNow = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  const inPage = await page.evaluate(() => {
    const state = window.__opencity.getState();
    // Bytes held by skinned meshes in the scene (vertex attributes vs morph attributes), counted once per geometry.
    const seen = new Set(); let skinned = 0, attrBytes = 0, morphBytes = 0, morphTargets = 0;
    window.__opencity.scene.traverse(object => {
      if (!object.isSkinnedMesh) return;
      skinned++;
      const geometry = object.geometry;
      if (seen.has(geometry)) return;
      seen.add(geometry);
      for (const attribute of Object.values(geometry.attributes)) attrBytes += attribute.array?.byteLength ?? 0;
      for (const list of Object.values(geometry.morphAttributes ?? {})) {
        morphTargets += list.length;
        for (const attribute of list) morphBytes += attribute.array?.byteLength ?? 0;
      }
    });
    return { usedJSHeapSize: performance.memory?.usedJSHeapSize ?? 0, totalJSHeapSize: performance.memory?.totalJSHeapSize ?? 0,
      rendererMemory: state.memory, skinned: { meshes: skinned, geometries: seen.size, attributeMb: attrBytes / 1048576,
        morphMb: morphBytes / 1048576, morphTargets } };
  });
  report.heap = { usedMbBeforeGc: Math.round(heapNow / 1048576), usedMb: Math.round(inPage.usedJSHeapSize / 1048576),
    totalMb: Math.round(inPage.totalJSHeapSize / 1048576) };
  report.rendererMemory = inPage.rendererMemory;
  report.skinned = inPage.skinned;
  const peak = key => Math.max(...report.samples.map(item => item[key]));
  report.peak = { totalPrivateMb: peak('totalPrivateMb'), totalWorkingMb: peak('totalWorkingMb'),
    rendererPrivateMb: peak('rendererPrivateMb'), gpuPrivateMb: peak('gpuPrivateMb') };
  // MEM-1: the tier's memory ceilings (scripts/lib/memory-budget.mjs); over them the probe fails.
  report.overBudget = overBudget(tier, { heapMb: report.heap.usedMb, textures: report.rendererMemory?.textures });
  for (const failure of report.overBudget) console.error(`MEMORY BUDGET FAILED ${name}: ${failure}`);
  report.passed = report.errors.length === 0 && report.overBudget.length === 0;
  if (!report.passed && !process.argv.includes('--report-only')) process.exitCode = 1;
  console.log('load-memory', name, JSON.stringify({ renderer: report.renderer, quality: report.quality, peak: report.peak, heap: report.heap,
    rendererMemory: report.rendererMemory, skinned: report.skinned }));
} catch (error) {
  report.errors.push(String(error.stack ?? error));
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, `${name}.json`), JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
}
