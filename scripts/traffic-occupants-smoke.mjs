// Browser sweep: every moving traffic car in view has a visible driver (and its passenger where it has one).
// Seats the player in a car with the real F key, hops the car around the city so traffic is met at many distances and angles, and on
// every sample checks each moving traffic car inside the camera frustum: the view must have drawn its seats (a posed driver or a
// distant proxy) AND a ray from the camera to the driver's head must not be stopped by opaque geometry (opaque far-LOD glass hides
// anything behind it). Needs the Vite dev server (it imports the vehicle catalog by URL).
//   node scripts/traffic-occupants-smoke.mjs [--tiers=MEDIUM,HIGH,LOW,MINIMAL] [--hops=10] [--port=5511] [--shots=dir]
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { createServer } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const tiers = arg('tiers', 'MEDIUM,HIGH,LOW,MINIMAL').split(',');
const hops = Number(arg('hops', '10'));
const glassModes = arg('glass', 'on').split(','); // 'off' reproduces the opaque far-LOD windows (the bug), 'on' is the fix
const port = Number(arg('port', '5511'));
const out = resolve(root, arg('shots', 'test-results/occupants'));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const report = { renderer: hardware ? 'hardware GPU' : 'SwiftShader', tiers: {}, errors: [] };
let server, browser, page, unlock;

const INSTALL = async () => {
  const O = window.__opencity, { THREE } = O;
  const { vehicleModel } = await import('/src/game/vehicles/catalog.js');
  const ray = new THREE.Raycaster(), frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
  const from = new THREE.Vector3(), to = new THREE.Vector3(), direction = new THREE.Vector3(), seat = new THREE.Vector3();
  // A mesh blocks the view of a seated driver unless its material is see-through (transmissive or blended glass).
  const blocks = object => {
    const materials = [].concat(object.material ?? []);
    return materials.length > 0 && object.visible && materials.every(m => !(m.transparent && m.opacity < 0.9) && !(m.transmission > 0));
  };
  window.__occ = {
    sample() {
      const { scene, camera } = O;
      camera.updateMatrixWorld();
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix);
      from.setFromMatrixPosition(camera.matrixWorld);
      const cars = O.life.getState().cars;
      const results = [];
      const targets = [];
      scene.traverseVisible(object => { if (object.isMesh && blocks(object)) targets.push(object); });
      for (const car of cars) {
        if (car.stationary || !car.occupants) continue;
        const model = vehicleModel(car.modelId);
        const [x, y, z] = car.position;
        const distance = Math.hypot(x - from.x, z - from.z);
        if (!frustum.containsPoint(seat.set(x, y + 1, z))) continue;
        const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
        const seats = car.passenger ? [model.driver, model.passenger] : [model.driver];
        const heads = seats.map(s => {
          const [sx, sy, sz] = s.position; // model frame: x right (+x = passenger side), z forward
          return new THREE.Vector3(x + sx * cos + sz * sin, y + sy + 0.55, z - sx * sin + sz * cos);
        });
        // Three rays per seat (head, crown, chest). A seat counts as seen when any ray is clear, or when what is in the way is only
        // the car's own body or interior (a view from above or behind is blocked by the roof in any car). It fails when every ray is
        // stopped by opaque glass: the far-LOD windows that used to hide the driver.
        const seen = heads.map(head => {
          const rays = [0, 0.13, -0.28].map(lift => {
            to.copy(head);
            to.y += lift;
            direction.subVectors(to, from);
            const length = direction.length();
            ray.set(from, direction.normalize());
            ray.far = length;
            // Geometry within a third of a metre of the target is the occupant itself (shoulders, the proxy body), not an obstruction.
            const first = ray.intersectObjects(targets, false).find(hit => hit.distance < length - 0.33);
            if (!first) return { clear: true };
            const name = first.object.name || first.object.parent?.name || first.object.type;
            const material = [].concat(first.object.material ?? [])[0]?.name ?? '';
            return { clear: false, glass: /(^|_)Glass/.test(name) && !/display/i.test(name),
              blocker: `${name}/${material}@${first.distance.toFixed(1)}/${length.toFixed(1)}` };
          });
          const clear = rays.some(r => r.clear);
          return { visible: clear || !rays.every(r => r.glass), clear, blocker: clear ? null : rays[0].blocker };
        });
        results.push({ id: car.id, model: car.modelId, role: car.role, distance: +distance.toFixed(1), speed: +car.speed.toFixed(1), expected: seats.length,
          shown: car.occupants.shown, posed: car.occupants.posed, lod: car.occupants.lod, physics: car.physics, proxy: car.proxy, seen });
      }
      return results;
    },
  };
  return true;
};

async function boot(quality, glass) {
  page?.close().catch(() => {});
  page = await browser.newPage();
  page.setDefaultTimeout(150_000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${port}/?test=1&debug=1&seed=1704&quality=${quality.toLowerCase()}&farGlass=${glass}`);
  const stage = async (name, wait) => wait.catch(async error => {
    await page.screenshot({ path: resolve(out, `boot-fail-${name}.png`) }).catch(() => {});
    throw new Error(`boot ${quality} stuck at ${name}: ${error.message}; page errors: ${JSON.stringify(report.errors.slice(-3))}`);
  });
  await stage('game-start', page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling: 100 }));
  await page.click('#capture');
  await stage('pointer-lock', page.waitForFunction(() => Boolean(document.pointerLockElement), { polling: 100 }));
  await page.evaluate(INSTALL);
}

async function seat() {
  const id = await page.evaluate(() => {
    const T = window.__opencityTest, [x, , z] = T.plaza();
    const id = T.spawnCar([x, 0.05, z - 8], { modelId: 'aster_sedan' });
    T.approachSeat(id, 'driver');
    return id;
  });
  await sleep(300);
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press('KeyF');
    try { await page.waitForFunction(id => window.__opencity.getDriveState().car?.id === id, { timeout: 10_000 }, id); break; }
    catch (error) {
      if (attempt >= 3) throw error;
      await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), id);
      await sleep(500);
    }
  }
  return id;
}

async function main() {
  await mkdir(out, { recursive: true });
  unlock = await acquireBuildLock(root);
  server = await createServer({ root, logLevel: 'warn', server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null } });
  await server.listen();
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 180_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
  let failures = 0;
  try {
    for (const glass of glassModes) for (const tier of tiers) {
      const tag = `${glass === 'on' ? '' : 'glassoff-'}${tier}`;
      await boot(tier, glass);
      await sleep(5000);
      const playerId = await seat();
      const rows = [];
      for (let hop = 0; hop < hops; hop++) {
        // Hop to a different traffic car and sit a few metres behind it, so the camera meets traffic at varied distances.
        const spot = await page.evaluate((playerId, hop) => {
          const cars = window.__opencity.life.getState().cars.filter(c => !c.stationary && c.edge.startsWith('lane:'));
          const car = cars[(hop * 3) % Math.max(1, cars.length)];
          if (!car) return null;
          const back = 8 + (hop % 4) * 5;
          window.__opencityTest.placeCar(playerId, [car.position[0] - Math.sin(car.yaw) * back, 0.06, car.position[2] - Math.cos(car.yaw) * back], car.yaw);
          return car.id;
        }, playerId, hop);
        if (!spot) { await sleep(1500); continue; }
        for (let look = 0; look < 4; look++) {
          await sleep(500);
          rows.push(...(await page.evaluate(() => window.__occ.sample())).map(row => ({ ...row, hop, look })));
        }
        if (hop % 3 === 0) {
          await page.screenshot({ path: resolve(out, `${tag}-hop${hop}-chase.png`) });
          // Orbit view of the car just followed: from the front-left (windscreen and driver window) and the rear-right.
          for (const [name, side] of [['front', 1], ['rear', -1]]) {
            await page.evaluate((id, side, distance) => {
              const car = window.__opencity.life.getState().cars.find(c => c.id === id);
              if (!car) return;
              const [x, y, z] = car.position, fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
              window.__opencityTest.lookAt([x + fx * side * distance + fz * distance * 0.6, y + 1.7, z + fz * side * distance - fx * distance * 0.6], [x, y + 1, z]);
            }, spot, side, 4 + (hop % 3) * 5);
            await sleep(400);
            const view = await page.evaluate(id => {
              const O = window.__opencity, car = O.life.getState().cars.find(c => c.id === id);
              if (!car) return null;
              const eye = O.camera.position;
              return { id, model: car.modelId, role: car.role, stationary: car.stationary, passenger: car.passenger, physics: car.physics, proxy: car.proxy,
                heads: (() => { const m = O.scene.getObjectByName('Distant driver heads'), out = [], v = new O.THREE.Vector3();
                  for (let i = 0; i < (m?.count ?? 0); i++) { m.getMatrixAt(i, new O.THREE.Matrix4().identity()); const mx = new O.THREE.Matrix4(); m.getMatrixAt(i, mx); v.setFromMatrixPosition(mx);
                    if (Math.hypot(v.x - car.position[0], v.z - car.position[2]) < 3) out.push([+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)]); }
                  return { count: m?.count, visible: m?.visible, parent: m?.parent?.type, near: out, car: car.position.map(n => +n.toFixed(2)) }; })(),
                occupants: car.occupants, distance: +Math.hypot(car.position[0] - eye.x, car.position[2] - eye.z).toFixed(1) };
            }, spot);
            console.log(`   orbit ${name} hop${hop}: ${JSON.stringify(view)}`);
            await page.screenshot({ path: resolve(out, `${tag}-hop${hop}-orbit-${name}.png`) });
          }
          await page.evaluate(() => window.__opencityTest.clearLookAt());
        }
      }
      // A car whose model has not loaded yet (lod null) draws nothing, seats included; it must have loaded by the last look of its hop.
      const loaded = new Set(rows.filter(row => row.lod !== null).map(row => `${row.hop}:${row.id}`));
      const pending = row => row.lod === null && loaded.has(`${row.hop}:${row.id}`);
      const stuck = row => row.lod === null && row.look === 3 && !loaded.has(`${row.hop}:${row.id}`);
      const bad = rows.filter(row => stuck(row) || (row.lod !== null && row.shown < row.expected) || (!pending(row) && row.lod !== null && row.seen.some(seen => !seen.visible)));
      const byModel = {};
      for (const row of rows) {
        const entry = byModel[row.model] ??= { samples: 0, notDrawn: 0, hidden: 0, bodyOccluded: 0 };
        entry.samples++;
        if (row.seen.some(seen => seen.visible && !seen.clear)) entry.bodyOccluded++;
        if (row.lod !== null && row.shown < row.expected) entry.notDrawn++;
        else if (row.lod === null) entry.loading = (entry.loading ?? 0) + 1;
        else if (row.seen.some(seen => !seen.visible)) entry.hidden++;
      }
      report.tiers[tag] = { samples: rows.length, bad: bad.length, byModel, examples: bad.slice(0, 12) };
      console.log(`${tag}: ${rows.length} car samples in view, ${bad.length} without a visible driver`, JSON.stringify(byModel));
      for (const row of bad.slice(0, 6)) console.log('   ', JSON.stringify({ ...row, seen: row.seen.map(s => s.blocker ?? 'ok') }));
      failures += bad.length;
      assert.ok(rows.length >= 8, `${tier}: too few cars in view to judge (${rows.length})`);
    }
    assert.deepEqual(report.errors, []);
    assert.equal(failures, 0, `${failures} moving traffic car samples had no visible driver`);
    report.passed = true;
  } catch (error) {
    report.failure = error.stack;
    console.log(`FAIL ${error.message}`);
    process.exitCode = 1;
  } finally {
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 1)).catch(() => {});
    await browser?.close();
    await server?.close();
    unlock?.();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
