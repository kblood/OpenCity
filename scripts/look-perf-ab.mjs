// LOOK-1 perf A/B: the same views with the LOOK-1 sky and light (B: the dome, the sky environment map, the realistic
// preset) and without (A: ?light=legacy&sky=flat&env=off, the flat colour sky, no environment, the old light), in one job
// on one machine, interleaved per tier and in ABBA order over two repeats, so the pair is comparable. Views: a downtown
// sidewalk looking along the street (the sky in a third of the frame) and driving down a street with W held.
//
//   node scripts/gpu-run.mjs --lane=look1 -- npx vite build --outDir test-results/look1/dist-ab '&&' node scripts/look-perf-ab.mjs --label ab1 --dist test-results/look1/dist-ab --first 0 '&&' node scripts/look-perf-ab.mjs --label ab2 --dist test-results/look1/dist-ab --first 1
//
// Writes test-results/look1/perf/<label>.json and prints one row per run.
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
import { exitWith } from './gpu-farm/config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'ab' }, tiers: { type: 'string', default: 'high,medium,low,minimal' }, worlds: { type: 'string', default: 'real' },
  views: { type: 'string', default: 'street,drive' }, seconds: { type: 'string', default: '8' }, dist: { type: 'string' }, port: { type: 'string', default: '5782' },
  hour: { type: 'string', default: '14' }, repeats: { type: 'string', default: '1' }, first: { type: 'string', default: '0' }, uncapped: { type: 'boolean' },
} }).values;
const dist = resolve(root, options.dist ?? `test-results/look1/dist-${options.label}`);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
// A downtown sidewalk (the real city's player spawn), looking along the street; the legacy plaza.
const STREET = { legacy: { position: [40, 0.16, 20], yaw: 0 }, real: { position: [227.719, 0.16, 260.279], yaw: 0 } };
const VARIANT = { A: { light: 'legacy', sky: 'flat', env: 'off' }, B: {} };
const release = await acquireBuildLock(root);
const out = { label: options.label, hour: options.hour, uncapped: Boolean(options.uncapped), runs: [] };
let server, browser, failed = false;
try {
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: 1920, height: 1080 }, args: chromeArgs({ uncapped: Boolean(options.uncapped), extra: ['--use-angle=d3d11'] }) });
  // Odd repeats run B before A (ABBA over --first 0 and --first 1). A farm step is capped at 15 min (one repeat of
  // everything), so each repeat is its own step.
  for (let repeat = Number(options.first); repeat < Number(options.first) + Number(options.repeats); repeat++) {
    for (const world of options.worlds.split(',')) {
      for (const tier of options.tiers.toUpperCase().split(',')) {
        for (const variant of repeat % 2 ? ['B', 'A'] : ['A', 'B']) {
          const page = await browser.newPage(); // a fresh page per game load
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          const url = new URL(server.resolvedUrls.local[0]);
          url.search = new URLSearchParams({ test: '1', debug: '1', perf: '1', seed: '1704', quality: tier, hour: options.hour, daySeconds: '1e15',
            weather: 'clear', ...(world === 'real' ? { world: 'real' } : {}), ...VARIANT[variant] });
          await page.goto(url.href, { waitUntil: 'load' });
          await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, { timeout: 180_000, polling: 100 });
          await page.evaluate(() => window.__opencity.waitForActivation());
          await page.evaluate(() => window.__opencityTest.farField?.ready());
          await page.click('#capture');
          await page.waitForFunction(() => document.pointerLockElement && window.__opencityPerf, { timeout: 30_000 });
          const adapter = await page.evaluate(() => {
            const gl = document.querySelector('#game canvas').getContext('webgl2');
            return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
          });
          if (!/NVIDIA|AMD|Intel/.test(adapter)) throw new Error('hardware renderer required, got ' + adapter);
          for (const view of options.views.split(',')) {
            let hold = null;
            if (view === 'street') {
              await page.evaluate(spot => { window.__opencityTest.reset?.(); window.__opencity.player.teleport(spot); }, STREET[world]);
            } else {
              // As the player: into a car on the road with F, then W held through the window (chase camera).
              await page.evaluate(() => window.__opencityTest.reset?.());
              const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { road: true }));
              await delay(1500);
              await page.keyboard.press('KeyF');
              await page.waitForFunction(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; },
                { timeout: 40_000, polling: 100 }, car);
              hold = 'KeyW';
            }
            await delay(4000);
            if (hold) await page.keyboard.down(hold);
            await delay(800);
            await page.evaluate(() => window.__opencityPerf.beginCapture());
            await delay(Number(options.seconds) * 1000);
            const summary = await page.evaluate(async () => {
              const data = await window.__opencityPerf.finishCapture();
              const rows = data.samples.filter(row => row.frameMs > 0);
              const pct = (values, p) => { const v = values.filter(x => x != null).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(2) : null; };
              return { frames: rows.length, fps: +(rows.length / (data.elapsedMs / 1000)).toFixed(1),
                frameP50: pct(rows.map(r => r.frameMs), 0.5), frameP95: pct(rows.map(r => r.frameMs), 0.95),
                gpuP50: pct(rows.map(r => r.gpuMs), 0.5), gpuP95: pct(rows.map(r => r.gpuMs), 0.95),
                cpuP50: pct(rows.map(r => Object.values(r.cpuMs ?? {}).reduce((a, b) => a + b, 0)), 0.5),
                calls: pct(rows.map(r => r.renderer.calls), 0.5), triangles: pct(rows.map(r => r.renderer.triangles), 0.5),
                newPrograms: rows.reduce((sum, row) => sum + row.newPrograms.length, 0) };
            });
            if (hold) await page.keyboard.up(hold);
            const env = await page.evaluate(() => ({ environment: Boolean(window.__opencity.scene.environment),
              bakes: window.__opencity.weather.skyEnvironment?.stats().bakes ?? 0 }));
            const row = { world, tier, variant, view, repeat, adapter, ...summary, ...env };
            out.runs.push(row);
            console.log(JSON.stringify(row));
            if (view === 'drive') {
              await page.keyboard.press('KeyF');
              await delay(1500);
            }
          }
          if (errors.length) { console.warn(world, tier, variant, 'page errors', errors.slice(0, 5)); out.runs.push({ world, tier, variant, errors: errors.slice(0, 5) }); }
          await page.close();
        }
      }
    }
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await server?.close();
  release();
}
const dir = resolve(root, 'test-results/look1/perf');
await mkdir(dir, { recursive: true });
await writeFile(resolve(dir, `${options.label}.json`), JSON.stringify(out, null, 2) + '\n');
console.log('wrote', resolve(dir, `${options.label}.json`));
exitWith(failed ? 1 : 0);
