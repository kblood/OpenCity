// R6 harness: runs ONE target once and writes results/runs/<target>-<stamp>.json. Always launch it through the GPU
// queue, never directly:
//   node scripts/gpu-run.mjs --lane=r6 --local -- node experiments/r6-native-bench/harness/run-bench.mjs --target=native-dx12
// Targets: chrome-headed (plain Chrome, no automation: the player), chrome-headed-pptr, chrome-headless (puppeteer,
// the way our smokes run), chrome-headless-poll (plus smoke-style waitForFunction polling and screenshots),
// chrome-headless-uncapped (plus --disable-gpu-vsync --disable-frame-rate-limit), chrome-headless-swiftshader
// (harness-cost section only, never a headline number), electron, native-dx12, native-vulkan, wasm-webgl, wasm-webgpu.
// Measures: page/exe self-timing (sim and render ms per frame, GPU timer ms), process-tree CPU time, working set and
// private bytes (proc-sampler.ps1), GPU utilisation (nvidia-smi), launch-to-first-frame, and the harness's own CPU.
// Every process it starts is closed by its own pid when the run ends.
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { desktopProblem } from '../../../scripts/lib/chrome-args.mjs';

// Its targets open windows (headed Chrome, Electron, native exes): on Windows only on gpu-run's private desktop, in a farm
// job, or with OPENCITY_ALLOW_VISIBLE=1 (docs/GPU_FARM.md "No windows on the user's desktop").
if (desktopProblem()) { console.error(`run-bench: ${desktopProblem()}`); process.exit(2); }

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { values: opt } = parseArgs({ options: {
  target: { type: 'string' }, seconds: { type: 'string' }, warm: { type: 'string', default: '3' },
  out: { type: 'string', default: join(root, 'results', 'runs') }, affinity: { type: 'string', default: process.env.R6_AFFINITY ?? '0xF000' },
  chrome: { type: 'string', default: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
} });
const TARGETS = {
  'chrome-headed': { kind: 'plain-chrome', page: 'index.html' },
  'chrome-headed-pptr': { kind: 'pptr', headless: false, page: 'index.html' },
  'chrome-headless': { kind: 'pptr', headless: true, page: 'index.html' },
  'chrome-headless-poll': { kind: 'pptr', headless: true, page: 'index.html', poll: true },
  'chrome-headless-uncapped': { kind: 'pptr', headless: true, page: 'index.html', flags: ['--disable-gpu-vsync', '--disable-frame-rate-limit'] },
  'chrome-headless-swiftshader': { kind: 'pptr', headless: true, page: 'index.html', swiftshader: true, seconds: 20 },
  electron: { kind: 'electron', page: 'index.html' },
  'native-dx12': { kind: 'native', backend: 'dx12' },
  'native-vulkan': { kind: 'native', backend: 'vulkan' },
  'wasm-webgl': { kind: 'plain-chrome', page: 'wasm.html', query: 'backend=webgl' },
  'wasm-webgpu': { kind: 'plain-chrome', page: 'wasm.html', query: 'backend=webgpu' },
};
const spec = TARGETS[opt.target];
if (!spec) { console.error(`--target must be one of ${Object.keys(TARGETS).join(', ')}`); process.exit(2); }
const seconds = Number(opt.seconds ?? spec.seconds ?? 60);
const log = message => console.error(`[r6 ${opt.target}] ${message}`);

// ------------------------------------------------------------------ same CPU pinning for every target
// This PC's policy pins chrome/node/cmd to 4 of 16 cores (0xF000) by name, a few seconds after they start. Electron and
// the native exe are not on that list, so the harness pins itself first: everything it starts inherits the same mask.
if (process.platform === 'win32' && opt.affinity !== 'none') {
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).ProcessorAffinity = ${Number(opt.affinity)}`], { stdio: 'ignore' });
}

// ------------------------------------------------------------------ process sampler + GPU utilisation
const sampler = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'harness', 'proc-sampler.ps1')],
  { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
let samplerBuf = '';
const samplerWaiters = [];
sampler.stdout.on('data', chunk => {
  samplerBuf += chunk;
  let at;
  while ((at = samplerBuf.indexOf('\n')) >= 0) {
    const line = samplerBuf.slice(0, at).trim();
    samplerBuf = samplerBuf.slice(at + 1);
    if (line) samplerWaiters.shift()?.(JSON.parse(line));
  }
});
const snapshot = pids => new Promise(resolve => { samplerWaiters.push(resolve); sampler.stdin.write(`${pids.join(',')}\n`); });
const treeTotals = snap => ({
  t: snap.t, cpuMs: snap.procs.reduce((a, p) => a + p.cpu100ns / 1e4, 0), wsMB: snap.procs.reduce((a, p) => a + p.ws, 0) / 1048576,
  privMB: snap.procs.reduce((a, p) => a + p.priv, 0) / 1048576, processes: snap.procs.length,
  names: [...new Set(snap.procs.map(p => p.name))], affinities: [...new Set(snap.procs.map(p => p.affinity))],
  byPid: Object.fromEntries(snap.procs.map(p => [p.pid, p])),
});
/** CPU ms per frame by process type (main = browser/app process or the exe, gpu-process, renderer, utility:...). */
function cpuByType(a, b, frames) {
  const out = {};
  for (const p of Object.values(b.byPid)) {
    const before = a.byPid[p.pid]?.cpu100ns ?? 0;
    out[p.type] = (out[p.type] ?? 0) + (p.cpu100ns - before) / 1e4 / frames;
  }
  return out;
}

function gpuSampler() {
  const rows = [];
  const child = spawn('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits', '-lms', '200'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let buf = '';
  child.stdout.on('data', chunk => {
    buf += chunk;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      const [util, mem] = buf.slice(0, at).split(',').map(Number);
      buf = buf.slice(at + 1);
      if (Number.isFinite(util)) rows.push({ t: Date.now(), util, mem });
    }
  });
  return { stop() { try { child.kill(); } catch { /* gone */ } return rows; } };
}

// ------------------------------------------------------------------ static server + event sink
const events = [];
const waiters = new Map();
function onEvent(event) {
  event.receivedMs = Date.now();
  events.push(event);
  if (event.event === 'error') { log(`target error: ${event.error}`); for (const [, list] of waiters) list.forEach(fn => fn(null, new Error(`target error: ${event.error}`))); waiters.clear(); }
  for (const [name, list] of waiters) if (name === event.event) { waiters.delete(name); list.forEach(fn => fn(event)); }
}
const waitFor = (name, ms) => {
  const seen = events.find(e => e.event === name);
  if (seen) return Promise.resolve(seen);
  const failed = events.find(e => e.event === 'error');
  if (failed) return Promise.reject(new Error(`target error: ${failed.error}`));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${name} after ${ms / 1000} s`)), ms);
    const list = waiters.get(name) ?? [];
    list.push((event, error) => { clearTimeout(timer); if (error) reject(error); else resolve(event); });
    waiters.set(name, list);
  });
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/event') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { try { onEvent(JSON.parse(body)); } catch { /* ignore */ } res.writeHead(204).end(); });
    return;
  }
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, '');
  const file = rel.startsWith('pkg') ? join(root, 'native', rel) : join(root, 'web', 'dist', rel || 'index.html');
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const pageUrl = `${base}/${spec.page}?seconds=${seconds}&warm=${opt.warm}&label=${opt.target}&report=${encodeURIComponent(`${base}/event`)}${spec.query ? `&${spec.query}` : ''}`;

// ------------------------------------------------------------------ launch
const killTree = pid => { if (pid) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); };
const PPTR_GPU_FLAGS = ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist']; // what the OpenCity smokes pass
let rootPid = null;
let close = async () => {};
let page = null;
let profileDir = null;
const launchEpochMs = Date.now();
if (spec.kind === 'pptr') {
  const args = spec.swiftshader ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] : [...PPTR_GPU_FLAGS, ...(spec.flags ?? [])];
  if (!spec.headless) args.push('--window-size=1300,800', '--window-position=40,40');
  const browser = await puppeteer.launch({ executablePath: opt.chrome, headless: spec.headless, defaultViewport: { width: 1280, height: 720 }, args, protocolTimeout: 180_000 });
  rootPid = browser.process().pid;
  [page] = await browser.pages();
  page.on('pageerror', error => log(`pageerror: ${error.message}`));
  await page.goto(pageUrl);
  close = async () => { try { await browser.close(); } catch { /* fall through */ } killTree(rootPid); };
} else if (spec.kind === 'plain-chrome') {
  // The player's Chrome: puppeteer's own default switches (so the only difference to the pptr runs is automation and
  // the CDP pipe), a fresh profile, an app window, no --enable-automation and no remote debugging.
  profileDir = mkdtempSync(join(tmpdir(), 'r6-chrome-'));
  const defaults = (await puppeteer.defaultArgs({ headless: false, userDataDir: profileDir })).filter(a => a !== '--enable-automation' && !a.startsWith('--remote-debugging') && a !== 'about:blank');
  const args = [...defaults, '--ignore-gpu-blocklist', '--window-size=1300,800', '--window-position=40,40', `--app=${pageUrl}`];
  if (spec.query?.includes('webgpu')) args.push('--enable-unsafe-webgpu');
  const child = spawn(opt.chrome, args, { stdio: 'ignore' });
  rootPid = child.pid;
  close = async () => killTree(rootPid);
} else if (spec.kind === 'electron') {
  const electronPath = require('electron');
  const child = spawn(electronPath, [join(root, 'electron'), `--r6-url=${pageUrl}`], { stdio: 'ignore' });
  rootPid = child.pid;
  close = async () => killTree(rootPid);
} else if (spec.kind === 'native') {
  const exe = join(root, 'native', 'target', 'release', 'r6bench.exe');
  const child = spawn(exe, [`--backend=${spec.backend}`, `--seconds=${seconds}`, `--warm=${opt.warm}`, `--label=${opt.target}`, '--stdin-quit'], { stdio: ['pipe', 'pipe', 'inherit'] });
  rootPid = child.pid;
  let buf = '';
  child.stdout.on('data', chunk => {
    buf += chunk;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at).trim();
      buf = buf.slice(at + 1);
      if (line.startsWith('{')) { try { onEvent(JSON.parse(line)); } catch { log(`bad line ${line}`); } }
    }
  });
  close = async () => {
    try { child.stdin.write('quit\n'); } catch { /* closed */ }
    const exited = await Promise.race([new Promise(r => child.once('exit', () => r(true))), sleep(5000).then(() => false)]);
    if (!exited) killTree(rootPid);
  };
}
log(`launched pid ${rootPid}: ${spec.kind}${spec.page ? ` ${pageUrl}` : ''}`);

// ------------------------------------------------------------------ measure
let report = null;
let exitCode = 0;
let gpu = null;
const poller = { active: false, count: 0, shots: 0 };
try {
  const first = await waitFor('first-frame', 180_000);
  const warm = await waitFor('warm', 120_000);
  const harnessCpu0 = process.cpuUsage();
  const snapA = treeTotals(await snapshot([rootPid]));
  gpu = gpuSampler();
  if (spec.poll && page) {
    // What a typical OpenCity smoke does while it waits: waitForFunction at 100 ms plus a screenshot every 5 s.
    poller.active = true;
    (async () => {
      let lastShot = Date.now();
      while (poller.active) {
        try {
          await page.waitForFunction(() => window.__r6?.simTime > 0, { polling: 100, timeout: 5000 });
          await page.evaluate(() => ({ t: window.__r6.simTime, f: window.__r6.frames }));
          poller.count += 1;
          if (Date.now() - lastShot > 5000) { await page.screenshot({ type: 'png' }); poller.shots += 1; lastShot = Date.now(); }
        } catch { /* page closing */ }
        await sleep(100);
      }
    })();
  }
  const done = await waitFor('done', (seconds * 6 + 120) * 1000);
  const snapB = treeTotals(await snapshot([rootPid]));
  const gpuRows = gpu.stop().filter(r => r.t >= warm.receivedMs && r.t <= done.receivedMs);
  poller.active = false;
  const harnessCpu = process.cpuUsage(harnessCpu0);
  const r = done.results;
  const wallS = (snapB.t - snapA.t) / 1000;
  const cores = (snapB.cpuMs - snapA.cpuMs) / 1000 / wallS;
  const gpuUtil = gpuRows.length ? gpuRows.reduce((a, row) => a + row.util, 0) / gpuRows.length : null;
  report = {
    target: opt.target, kind: spec.kind, machine: cpus()[0]?.model.trim(), date: new Date().toISOString(), seconds, pageUrl: spec.page ? pageUrl.replace(base, '') : null,
    startup: { launchToFirstFrameMs: first.epochMs - launchEpochMs, bootMs: first.bootMs ?? null },
    page: r,
    tree: {
      wallS, cores, machinePct: (cores / 16) * 100, cpuMsPerFrame: (cores * 1000) / r.fps,
      wsMB: snapB.wsMB, privMB: snapB.privMB, processes: snapB.processes, names: snapB.names, affinities: snapB.affinities,
      cpuMsPerFrameByType: cpuByType(snapA, snapB, r.fps * wallS),
      memByType: Object.values(snapB.byPid).reduce((acc, p) => { acc[p.type] = (acc[p.type] ?? 0) + p.ws / 1048576; return acc; }, {}),
    },
    gpuUtil: { meanPct: gpuUtil, samples: gpuRows.length, estMsPerFrame: gpuUtil == null ? null : (gpuUtil / 100) * (1000 / r.fps), memUsedMB: gpuRows.at(-1)?.mem ?? null },
    harness: { cpuMsPerS: (harnessCpu.user + harnessCpu.system) / 1000 / ((done.receivedMs - warm.receivedMs) / 1000), polls: poller.count, screenshots: poller.shots },
  };
  log(`fps ${r.fps.toFixed(1)} sim p50 ${r.simMs.p50.toFixed(2)} render p50 ${r.renderMs.p50.toFixed(2)} gpu p50 ${r.gpuMs?.p50?.toFixed(2) ?? '-'} ms | tree ${cores.toFixed(2)} cores ` +
    `(${report.tree.machinePct.toFixed(1)} % of machine, ${report.tree.cpuMsPerFrame.toFixed(1)} ms/frame) ws ${snapB.wsMB.toFixed(0)} MB priv ${snapB.privMB.toFixed(0)} MB | ` +
    `first frame ${report.startup.launchToFirstFrameMs} ms | draws ${r.drawCalls} checksum ${r.checksum}`);
} catch (error) {
  exitCode = 1;
  log(`FAILED: ${error.message}`);
  report = { target: opt.target, error: error.message, events };
} finally {
  poller.active = false;
  gpu?.stop();
  await close();
  sampler.stdin.end();
  server.close();
  if (profileDir) { await sleep(1000); try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* chrome still letting go */ } }
}
mkdirSync(opt.out, { recursive: true });
const file = join(opt.out, `${opt.target}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
log(`wrote ${file}`);
process.exit(exitCode);
