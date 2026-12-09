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
  profile: { type: 'boolean' }, draws: { type: 'boolean' }, callers: { type: 'string' }, boot: { type: 'boolean' },
  query: { type: 'string' }, uncapped: { type: 'boolean' }, ablate: { type: 'boolean' }, graphcost: { type: 'boolean' },
  programs: { type: 'boolean' },
} }).values;
const dist = resolve(root, options.dist ?? 'test-results/l1/dist-probe');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const release = await acquireBuildLock(root);
let server, browser;
const out = { tier: options.tier, view: options.view, runs: [] };
try {
  // --profile builds unminified, so the CPU profile names the game's functions.
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true, minify: !options.profile && !options.boot } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    defaultViewport: { width: 1920, height: 1080 }, args: chromeArgs({ uncapped: Boolean(options.uncapped || options.ablate), extra: ['--use-angle=d3d11'] }) });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', perf: '1', seed: '1704', quality: options.tier, hour: '14', daySeconds: '1e15' });
  // --query a=b&c=d: extra page parameters (an A/B on one build, e.g. lodDetail=full).
  for (const [key, value] of new URLSearchParams(options.query ?? '')) url.searchParams.set(key, value);
  if (options.boot) {
    url.searchParams.set('trace', '1');
    // --boot: a CPU profile from navigation to the third frame, and the page's own boot measures.
    // Every program link the page waits for, timed and named by its SHADER_NAME (three.js stalls on the first use of a program).
    await page.evaluateOnNewDocument(() => {
      const proto = WebGL2RenderingContext.prototype;
      const names = new WeakMap(), shaderNames = new WeakMap(), shaderPrints = new WeakMap(), prints = new WeakMap();
      window.__l1links = [];
      const source = proto.shaderSource;
      proto.shaderSource = function (shader, text) {
        shaderNames.set(shader, /#define SHADER_NAME (.*)/.exec(text)?.[1] ?? text.slice(0, 40).replace(/\s+/g, ' '));
        // A fingerprint for unnamed programs: source length, the feature defines and the first custom uniforms.
        const defines = [...text.matchAll(/#define (USE_\w+|[A-Z][A-Z_]{3,}\w*)/g)].map(m => m[1]).filter(d => !/^(SHADER_NAME|STANDARD|PHYSICAL|PI|PI2|PI_HALF|RECIPROCAL_PI|RECIPROCAL_PI2|EPSILON|LOG2|saturate|whiteComplement|HIGH_PRECISION|SHADER_TYPE|DITHERING)$/.test(d));
        const uniforms = [...text.matchAll(/uniform \w+ (\w+)/g)].map(m => m[1]).filter(u => !/^(modelMatrix|modelViewMatrix|projectionMatrix|viewMatrix|normalMatrix|cameraPosition|isOrthographic|diffuse|opacity|emissive|roughness|metalness|toneMappingExposure)$/.test(u));
        shaderPrints.set(shader, `${text.length} ch; ${[...new Set(defines)].slice(0, 14).join(' ')}; u: ${[...new Set(uniforms)].slice(-8).join(' ')}`);
        return source.call(this, shader, text);
      };
      const attach = proto.attachShader;
      proto.attachShader = function (program, shader) {
        if (this.getShaderParameter(shader, this.SHADER_TYPE) === this.FRAGMENT_SHADER) names.set(program, shaderNames.get(shader));
        if (this.getShaderParameter(shader, this.SHADER_TYPE) === this.FRAGMENT_SHADER) prints.set(program, shaderPrints.get(shader));
        return attach.call(this, program, shader);
      };
      // Slow draws (first use: program, morph textures, uploads) by object path and material, from ?trace=1's renderer.
      window.__l1draws = new Map();
      const hook = setInterval(() => {
        const renderer = window.__opencityTrace?.renderer;
        if (!renderer) return;
        clearInterval(hook);
        const direct = renderer.renderBufferDirect;
        const path = object => {
          const names = [];
          for (let o = object; o && names.length < 4; o = o.parent) if (o.name) names.push(o.name.replace(/\d+/g, '#'));
          return names.join(' < ') || object.type;
        };
        renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
          if (window.__opencity?.getFrameCount?.() > 2) return direct.call(this, camera, scene, geometry, material, object, group);
          const t = performance.now();
          const result = direct.call(this, camera, scene, geometry, material, object, group);
          const ms = performance.now() - t;
          if (ms > 1) {
            const key = `${path(object)} | ${material?.name ?? ''}${geometry?.morphAttributes?.position ? ' (morph)' : ''}`;
            const row = window.__l1draws.get(key) ?? { n: 0, ms: 0 };
            row.n++; row.ms += ms;
            window.__l1draws.set(key, row);
          }
          return result;
        };
      }, 2);
      // Every link submitted (three.js links as it creates a program; the GPU process works through them in order).
      window.__l1submits = [];
      const linkProgram = proto.linkProgram;
      const submitted = new WeakMap(), readied = new WeakSet();
      window.__l1ready = [];
      proto.linkProgram = function (program) {
        // Who asked for it: the first game frames below three's own (compile/compileAsync/render).
        const stack = (new Error().stack ?? '').split(/\n/).slice(2).map(line => /at (\S+)/.exec(line)?.[1] ?? '')
          .filter(name => name && !/^(getProgram|WebGLProgram|setProgram|Object\.|proto\.|new|renderBufferDirect|renderObject|renderObjects|renderScene|compile|getMaterial|WebGLRenderer|prepareMaterial|Array\.|\(anonymous\)|traverse)/.test(name)).slice(0, 3).join('<');
        window.__l1submits.push({ name: names.get(program) ?? '?', at: performance.now(), stack });
        submitted.set(program, performance.now());
        return linkProgram.call(this, program);
      };
      // When each program first reports ready (KHR_parallel_shader_compile COMPLETION_STATUS, 0x91B1) or is first queried.
      const parameter = proto.getProgramParameter;
      proto.getProgramParameter = function (program, pname) {
        const result = parameter.call(this, program, pname);
        if (!readied.has(program) && (pname !== 0x91B1 || result) && submitted.has(program)) {
          readied.add(program);
          window.__l1ready.push({ name: names.get(program) ?? '?', at: performance.now(), wait: performance.now() - submitted.get(program),
            print: prints.get(program) });
        }
        return result;
      };
      // The first query that needs the link result waits for it (the info log when three.js checks shader errors).
      const waited = new WeakSet();
      for (const method of ['getProgramParameter', 'getProgramInfoLog', 'getActiveUniform', 'getUniformLocation', 'getActiveAttrib']) {
        const original = proto[method];
        proto[method] = function (program, ...rest) {
          const t = performance.now();
          const result = original.call(this, program, ...rest);
          const ms = performance.now() - t;
          if (!waited.has(program)) { waited.add(program); window.__l1links.push({ name: names.get(program) ?? '?', ms, at: t }); }
          else if (ms > 1) window.__l1links.push({ name: names.get(program) ?? '?', ms, at: t });
          return result;
        };
      }
    });
    const cdp = await page.createCDPSession();
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
    const t0 = Date.now();
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencity?.getFrameCount() > 2, { timeout: 120_000, polling: 50 });
    const wall = Date.now() - t0;
    const { profile } = await cdp.send('Profiler.stop');
    const byId = new Map(profile.nodes.map(node => [node.id, node]));
    const parent = new Map();
    for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
    const self = new Map(), incl = new Map(), dt = profile.timeDeltas, total = profile.endTime - profile.startTime;
    const keyOf = n => { const { functionName, url, lineNumber } = byId.get(n).callFrame; return `${functionName || '(anon)'} ${url.split('/').pop()}:${lineNumber + 1}`; };
    profile.samples.forEach((id, i) => {
      self.set(keyOf(id), (self.get(keyOf(id)) ?? 0) + (dt[i] ?? 0));
      const seen = new Set();
      for (let n = id; n !== undefined; n = parent.get(n)) { const key = keyOf(n); if (seen.has(key)) continue; seen.add(key); incl.set(key, (incl.get(key) ?? 0) + (dt[i] ?? 0)); }
    });
    const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, us]) => `${(us / 1000).toFixed(0).padStart(6)} ms ${(100 * us / total).toFixed(1).padStart(5)} %  ${key}`);
    const measures = await page.evaluate(() => performance.getEntriesByType('measure').map(m => `${m.name} ${m.startTime.toFixed(0)} +${m.duration.toFixed(0)}`));
    console.log(`boot: third frame after ${wall} ms wall`);
    console.log(await page.evaluate(() => {
      const links = window.__l1links ?? [];
      const byName = new Map();
      for (const { name, ms } of links) { const row = byName.get(name) ?? { n: 0, ms: 0 }; row.n++; row.ms += ms; byName.set(name, row); }
      return [`LINKS ${links.length} programs, ${links.reduce((n, l) => n + l.ms, 0).toFixed(0)} ms waited`,
        ...[...byName].sort((a, b) => b[1].ms - a[1].ms).slice(0, 30).map(([name, r]) => `${r.ms.toFixed(0).padStart(7)} ms ${String(r.n).padStart(3)}x  ${name}`)].join('\n');
    }));
    // TIMELINE: per 2 s of the profile, sampled time in a few telling functions (inclusive) and the program links waited.
    const marks = ['(idle)', '(program)', '(garbage collector)', 'frame', 'setProgram', 'bake', 'drawFar', 'bakeModel', 'load', 'parse',
      'prepareRoot', 'warmCityTiles', 'compileAsync', 'geometryLODs', 'uploadTexture', 'fromBufferAttribute', 'createCityVehicles',
      'createCityLife', 'start'];
    const buckets = new Map();
    let at = 0;
    profile.samples.forEach((id, i) => {
      at += dt[i] ?? 0;
      const b = Math.floor(at / 2e6);
      const row = buckets.get(b) ?? new Map();
      buckets.set(b, row);
      const seen = new Set();
      for (let n = id; n !== undefined; n = parent.get(n)) {
        const name = byId.get(n).callFrame.functionName;
        if (!marks.includes(name) || seen.has(name)) continue;
        seen.add(name);
        row.set(name, (row.get(name) ?? 0) + (dt[i] ?? 0));
      }
    });
    const linkRows = await page.evaluate(() => (window.__l1links ?? []).map(({ ms, at }) => ({ ms, at: at + performance.timeOrigin })));
    const timeline = [...buckets].sort((a, b) => a[0] - b[0]).map(([b, row]) => {
      const links = linkRows.filter(l => l.at >= t0 + b * 2000 && l.at < t0 + (b + 1) * 2000);
      const linkMs = links.reduce((n, l) => n + l.ms, 0);
      return `${String(b * 2).padStart(3)} s  links ${String(links.length).padStart(3)} ${linkMs.toFixed(0).padStart(5)} ms  ` +
        [...row].sort((x, y) => y[1] - x[1]).map(([k, us]) => `${k} ${(us / 1000).toFixed(0)}`).join(', ');
    });
    // --callers a,b: the stacks above each named function (up to 10 frames, names only), heaviest first.
    const stacks = [];
    for (const name of (options.callers ?? '').split(',').filter(Boolean)) {
      const by = new Map();
      profile.samples.forEach((id, i) => {
        let n = id;
        while (n !== undefined && byId.get(n).callFrame.functionName !== name) n = parent.get(n);
        if (n === undefined) return;
        const chain = [];
        for (let m = parent.get(n); m !== undefined && chain.length < 10; m = parent.get(m)) {
          const fn = byId.get(m).callFrame.functionName || '(anon)';
          if (fn === name) { chain.length = 0; continue; }
          chain.push(fn);
        }
        const key = chain.join(' < ');
        by.set(key, (by.get(key) ?? 0) + (dt[i] ?? 0));
      });
      stacks.push(`CALLERS ${name}`, ...[...by].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, us]) => `${(us / 1000).toFixed(0).padStart(6)} ms  ${k}`));
    }
    // Every program submitted for linking before the third frame, in order: name @ seconds from navigation.
    const order = await page.evaluate(t0 => {
      const byName = new Map();
      for (const { name, at } of window.__l1submits ?? []) {
        const sec = Math.floor((at + performance.timeOrigin - t0) / 1000);
        const key = `${name || '?'}@${sec}`;
        byName.set(key, (byName.get(key) ?? 0) + 1);
      }
      const ready = (window.__l1ready ?? []).map(({ name, at, wait }) => `${name || '?'} ready@${((at + performance.timeOrigin - t0) / 1000).toFixed(1)} after ${(wait / 1000).toFixed(1)}s`);
      const sources = new Map();
      for (const { at, stack } of window.__l1submits ?? []) {
        const key = `${stack || '?'} @${Math.floor((at + performance.timeOrigin - t0) / 1000)}`;
        sources.set(key, (sources.get(key) ?? 0) + 1);
      }
      return [`LINK ORDER (${(window.__l1submits ?? []).length} submitted)`, [...byName].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', '),
        'LINK SOURCES', ...[...sources].map(([k, n]) => `  ${String(n).padStart(3)}  ${k}`), 'READY ORDER', ready.join(', '),
        'SLOWEST LINKS (fingerprints)', ...(window.__l1ready ?? []).toSorted((a, b) => b.wait - a.wait).slice(0, 12)
          .map(({ name, wait, print }) => `  ${(wait / 1000).toFixed(1)} s  ${name || '?'}  ${print ?? ''}`)];
    }, t0);
    const draws = await page.evaluate(() => {
      const rows = [...window.__l1draws].sort((a, b) => b[1].ms - a[1].ms);
      const total = rows.reduce((n, [, r]) => n + r.ms, 0);
      return [`SLOW DRAWS (> 1 ms) ${total.toFixed(0)} ms`, ...rows.slice(0, 40).map(([k, r]) => `${r.ms.toFixed(0).padStart(6)} ms ${String(r.n).padStart(4)}x  ${k}`)];
    });
    console.log(['MEASURES', ...measures, ...draws, ...order, ...stacks, 'TIMELINE (2 s buckets; links by wall clock from navigation)', ...timeline,
      'SELF', ...top(self, 40), 'INCLUSIVE', ...top(incl, 90)].join('\n'));
    await browser.close();
    await server.close();
    release();
    process.exit(0);
  }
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
  } else if (options.view === 'bench') {
    // The GPU bench's walk start (scenarios.js perf-walk), standing.
    await page.evaluate(() => window.__opencityTest.run('perf-walk'));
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
    // --callers a,b: for each named function, the time in it split by the first caller outside it (recursion folded).
    const callers = {};
    for (const name of (options.callers ?? '').split(',').filter(Boolean)) {
      const by = new Map();
      profile.samples.forEach((id, i) => {
        let outer = null;
        for (let n = id; n !== undefined; n = parent.get(n)) {
          const { functionName } = byId.get(n).callFrame;
          if (functionName !== name) {
            if (outer) {
              const { url, lineNumber } = byId.get(n).callFrame;
              const key = `${functionName || '(anon)'} ${url.split('/').pop()}:${lineNumber + 1}`;
              by.set(key, (by.get(key) ?? 0) + (dt[i] ?? 0));
              break;
            }
          } else outer = n;
        }
      });
      callers[name] = by;
    }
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
      // What the car roots (glTF scenes) still hold: node names over all of them, the most common first.
      const names = new Map();
      for (const child of window.__opencity.scene.children) {
        if (child.name !== 'Scene') continue;
        child.traverse(node => {
          if (node === child) return;
          const key = `${node.type} ${node.name.replace(/_(?:FL|FR|RL|RR|L|R|\d+)\b/g, '_*')}`;
          names.set(key, (names.get(key) ?? 0) + 1);
        });
      }
      return [`total ${all} nodes, ${walked} walked, ${window.__opencity.scene.children.length} top-level`,
        ...[...byName].sort((x, y) => y[1].a - x[1].a).slice(0, 15)
          .map(([name, r]) => `${String(r.a).padStart(6)} nodes ${String(r.w).padStart(6)} walked ${String(r.roots).padStart(4)} roots  ${name}`),
        'CAR NODES', ...[...names].sort((x, y) => y[1] - x[1]).slice(0, 30).map(([key, n]) => `${String(n).padStart(6)}  ${key}`)];
    });
    console.log(out.graph.join('\n'));
    // Renders of the main scene per frame and the time its matrix update takes.
    console.log(await page.evaluate(async () => {
      const { scene } = window.__opencity;
      const own = scene.updateMatrixWorld;
      let calls = 0, ms = 0, renders = 0;
      scene.updateMatrixWorld = function (...args) { calls++; const t = performance.now(); const r = own.apply(this, args); ms += performance.now() - t; return r; };
      const before = scene.onBeforeRender;
      scene.onBeforeRender = function (...args) { renders++; return before.apply(this, args); };
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      calls = ms = renders = 0;
      for (let i = 0; i < 20; i++) await frame();
      scene.updateMatrixWorld = own;
      scene.onBeforeRender = before;
      return `main scene per frame: ${renders / 20} renders, ${calls / 20} matrix updates, ${(ms / 20).toFixed(2)} ms in them`;
    }));
    console.log(['SELF', ...out.profile.self, 'INCLUSIVE', ...out.profile.inclusive].join('\n'));
    for (const [name, by] of Object.entries(callers)) console.log([`CALLERS ${name}`, ...top(by, 15)].join('\n'));
  }
  if (options.graphcost) {
    // Per top-level root, per frame: nodes whose world matrix was recomputed (updateMatrixWorld with a dirty or forced
    // matrix), nodes visible (what projectObject visits) and skinned meshes visible.
    const rows = await page.evaluate(async () => {
      const scene = window.__opencity.scene;
      const proto = Object.getPrototypeOf(Object.getPrototypeOf(scene));
      const original = proto.updateMatrixWorld;
      const rootOf = o => { let r = o; while (r.parent && r.parent !== scene) r = r.parent; return r === scene ? 'Scene' : (r.name || r.type).replace(/[0-9a-f-]{6,}|\d+/g, '#'); };
      const dirty = new Map();
      let active = false;
      proto.updateMatrixWorld = function (force) {
        if (active && (this.matrixWorldNeedsUpdate || force || this.matrixAutoUpdate)) {
          const key = rootOf(this) + (this.matrixWorldNeedsUpdate || force ? ' dirty' : ' auto');
          dirty.set(key, (dirty.get(key) ?? 0) + 1);
        }
        return original.call(this, force);
      };
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      const stats = window.__opencity.matrixStats, start = stats ? { ...stats } : null;
      active = true;
      for (let i = 0; i < 20; i++) await frame();
      active = false;
      proto.updateMatrixWorld = original;
      // L1-perf2 matrix cache (?debug=1): nodes visited, local matrices composed, world matrices multiplied, rigs held.
      const cache = stats ? Object.keys(stats).map(key => `${((stats[key] - start[key]) / 20).toFixed(0).padStart(6)}  cache ${key}`) : [];
      const visible = new Map();
      for (const child of scene.children) {
        let n = 0, skinned = 0;
        child.traverseVisible(o => { n++; if (o.isSkinnedMesh) skinned++; });
        const key = (child.name || child.type).replace(/[0-9a-f-]{6,}|\d+/g, '#');
        const row = visible.get(key) ?? [0, 0];
        row[0] += n; row[1] += skinned;
        visible.set(key, row);
      }
      return {
        dirty: [...cache, ...[...dirty].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${(v / 20).toFixed(0).padStart(6)}  ${k}`)],
        visible: [...visible].sort((a, b) => b[1][0] - a[1][0]).slice(0, 25).map(([k, [n, s]]) => `${String(n).padStart(6)} visible ${String(s).padStart(4)} skinned  ${k}`),
      };
    });
    console.log(['MATRIX UPDATES PER FRAME', ...rows.dirty, 'VISIBLE NODES', ...rows.visible].join('\n'));
  }
  if (options.programs) {
    // L1-perf2: materials whose program is looked up again while drawing (three calls customProgramCacheKey from getProgram,
    // which runs when a material's program has to change: a new version, or users that differ in skinning, instancing,
    // batching, morphs or vertex colours), per frame over 20 frames, with the kinds of objects that use the material.
    out.programs = await page.evaluate(async () => {
      const { scene } = window.__opencity;
      const users = new Map(), calls = new Map(), wrapped = [];
      const clean = text => String(text).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|\d+/g, '#');
      const kind = o => [o.isSkinnedMesh && 'skinned', o.isInstancedMesh && 'instanced', o.isBatchedMesh && 'batched',
        o.morphTargetInfluences?.length && 'morph', o.geometry?.attributes?.color && 'colors', o.geometry?.attributes?.tangent && 'tangents']
        .filter(Boolean).join('+') || 'mesh';
      scene.traverse(object => {
        for (const material of [object.material].flat().filter(Boolean)) {
          let row = users.get(material);
          if (!row) {
            row = { kinds: new Map(), roots: new Set() };
            users.set(material, row);
            const own = Object.prototype.hasOwnProperty.call(material, 'customProgramCacheKey') ? material.customProgramCacheKey : null;
            const original = material.customProgramCacheKey;
            wrapped.push([material, own]);
            material.customProgramCacheKey = function () { calls.set(material, (calls.get(material) ?? 0) + 1); return original.call(this); };
          }
          const k = kind(object);
          row.kinds.set(k, (row.kinds.get(k) ?? 0) + 1);
          let root = object;
          while (root.parent && root.parent !== scene) root = root.parent;
          row.roots.add(clean(root.name || root.type));
        }
      });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      calls.clear();
      for (let i = 0; i < 20; i++) await frame();
      for (const [material, own] of wrapped) { if (own) material.customProgramCacheKey = own; else delete material.customProgramCacheKey; }
      const rows = [...calls].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([material, n]) => {
        const row = users.get(material);
        return `${(n / 20).toFixed(1).padStart(6)}  ${clean(material.name || '(unnamed)')} ${material.type} v${material.version} | ${[...row.kinds].map(([k, c]) => `${k}x${c}`).join(' ')} | ${[...row.roots].slice(0, 4).join(', ')}`;
      });
      // The most looked-up material: what the renderer has stored for it at each of its draws over three frames (which of
      // three's program inputs changed between draws).
      const [hot] = [...calls].sort((a, b) => b[1] - a[1])[0] ?? [];
      const trace = [];
      if (hot) {
        const owners = [];
        scene.traverse(object => { if ([object.material].flat().includes(hot)) owners.push(object); });
        let frameNo = 0;
        const hooks = owners.map(object => {
          const own = Object.prototype.hasOwnProperty.call(object, 'onBeforeRender') ? object.onBeforeRender : null;
          const original = object.onBeforeRender;
          object.onBeforeRender = function (renderer, s, camera) {
            const p = renderer.properties.get(hot);
            const target = renderer.getRenderTarget();
            trace.push(`frame ${frameNo} ${object.type} cam=${camera.type} target=${target ? `${target.width}x${target.height}/${target.texture?.colorSpace || 'none'}` : 'canvas'} ` +
              `tone=${renderer.toneMapping} | stored: lights=${p.lightsStateVersion} out=${p.outputColorSpace} tone=${p.toneMapping} ` +
              `env=${p.envMap?.uuid?.slice(0, 6) ?? null} fog=${p.fog?.uuid?.slice(0, 6) ?? p.fog ?? null} batching=${p.batching} clip=${p.numClippingPlanes} v=${p.__version} prog=${p.currentProgram?.id}`);
            return original.apply(this, arguments);
          };
          return [object, own];
        });
        for (let i = 0; i < 3; i++) { await frame(); frameNo++; }
        for (const [object, own] of hooks) { if (own) object.onBeforeRender = own; else delete object.onBeforeRender; }
      }
      return [`program lookups per frame: ${([...calls.values()].reduce((a, b) => a + b, 0) / 20).toFixed(1)}`, ...rows,
        `DRAWS OF ${hot?.name ?? '-'}`, ...trace.slice(0, 12)];
    });
    console.log(['PROGRAM LOOKUPS', ...out.programs].join('\n'));
  }
  if (options.draws) {
    // Every draw of ten frames attributed to its pass (camera or shadow map), top-level root, object and material.
    out.draws = await page.evaluate(async () => {
      const { scene } = window.__opencity;
      const counts = new Map(), roots = new Map(), tris = new Map(), wrapped = [];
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
            // Triangles drawn (the draw range and instance count, as three counts them for renderer.info).
            if (object.isMesh) {
              const count = Math.min(geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0, geometry.drawRange.count);
              const instances = object.isInstancedMesh ? object.count : object.isBatchedMesh ? 1 : 1;
              tris.set(rk, (tris.get(rk) ?? 0) + count / 3 * instances);
            }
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
      const triangles = [...tris].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([key, value]) => `${(value / 10 / 1000).toFixed(0).padStart(7)} k  ${key}`);
      return [`per frame: main ${sum('main')}, shadow ${sum('shadow')}`, 'ROOTS', ...top(roots, 30), 'TRIANGLES', ...triangles, 'OBJECTS', ...top(counts, 50)];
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
      const mean = values => { const v = values.filter(x => x != null); return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2) : null; };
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
        churn: delta, newPrograms: rows.reduce((sum, row) => sum + row.newPrograms.length, 0),
        // Means (uncapped: the frame's cost; --ablate compares these against the baselines either side).
        mean: { callback: mean(rows.map(row => row.callbackMs)), submit: mean(rows.map(row => row.cpuMs.renderSubmit)), gpu: mean(rows.map(row => row.gpuMs)),
          calls: mean(rows.map(row => row.renderer.calls)) } };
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
  if (options.ablate) {
    // Uncapped, a baseline between every switch: what each part of the frame costs (mean callback, submit and GPU ms).
    const parts = [
      ['rigs', 'o => o.isSkinnedMesh'],
      ['vehicle batches', 'o => o.name === "Vehicle batches"'],
      ['far cars', 'o => /^Far cars/.test(o.name)'],
      ['far+seated people', 'o => /Far people|Seated people/.test(o.name)'],
      ['businesses', 'o => o.name === "Businesses"'],
      ['transit', 'o => o.name === "Transit"'],
      ['city', 'o => o.name === "City"'],
      ['street props', 'o => o.name === "Street props"'],
      ['player', 'o => o.name === "On-foot player"'],
    ];
    await capture('baseline');
    for (const [name, test] of parts) {
      await capture(`no ${name}`, new Function(`return ${hide(test)}`), show);
      await capture('baseline');
    }
  } else if (!options.profile && !options.draws && !options.graphcost && !options.programs) {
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
