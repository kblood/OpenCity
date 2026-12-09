// W2 diagnostic: which shader programs does mounting parts or changing a finish link, and why (program cache key diff
// against the nearest existing program). Run inside the shared build lock: node scripts/w2-programs-diag.mjs
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { economyLocations } from '../src/game/economy/locations.js';
import { acquireBuildLock } from './build-lock.mjs';

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const out = 'test-results/w2-diag';
const outDir = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const { armory } = economyLocations(generateCity());
const release = await acquireBuildLock(process.cwd());
const report = { stages: {}, errors: [] };
let server, browser;
try {
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5586), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  const page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30_000, polling: 30 }, ...args);
  const frames = async (count = 3) => {
    const frame = await page.evaluate(() => window.__opencity.getFrameCount());
    await page.waitForFunction((frame, count) => window.__opencity.getFrameCount() >= frame + count,
      { timeout: 2000, polling: 30 }, frame, count).catch(() => {});
  };
  const programs = () => page.evaluate(() => window.__opencityTrace.renderer.info.programs
    .map(p => ({ id: p.id, name: p.name, key: p.cacheKey })));
  // Every mesh drawing with a program: mesh, material and geometry attributes.
  const users = () => page.evaluate(() => {
    const { renderer, scene } = window.__opencityTrace;
    const found = [];
    scene.traverse(node => {
      if (!node.isMesh) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        const program = renderer.properties.get(material).currentProgram;
        if (!program) continue;
        found.push({ program: program.id, mesh: node.name, parent: node.parent?.name, material: material.name, type: material.type,
          vertexColors: material.vertexColors, attributes: Object.entries(node.geometry.attributes).map(([k, a]) => `${k}${a.itemSize}`),
          castShadow: node.castShadow, receiveShadow: node.receiveShadow, onBeforeCompile: String(material.onBeforeCompile).length,
          custom: material.customProgramCacheKey?.() });
      }
    });
    return found;
  });
  const url = new URL('?debug=1&test=1&ambient=off&trace=1', server.resolvedUrls.local[0]);
  await page.goto(url.href);
  await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2);
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  console.log('Renderer:', report.renderer);
  await page.evaluate(() => { const { weather } = window.__opencity; weather.setDaySeconds(1e9); weather.setHour(13.5); weather.setWeather('clear'); });
  await page.click('#capture');
  await wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  await page.evaluate(position => window.__opencity.player.teleport({ position, yaw: 0 }), [armory[0], armory[1], armory[2] - 4.5]);
  await frames(5);
  report.stages.start = await programs();
  await page.evaluate(() => window.__opencityTest.moneyFixture.grantWeapon('tern'));
  await wait(() => window.__opencity.combat.getState().view.models >= 1);
  for (let i = 0; i < 30 && (await page.evaluate(() => window.__opencity.combat.getState().selected)) !== 'tern'; i++) {
    await page.keyboard.press('Digit2');
    await frames(1);
  }
  await frames(20);
  report.stages.held = await programs();
  const arsenal = (method, ...args) => page.evaluate((method, args) => window.__opencityTest.arsenal[method](...args), method, args);
  for (const part of ['scope4', 'supp-rifle', 'vgrip', 'light']) { await arsenal('addPart', 'tern', part); await arsenal('mount', 'tern', part); }
  await frames(10);
  report.stages.mounted = await programs();
  const finishes = await page.evaluate(() => window.__opencityTest.arsenal.finishes('tern'));
  const finish = finishes.find(f => f.id !== 'factory');
  await arsenal('addFinish', 'tern', finish.id);
  await arsenal('setFinish', 'tern', finish.id);
  await frames(10);
  report.stages.finished = await programs();
  report.users = await users();
  const diff = (from, to) => to.stages ? [] : to.filter(p => !from.some(q => q.id === p.id));
  const explain = (fresh, pool) => fresh.map(program => {
    const parts = program.key.split(',');
    let best = null, bestScore = -1;
    for (const other of pool) {
      if (other.id === program.id) continue;
      const theirs = other.key.split(',');
      if (theirs.length !== parts.length) continue;
      const score = parts.filter((part, i) => part === theirs[i]).length;
      if (score > bestScore) { best = other; bestScore = score; }
    }
    const differing = best ? parts.map((part, i) => [i, part, best.key.split(',')[i]]).filter(([, a, b]) => a !== b) : null;
    return { id: program.id, name: program.name, nearest: best?.id, differing,
      users: report.users.filter(user => user.program === program.id).slice(0, 6) };
  });
  const { start, held, mounted, finished } = report.stages;
  report.new = {
    held: explain(diff(start, held), held),
    mounted: explain(diff(held, mounted), mounted),
    finished: explain(diff(mounted, finished), finished),
  };
  console.log('programs', start.length, '→ held', held.length, '→ mounted', mounted.length, '→ finished', finished.length);
  for (const [stage, list] of Object.entries(report.new)) for (const item of list) {
    console.log(`[${stage}] program ${item.id} ${item.name} nearest ${item.nearest}: ${JSON.stringify(item.differing)}`);
    for (const user of item.users) console.log('   ', JSON.stringify(user));
  }
  if (report.errors.length) console.log('page errors:', report.errors.slice(0, 5));
} finally {
  await writeFile(`${out}/programs.json`, JSON.stringify(report, null, 2)).catch(() => {});
  await browser?.close();
  await server?.close?.();
  release();
}
