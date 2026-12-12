// BUS-2 perf A/B: the base commit (box trains, no shelter glass, the box van as the shift bus) against this tree (the metro trainset,
// the bus shelters, the city bus as the shift bus), on one machine, per quality tier. Views, the same in either build:
//   real   walk     R7-5's walk: the real downtown spawn, Shift+W held
//   real   stop     a camera 12 m off a mid-line bus stop, looking at the shelter and the street past it
//   legacy station  a camera on the M1 viaduct beside a station, looking along the platform while trains come and go
//   legacy walk     the legacy spawn, Shift+W held
// Frame, CPU and GPU times come from the game's perf monitor (?perf=1); calls and triangles from the renderer.
//
//   node scripts/gpu-run.mjs --lane=bus-2 -- node scripts/bus2-bench.mjs --tiers high,medium,low,minimal --order base,lane,lane,base
//
// The base tree is `git archive <base>` of index.html and src/, with this tree's src/vendor (the base only imports what it imported
// before), built with this tree's public/. Both dists live under node_modules/.cache, so nothing large comes home.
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
import { generateRealCity } from '../src/game/city/real-city.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  base: { type: 'string', default: '74fba815' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  order: { type: 'string', default: 'base,lane,lane,base' }, views: { type: 'string', default: 'real:walk,real:stop,legacy:station,legacy:walk' },
  seconds: { type: 'string', default: '8' }, 'build-only': { type: 'boolean' }, 'existing-dist': { type: 'boolean' }, uncapped: { type: 'boolean' },
  label: { type: 'string', default: 'ab' }, port: { type: 'string', default: '5784' }, out: { type: 'string', default: 'test-results/bus-2/bench' },
} }).values;
const cache = resolve(root, 'node_modules/.cache');
const dists = { base: resolve(cache, 'bus2-base-dist'), lane: resolve(cache, 'bus2-lane-dist') };
const baseTree = resolve(cache, 'bus2-base-tree');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const CURB = 0.16;

async function buildBoth() {
  rmSync(baseTree, { recursive: true, force: true });
  mkdirSync(baseTree, { recursive: true });
  try { execFileSync('git', ['cat-file', '-e', `${options.base}^{commit}`], { windowsHide: true, cwd: root, stdio: 'ignore' }); } catch { execFileSync('git', ['fetch', 'origin', options.base], { windowsHide: true, cwd: root, stdio: 'inherit' }); }
  const tar = resolve(cache, 'bus2-base.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', tar, options.base, 'index.html', 'src', 'docs/evidence/w0/world-macro.v1.json'], { windowsHide: true, cwd: root, stdio: 'inherit' });
  execFileSync('tar', ['-xf', '../bus2-base.tar'], { windowsHide: true, cwd: baseTree, stdio: 'inherit' }); // relative: GNU tar reads "C:" as a host
  rmSync(tar, { force: true });
  cpSync(resolve(root, 'src/vendor'), resolve(baseTree, 'src/vendor'), { recursive: true });
  const define = { __OPENCITY_BUILD__: JSON.stringify(resolveBuildInfo({ root })) };
  await build({ root: baseTree, configFile: false, base: './', publicDir: resolve(root, 'public'), logLevel: 'warn', define, worker: { format: 'es' },
    build: { target: 'es2022', outDir: dists.base, emptyOutDir: true } });
  await build({ root, logLevel: 'warn', build: { outDir: dists.lane, emptyOutDir: true } });
  console.log('built', JSON.stringify(dists));
}

// the real-world stop the `stop` view looks at: a mid-line stop of the first line, the same in both builds
const realData = generateRealCity().transitData;
const realStop = (() => {
  const line = realData.lines.find(l => (l.stops?.length ?? 0) > 2);
  const id = line.stops[Math.floor(line.stops.length / 2)];
  return realData.stops.find(s => s.id === id);
})();

if (!options['existing-dist']) await buildBoth();
if (options['build-only']) { setTimeout(() => process.exit(), 3_000).unref(); } else {
  const out = resolve(root, options.out);
  const order = options.order.split(',');
  const views = options.views.split(',').map(v => v.split(':'));
  const worlds = [...new Set(views.map(([world]) => world))];
  const report = { label: options.label, base: options.base, order, uncapped: Boolean(options.uncapped), seconds: Number(options.seconds), stop: realStop?.id, runs: [] };
  const servers = {};
  let browser, failed = false;
  try {
    await mkdir(out, { recursive: true });
    let port = Number(options.port);
    for (const name of new Set(order)) servers[name] = await preview({ root, build: { outDir: dists[name] }, preview: { host: '127.0.0.1', port: port++, strictPort: true } });
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000, defaultViewport: { width: 1600, height: 900 },
      args: chromeArgs({ uncapped: Boolean(options.uncapped), extra: ['--enable-precise-memory-info'] }) });
    for (const tier of options.tiers.toUpperCase().split(',')) for (const world of worlds) for (const [slot, name] of order.entries()) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => { errors.push(error.message); console.log('  [pageerror]', error.message.slice(0, 300)); });
      const url = new URL(servers[name].resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', perf: '1', ...(world === 'real' ? { world: 'real' } : {}), quality: tier, hour: '14', daySeconds: '1e15',
        tips: 'off', seed: '1704', weather: 'clear' });
      await page.goto(url.href, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0 && !document.getElementById('capture').disabled, { timeout: 240_000, polling: 200 });
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.click('#capture');
      await page.waitForFunction(() => document.pointerLockElement && window.__opencityPerf, { timeout: 30_000, polling: 100 });
      const adapter = await page.evaluate(() => { const gl = document.querySelector('#game canvas').getContext('webgl2'); return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL); });
      if (!/NVIDIA|AMD|Intel/.test(adapter)) throw new Error('hardware renderer required, got ' + adapter);
      const spawn = await page.evaluate(() => window.__opencity.player.getPose());
      for (const [, view] of views.filter(([w]) => w === world)) {
        let walking = false;
        if (view === 'walk') {
          await page.evaluate(s => { window.__opencityTest.clearLookAt(); window.__opencity.player.teleport({ position: s.position, yaw: s.yaw }); }, spawn);
          await delay(3000);
          await page.keyboard.down('ShiftLeft'); await page.keyboard.down('KeyW');
          walking = true;
        } else if (view === 'stop') {
          if (!realStop) { errors.push('no real stop'); continue; }
          await page.evaluate(id => window.__opencityTest.transit.goToStop(id), realStop.id);
          await delay(3000);
          const [x, z] = realStop.at, [dx, dz] = realStop.dir ?? [1, 0], back = [-dz, dx];
          const at = (u, v, y) => [x + back[0] * u + dx * v, CURB + y, z + back[1] * u + dz * v];
          await page.evaluate((e, t) => window.__opencityTest.lookAt(e, t), at(-7, -9.5, 2.2), at(0.6, 4, 1.2));
        } else if (view === 'station') {
          await page.evaluate(() => window.__opencityTest.transit.goToStop('m1-1'));
          await delay(3000);
          // for the blind A/B frame: wait (up to 2 min) for a train standing at the station
          if (slot < 2) await page.waitForFunction(() => window.__opencityTest.transit.debug().runs.some(r => r.line === 'M1' && r.phase === 'dwell' && Math.abs(r.x + 72) < 30 && Math.abs(r.z + 144) < 12),
            { timeout: 120_000, polling: 500 }).catch(() => errors.push('no train at m1-1'));
          // along the platform from its end, at a standing passenger's eye: the station (M1 at z -144, deck at 7.5 m) and the trains
          await page.evaluate((e, t) => window.__opencityTest.lookAt(e, t), [-91, 9.95, -148.9], [-50, 8.8, -145]);
        }
        await delay(1500);
        // one frame per build and view for the blind A/B (the first base and the first lane run of each tier)
        if (slot < 2 && view !== 'walk') await page.screenshot({ path: resolve(out, `${tier.toLowerCase()}-${world}-${view}-${name}.png`) });
        await page.evaluate(() => window.__opencityPerf.beginCapture());
        await delay(Number(options.seconds) * 1000);
        const summary = await page.evaluate(async () => {
          const data = await window.__opencityPerf.finishCapture();
          const rows = data.samples.filter(row => row.frameMs > 0);
          const pct = (values, p) => { const v = values.filter(x => x != null).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(2) : null; };
          const mean = values => +(values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)).toFixed(1);
          return { frames: rows.length, fps: +(rows.length / (data.elapsedMs / 1000)).toFixed(1),
            frameP50: pct(rows.map(r => r.frameMs), 0.5), frameP95: pct(rows.map(r => r.frameMs), 0.95), frameP99: pct(rows.map(r => r.frameMs), 0.99),
            gpuP50: pct(rows.map(r => r.gpuMs), 0.5), gpuP95: pct(rows.map(r => r.gpuMs), 0.95),
            cpuP50: pct(rows.map(r => Object.values(r.cpuMs ?? {}).reduce((a, b) => a + b, 0)), 0.5),
            calls: mean(rows.map(r => r.renderer.calls)), callsMin: Math.min(...rows.map(r => r.renderer.calls)), callsMax: Math.max(0, ...rows.map(r => r.renderer.calls)),
            triangles: Math.round(mean(rows.map(r => r.renderer.triangles))), newPrograms: rows.reduce((sum, row) => sum + row.newPrograms.length, 0) };
        });
        const transit = await page.evaluate(() => {
          const t = window.__opencityTest.transit;
          return { drawn: t.stats().drawn, trains: t.trainView?.()?.draws ?? null, panes: t.trainView?.()?.panes ?? null, bus: t.busView?.()?.draws ?? null };
        });
        if (walking) { await page.keyboard.up('KeyW'); await page.keyboard.up('ShiftLeft'); }
        await page.evaluate(() => window.__opencityTest.clearLookAt());
        const row = { tier, world, view, build: name, slot, adapter, ...summary, ...transit, errors: errors.length };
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
