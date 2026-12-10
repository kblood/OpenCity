// R4-3: cold and warm first-load benchmark of a built game. For each dist directory and repetition it starts a static server
// (vite preview), launches Chrome with a FRESH profile (cold: empty HTTP cache, empty GPU shader cache) and loads the page,
// then relaunches Chrome on the same profile (warm: cached files, cached shaders) and loads it again.
// Per load it records: time to first frame ('OpenCity first frame' measure), time to playable (the entry button #capture is
// enabled: the player can click in), bytes and requests up to that moment and in total, and the main-thread long tasks.
//
//   node scripts/gpu-run.mjs --lane=r4-3 -- node scripts/r43-load-bench.mjs --reps 3 --world legacy --quality HIGH \
//     --net 50mbit --out test-results/r43/bench-base.json test-results/r43/dist-base test-results/r43/dist-after
//
// --net none|50mbit   network emulation for the page (50 Mbit/s down, 20 ms latency: the R4 doc's cold profile)
// --probe   also records every shader program's link time and the time the main thread blocked on links (needs ?trace=1, added here)
// --profile CPU-profile the load (1 ms sampling): self time by function, before and after the first frame
// --hitch-s N  after the entry button opens, watch requestAnimationFrame gaps for N s (frames over 50 ms: the hitches the gate exists to prevent)
// --world legacy|real, --quality NAME, --query a=b (more query parameters), --warm 0|1 (default 1), --headed
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: options, positionals: dists } = parseArgs({ allowPositionals: true, options: {
  port: { type: 'string', default: '5843' }, reps: { type: 'string', default: '3' }, world: { type: 'string', default: 'legacy' },
  quality: { type: 'string', default: 'HIGH' }, net: { type: 'string', default: 'none' }, warm: { type: 'string', default: '1' },
  query: { type: 'string', multiple: true }, probe: { type: 'boolean', default: false }, profile: { type: 'boolean', default: false }, out: { type: 'string' }, 'hitch-s': { type: 'string', default: '0' }, 'timeout-s': { type: 'string', default: '240' },
} });
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const NET = { none: null, '50mbit': { offline: false, latency: 20, downloadThroughput: 50e6 / 8, uploadThroughput: 10e6 / 8 } };
if (!(options.net in NET)) throw new Error(`--net must be one of ${Object.keys(NET)}`);

const INIT = () => {
  window.__r43 = { longTasks: [], playableAt: null, firstFrameAt: null };
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) window.__r43.longTasks.push([Math.round(entry.startTime), Math.round(entry.duration)]);
  }).observe({ type: 'longtask', buffered: true });
  const watch = () => {
    const button = document.getElementById('capture');
    if (!button) return requestAnimationFrame(watch);
    const check = () => {
      if (!button.disabled && window.__r43.playableAt === null) {
        window.__r43.playableAt = performance.now();
        window.__r43Playable?.(window.__r43.playableAt);
      }
    };
    new MutationObserver(check).observe(button, { attributes: true, childList: true, characterData: true, subtree: true });
    check();
  };
  document.addEventListener('DOMContentLoaded', watch);
  if (window.__r43Probe) {
    const proto = WebGL2RenderingContext.prototype, link = proto.linkProgram, get = proto.getProgramParameter;
    const programs = new Map();
    window.__r43.programs = programs;
    window.__r43.blocked = { ms: 0, calls: 0 };
    proto.linkProgram = function (program) {
      programs.set(program, { at: performance.now(), doneAfter: null, blocked: 0 });
      return link.call(this, program);
    };
    proto.getProgramParameter = function (program, pname) {
      const began = performance.now();
      const result = get.call(this, program, pname);
      const took = performance.now() - began, record = programs.get(program);
      if (record) {
        if (pname === 0x91b1) { if (result && record.doneAfter === null) record.doneAfter = performance.now() - record.at; }
        else if (took > 5) { record.blocked += took; window.__r43.blocked.ms += took; window.__r43.blocked.calls++; }
      }
      return result;
    };
  }
};

async function load({ server, profile, label }) {
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile,
    args: chromeArgs({ extra: ['--window-size=1280,800'] }), defaultViewport: { width: 1280, height: 800 } });
  try {
    const page = await browser.newPage();
    const cdp = await page.createCDPSession();
    await cdp.send('Network.enable');
    if (NET[options.net]) await cdp.send('Network.emulateNetworkConditions', NET[options.net]);
    const net = { requests: 0, bytes: 0, resources: new Map() };
    cdp.on('Network.requestWillBeSent', event => { net.requests++; net.resources.set(event.requestId, { url: event.request.url, bytes: 0 }); });
    cdp.on('Network.loadingFinished', event => {
      net.bytes += event.encodedDataLength;
      const resource = net.resources.get(event.requestId);
      if (resource) resource.bytes = event.encodedDataLength;
    });
    let atPlayable = null;
    await page.exposeFunction('__r43Playable', () => { atPlayable = { requests: net.requests, bytes: net.bytes }; });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    if (options.probe) await page.evaluateOnNewDocument(() => { window.__r43Probe = true; });
    await page.evaluateOnNewDocument(INIT);
    const url = new URL('?', server.resolvedUrls.local[0]);
    url.searchParams.set('world', options.world);
    url.searchParams.set('quality', options.quality);
    if (options.probe) url.searchParams.set('trace', '1');
    for (const pair of options.query ?? []) url.searchParams.set(...pair.split('='));
    if (options.profile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
      await cdp.send('Profiler.start');
    }
    const started = Date.now();
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__r43.playableAt !== null, { timeout: Number(options['timeout-s']) * 1000, polling: 50 });
    const wall = Date.now() - started;
    await delay(1500);
    let hitches = null;
    if (Number(options['hitch-s']) > 0) {
      hitches = await page.evaluate(seconds => new Promise(resolve => {
        const gaps = [];
        let last = performance.now();
        const end = last + seconds * 1000;
        const tick = now => {
          gaps.push(now - last);
          last = now;
          if (now < end) requestAnimationFrame(tick);
          else resolve({ frames: gaps.length, over50: gaps.filter(g => g > 50).length, over100: gaps.filter(g => g > 100).length,
            over50Ms: Math.round(gaps.filter(g => g > 50).reduce((sum, g) => sum + g, 0)), maxMs: Math.round(Math.max(...gaps)) });
        };
        requestAnimationFrame(tick);
      }), Number(options['hitch-s']));
    }
    const data = await page.evaluate(() => ({
      playableAt: window.__r43.playableAt,
      longTasks: window.__r43.longTasks,
      programs: (() => {
        const info = window.__opencityTrace?.renderer?.info.programs;
        if (!window.__r43.programs || !info) return null;
        const rows = info.map(p => { const r = window.__r43.programs.get(p.program); return [p.name, p.cacheKey?.length ?? 0, Math.round(r?.doneAfter ?? -1), Math.round(r?.blocked ?? 0)]; });
        return { count: rows.length, blocked: window.__r43.blocked, slowest: rows.sort((a, b) => b[2] - a[2]).slice(0, 25) };
      })(),
      measures: performance.getEntriesByType('measure').filter(entry => /OpenCity/.test(entry.name))
        .map(entry => [entry.name, Math.round(entry.startTime), Math.round(entry.duration)]),
    }));
    const firstFrame = data.measures.find(([name]) => name === 'OpenCity first frame');
    const before = data.longTasks.filter(([start]) => start <= data.playableAt);
    const top = [...net.resources.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 12)
      .map(({ url: u, bytes }) => [u.replace(server.resolvedUrls.local[0], ''), bytes]);
    let profile = null;
    if (options.profile) {
      const { profile: raw } = await cdp.send('Profiler.stop');
      const byId = new Map(raw.nodes.map(node => [node.id, node]));
      const phases = { boot: new Map(), gate: new Map() };
      const inclusive = { boot: new Map(), gate: new Map() };
      const parent = new Map();
      for (const node of raw.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
      const nameOf = id => { const f = byId.get(id).callFrame; return `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}`; };
      const split = (firstFrame?.[1] ?? 0) + (firstFrame?.[2] ?? 0);
      let at = 0;
      const total = { boot: 0, gate: 0 };
      raw.samples.forEach((id, index) => {
        const delta = raw.timeDeltas[index] / 1000;
        at += delta;
        const frame = byId.get(id).callFrame;
        const key = `${frame.functionName || '(anon)'} ${frame.url.split('/').pop()}:${frame.lineNumber}`;
        const phase = at <= split ? 'boot' : 'gate';
        total[phase] += delta;
        phases[phase].set(key, (phases[phase].get(key) ?? 0) + delta);
        const seen = new Set();
        for (let node = id; node !== undefined; node = parent.get(node)) {
          const name = nameOf(node);
          if (seen.has(name)) continue;
          seen.add(name);
          inclusive[phase].set(name, (inclusive[phase].get(name) ?? 0) + delta);
        }
      });
      profile = Object.fromEntries(Object.entries(phases).map(([phase, map]) => [phase, { totalMs: Math.round(total[phase]),
        top: [...map].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([key, ms]) => [key, Math.round(ms)]),
        inclusive: [...inclusive[phase]].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([key, ms]) => [key, Math.round(ms)]) }]));
    }
    const groups = {};
    for (const { url: u, bytes } of net.resources.values()) {
      const path = u.replace(server.resolvedUrls.local[0], '').split('?')[0];
      const key = path.includes('/') ? path.split('/')[0] : '(root)';
      const entry = groups[key] ??= { files: 0, bytes: 0 };
      entry.files++;
      entry.bytes += bytes;
    }
    const result = {
      groups, profile,
      label, firstFrameMs: firstFrame ? firstFrame[1] + firstFrame[2] : null, playableMs: Math.round(data.playableAt), wallMs: wall,
      bytesAtPlayable: atPlayable?.bytes ?? null, requestsAtPlayable: atPlayable?.requests ?? null,
      bytesTotal: net.bytes, requestsTotal: net.requests,
      longTasksBeforePlayable: { count: before.length, totalMs: before.reduce((sum, [, d]) => sum + d, 0), maxMs: Math.max(0, ...before.map(([, d]) => d)) },
      longTasksAll: { count: data.longTasks.length, totalMs: data.longTasks.reduce((sum, [, d]) => sum + d, 0), maxMs: Math.max(0, ...data.longTasks.map(([, d]) => d)) },
      programs: data.programs, measures: data.measures, topResources: top, errors, hitches,
    };
    await page.close();
    return result;
  } finally {
    await browser.close();
  }
}

const release = await acquireBuildLock(root);
const results = {};
try {
  for (let rep = 0; rep < Number(options.reps); rep++) {
    for (const dist of dists) {
      const server = await preview({ root, logLevel: 'error', build: { outDir: resolve(root, dist) },
        preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
      const profile = mkdtempSync(join(tmpdir(), 'r43-profile-'));
      try {
        const runs = [await load({ server, profile, label: `${dist} cold #${rep + 1}` })];
        if (options.warm === '1') runs.push(await load({ server, profile, label: `${dist} warm #${rep + 1}` }));
        for (const run of runs) {
          (results[dist] ??= []).push(run);
          console.log(`${run.label}: first frame ${(run.firstFrameMs / 1000).toFixed(2)} s, playable ${(run.playableMs / 1000).toFixed(2)} s, `
            + `${(run.bytesAtPlayable / 1e6).toFixed(1)} MB / ${run.requestsAtPlayable} req at playable (${(run.bytesTotal / 1e6).toFixed(1)} MB / ${run.requestsTotal} total), `
            + `long tasks ${run.longTasksBeforePlayable.count} (${run.longTasksBeforePlayable.totalMs} ms, max ${run.longTasksBeforePlayable.maxMs}) `
            + `${run.hitches ? `hitches >50ms: ${run.hitches.over50} (${run.hitches.over50Ms} ms, >100ms: ${run.hitches.over100}, max ${run.hitches.maxMs}) of ${run.hitches.frames} frames ` : ''}`
            + `${run.errors.length ? `ERRORS ${run.errors.join(' | ')}` : ''}`);
          if (run.profile) for (const [phase, { totalMs, top, inclusive }] of Object.entries(run.profile)) {
            console.log(`  profile ${phase} (${totalMs} ms sampled), self: ${top.slice(0, 18).map(([k, ms]) => `${k}=${ms}`).join(' | ')}`);
            console.log(`  profile ${phase} inclusive: ${inclusive.slice(0, 30).map(([k, ms]) => `${k}=${ms}`).join(' | ')}`);
          }
          console.log(`  by folder: ${Object.entries(run.groups).sort((a, b) => b[1].bytes - a[1].bytes).map(([k, v]) => `${k} ${(v.bytes / 1e6).toFixed(1)} MB/${v.files}`).join(', ')}`);
          if (run.programs) console.log(`  programs ${run.programs.count}, blocked ${Math.round(run.programs.blocked.ms)} ms in ${run.programs.blocked.calls} calls; slowest: `
            + run.programs.slowest.slice(0, 12).map(([name, , done, blocked]) => `${name}=${done}ms(${blocked})`).join(', '));
        }
      } finally {
        await new Promise(done => server.httpServer.close(done));
        rmSync(profile, { recursive: true, force: true });
      }
    }
  }
  if (options.out) {
    mkdirSync(resolve(root, options.out, '..'), { recursive: true });
    writeFileSync(resolve(root, options.out), JSON.stringify({ options, results }, null, 1));
  }
} finally {
  await release();
}
process.exit(0);
