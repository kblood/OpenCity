// L1 frame-cost probe: one view (the street down the x = 0 avenue, or walking), the perf monitor's per-system CPU and GPU
// times over a window, then the same window with one thing switched off at a time (far people, car impostors, shadows,
// skinned rigs, ...), so a frame-time regression can be traced to what causes it.
//
//   node scripts/gpu-run.mjs --lane=l1 --local -- node scripts/l1-perf-probe.mjs --tier HIGH --port 5797 [--dist test-results/l1/dist-after]
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  tier: { type: 'string', default: 'HIGH' }, dist: { type: 'string' }, port: { type: 'string', default: '5797' },
  label: { type: 'string', default: 'probe' }, seconds: { type: 'string', default: '3' }, view: { type: 'string', default: 'street' },
  profile: { type: 'boolean' }, draws: { type: 'boolean' },
} }).values;
const dist = resolve(root, options.dist ?? 'test-results/l1/dist-probe');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const release = await acquireBuildLock(root);
let server, browser;
const out = { tier: options.tier, view: options.view, runs: [] };
try {
  // --profile builds unminified, so the CPU profile names the game's functions.
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true, minify: !options.profile } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    defaultViewport: { width: 1920, height: 1080 }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', perf: '1', seed: '1704', quality: options.tier, hour: '14', daySeconds: '1e15' });
  await page.goto(url.href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, { timeout: 90_000, polling: 100 });
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.click('#capture');
  await page.waitForFunction(() => document.pointerLockElement && window.__opencityPerf, { timeout: 30_000 });
  if (options.view === 'street') {
    await page.evaluate(() => {
      window.__opencityTest.reset();
      window.__opencity.player.teleport({ position: [3.2, 0.2, -140], yaw: 0 });
      window.__opencityTest.lookAt([-1.2, 1.7, -140], [-1.2, 1.4, 60]);
    });
  } else if (options.view === 'drive') {
    // As the player: into a car on the road with F (the profile then holds W).
    const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { road: true }));
    await delay(1500);
    await page.keyboard.press('KeyF');
    await page.waitForFunction(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; },
      { timeout: 40_000, polling: 100 }, car);
  } else {
    await page.evaluate(() => window.__opencity.player.teleport({ position: [-7.6, 0.2, -120], yaw: 0 }));
  }
  await delay(6000);
  if (options.profile) {
    // A CPU profile while the view runs (walking: W held), self time summed per function.
    if (options.view === 'walk' || options.view === 'drive') await page.keyboard.down('KeyW');
    const cdp = await page.createCDPSession();
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    const frames0 = await page.evaluate(() => window.__opencity.getFrameCount());
    await cdp.send('Profiler.start');
    await delay(Number(options.seconds) * 1000);
    const { profile } = await cdp.send('Profiler.stop');
    const frames1 = await page.evaluate(() => window.__opencity.getFrameCount());
    if (options.view === 'walk' || options.view === 'drive') await page.keyboard.up('KeyW');
    const byId = new Map(profile.nodes.map(node => [node.id, node]));
    const self = new Map(), total = profile.endTime - profile.startTime;
    const dt = profile.timeDeltas;
    profile.samples.forEach((id, i) => {
      const { functionName, url, lineNumber } = byId.get(id).callFrame;
      const key = `${functionName || '(anon)'} ${url.split('/').pop()}:${lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0));
    });
    // Inclusive time too: each sample's stack, every function once.
    const parent = new Map();
    for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
    const incl = new Map();
    profile.samples.forEach((id, i) => {
      const seen = new Set();
      for (let n = id; n !== undefined; n = parent.get(n)) {
        const { functionName, url, lineNumber } = byId.get(n).callFrame;
        const key = `${functionName || '(anon)'} ${url.split('/').pop()}:${lineNumber + 1}`;
        if (seen.has(key)) continue;
        seen.add(key);
        incl.set(key, (incl.get(key) ?? 0) + (dt[i] ?? 0));
      }
    });
    const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, us]) => `${(us / 1000).toFixed(0).padStart(6)} ms ${(100 * us / total).toFixed(1).padStart(5)} %  ${key}`);
    out.profile = { seconds: total / 1e6, frames: frames1 - frames0, self: top(self, 40), inclusive: top(incl, 60) };
    console.log('frames', frames1 - frames0, 'in', (total / 1e6).toFixed(1), 's');
    // Scene graph size per top-level child: nodes updateMatrixWorld walks (auto-updating) and all nodes.
    out.graph = await page.evaluate(() => {
      const byName = new Map();
      let walked = 0, all = 0;
      for (const child of window.__opencity.scene.children) {
        let w = 0, a = 0;
        const visit = (o, live) => { a++; if (live) w++; for (const c of o.children) visit(c, live && c.matrixWorldAutoUpdate !== false); };
        visit(child, child.matrixWorldAutoUpdate !== false);
        walked += w; all += a;
        const name = (child.name || child.type).replace(/[0-9a-f-]{6,}|\d+/g, '#');
        const row = byName.get(name) ?? { roots: 0, a: 0, w: 0 };
        row.roots++; row.a += a; row.w += w;
        byName.set(name, row);
      }
      return [`total ${all} nodes, ${walked} walked, ${window.__opencity.scene.children.length} top-level`,
        ...[...byName].sort((x, y) => y[1].a - x[1].a).slice(0, 15)
          .map(([name, r]) => `${String(r.a).padStart(6)} nodes ${String(r.w).padStart(6)} walked ${String(r.roots).padStart(4)} roots  ${name}`)];
    });
    console.log(out.graph.join('\n'));
    console.log(['SELF', ...out.profile.self, 'INCLUSIVE', ...out.profile.inclusive].join('\n'));
  }
  if (options.draws) {
    // Every draw of ten frames attributed to its pass (camera or shadow map), top-level root, object and material.
    out.draws = await page.evaluate(async () => {
      const { scene } = window.__opencity;
      const counts = new Map(), roots = new Map(), wrapped = [];
      let active = false;
      const clean = text => String(text).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|\d+/g, '#');
      scene.traverse(object => {
        if (!(object.isMesh || object.isLine || object.isPoints || object.isSprite)) return;
        let root = object;
        while (root.parent && root.parent !== scene) root = root.parent;
        const rootName = clean(root.name || root.type);
        const original = object.onBeforeRender;
        wrapped.push([object, Object.prototype.hasOwnProperty.call(object, 'onBeforeRender') ? original : null]);
        object.onBeforeRender = function (renderer, s, camera, geometry, material) {
          if (active) {
            const pass = camera.isPerspectiveCamera ? 'main' : 'shadow';
            const key = `${pass} | ${rootName} | ${object.isInstancedMesh ? '[inst] ' : ''}${clean(object.name || object.type)} | ${clean(material?.name || material?.type)}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
            const rk = `${pass} | ${rootName}`;
            roots.set(rk, (roots.get(rk) ?? 0) + 1);
          }
          return original.apply(this, arguments);
        };
      });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      active = true;
      for (let i = 0; i < 10; i++) await frame();
      active = false;
      for (const [object, own] of wrapped) { if (own) object.onBeforeRender = own; else delete object.onBeforeRender; }
      const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, value]) => `${(value / 10).toFixed(1).padStart(7)}  ${key}`);
      const sum = pass => [...roots].filter(([key]) => key.startsWith(pass)).reduce((n, [, v]) => n + v, 0) / 10;
      return [`per frame: main ${sum('main')}, shadow ${sum('shadow')}`, 'ROOTS', ...top(roots, 30), 'OBJECTS', ...top(counts, 50)];
    });
    console.log(out.draws.join('\n'));
  }
  const capture = async (name, setup, undo) => {
    if (setup) await page.evaluate(setup);
    await delay(1200);
    const before = await page.evaluate(() => JSON.stringify(window.__opencityTest.lod?.() ?? null));
    await page.evaluate(() => window.__opencityPerf.beginCapture());
    await delay(Number(options.seconds) * 1000);
    const summary = await page.evaluate(async () => {
      const data = await window.__opencityPerf.finishCapture();
      // Bakes render through the same renderer (a sample each, frameMs 0): one row per real frame, the bakes counted.
      const all = data.samples.filter(row => row.frameMs != null);
      const rows = all.filter(row => row.frameMs > 0);
      const extraRenders = all.length - rows.length;
      const pct = (values, p) => { const v = values.filter(x => x != null).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(2) : null; };
      const cpu = {};
      for (const name of Object.keys(rows[0]?.cpuMs ?? {})) cpu[name] = pct(rows.map(row => row.cpuMs[name]), 0.5);
      const passes = {};
      for (const row of rows) for (const [name, ms] of Object.entries(row.gpuPassesMs ?? {})) (passes[name] ??= []).push(ms);
      const delta = { geometries: 0, textures: 0, programs: 0 };
      for (const row of rows) for (const key in delta) delta[key] += Math.abs(row.resourceDelta[key]);
      return { frames: rows.length, fps: +(rows.length / (data.elapsedMs / 1000)).toFixed(1), extraRenders, frameP50: pct(rows.map(row => row.frameMs), 0.5), frameP95: pct(rows.map(row => row.frameMs), 0.95),
        gpuP50: pct(rows.map(row => row.gpuMs), 0.5), gpuP95: pct(rows.map(row => row.gpuMs), 0.95),
        passes: Object.fromEntries(Object.entries(passes).map(([name, values]) => [name, pct(values, 0.5)])),
        cpu: Object.fromEntries(Object.entries(cpu).filter(([, ms]) => ms > 0.05)),
        calls: pct(rows.map(row => row.renderer.calls), 0.5), triangles: pct(rows.map(row => row.renderer.triangles), 0.5),
        churn: delta, newPrograms: rows.reduce((sum, row) => sum + row.newPrograms.length, 0) };
    });
    const after = await page.evaluate(() => JSON.stringify(window.__opencityTest.lod?.() ?? null));
    const lod = [JSON.parse(before), JSON.parse(after)];
    const row = { name, ...summary, bakes: { people: [lod[0]?.people?.baked, lod[1]?.people?.baked], cars: [lod[0]?.cars?.baked, lod[1]?.cars?.baked] } };
    out.runs.push(row);
    console.log(JSON.stringify(row));
    if (undo) await page.evaluate(undo);
  };

  // The switches: everything named like them in the scene goes invisible, and comes back after.
  const hide = test => `(() => { window.__l1hidden = []; window.__opencity.scene.traverse(o => { if ((${test})(o) && o.visible) { o.visible = false; window.__l1hidden.push(o); } }); return window.__l1hidden.length; })()`;
  const show = () => { for (const o of window.__l1hidden ?? []) o.visible = true; window.__l1hidden = []; };
  if (!options.profile && !options.draws) {
  await capture('baseline');
  await capture('no far people', new Function(`return ${hide("o => /Far people|Seated people/.test(o.name)")}`), show);
  await capture('no car impostors', new Function(`return ${hide("o => /impostor/i.test(o.name) && !/people/i.test(o.name)")}`), show);
  await capture('no impostors at all', new Function(`return ${hide("o => /impostor|Far people|Seated people/i.test(o.name)")}`), show);
  await capture('no skinned rigs', new Function(`return ${hide('o => o.isSkinnedMesh')}`), show);
  await capture('no shadows', () => { window.__l1shadow = []; window.__opencity.scene.traverse(o => { if (o.isLight && o.castShadow) { o.castShadow = false; window.__l1shadow.push(o); } }); },
    () => { for (const o of window.__l1shadow) o.castShadow = true; });
  await capture('no instanced meshes', new Function(`return ${hide('o => o.isInstancedMesh')}`), show);
  await capture('baseline again');
  }
  out.errors = errors.slice(0, 10);
} finally {
  await browser?.close();
  await server?.close();
  release();
}
const dir = resolve(root, 'test-results/l1/probe');
await mkdir(dir, { recursive: true });
await writeFile(resolve(dir, `${options.label}-${options.tier.toLowerCase()}-${options.view}.json`), JSON.stringify(out, null, 2) + '\n');
console.log('errors', out.errors);
