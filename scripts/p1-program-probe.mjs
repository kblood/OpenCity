// P1 probe: which materials make three.js re-pick their shader program every frame (getProgram on a cache hit costs
// getParameters + getProgramCacheKey per draw). Wraps customProgramCacheKey, which three calls exactly then, and counts calls
// per material over N frames, on foot and in a car.
//   node scripts/gpu-run.mjs --machine=Mint2026 -- npx vite build '&&' node scripts/p1-program-probe.mjs --tier=medium
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = (name, fallback) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const tier = option('tier', 'medium');
const out = resolve(root, option('out', 'test-results/p1/probe'));
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const server = await preview({ root, build: { outDir: option('dist', 'dist') }, preview: { host: '127.0.0.1', port: 5399, strictPort: true } });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--window-size=1600,900'],
  defaultViewport: { width: 1600, height: 900 } });
const report = { tier };
try {
  const page = await browser.newPage();
  await page.goto(`${server.resolvedUrls.local[0]}?test=1&debug=1&quality=${tier}`);
  await page.waitForFunction(() => window.__opencity && !document.getElementById('capture').disabled, { timeout: 180_000 });
  await page.click('#capture');
  await page.waitForFunction(() => document.pointerLockElement, { timeout: 10_000 });
  await delay(3000);
  const probe = async name => {
    await page.evaluate(() => {
      const counts = window.__p1Programs = new Map();
      const lights = window.__p1Lights = { frames: 0, hashes: new Set() };
      const { scene } = window.__opencity;
      const seen = new Set();
      scene.traverse(object => {
        for (const material of [object.material].flat().filter(Boolean)) {
          if (seen.has(material)) continue;
          seen.add(material);
          const original = material.customProgramCacheKey;
          const owner = `${object.type}:${object.name || object.parent?.name || ''}`;
          // Who bumps material.version (needsUpdate = true, or alphaTest / transmission / clearcoat crossing zero)?
          let version = material.version;
          const stacks = window.__p1Stacks ??= new Map();
          Object.defineProperty(material, 'version', { configurable: true, get: () => version, set(value) {
            version = value;
            const key = `${material.type}:${material.name}`;
            const list = stacks.get(key) ?? [];
            if (list.length < 4) {
              const stack = new Error().stack.split(/\n/).slice(2, 9).map(line => line.trim()).join(' < ');
              if (!list.includes(stack)) list.push(stack);
            }
            stacks.set(key, list);
          } });
          material.customProgramCacheKey = function () {
            const entry = counts.get(material) ?? { name: material.name, type: material.type, owner, calls: 0, version: material.version };
            entry.calls++;
            entry.versionNow = material.version;
            counts.set(material, entry);
            return original.call(this);
          };
        }
      });
      const tick = () => {
        let hash = '';
        scene.traverseVisible(object => { if (object.isLight) hash += `${object.type}${object.castShadow ? 's' : ''};`; });
        lights.hashes.add(hash);
        lights.frames++;
        if (lights.frames < 600) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await delay(name === 'walk' ? 0 : 0);
    const keys = name === 'walk' ? ['ShiftLeft', 'KeyW'] : ['KeyW'];
    for (const key of keys) await page.keyboard.down(key);
    await delay(5000);
    for (const key of keys) await page.keyboard.up(key);
    report[name] = await page.evaluate(() => {
      const rows = [...window.__p1Programs.values()].sort((a, b) => b.calls - a.calls);
      return { stacks: Object.fromEntries(window.__p1Stacks ?? []), frames: window.__p1Lights.frames, lightSets: [...window.__p1Lights.hashes], materials: rows.length,
        callsPerFrame: rows.reduce((sum, row) => sum + row.calls, 0) / Math.max(1, window.__p1Lights.frames), top: rows.slice(0, 25),
        renderer: { calls: window.__opencity.getState().calls, programs: window.__opencity.getState().memory?.programs } };
    });
    console.log(name, JSON.stringify(report[name]).slice(0, 3000));
  };
  await probe('walk');
  const position = (await page.evaluate(() => window.__opencityTest.player())).position;
  const cars = (await page.evaluate(() => window.__opencity.getState().vehicles.cars))
    .filter(car => car.position && !car.ambient && !/^traffic/.test(car.id))
    .sort((a, b) => Math.hypot(a.position[0] - position[0], a.position[2] - position[2]) - Math.hypot(b.position[0] - position[0], b.position[2] - position[2]));
  for (const car of cars.slice(0, 4)) {
    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), car.id);
    try { await page.waitForFunction(() => !document.getElementById('vehicle-prompt').hidden, { timeout: 8000 }); } catch { continue; }
    await page.keyboard.press('KeyF');
    try { await page.waitForFunction(id => window.__opencityTest.player().car === id, { timeout: 20_000 }, car.id); break; } catch { /* next */ }
  }
  await delay(2500);
  await probe('drive');
} finally {
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, `probe-${tier}.json`), JSON.stringify(report, null, 2));
  await browser.close();
  await new Promise(done => server.httpServer.close(done));
}
