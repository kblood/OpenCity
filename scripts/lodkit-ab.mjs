// LOD-kit A/B: the car LOD1 and LOD2 meshes the GameSystems LOD kit builds (tools/lod, `?carLods=kit`, served from
// vehicle-assets/lod-kit/) against the carkit exports, in the browser build (the Unity client draws no cars yet), on one
// machine in one job, interleaved per tier (A then B on even tiers, B then A on odd ones).
//
// For each tier, model (linden_saloon, skarv_gt) and band (the middle of that tier's LOD1 and LOD2 distance bands, from
// CAR_LOD), on the 'lod-sweep' straight:
//   - zoom.png   the parked car photographed from the band distance through a narrow lens (the LOD observer, the player,
//                stands beside the camera, so the car is drawn at the band's level) to compare the two meshes on screen;
//   - rear.png   the near side's rear quarter (haunch, wheel arch) through a narrow lens from 5 m, the player still at the
//                band distance (the level is the observer's, not the camera's);
//   - field.png  a field of the same model parked across the deck, every car inside the band, at the normal field of view;
//   - perf       `?perf=1` captures of the same view without and with the field (frame, GPU and CPU time p50/p95, renderer
//                calls and triangles); `delta` is what the field adds. The level each field car was drawn with is recorded.
//
//   node scripts/gpu-run.mjs --machine=<gpu> -- node scripts/lodkit-ab.mjs --tiers high --build '&&' node scripts/lodkit-ab.mjs --tiers medium --first 1 ...
//
// The city runs with `ambient=off` (no traffic, pedestrians, buses or animals; parked cars stay) so the with/without-field
// difference is the field's, not traffic that drove into the view between the two captures (`--ambient on` keeps them).
//
// Writes test-results/lodkit-ab/<label>/<tier>/<model>-<band>-<variant>-{zoom,rear,field}.png and <label>/<tier>.json.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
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
import { CAR_LOD } from '../src/game/vehicles/parking.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'ab' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  models: { type: 'string', default: 'linden_saloon,skarv_gt' }, bands: { type: 'string', default: 'lod1,lod2' },
  dist: { type: 'string', default: 'test-results/lodkit-ab/dist' }, build: { type: 'boolean' }, clean: { type: 'boolean' },
  first: { type: 'string', default: '0' }, seconds: { type: 'string', default: '5' }, port: { type: 'string', default: '5793' },
  hour: { type: 'string', default: '14' }, diag: { type: 'boolean' }, ambient: { type: 'string', default: 'off' }, lanes: { type: 'string', default: '-4.3,0,4.3,8.6' }, spacing: { type: 'string', default: '6.5' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
const tiers = options.tiers.toUpperCase().split(',');
const models = options.models.split(',');
const bands = options.bands.split(',');
const lanes = options.lanes.split(',').map(Number);
const dist = resolve(root, options.dist);
const outDir = resolve(root, `test-results/lodkit-ab/${options.label}`);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
const VARIANTS = { carkit: {}, kit: { carLods: 'kit' } };
// A band's camera distance (its middle) and the slice of it the field fills (clear of the switch distances and their hysteresis).
const band = (tier, name) => {
  const lod = CAR_LOD[tier];
  const [near, far] = name === 'lod1' ? [lod.full, lod.lod1] : [lod.lod1, lod.lod2];
  return { near, far, at: (near + far) / 2, from: near + (far - near) * 0.15, to: near + (far - near) * 0.85 };
};

const release = await acquireBuildLock(root);
const started = Date.now();
let server, browser, failed = false;
try {
  if (options.build) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  assert.ok(existsSync(resolve(dist, 'index.html')), 'no build at ' + dist + ' (run once with --build)');
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    defaultViewport: { width: 1920, height: 1080 }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  for (const [index, tier] of tiers.entries()) {
    const dir = resolve(outDir, tier.toLowerCase());
    await mkdir(dir, { recursive: true });
    const rows = [];
    const order = (Number(options.first) + index) % 2 ? ['kit', 'carkit'] : ['carkit', 'kit'];
    // A page whose WebGL context failed (shader programs that do not validate, a lost context, a stalled frame loop) draws
    // cars without their materials: dark paint, black chrome. Seen on a busy shared GPU, on either variant. Such a page is
    // thrown away and the variant runs again on a fresh one, up to three tries.
    const gpuFault = errors => errors.some(e => /VALIDATE_STATUS false|CONTEXT_LOST|context lost|reading 'trim'/i.test(e));
    for (const variant of order) for (let attempt = 1, mark = rows.length; ; attempt++) {
      let page;
      try {
      page = await browser.newPage(); // a fresh game per variant
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
      page.on('requestfailed', request => errors.push(`request failed: ${request.url()}`));
      const loaded = [];
      page.on('response', response => { if (/\/vehicle-assets\/.*_lod[12]\.glb$/.test(response.url())) loaded.push(new URL(response.url()).pathname); });
      const url = new URL(server.resolvedUrls.local[0]);
      url.search = new URLSearchParams({ test: '1', debug: '1', perf: '1', seed: '1704', quality: tier, hour: options.hour,
        daySeconds: '1e15', weather: 'clear', ambient: options.ambient, ...VARIANTS[variant] });
      await page.goto(url.href, { waitUntil: 'load' });
      const wait = (fn, timeout = 90_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args)
        .catch(error => { throw new Error(`${error.message}; page errors: ${JSON.stringify(errors.slice(0, 8))}`); });
      await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0, 180_000);
      await page.evaluate(() => window.__opencity.waitForActivation());
      await page.click('#capture');
      await wait(() => document.pointerLockElement && window.__opencityPerf, 30_000);
      const adapter = await page.evaluate(() => {
        const gl = document.querySelector('#game canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      assert.match(adapter, /NVIDIA|AMD|Intel/, 'hardware renderer required, got ' + adapter);
      assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
      const frames = async (count, ms) => {
        const start = await page.evaluate(() => window.__opencity.getFrameCount());
        // 120 s: on a shared desktop the farm runs Chrome at idle priority, and a busy foreground app can stall it for half a minute.
        await wait(target => window.__opencity.getFrameCount() > target, 120_000, start + count);
        if (ms) await delay(ms);
      };
      const capture = async () => {
        await page.evaluate(() => window.__opencityPerf.beginCapture());
        await delay(Number(options.seconds) * 1000);
        return page.evaluate(async () => {
          const data = await window.__opencityPerf.finishCapture();
          const rows = data.samples.filter(row => row.frameMs > 0);
          const pct = (values, p) => { const v = values.filter(x => x != null).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(p * v.length))].toFixed(3) : null; };
          return { frames: rows.length, fps: +(rows.length / (data.elapsedMs / 1000)).toFixed(1),
            frameP50: pct(rows.map(r => r.frameMs), 0.5), frameP95: pct(rows.map(r => r.frameMs), 0.95),
            gpuP50: pct(rows.map(r => r.gpuMs), 0.5), gpuP95: pct(rows.map(r => r.gpuMs), 0.95),
            cpuP50: pct(rows.map(r => Object.values(r.cpuMs ?? {}).reduce((a, b) => a + b, 0)), 0.5),
            calls: pct(rows.map(r => r.renderer.calls), 0.5), triangles: pct(rows.map(r => r.renderer.triangles), 0.5) };
        });
      };
      // --diag: camera-pass triangles and meshes by top-level scene child (instances counted), as scripts/l1-lod-shots.mjs.
      const breakdown = () => page.evaluate(() => {
        const { scene, camera, THREE } = window.__opencity;
        camera.updateMatrixWorld();
        const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        const sphere = new THREE.Sphere(), out = {};
        const visit = (object, bucket) => {
          if (!object.visible) return;
          if ((object.isMesh || object.isInstancedMesh || object.isBatchedMesh) && object.geometry?.attributes.position) {
            const g = object.geometry;
            if (!g.boundingSphere) g.computeBoundingSphere();
            sphere.copy(g.boundingSphere).applyMatrix4(object.matrixWorld);
            if (object.frustumCulled === false || object.isInstancedMesh || object.isBatchedMesh || frustum.intersectsSphere(sphere)) {
              const key = `${bucket}${object.isBatchedMesh ? ' batched' : object.isInstancedMesh ? ' instanced' : ''}${object.castShadow ? ' shadow' : ''}`;
              let tris;
              if (object.isBatchedMesh) tris = object._multiDrawCounts ? object._multiDrawCounts.slice(0, object._multiDrawCount).reduce((a, b) => a + b, 0) / 3 : 0;
              else {
                const count = (g.index ? g.index.count : g.attributes.position.count) / 3;
                tris = Math.min(count, g.drawRange.count === Infinity ? count : g.drawRange.count / 3) * (object.isInstancedMesh ? object.count : 1);
              }
              const entry = out[key] ??= { meshes: 0, triangles: 0 };
              entry.meshes++;
              entry.triangles += Math.round(tris);
            }
          }
          for (const child of object.children) visit(child, bucket);
        };
        scene.children.forEach(child => visit(child, child.name || child.type));
        return out;
      });
      for (const modelId of models) {
        for (const name of bands) {
          // A fresh scenario per band (run() resets the previous one, field cars included).
          const sweep = await page.evaluate(id => window.__opencityTest.run('lod-sweep', { modelId: id }), modelId);
          const [tx, ty, tz] = sweep.target;
          const carX = tx + 1;
          await frames(60, 2500);
          const b = band(tier, name);
          const d = b.at;
          // The camera at eye height d metres down the deck; the player (the LOD observer) 2.5 m to its side, out of frame.
          const place = async (eye, target) => {
            await page.evaluate((tx, ty, tz, d, eye, target) => {
              for (let s = -30; s <= d + 30; s += 30) window.__opencityTest.clearTraffic?.(tx, tz + s, 40);
              window.__opencity.player.teleport({ position: [tx - 2.5, ty + 0.05, tz + d], yaw: Math.PI });
              window.__opencityTest.lookAt(eye, target);
            }, tx, ty, tz, d, eye, target);
            await frames(40, 1600);
            await page.evaluate((tx, tz, d) => { for (let s = -30; s <= d + 30; s += 30) window.__opencityTest.clearTraffic?.(tx, tz + s, 40); }, tx, tz, d);
            await frames(3);
          };
          const stem = `${modelId}-${name}-${variant}`;
          // Zoom: a lens that frames about 3.4 m of the car's height and width at d (the level is chosen by distance, not size).
          await place([tx, ty + 1.65, tz + d], [carX, ty + 0.75, tz]);
          const fov = await page.evaluate(d => {
            const { camera } = window.__opencity;
            const normal = camera.fov;
            camera.fov = 2 * Math.atan(1.7 / d) * 180 / Math.PI;
            camera.updateProjectionMatrix();
            return normal;
          }, d);
          await frames(6, 300);
          const hero = await page.evaluate(id => window.__opencityTest.car(id)?.lod ?? null, sweep.car);
          // --diag: the meshes drawn one per car (not instanced or pooled) within 4 m of the parked car, by name and layout.
          const loose = options.diag ? await page.evaluate(([x, y, z]) => {
            const { scene, THREE } = window.__opencity;
            const at = new THREE.Vector3(x, y, z), p = new THREE.Vector3(), out = [];
            scene.traverseVisible(o => {
              if (!o.isMesh || o.isInstancedMesh || o.isBatchedMesh) return;
              o.getWorldPosition(p);
              if (p.distanceTo(at) > 4) return;
              const g = o.geometry, attrs = Object.entries(g.attributes).map(([n, a]) => `${n}:${a.itemSize}${a.normalized ? 'n' : ''}${(a.array ?? a.data?.array)?.constructor.name.replace('Array', '')}`);
              out.push(`${o.name}|${[o.material].flat().map(m => m.name).join('+')}|${attrs.join(',')}`);
            });
            return out.sort();
          }, [carX, ty, tz]) : undefined;
          await page.screenshot({ path: resolve(dir, `${stem}-zoom.png`) });
          // Rear: the rear quarter of the side the zoom sees (haunch, arch, liner, tail lamp) from 5 m, inside the deck's outer rail
          // (the far side faces the median barrier). Only the camera moves; the player stays where it was, so the car keeps the
          // band's level (recorded as rearLod). The car's yaw is the scenario's 0.6.
          const yaw = 0.6, R = 5;
          const back = [-Math.sin(yaw), -Math.cos(yaw)], near = [-Math.cos(yaw), Math.sin(yaw)];
          const look = [back[0] + 0.9 * near[0], back[1] + 0.9 * near[1]], len = Math.hypot(...look);
          const aim = [carX + back[0] * 1.2 + near[0] * 0.6, ty + 0.55, tz + back[1] * 1.2 + near[1] * 0.6];
          await page.evaluate((eye, target, R) => {
            const { camera } = window.__opencity;
            window.__opencityTest.lookAt(eye, target);
            camera.fov = 2 * Math.atan(1.35 / R) * 180 / Math.PI;
            camera.updateProjectionMatrix();
          }, [aim[0] + look[0] / len * R, ty + 1.2, aim[2] + look[1] / len * R], aim, R);
          await frames(20, 800);
          const rearLod = await page.evaluate(id => window.__opencityTest.car(id)?.lod ?? null, sweep.car);
          await page.screenshot({ path: resolve(dir, `${stem}-rear.png`) });
          await page.evaluate(fov => { const { camera } = window.__opencity; camera.fov = fov; camera.updateProjectionMatrix(); }, fov);
          // Field: rows of the same model across the deck from b.from to b.to metres from the observer, all facing the camera.
          // The same view is measured first without the field (base) and then with it; the difference is what the field costs,
          // clear of whatever else the city draws in that frame.
          const fieldEye = [tx, ty + 1.65, tz + d], fieldAt = [carX, ty + 0.9, tz + d - (b.from + b.to) / 2];
          await place(fieldEye, fieldAt);
          await frames(30, 1500);
          const base = await capture();
          const baseParts = options.diag ? await breakdown() : null;
          const spots = [];
          for (let r = b.from; r <= b.to; r += Number(options.spacing)) for (const lane of lanes) spots.push([carX + lane, ty + 0.05, tz + d - r]);
          const field = await page.evaluate((spots, modelId) => spots.map(at => window.__opencityTest.spawnCar(at, { modelId, yaw: 0.5 })), spots, modelId);
          await place(fieldEye, fieldAt);
          await frames(60, 2500);
          const levels = await page.evaluate(ids => ids.map(id => window.__opencityTest.car(id)?.lod ?? null), field);
          await page.screenshot({ path: resolve(dir, `${stem}-field.png`) });
          const perf = await capture();
          const parts = options.diag ? await breakdown() : null;
          const partsDelta = parts && Object.fromEntries(Object.keys({ ...parts, ...baseParts }).map(key => [key,
            { meshes: (parts[key]?.meshes ?? 0) - (baseParts[key]?.meshes ?? 0), triangles: (parts[key]?.triangles ?? 0) - (baseParts[key]?.triangles ?? 0) }])
            .filter(([, v]) => v.meshes || v.triangles));
          const delta = Object.fromEntries(['calls', 'triangles', 'gpuP50', 'frameP50', 'cpuP50']
            .map(key => [key, perf[key] == null || base[key] == null ? null : +(perf[key] - base[key]).toFixed(3)]));
          const counts = levels.reduce((out, level) => ({ ...out, [level]: (out[level] ?? 0) + 1 }), {});
          const row = { tier, variant, modelId, band: name, distance: +d.toFixed(1), heroLod: hero, rearLod, ...(loose ? { loose } : {}), field: field.length, fieldLods: counts, ...perf, base, delta, ...(partsDelta ? { partsDelta } : {}) };
          rows.push(row);
          console.log(JSON.stringify(row));
          await page.evaluate(() => window.__opencityTest.clearLookAt());
        }
      }
      if (errors.length) console.warn(tier, variant, 'page errors', errors.slice(0, 8));
      if (gpuFault(errors)) throw new Error(`GPU fault on the ${variant} page: ${errors.find(e => gpuFault([e])).split('\n')[0]}`);
      rows.push({ tier, variant, adapter, attempt, loaded: [...new Set(loaded)].sort(), errors: errors.slice(0, 12) });
      await page.close();
      break;
      } catch (error) {
        await page?.close().catch(() => {});
        rows.length = mark;
        if (attempt >= 3) throw error;
        console.warn(tier, variant, `attempt ${attempt} failed, retrying on a fresh page:`, error.message.split('\n')[0]);
      }
    }
    await writeFile(resolve(outDir, `${tier.toLowerCase()}.json`), JSON.stringify({ label: options.label, tier, order, rows }, null, 2) + '\n');
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  await server?.close();
  if (options.clean) await rm(dist, { recursive: true, force: true });
  release();
}
console.log('wrote', outDir, 'in', Math.round((Date.now() - started) / 1000), 's');
exitWith(failed ? 1 : 0);
