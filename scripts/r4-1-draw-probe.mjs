// R4-1 draw probe: which scene objects are drawn from a view, grouped by their top-level system, with the far field on
// and off. Shows what the far field's long camera far plane lets through beyond the near distance.
//
//   node scripts/gpu-run.mjs --lane=r4-1 -- node scripts/r4-1-draw-probe.mjs [--worlds real,legacy] [--tiers HIGH,MINIMAL] [--views high,street]
import { existsSync } from 'node:fs';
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
  worlds: { type: 'string', default: 'real' }, tiers: { type: 'string', default: 'HIGH' }, views: { type: 'string', default: 'high' },
  port: { type: 'string', default: '5772' },
  dist: { type: 'string' },
} }).values;
const dist = resolve(root, options.dist ?? 'test-results/r4-1/dist-probe');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const VIEWS = {
  high: { legacy: { position: [69, 10.2, -72], yaw: -2.4 }, real: { position: [490.1, 107.7, 60.2], yaw: -2.2 } },
  street: { legacy: { position: [2.5, 0.16, -76], yaw: Math.PI }, real: { position: [445.9, 0.16, 150], yaw: 0 } },
};
const release = await acquireBuildLock(root);
let server, browser, failed = false;
try {
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: 1920, height: 1080 }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  for (const world of options.worlds.split(',')) for (const tier of options.tiers.toUpperCase().split(',')) for (const view of options.views.split(',')) for (const far of ['on', 'off']) {
    const page = await browser.newPage();
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', trace: '1', seed: '1704', quality: tier, hour: '14', daySeconds: '1e15',
      weather: 'clear', ...(world === 'real' ? { world: 'real' } : {}), ...(far === 'off' ? { farField: 'off' } : {}) });
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, { timeout: 180_000, polling: 100 });
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.evaluate(() => window.__opencityTest.farField?.ready());
    await page.click('#capture');
    await page.waitForFunction(() => document.pointerLockElement, { timeout: 30_000 });
    await page.evaluate(spot => { window.__opencityTest.reset?.(); window.__opencity.player.teleport(spot); }, VIEWS[view][world]);
    await delay(5000);
    const groups = await page.evaluate(() => {
      const { scene, renderer, camera } = window.__opencityTrace;
      const top = o => { const chain = []; for (let p = o; p && p !== scene; p = p.parent) chain.unshift(p.name || p.type); return chain.slice(0, 2).join('/'); };
      // Count the draws three.js would issue for this camera: visible, in layers, frustum-passed meshes / points / lines.
      const m = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
      const planes = []; const e = m.elements;
      const plane = (a, b, c, d) => { const l = Math.hypot(a, b, c); planes.push([a / l, b / l, c / l, d / l]); };
      plane(e[3] - e[0], e[7] - e[4], e[11] - e[8], e[15] - e[12]); plane(e[3] + e[0], e[7] + e[4], e[11] + e[8], e[15] + e[12]);
      plane(e[3] + e[1], e[7] + e[5], e[11] + e[9], e[15] + e[13]); plane(e[3] - e[1], e[7] - e[5], e[11] - e[9], e[15] - e[13]);
      plane(e[3] - e[2], e[7] - e[6], e[11] - e[10], e[15] - e[14]); plane(e[3] + e[2], e[7] + e[6], e[11] + e[10], e[15] + e[14]);
      const out = {};
      const cam = camera.position;
      scene.traverseVisible(o => {
        if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
        if (!o.layers.test(camera.layers)) return;
        let dist = 0;
        if (o.frustumCulled !== false) {
          const g = o.geometry;
          if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); }
          else if (g && !g.boundingSphere) g.computeBoundingSphere();
          const s = (o.isInstancedMesh ? o.boundingSphere : g?.boundingSphere)?.clone();
          if (s) {
            s.applyMatrix4(o.matrixWorld);
            for (const [a, b, c, d] of planes) if (a * s.center.x + b * s.center.y + c * s.center.z + d < -s.radius) return;
            dist = Math.max(0, s.center.distanceTo(cam) - s.radius);
          }
        }
        const k = top(o);
        const row = out[k] ??= { draws: 0, beyond: 0, triangles: 0 };
        const groupsN = Array.isArray(o.material) ? o.material.length : 1;
        row.draws += groupsN;
        if (dist > 214) row.beyond += groupsN;
        const index = o.geometry?.index?.count ?? o.geometry?.attributes?.position?.count ?? 0;
        row.triangles += Math.round(index / 3) * (o.isInstancedMesh ? o.count : 1);
      });
      renderer.info.autoReset = true;
      return { cameraFar: camera.far, calls: renderer.info.render.calls, groups: out };
    });
    const rows = Object.entries(groups.groups).sort((a, b) => b[1].draws - a[1].draws);
    console.log(`\n== ${world} ${tier} ${view} far ${far}: camera.far ${groups.cameraFar}, renderer calls ${groups.calls}, counted ${rows.reduce((s, [, r]) => s + r.draws, 0)}`);
    for (const [k, r] of rows) console.log(`${String(r.draws).padStart(4)} draws ${String(r.beyond).padStart(4)} beyond 214 m ${String(r.triangles).padStart(9)} tris  ${k}`);
    await page.close();
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await server?.close();
  release();
}
exitWith(failed ? 1 : 0);
