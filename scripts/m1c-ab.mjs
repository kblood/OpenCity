// M1-C: before/after capture for the vehicle-render extraction. Fixed cameras, fixed seed and hour, every tier.
//   OPENCITY_LOCK_ROOT=C:/Devstuff/GameDev/OpenCity node scripts/m1c-ab.mjs <tag> <dist-dir> [--tiers=high,medium,low,minimal]
// Writes test-results/m1c/ab/<tag>/<tier>-<scene>.png and <tag>.json (draw calls, triangles, programs per scene).
// Compare two tags with `python scripts/m1c-compare.py ctl kit`.
// Scenes per tier: lineup (far, mid, near), damage (four cars: dents, a cracked screen, scratches, a light-damage stage), and a
// real-key drive (ArrowUp) with the chase camera. Nothing is teleported during the drive; setup places cars at rest.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquirePatiently } from './a7f-lock.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [tag, distArg] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
if (!tag || !distArg) throw new Error('usage: m1c-ab.mjs <tag> <dist-dir> [--tiers=...] [--port=5651]');
const tiers = option('tiers', 'high,medium,low,minimal').split(',');
const extra = option('query', '');
const out = resolve(root, 'test-results/m1c/ab', tag);
mkdirSync(out, { recursive: true });
const lockRoot = process.env.OPENCITY_LOCK_ROOT ?? resolve(root, '../../OpenCity');
const chrome = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const report = { tag, dist: distArg, scenes: {}, errors: [] };
const release = process.env.OPENCITY_LOCK_HELD === '1' ? () => {} : await acquirePatiently(lockRoot);
let server, browser;
try {
  server = await preview({ root, build: { outDir: resolve(root, distArg) },
    preview: { host: '127.0.0.1', port: Number(option('port', '5651')), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  // A page of its own per tier: a second load in one tab keeps the first alive (docs/GPU_FARM.md, the C16 pattern).
  let page;
  const watch = tab => {
    tab.on('pageerror', error => report.errors.push(error.message));
    tab.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  };
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 60_000, polling: 50 }, ...args);
  const T = (name, ...args) => page.evaluate((name, args) => window.__opencityTest[name](...args), name, args);
  const frames = async count => {
    const start = await page.evaluate(() => window.__opencity.getFrameCount());
    await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
  };
  for (const tier of tiers) {
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', hour: '14', daySeconds: '1e15', quality: tier, ambient: 'off' }).toString() + extra;
    page = await freshPage(browser, page, { setup: watch });
    await page.goto(url.href, { waitUntil: 'load' });
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0);
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.click('#capture');
    await wait(() => document.pointerLockElement?.tagName === 'CANVAS');
    const stats = async scene => {
      const s = await page.evaluate(() => { const g = window.__opencity.getState(); return { calls: g.calls, triangles: g.triangles,
        shadowCalls: g.shadowDraw?.calls, programs: g.memory.programs, materials: g.memory.materials, geometries: g.memory.geometries,
        textures: g.memory.textures }; });
      report.scenes[`${tier}-${scene}`] = s;
    };
    const shot = async scene => {
      await frames(8);
      await stats(scene);
      await page.screenshot({ path: resolve(out, `${tier}-${scene}.png`) });
    };
    const settle = async (ids, ms = 2500) => {
      await wait(ids => ids.every(id => window.__opencityTest.visualLod(id) !== null), ids);
      await delay(ms);
    };
    const view = async (eye, target) => { await T('lookAt', eye, target); };
    const rel = ([x, y, z], [dx, dy, dz]) => [x + dx, y + dy, z + dz];

    // Lineup: five models in a row.
    const { cars } = await page.evaluate(() => window.__opencityTest.run('perf-lineup'));
    await settle(cars);
    const plaza = await T('plaza');
    await view(rel(plaza, [-1.5, 2.6, -13]), rel(plaza, [1.3, 0.9, 1.9])); await shot('lineup-mid');
    await view(rel(plaza, [-3, 1.6, -4]), rel(plaza, [0.5, 1, 2])); await shot('lineup-near');
    await view(rel(plaza, [0, 3.5, -46]), rel(plaza, [1.3, 0.9, 1.9])); await shot('lineup-far');
    await view(rel(plaza, [8, 1.4, 4.2]), rel(plaza, [3.9, 0.8, 1.9])); await shot('lineup-side');
    await T('clearLookAt');

    // Damage: four models, each with dents, one with a cracked screen, one scratched, one in the light-damage stage.
    const damaged = (await page.evaluate(() => window.__opencityTest.run('vehicle-damage', { stage: 'clean' }))).cars;
    await settle(damaged);
    await T('impactDamage', damaged[0], 0.45, [0.6, 0.85, 2.2]);
    await T('impactDamage', damaged[0], 0.3, [-1.0, 0.8, 0.4]);
    await T('impactDamage', damaged[1], 0.8, [0, 1.0, 2.0]);
    await T('impactDamage', damaged[2], 0.35, [0.9, 0.8, -1.8]);
    await T('impactDamage', damaged[3], 0.4, [-0.5, 0.9, 2.4]);
    await T('scratchAdd', damaged[2], [
      { k: 0, a: [0.97, 0.84, 1.2], b: [0.97, 0.84, -1.4], n: [1, 0, 0], w: 0.04, s: 0.8, seed: 12 },
      { k: 1, a: [0.5, 0.95, 2.3], b: [0.5, 0.95, 2.3], n: [0, 0, 1], w: 0.18, s: 0.8, seed: 13 }]);
    await T('setDamageStage', damaged[3], 'light');
    await settle(damaged, 1200);
    for (const id of damaged) await T('visualStats', id); // flushes the dent backlog
    await delay(500);
    const dplaza = await T('plaza');
    await view(rel(dplaza, [0, 3.0, 13]), rel(dplaza, [0, 0.9, 0])); await shot('damage-all');
    for (const [index, id] of damaged.entries()) {
      const pose = await T('car', id);
      const [px, py, pz] = pose.position;
      await view([px + 3.4, py + 1.7, pz + 5.2], [px, py + 0.7, pz + 0.3]); await shot(`damage-front-${index}`);
      await view([px - 4.6, py + 1.5, pz - 4.0], [px, py + 0.7, pz]); await shot(`damage-rear-${index}`);
    }
    await T('clearLookAt');

    // Real-key drive, chase camera.
    await page.evaluate(() => window.__opencityTest.run('perf-drive'));
    await wait(() => window.__opencity.getDriveState().car?.occupants.driver === 'player');
    const before = await page.evaluate(() => window.__opencity.getDriveState().car);
    await page.keyboard.down('ArrowUp');
    await wait(z => window.__opencity.getDriveState().car?.position[2] >= z, before.position[2] + 24);
    await page.keyboard.up('ArrowUp');
    await page.keyboard.down('ArrowDown');
    await delay(350);
    await shot('drive-brake');
    await page.keyboard.up('ArrowDown');
    await page.keyboard.press('q');
  }
  writeFileSync(resolve(out, `${tag}.json`), JSON.stringify(report, null, 2));
  console.log(tag, 'errors', report.errors.length, report.errors.slice(0, 5));
} finally {
  await browser?.close();
  if (server) { server.httpServer.closeAllConnections(); await new Promise(done => server.httpServer.close(done)); }
  release();
}
