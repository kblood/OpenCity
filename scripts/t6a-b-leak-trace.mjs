// Leak tracer: mixed play like t6a-b-leak.mjs, but long-running (default 900 s, sampled every 30 s) and with an
// in-page tracer that records which creating call site owns every live renderer geometry/texture, and whether it is
// still attached to the scene graph.  Served by the Vite dev server (unminified names) on port 5411.
//
//   node scripts/t6a-b-leak-trace.mjs --seconds 900 [--quality high] [--interval 30] [--mode mixed|churn|idle]
//        [--warmup on|off] [--perf on|off] [--reset on|off] [--port 5411]
// See docs/T6A_MEMORY_NOTES.md for what each option isolates.
//
// Output: test-results/t6a/b/leak-trace-<stamp>/{report.json,summary.md}
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { createServer } from 'vite';
import { integer, options, root } from './t6a-runner.mjs';

const opts = options({ seconds: '900', interval: '30', quality: 'high', mode: 'mixed', port: '5411', warmup: 'on', perf: 'on', reset: 'on' });
const seconds = integer(opts.seconds, 30, 7200);
const interval = integer(opts.interval, 10, 300);
const port = integer(opts.port, 1024, 65535);

// Installed before any game module runs: main.js assigns window.__opencityTrace (?trace=1) right after creating the scene.
const TRACER = `(() => {
  const T = window.__trace = { geo: new Map(), tex: new Map(), geoUploads: 0, geoDisposed: 0, texUploads: 0, texDisposed: 0 };
  const short = line => line.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+/g, '').replace(/\\?(t|v)=[\\w]+/g, '')
    .replace(/\\/node_modules\\/\\.vite\\/deps\\//, 'dep:').replace(/\\/src\\/(vendor\\/extensions\\/)?/, '$1');
  const stackKey = () => {
    const out = [];
    for (const line of new Error().stack.split('\\n').slice(3)) {
      const s = short(line);
      out.push(s.replace(/\\(.*[\\\\/]([^\\\\/]+)\\)$/, '($1)'));
      if (out.length >= 5) break;
    }
    return out.join(' < ');
  };
  const names = new WeakMap();
  const ownerOf = object => {
    const chain = [];
    for (let node = object; node && node.type !== 'Scene'; node = node.parent) if (node.name) chain.push(node.name.replace(/\\d+/g, '#'));
    chain.reverse();
    return (chain.slice(0, 2).join('/') + (chain.length > 2 ? '/…/' + chain.at(-1) : '')) || object.type;
  };
  window.__defineTracer = v => {
    const { BufferGeometry, Texture, renderer } = v;
    const direct = renderer.renderBufferDirect;
    const seenMaterials = new WeakSet();
    renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      if (!geometry.__owner) geometry.__owner = ownerOf(object);
      if (!seenMaterials.has(material)) {
        seenMaterials.add(material);
        const own = ownerOf(object);
        for (const value of Object.values(material)) if (value?.isTexture && !value.__owner) value.__owner = own;
        for (const u of Object.values(material.uniforms ?? {})) if (u?.value?.isTexture && !u.value.__owner) u.value.__owner = own;
      }
      return direct.call(this, camera, scene, geometry, material, object, group);
    };
    const gp = BufferGeometry.prototype;
    for (const name of ['setAttribute', 'setIndex']) {
      const original = gp[name];
      gp[name] = function (...args) { if (!this.__o) this.__o = stackKey(); return original.apply(this, args); };
    }
    const gadd = gp.addEventListener;
    gp.addEventListener = function (type, fn) {
      if (type === 'dispose' && !T.geo.has(this)) {
        T.geo.set(this, { o: (this.__o ?? 'unknown') , owner: this.__owner ?? '?', name: this.type });
        T.geoUploads++;
        gadd.call(this, 'dispose', () => { T.geo.delete(this); T.geoDisposed++; });
      }
      return gadd.call(this, type, fn);
    };
    const tp = Texture.prototype;
    const nu = Object.getOwnPropertyDescriptor(tp, 'needsUpdate');
    Object.defineProperty(tp, 'needsUpdate', { ...nu, set(value) { if (value && !this.__o) this.__o = stackKey(); nu.set.call(this, value); } });
    const tadd = tp.addEventListener;
    tp.addEventListener = function (type, fn) {
      if (type === 'dispose' && !T.tex.has(this)) {
        T.tex.set(this, { o: this.__o ?? 'unknown:' + this.constructor.name, owner: this.__owner ?? '?' });
        T.texUploads++;
        tadd.call(this, 'dispose', () => { T.tex.delete(this); T.texDisposed++; });
      }
      return tadd.call(this, type, fn);
    };
  };
  let value;
  Object.defineProperty(window, '__opencityTrace', { configurable: true, get: () => value, set(v) { value = v; window.__defineTracer(v); } });
  T.snapshot = () => {
    const { scene, renderer } = window.__opencityTrace;
    const attachedGeo = new Set(), attachedTex = new Set(), materials = new Set(), types = {};
    let nodes = 0;
    const textures = material => { for (const v of Object.values(material)) if (v?.isTexture) attachedTex.add(v);
      for (const u of Object.values(material.uniforms ?? {})) if (u?.value?.isTexture) attachedTex.add(u.value); };
    scene.traverse(object => {
      nodes++;
      types[object.type] = (types[object.type] ?? 0) + 1;
      if (object.geometry) attachedGeo.add(object.geometry);
      for (const m of Array.isArray(object.material) ? object.material : object.material ? [object.material] : []) { materials.add(m); textures(m); }
    });
    if (scene.background?.isTexture) attachedTex.add(scene.background);
    const group = (live, attached) => {
      const rows = {};
      for (const [object, { o, owner }] of live) {
        const key = (owner ?? '?') + ' | ' + o.replace(/dep:three_addons_loaders_GLTFLoader__js\\.js:\\d+:\\d+ < (async Promise\\.all \\(index \\d+\\)( < )?)+/, 'GLTF').slice(0, 160);
        const row = rows[key] ??= { live: 0, attached: 0, detached: 0 };
        row.live++;
        row[attached.has(object) ? 'attached' : 'detached']++;
      }
      return rows;
    };
    return { memory: { ...renderer.info.memory }, programs: renderer.info.programs?.length ?? 0,
      tracked: { geometries: T.geo.size, textures: T.tex.size, geoUploads: T.geoUploads, geoDisposed: T.geoDisposed,
        texUploads: T.texUploads, texDisposed: T.texDisposed },
      scene: { nodes, materials: materials.size, uniqueGeometries: attachedGeo.size, uniqueTextures: attachedTex.size, types },
      geometry: group(T.geo, attachedGeo), texture: group(T.tex, attachedTex) };
  };
})();`;

const stamp = new Date().toISOString().replaceAll(':', '-');
const out = resolve(root, 'test-results/t6a/b/leak-trace-' + stamp);
await mkdir(out, { recursive: true });
const executablePath = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
assert.ok(executablePath, 'Set CHROME_PATH');
const server = await createServer({ root, logLevel: 'warn', server: { host: '127.0.0.1', port, strictPort: true, hmr: false } });
await server.listen();
const browser = await puppeteer.launch({ executablePath, headless: true, timeout: 30_000, protocolTimeout: 60_000,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--js-flags=--expose-gc'],
  defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
const report = { seconds, interval, quality: opts.quality, mode: opts.mode, warmup: opts.warmup, perf: opts.perf, reset: opts.reset, samples: [], play: [], pageErrors: [] };
let page;
try {
  page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.pageErrors.push('console: ' + message.text()); });
  await page.evaluateOnNewDocument(TRACER);
  await page.goto(`http://127.0.0.1:${port}/?test=1&debug=1&seed=1704${opts.perf === 'on' ? '&perf=1' : ''}&trace=1&quality=${opts.quality}${opts.warmup === 'off' ? '&activationWarmup=off' : ''}`);
  const wait = async (predicate, ...args) => { (await page.waitForFunction(predicate, { polling: 100, timeout: 120_000 }, ...args)).dispose(); };
  await wait(() => window.__opencityTest && window.__opencity.getFrameCount() > 0);
  await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
  const capture = async () => { await page.click('#capture'); await wait(() => Boolean(document.pointerLockElement)); };
  const fixture = (name, o) => page.evaluate((n, x) => window.__opencityTest.run(n, x), name, o);
  await capture();
  const session = await page.createCDPSession();
  const started = performance.now();
  const until = s => delay(Math.max(0, started + s * 1000 - performance.now()));
  const sample = async () => {
    // perf=on: the PerfHUD keeps up to 12,000 frame samples (~11 MiB) until beginCapture() clears them; reset=on mirrors t6a-b-leak.
    if (opts.perf === 'on' && opts.reset === 'on') await page.evaluate(() => window.__opencityPerf.beginCapture());
    const data = await page.evaluate(() => {
      const state = window.__opencity.getState();
      const trace = window.__trace.snapshot();
      return { trace, game: { bodies: state.bodies, traffic: state.traffic, vehicles: state.vehicles, combat: state.combat,
        simulation: state.simulation, memory: state.memory } };
    });
    await session.send('HeapProfiler.collectGarbage');
    const { usedSize } = await session.send('Runtime.getHeapUsage');
    const row = { seconds: (performance.now() - started) / 1000, heapAfterGC: usedSize, ...data };
    report.samples.push(row);
    const m = row.trace.memory;
    console.log(`t=${row.seconds.toFixed(0)}s geo=${m.geometries} tex=${m.textures} trackedGeo=${row.trace.tracked.geometries} ` +
      `trackedTex=${row.trace.tracked.textures} nodes=${row.trace.scene.nodes} mats=${row.trace.scene.materials} ` +
      `programs=${row.trace.programs} heapGC=${(usedSize / 1048576).toFixed(1)}MiB`);
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report) + '\n');
  };
  const mixedLegs = async (offset, end) => {
    for (const [leg, type] of ['drive', 'firefight', 'walk'].entries()) {
      const begin = offset + leg * 10;
      if (begin >= end) break;
      await until(begin);
      await wait(() => !window.__opencityTest.player().dead);
      if (!await page.evaluate(() => Boolean(document.pointerLockElement))) await capture();
      await fixture('perf-' + type);
      const legEnd = Math.min(begin + 10, end);
      if (type === 'firefight') {
        await page.keyboard.press('2');
        await page.evaluate(() => window.__opencityTest.benchmarkAction({ ignite: true }));
        await page.mouse.down({ button: 'right' });
        try {
          await page.mouse.down();
          try { await until(Math.min(begin + 2, legEnd)); } finally { await page.mouse.up(); }
        } finally { await page.mouse.up({ button: 'right' }); }
        await until(legEnd);
      } else {
        const key = type === 'drive' ? 'ArrowUp' : 'w';
        await page.keyboard.down(key);
        try {
          if (type === 'drive') {
            for (let next = begin + 2.5; next < legEnd; next += 2.5) {
              await until(next);
              await page.evaluate(() => window.__opencityTest.benchmarkAction());
            }
          }
          await until(legEnd);
        } finally { await page.keyboard.up(key); }
      }
      report.play.push({ type, at: (performance.now() - started) / 1000 });
    }
  };
  // churn: rotate through the heavy lifecycle fixtures (explosions, hits, wanted 5, police, wrecks, quality tier switches).
  const CHURN = [['explosion-chain', { count: 4 }], ['simultaneous-hits', { count: 8 }], ['wanted-level', { stars: 5 }],
    ['burning-car'], ['destroyed-car'], ['perf-lineup'], ['traffic-car', { role: 'police' }], ['tipped-car', { orientation: 'roof' }],
    ['perf-drive'], ['seated-death'], ['pedestrian-crossing'], ['perf-firefight']];
  let churnIndex = 0;
  const churnLegs = async (offset, end) => {
    const per = 5;
    for (let begin = offset; begin < end; begin += per) {
      await until(begin);
      await wait(() => !window.__opencityTest.player().dead);
      if (!await page.evaluate(() => Boolean(document.pointerLockElement))) await capture();
      const [name, args] = CHURN[churnIndex++ % CHURN.length];
      try { await fixture(name, args); } catch (error) { report.play.push({ type: name, error: error.message }); }
      if (name === 'perf-drive') { await page.keyboard.down('ArrowUp'); }
      if (name === 'perf-firefight') {
        await page.keyboard.press('2');
        await page.evaluate(() => window.__opencityTest.benchmarkAction({ ignite: true }));
        await page.mouse.down({ button: 'right' }); await page.mouse.down();
        await delay(1500);
        await page.mouse.up(); await page.mouse.up({ button: 'right' });
      }
      await until(Math.min(begin + per, end));
      if (name === 'perf-drive') await page.keyboard.up('ArrowUp');
      report.play.push({ type: name, at: (performance.now() - started) / 1000 });
    }
    if (Math.floor(offset / 30) % 4 === 3) { await page.keyboard.press('KeyQ'); report.play.push({ type: 'quality-key', at: (performance.now() - started) / 1000 }); }
  };
  await sample();
  for (let offset = 0; offset < seconds; offset += interval) {
    const end = Math.min(offset + interval, seconds);
    if (opts.mode === 'idle') await until(end);
    else if (opts.mode === 'churn') await churnLegs(offset, end);
    else if (interval % 30 === 0) {
      for (let slice = offset; slice < end; slice += 30) await mixedLegs(slice, Math.min(slice + 30, end));
    } else await mixedLegs(offset, end);
    await sample();
  }
  await session.detach();
  report.ok = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
  console.log('FAIL ' + error.message);
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report) + '\n');
  await browser.close();
  await server.close();
}

// Summary: per call-site live count first -> last, sorted by growth.
function growth(kind) {
  const rows = new Map();
  const first = report.samples[1] ?? report.samples[0], last = report.samples.at(-1);
  if (!last) return [];
  for (const key of new Set([...Object.keys(first.trace[kind]), ...Object.keys(last.trace[kind])])) {
    const a = first.trace[kind][key] ?? { live: 0, attached: 0, detached: 0 }, b = last.trace[kind][key] ?? { live: 0, attached: 0, detached: 0 };
    const series = report.samples.map(sample => sample.trace[kind][key]?.live ?? 0);
    rows.set(key, { key, first: a.live, last: b.live, delta: b.live - a.live, detached: b.detached, series });
  }
  return [...rows.values()].filter(row => row.delta !== 0).sort((x, y) => y.delta - x.delta);
}
const lines = [`# Leak trace ${stamp}`, '', `${seconds}s ${opts.mode} ${opts.quality}, sample every ${interval}s`, '',
  '| t | geo | tex | trackedGeo | trackedTex | nodes | materials | programs | heapGC MiB |', '|---|---|---|---|---|---|---|---|---|'];
for (const s of report.samples) {
  lines.push(`| ${s.seconds.toFixed(0)} | ${s.trace.memory.geometries} | ${s.trace.memory.textures} | ${s.trace.tracked.geometries} | ` +
    `${s.trace.tracked.textures} | ${s.trace.scene.nodes} | ${s.trace.scene.materials} | ${s.trace.programs} | ${(s.heapAfterGC / 1048576).toFixed(1)} |`);
}
for (const kind of ['geometry', 'texture']) {
  lines.push('', `## ${kind} call sites by growth (sample 2 -> last)`, '', '| delta | first | last | detached | series | origin |', '|---|---|---|---|---|---|');
  for (const row of growth(kind).slice(0, 25)) lines.push(`| ${row.delta} | ${row.first} | ${row.last} | ${row.detached} | ${row.series.join(',')} | ${row.key} |`);
}
await writeFile(resolve(out, 'summary.md'), lines.join('\n') + '\n');
console.log(lines.slice(0, 6 + report.samples.length).join('\n'));
console.log('Report ' + out);
