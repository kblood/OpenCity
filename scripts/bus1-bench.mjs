// BUS-1 perf A/B: the old box bus (the base commit) against the 12 m city bus (this tree), on one machine, per quality tier.
// Two views per game load, both the same in either build:
//   walk  R7-5's walk: the real downtown spawn, Shift+W held (the city with its buses as the player passes them)
//   bus   a camera 14 m off the nearest bus on the road, following it (the bus in frame, what R7-7a measured)
// Frame, CPU and GPU times come from the game's perf monitor (?perf=1); calls and triangles from the renderer.
//
//   node scripts/gpu-run.mjs --lane=bus-1 -- node scripts/bus1-bench.mjs --build-only '&&' \
//     node scripts/bus1-bench.mjs --existing-dist --tiers minimal,low --order base,lane,lane,base --uncapped '&&' ...
//
// The base tree is `git archive <base>` of index.html and src/, with this tree's src/vendor (the base only imports what it
// imported before), built with this tree's public/. Both dists live under node_modules/.cache, so nothing large comes home.
// --order lists the builds per tier: base,lane,lane,base and lane,base,base,lane give both run orders.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import './lib/polling-floor.mjs';
import { resolveBuildInfo } from '../tools/build-info.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  base: { type: 'string', default: '5fbc39b8cd0273f8c35084531dac252a0b687505' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  order: { type: 'string', default: 'base,lane,lane,base' }, views: { type: 'string', default: 'walk,bus' }, seconds: { type: 'string', default: '8' },
  'build-only': { type: 'boolean' }, 'existing-dist': { type: 'boolean' }, uncapped: { type: 'boolean' }, label: { type: 'string', default: 'ab' },
  port: { type: 'string', default: '5782' }, out: { type: 'string', default: 'test-results/bus-1/bench' },
} }).values;
const cache = resolve(root, 'node_modules/.cache');
const dists = { base: resolve(cache, 'bus1-base-dist'), lane: resolve(cache, 'bus1-lane-dist') };
const baseTree = resolve(cache, 'bus1-base-tree');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

async function buildBoth() {
  rmSync(baseTree, { recursive: true, force: true });
  mkdirSync(baseTree, { recursive: true });
  try { execFileSync('git', ['cat-file', '-e', `${options.base}^{commit}`], { cwd: root, stdio: 'ignore' }); } catch { execFileSync('git', ['fetch', 'origin', options.base], { cwd: root, stdio: 'inherit' }); }
  const tar = resolve(cache, 'bus1-base.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', tar, options.base, 'index.html', 'src', 'docs/evidence/w0/world-macro.v1.json'], { cwd: root, stdio: 'inherit' });
  execFileSync('tar', ['-xf', '../bus1-base.tar'], { cwd: baseTree, stdio: 'inherit' }); // relative: GNU tar reads "C:" as a host
  rmSync(tar, { force: true });
  cpSync(resolve(root, 'src/vendor'), resolve(baseTree, 'src/vendor'), { recursive: true });
  const define = { __OPENCITY_BUILD__: JSON.stringify(resolveBuildInfo({ root })) };
  await build({ root: baseTree, configFile: false, base: './', publicDir: resolve(root, 'public'), logLevel: 'warn', define, worker: { format: 'es' },
    build: { target: 'es2022', outDir: dists.base, emptyOutDir: true } });
  await build({ root, logLevel: 'warn', build: { outDir: dists.lane, emptyOutDir: true } });
  console.log('built', JSON.stringify(dists));
}

if (!options['existing-dist']) await buildBoth();
if (options['build-only']) { setTimeout(() => process.exit(), 3_000).unref(); } else {
  const out = resolve(root, options.out);
  const order = options.order.split(',');
  const report = { label: options.label, base: options.base, order, uncapped: Boolean(options.uncapped), seconds: Number(options.seconds), runs: [] };
  const servers = {};
  let browser, failed = false;
  try {
    await mkdir(out, { recursive: true });
    let port = Number(options.port);
    for (const name of new Set(order)) servers[name] = await preview({ root, build: { outDir: dists[name] }, preview: { host: '127.0.0.1', port: port++, strictPort: true } });
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000, defaultViewport: { width: 1600, height: 900 },
      args: chromeArgs({ uncapped: Boolean(options.uncapped), extra: ['--enable-precise-memory-info'] }) });
    for (const tier of options.tiers.toUpperCase().split(',')) for (const [slot, name] of order.entries()) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => { errors.push(error.message); console.log('  [pageerror]', error.message.slice(0, 300)); });
      const url = new URL(servers[name].resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', perf: '1', world: 'real', quality: tier, hour: '14', daySeconds: '1e15', tips: 'off', seed: '1704', weather: 'clear' });
      await page.goto(url.href, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, { timeout: 240_000, polling: 200 });
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.click('#capture');
      await page.waitForFunction(() => document.pointerLockElement && window.__opencityPerf, { timeout: 30_000, polling: 100 });
      const adapter = await page.evaluate(() => { const gl = document.querySelector('#game canvas').getContext('webgl2'); return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL); });
      if (!/NVIDIA|AMD|Intel/.test(adapter)) throw new Error('hardware renderer required, got ' + adapter);
      const spawn = await page.evaluate(() => window.__opencity.player.getPose());
      for (const view of options.views.split(',')) {
        let follow = null;
        if (view === 'walk') {
          await page.evaluate(s => { window.__opencityTest.clearLookAt(); window.__opencity.player.teleport({ position: s.position, yaw: s.yaw }); }, spawn);
          await delay(3000);
          await page.keyboard.down('ShiftLeft'); await page.keyboard.down('KeyW');
        } else {
          // the bus on the road nearest the spawn: the player beside it so it is simulated and drawn, then a camera that follows it
          const target = await page.evaluate(() => {
            const p = window.__opencity.player.getPose().position;
            const runs = window.__opencityTest.transit.debug().runs.filter(r => r.level !== 'schedule' && window.__opencityTest.transit.core.line(r.line)?.mode === 'bus');
            runs.sort((a, b) => Math.hypot(a.x - p[0], a.z - p[2]) - Math.hypot(b.x - p[0], b.z - p[2]));
            return runs[0] ?? null;
          });
          if (!target) { errors.push('no bus on the road'); continue; }
          await page.evaluate(t => window.__opencity.player.teleport({ position: [t.x + 18, 0.2, t.z + 18], yaw: 0 }), target);
          await delay(4000);
          follow = target.id;
        }
        const track = async () => {
          if (!follow) return;
          await page.evaluate(id => {
            const r = window.__opencityTest.transit.debug().runs.find(x => x.id === id);
            if (r) window.__opencityTest.lookAt([r.x + 10, 4, r.z + 10], [r.x, 1.4, r.z]);
          }, follow);
        };
        await track();
        await delay(800);
        await page.evaluate(() => window.__opencityPerf.beginCapture());
        const end = Date.now() + Number(options.seconds) * 1000;
        while (Date.now() < end) { await track(); await delay(250); }
        const summary = await page.evaluate(async () => {
          const data = await window.__opencityPerf.finishCapture();
          const rows = data.samples.filter(row => row.frameMs > 0);
          const pct = (values, p) => { const v = values.filter(x => x != null).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(2) : null; };
          const mean = values => +(values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)).toFixed(1);
          return { frames: rows.length, fps: +(rows.length / (data.elapsedMs / 1000)).toFixed(1),
            frameP50: pct(rows.map(r => r.frameMs), 0.5), frameP95: pct(rows.map(r => r.frameMs), 0.95), frameP99: pct(rows.map(r => r.frameMs), 0.99),
            gpuP50: pct(rows.map(r => r.gpuMs), 0.5), gpuP95: pct(rows.map(r => r.gpuMs), 0.95),
            cpuP50: pct(rows.map(r => Object.values(r.cpuMs ?? {}).reduce((a, b) => a + b, 0)), 0.5),
            calls: mean(rows.map(r => r.renderer.calls)), callsMax: Math.max(0, ...rows.map(r => r.renderer.calls)), triangles: Math.round(mean(rows.map(r => r.renderer.triangles))),
            newPrograms: rows.reduce((sum, row) => sum + row.newPrograms.length, 0) };
        });
        const transit = await page.evaluate(() => { const t = window.__opencityTest.transit; return { drawn: t.stats().drawn, busView: t.busView?.() ? { levels: t.busView().levels, draws: t.busView().draws } : null }; });
        if (view === 'walk') { await page.keyboard.up('KeyW'); await page.keyboard.up('ShiftLeft'); }
        await page.evaluate(() => window.__opencityTest.clearLookAt());
        const row = { tier, build: name, slot, view, adapter, ...summary, ...transit, errors: errors.length };
        report.runs.push(row);
        console.log(JSON.stringify(row));
      }
      await context.close();
    }
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    await browser?.close();
    for (const server of Object.values(servers)) await server.close();
  }
  const file = resolve(out, `${options.label}-${options.tiers.replace(/,/g, '-')}.json`);
  await writeFile(file, JSON.stringify(report, null, 2) + '\n');
  console.log('wrote', file);
  process.exitCode = failed ? 1 : 0;
  await new Promise(done => setTimeout(done, 3_000));
  setTimeout(() => process.exit(), 8_000).unref();
}
