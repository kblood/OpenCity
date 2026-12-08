// L1 LOD evidence: photographs of a car and a person from 25 to 400 m on every tier (the 'lod-sweep' scenario on the Outer
// Reach's long straight), a view down a city street, and player shots driven with real keys (walking, and the chase camera
// of a car being driven), with the render stats and the LOD each subject was drawn with.
//
//   node scripts/l1-lod-shots.mjs --label after                       build test-results/l1/dist-after, then shoot
//   node scripts/l1-lod-shots.mjs --label before --dist test-results/l1/dist-before   an existing build (e.g. master)
//
// Run it through the GPU farm client, one job at a time: node scripts/gpu-run.mjs --lane=l1 --local -- node scripts/l1-lod-shots.mjs ...
// Pictures land in test-results/l1/shots/<label>/<tier>/*.png with shots.json beside them.
import assert from 'node:assert/strict';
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
import { CAR_LOD } from '../src/game/vehicles/parking.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  label: { type: 'string', default: 'after' }, tiers: { type: 'string', default: 'high,medium,low,minimal' },
  distances: { type: 'string', default: '25,50,100,150,250,400' }, dist: { type: 'string' }, params: { type: 'string', default: '' },
  port: { type: 'string', default: '5761' }, hour: { type: 'string', default: '14' }, width: { type: 'string', default: '1920' },
  height: { type: 'string', default: '1080' }, only: { type: 'string', default: 'sweep,street,walk,drive' },
  model: { type: 'string' }, edges: { type: 'boolean' },
} }).values;
assert.match(options.label, /^[a-z0-9-]+$/);
const tiers = options.tiers.toUpperCase().split(',');
const distances = options.distances.split(',').map(Number);
const only = new Set(options.only.split(','));
const outDir = resolve(root, `test-results/l1/shots/${options.label}`);
const dist = resolve(root, options.dist ?? `test-results/l1/dist-${options.label}`);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const release = await acquireBuildLock(root);
const started = Date.now();
let server, browser;
const rows = [];
try {
  if (!options.dist) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  assert.ok(existsSync(resolve(dist, 'index.html')), 'no build at ' + dist);
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    defaultViewport: { width: Number(options.width), height: Number(options.height) }, args: chromeArgs({ extra: ['--use-angle=d3d11'] }) });
  for (const tier of tiers) {
    const dir = resolve(outDir, tier.toLowerCase());
    await mkdir(dir, { recursive: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' || /impostor|LOD/i.test(message.text())) errors.push(`${message.type()}: ${message.text()}`); });
    const url = new URL(server.resolvedUrls.local[0]);
    url.search = new URLSearchParams({ test: '1', debug: '1', seed: '1704', quality: tier, hour: options.hour, daySeconds: '1e15',
      ...Object.fromEntries(new URLSearchParams(options.params)) });
    const booted = Date.now();
    await page.goto(url.href, { waitUntil: 'load' });
    const wait = (fn, timeout = 60_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args)
      .catch(error => { throw new Error(`${error.message}; page errors: ${JSON.stringify(errors.slice(0, 8))}`); });
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 0);
    console.log(tier, 'first frame after', Date.now() - booted, 'ms', JSON.stringify(await page.evaluate(() => performance
      .getEntriesByType('measure').filter(entry => entry.name.startsWith('OpenCity ')).map(entry => [entry.name.slice(9), Math.round(entry.startTime), Math.round(entry.duration)]))));
    await page.evaluate(() => window.__opencity.waitForActivation());
    await page.click('#capture');
    await wait(() => document.pointerLockElement);
    const adapter = await page.evaluate(() => {
      const gl = document.querySelector('#game canvas').getContext('webgl2');
      return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
    });
    assert.match(adapter, /NVIDIA|AMD|Intel/, 'hardware renderer required, got ' + adapter);
    assert.equal(await page.evaluate(() => window.__opencity.getState().quality), tier);
    const frames = async (count, ms) => {
      const start = await page.evaluate(() => window.__opencity.getFrameCount());
      await wait(target => window.__opencity.getFrameCount() > target, 30_000, start + count);
      if (ms) await delay(ms);
    };
    const stats = (ids = {}) => page.evaluate(({ car, person }) => {
      const state = window.__opencity.getState();
      const test = window.__opencityTest;
      return { calls: state.calls, triangles: state.triangles, fps: state.fps, programs: state.memory?.programs,
        textures: state.memory?.textures, geometries: state.memory?.geometries, lod: test.lod?.() ?? null,
        car: car ? test.car(car)?.lod ?? null : undefined, carBlock: car ? test.car(car)?.impostorBlock ?? null : undefined,
        person: person ? (({ rig, impostor, visible }) => ({ rig, impostor, visible }))(test.person(person) ?? {}) : undefined,
        breakdown: breakdown() };
      // Camera-pass triangles and meshes by what they belong to (top-level scene child; skinned meshes as people), so a cost
      // change can be traced to cars, people, buildings and so on. Frustum-tested bounding spheres, instances counted.
      function breakdown() {
        const { scene, camera, THREE } = window.__opencity;
        camera.updateMatrixWorld();
        const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4()
          .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        const sphere = new THREE.Sphere();
        const out = {};
        const visit = (object, bucket) => {
          if (!object.visible) return;
          if ((object.isMesh || object.isInstancedMesh) && object.geometry?.attributes.position) {
            const g = object.geometry;
            if (!g.boundingSphere) g.computeBoundingSphere();
            sphere.copy(g.boundingSphere).applyMatrix4(object.matrixWorld);
            if (object.frustumCulled === false || object.isInstancedMesh || frustum.intersectsSphere(sphere)) {
              const key = object.isSkinnedMesh ? 'skinned' : bucket;
              const count = (g.index ? g.index.count : g.attributes.position.count) / 3;
              const range = Math.min(count, g.drawRange.count === Infinity ? count : g.drawRange.count / 3);
              const instances = object.isInstancedMesh ? object.count : g.isInstancedBufferGeometry ? g.instanceCount ?? 1 : 1;
              const entry = out[key] ??= { meshes: 0, triangles: 0, samples: [] };
              entry.meshes++;
              const label = object.parent?.name || object.name || g.name;
              if (label && entry.samples.length < 4 && !entry.samples.includes(label)) entry.samples.push(label);
              entry.triangles += range * (instances === Infinity ? 1 : instances);
            }
          }
          for (const child of object.children) visit(child, bucket);
        };
        scene.children.forEach((child, i) => visit(child, `${i}:${child.name || child.type}`));
        return Object.fromEntries(Object.entries(out).sort((a, b) => b[1].triangles - a[1].triangles)
          .map(([key, value]) => [key, { ...value, triangles: Math.round(value.triangles) }]));
      }
    }, ids);
    const shoot = async (name, extra = {}) => {
      const file = `${name}.png`;
      await page.screenshot({ path: resolve(dir, file) });
      const row = { tier, shot: name, file, ...extra, ...(await stats(extra.ids)) };
      rows.push(row);
      console.log(tier, name, JSON.stringify({ calls: row.calls, triangles: row.triangles, car: row.car, carBlock: row.carBlock, person: row.person }));
    };

    if (only.has('sweep')) {
      const sweep = await page.evaluate(modelId => window.__opencityTest.run('lod-sweep', modelId ? { modelId } : {}), options.model ?? null);
      const [tx, ty, tz] = sweep.target;
      await frames(60, 2500); // the car and the person settle, the impostor bakes land
      const place = async d => {
        // Camera at eye height d metres down the road, the player (LOD observer) 2.5 m to its side, out of frame.
        await page.evaluate((tx, ty, tz, d) => {
          // An empty stretch of road between the camera and the subject (traffic would drive through the photograph).
          for (let s = 0; s <= d + 30; s += 30) window.__opencityTest.clearTraffic?.(tx, tz + s, 40);
          window.__opencity.player.teleport({ position: [tx - 2.5, ty + 0.05, tz + d], yaw: Math.PI });
          window.__opencityTest.lookAt([tx, ty + 1.65, tz + d], [tx, ty + 0.95, tz]);
        }, tx, ty, tz, d);
        await frames(40, 1600);
        await page.evaluate((tx, tz, d) => { for (let s = 0; s <= d + 30; s += 30) window.__opencityTest.clearTraffic?.(tx, tz + s, 40); }, tx, tz, d);
        await frames(3);
      };
      for (const d of distances) {
        await place(d);
        await shoot(`sweep-${String(d).padStart(3, '0')}`, { distance: d, ids: { car: sweep.car, person: sweep.person } });
      }
      if (options.edges) {
        // Each car switch distance photographed twice at the same spot: arriving from nearer (still the nearer level, held by
        // the hysteresis) and from further (already the further level). The pair is what the switch changes on screen.
        const lod = CAR_LOD[tier];
        for (const [name, edge] of [['lod1', lod.full], ['lod2', lod.lod1], ['impostor', lod.lod2]]) {
          for (const [side, from] of [['near', edge * 0.8], ['far', edge * 1.3]]) {
            await place(from);
            await place(edge);
            await shoot(`edge-${name}-${side}`, { distance: edge, edge: name, side, ids: { car: sweep.car, person: sweep.person } });
          }
        }
      }
      await page.evaluate(() => window.__opencityTest.clearLookAt());
    }

    if (only.has('street')) {
      // Down the x = 0 avenue from the south edge of the grid: kerb parking, sidewalks, traffic and facades to ~290 m.
      await page.evaluate(() => {
        window.__opencityTest.reset();
        window.__opencity.player.teleport({ position: [3.2, 0.2, -140], yaw: 0 });
        window.__opencityTest.lookAt([-1.2, 1.7, -140], [-1.2, 1.4, 60]);
      });
      await frames(90, 4000);
      await shoot('street');
      await page.evaluate(() => window.__opencityTest.clearLookAt());
    }

    if (only.has('walk')) {
      // As the player: walk up a sidewalk with real keys, third-person camera.
      await page.evaluate(() => window.__opencity.player.teleport({ position: [-7.6, 0.2, -120], yaw: 0 }));
      await frames(40, 1500);
      await page.keyboard.down('KeyW');
      await delay(2500);
      await shoot('walk');
      await page.keyboard.up('KeyW');
    }

    if (only.has('drive')) {
      // As the player: get in with F, drive off with W, chase camera.
      const { car } = await page.evaluate(() => window.__opencityTest.run('vehicle', { road: true }));
      await frames(20, 600);
      await page.keyboard.press('KeyF');
      await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 40_000, car);
      await delay(400);
      await page.keyboard.down('KeyW');
      await delay(3500);
      await shoot('drive', { ids: { car } });
      await page.keyboard.up('KeyW');
      await page.keyboard.down('KeyS');
      await delay(1800);
      await page.keyboard.up('KeyS');
      await delay(600);
      await shoot('drive-stopped', { ids: { car } });
    }
    if (errors.length) console.warn(tier, 'page errors', errors.slice(0, 8));
    rows.push({ tier, errors, adapter });
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
  release();
}
await writeFile(resolve(outDir, 'shots.json'), JSON.stringify({ label: options.label, dist, seconds: Math.round((Date.now() - started) / 1000), rows }, null, 2) + '\n');
console.log('wrote', outDir, 'in', Math.round((Date.now() - started) / 1000), 's');
