// R7-8 farm gate: the key behaviours in BOTH worlds, driven by named anchors and real input.
//   node scripts/gpu-run.mjs --lane=r7-8 -- npx vite build '&&' node scripts/gate-smoke.mjs --world=both --out=test-results/gate
//   --world=legacy|real|both   (default both: legacy first, one browser, a fresh page per world)
//   --parts=boot,walk,drive,shop,bus,wanted,swim,memory   (default all eight)
//   --tier=MEDIUM --hour=14 --dist=dist --existing-dist
// Parts (each a check per world, pass or fail, with a chase-camera screenshot):
//   boot    the page loads, the renderer is a hardware GPU, the world answers to its name, the anchors are there, no errors yet
//   walk    stand at the spawn anchor, click in, hold Shift+W, the player moves
//   drive   put a car on the mid-rise lane anchor, get in with F, hold W, the car reaches speed and covers ground
//   shop    stand at the market door, walk in with W until the shop prompt, open with J, buy the first thing, cash falls
//   bus     go to the soonest bus stop (its anchor), wait for a bus, F boards, the ride moves the player, F gets off
//   wanted  raise two stars, police units come, clear the stars
//   swim    walk off the beach anchor into the sea: wade, then swim; then stand on the swim-bay anchor and swim
//   memory  after the other parts: JS heap (after a full GC) and renderer.info.memory.textures within the tier's ceilings
//           (scripts/lib/memory-budget.mjs, MEM-1). Over a ceiling the gate fails.
// No coordinates here: every place is an anchor name (src/game/city/anchors.js). Exit 0 only when every check passed.
import { slotPort } from './lib/slot-port.mjs';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { build, preview } from 'vite';
import { chromeArgs, requireGpu } from './lib/chrome-args.mjs';
import { measureMemory, memoryBudget, overBudget } from './lib/memory-budget.mjs';
import './lib/polling-floor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  world: { type: 'string', default: 'both' }, parts: { type: 'string', default: 'boot,walk,drive,shop,bus,wanted,swim,memory' },
  tier: { type: 'string', default: 'MEDIUM' }, hour: { type: 'string', default: '14' }, dist: { type: 'string', default: 'dist' },
  'existing-dist': { type: 'boolean' }, port: { type: 'string', default: String(slotPort(5787)) }, out: { type: 'string', default: 'test-results/gate' },
  'bus-wait': { type: 'string', default: '240' },
} }).values;
const worlds = options.world === 'both' ? ['legacy', 'real'] : [options.world];
const parts = new Set(options.parts.split(','));
const out = resolve(root, options.out);
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
requireGpu('The farm gate');

const report = { tier: options.tier, hour: Number(options.hour), checks: [], errors: [] };
let server, browser;

async function runWorld(world) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  const wait = (fn, timeout = 30_000, ...args) => page.waitForFunction(fn, { timeout, polling: 100 }, ...args);
  const T = (method, ...args) => page.evaluate((m, a) => window.__opencityTest[m](...a), method, args);
  const frames = async n => { const f = await page.evaluate(() => window.__opencity.getFrameCount()); await wait((f, n) => window.__opencity.getFrameCount() >= f + n, 30_000, f, n); };
  const goto = async (name, extra) => { const found = await page.evaluate((n, o) => window.__opencityTest.goto(n, o), name, extra); await frames(8); return found; };
  const pose = () => page.evaluate(() => window.__opencityTest.player());
  const shot = async name => { await delay(300); await page.screenshot({ path: resolve(out, `${world}-${name}.png`) }); };
  const lock = async () => { if (!await page.evaluate(() => Boolean(document.pointerLockElement))) { await page.click('#capture'); await wait(() => document.pointerLockElement, 10_000); } };
  const hold = async (code, until, timeout = 12_000, ...args) => {
    await page.keyboard.down(code);
    try { await wait(until, timeout, ...args); } finally { await page.keyboard.up(code); }
  };
  const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  /** A failed check must not take the next one down with it: if the player is still on a bus, ride (skip) to the next stop and get off. */
  async function alight() {
    if (!await page.evaluate(() => Boolean(window.__opencityTest.transit.stats().riding))) return;
    await page.keyboard.press('KeyE');
    await wait(() => /get off/.test(document.querySelector('.transit-hud')?.innerText ?? ''), 60_000);
    await page.keyboard.press('KeyF');
    await wait(() => !window.__opencityTest.transit.stats().riding, 20_000);
  }
  async function check(name, run) {
    const started = Date.now();
    const row = { world, name, ok: false, ms: 0 };
    try { row.detail = (await run()) ?? null; row.ok = true; console.log(`PASS ${world} ${name}`); }
    catch (error) { row.error = String(error.message ?? error).slice(0, 400); console.error(`FAIL ${world} ${name}: ${row.error}`); await shot(`FAIL-${name}`).catch(() => {}); await alight().catch(() => {}); }
    row.ms = Date.now() - started;
    report.checks.push(row);
    return row.ok;
  }
  const must = (condition, message) => { if (!condition) throw new Error(message); };

  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', debug: '1', world, quality: options.tier, hour: options.hour, daySeconds: '1e15', tips: 'off' });
  await page.goto(url.href, { waitUntil: 'load' });

  if (parts.has('boot')) await check('boot', async () => {
    await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled, 240_000);
    await page.evaluate(() => window.__opencity.waitForActivation());
    const renderer = await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); const i = gl?.getExtension('WEBGL_debug_renderer_info'); return i ? gl.getParameter(i.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
    must(!/SwiftShader|llvmpipe|Software|Basic Render/i.test(renderer), `software renderer: ${renderer}`);
    const named = await page.evaluate(() => window.__opencityTest.world);
    must(named === world, `world is ${named}`);
    const anchors = await T('anchors');
    must(Object.keys(anchors).length >= 60, `only ${Object.keys(anchors).length} anchors`);
    for (const name of ['spawn', 'plaza-market', 'shop-market-door', 'bus-stop-1', 'quay', 'beach', 'swim-bay', 'viewpoint-high']) must(anchors[name], `anchor ${name} missing`);
    must(errors.length === 0, `errors at boot: ${errors.slice(0, 3).join(' | ')}`);
    await shot('boot');
    return { renderer, anchors: Object.keys(anchors).length };
  });
  else await wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 30 && !document.getElementById('capture').disabled, 240_000);
  await page.evaluate(() => window.__opencity.waitForActivation());
  await page.mouse.move(640, 400);

  if (parts.has('walk')) await check('walk', async () => {
    await goto('spawn');
    await lock();
    const start = (await pose()).position;
    await page.keyboard.down('ShiftLeft');
    await hold('KeyW', () => false, 1800).catch(() => {});
    await page.keyboard.up('ShiftLeft');
    await delay(300);
    const moved = flat(start, (await pose()).position);
    await shot('walk');
    must(moved > 2, `moved ${moved.toFixed(2)} m`);
    return { moved: +moved.toFixed(1) };
  });

  const leaveCar = async () => {
    const id = (await pose()).car;
    if (!id) return;
    await page.keyboard.down('KeyS');
    await wait(id => Math.abs(window.__opencityTest.car(id)?.speed ?? 0) < 0.3, 15_000, id).catch(() => {});
    await page.keyboard.up('KeyS');
    for (let attempt = 0; attempt < 5 && (await pose()).car; attempt++) { await page.keyboard.press('KeyF'); await delay(1200); }
    await wait(() => window.__opencityTest.player().car === null && !window.__opencityTest.player().transfer, 8000).catch(() => {});
  };

  if (parts.has('drive')) await check('drive', async () => {
    const id = await page.evaluate(() => window.__opencityTest.carAt('drive-midrise', { modelId: 'mote_hatch' }));
    await frames(20);
    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), id);
    await lock();
    await page.keyboard.press('KeyF');
    await wait(id => window.__opencityTest.player().car === id, 8000, id);
    await delay(600);
    const start = (await T('car', id)).position;
    let top = 0;
    await page.keyboard.down('KeyW');
    try {
      for (let i = 0; i < 24; i++) { await delay(250); top = Math.max(top, Math.abs((await T('car', id)).speed)); }
    } finally { await page.keyboard.up('KeyW'); }
    const end = (await T('car', id)).position;
    await shot('drive');
    const covered = flat(start, end);
    must(top > 3, `top speed ${top.toFixed(1)} m/s`);
    must(covered > 6, `covered ${covered.toFixed(1)} m`);
    await leaveCar();
    return { top: +top.toFixed(1), covered: +covered.toFixed(1) };
  });

  if (parts.has('shop')) await check('shop buy', async () => {
    await leaveCar();
    await page.evaluate(() => window.__opencityTest.moneyFixture.grantCash(500));
    await page.evaluate(() => window.__opencityTest.moneyFixture.hurt(30));
    const found = await goto('shop-market-door', { dz: 0 });
    // R7-8b: which shop is this? The anchor's ref is the world's own slot id, and the position says which layout it is in (legacy plaza block vs the real plaza row).
    const standing = (await pose()).position.map(v => +v.toFixed(1));
    await lock();
    const before = await page.evaluate(() => window.__opencity.economy.cash);
    await hold('KeyW', () => document.querySelector('.wallet-prompt')?.textContent.trim(), 14_000).catch(() => {});
    const prompt = await page.$eval('.wallet-prompt', n => n.textContent.trim()).catch(() => '');
    await shot('shop-prompt');
    must(prompt, `no shop prompt at ${found.ref}`);
    await page.keyboard.press('KeyJ');
    await wait(() => document.querySelector('dialog[open]'), 8000);
    await delay(700);
    const dump = await page.evaluate(() => [...document.querySelectorAll('dialog[open] button')].map(b => `${b.disabled ? '!' : ''}${b.textContent.trim().slice(0, 30)}`).join(' | '));
    const bought = await page.evaluate(() => {
      const d = document.querySelector('dialog[open]');
      const b = [...d.querySelectorAll('button')].find(x => !x.disabled && x.dataset.command && !/^(leave|close|back|tab)/i.test(x.textContent.trim()));
      if (!b) return null;
      const label = b.textContent.trim().slice(0, 40);
      b.click();
      return label;
    });
    await delay(800);
    await shot('shop-bought');
    const after = await page.evaluate(() => window.__opencity.economy.cash);
    await page.evaluate(() => { const d = document.querySelector('dialog[open]'); [...(d?.querySelectorAll('button') ?? [])].find(x => /leave|close|back/i.test(x.textContent))?.click(); });
    await delay(400);
    must(bought, `nothing to buy in the dialog: ${dump}`);
    must(after < before, `cash did not fall (${before} -> ${after})`);
    return { prompt, ref: found.ref, at: standing, bought, spent: before - after };
  });

  if (parts.has('bus')) await check('bus', async () => {
    await lock().catch(() => {});
    const t0 = Date.now(), lap = () => +((Date.now() - t0) / 1000).toFixed(1);
    const soon = await page.evaluate(() => window.__opencityTest.transit.soonestStop());
    must(soon?.id, 'no bus stop has a bus due');
    const anchors = await T('anchors');
    const anchor = Object.values(anchors).find(a => a.name.startsWith('bus-stop-') && a.ref === soon.id);
    const stop = await page.evaluate((id, name) => { const t = window.__opencityTest; if (name) t.goto(name); return t.transit.goToStop(id); }, soon.id, anchor?.name ?? null);
    await frames(30);
    await lock().catch(() => {});
    // R7-8b: bring the next bus due here to the stop (the rider's fast travel, so the gate does not wait out the timetable: that was 290 s on legacy)
    const summoned = await page.evaluate(id => window.__opencityTest.transit.summon(id), soon.id);
    await wait(() => window.__opencityTest.transit.boardable(), Number(options['bus-wait']) * 1000);
    const waited = lap();
    await shot('bus-stop');
    const before = (await pose()).position;
    await page.keyboard.press('KeyF');
    await wait(() => window.__opencityTest.transit.stats().riding, 6000);
    // R7-8b: a real ride, no fast travel and no raised limit. The bus dwells at the stop first, so wait for its own departure (run phase 'move'),
    // then it must drive the player at least 40 m along its route while the player stays seated (riding, within a few metres of the bus) with the
    // camera following; a screenshot is kept while it moves, and the ride runs on to the next stop (the get-off prompt) when it gets there in time.
    const sample = () => page.evaluate(() => {
      const t = window.__opencityTest, view = t.transit.busView(), p = t.player().position, cam = window.__opencity.getState().camera.position;
      const riding = t.transit.stats().riding, run = t.transit.debug().runs.find(r => r.id === riding);
      return { riding, phase: run?.phase ?? null, v: run?.v ?? 0, bus: view?.pose ? [view.pose.x, view.pose.y, view.pose.z] : null, player: p, camera: cam,
        hud: document.querySelector('.transit-hud')?.innerText ?? '' };
    });
    const rideStart = Date.now(), secs = () => +((Date.now() - rideStart) / 1000).toFixed(1);
    const samples = [await sample()];
    const step = async () => { await delay(1000); const now = await sample(); samples.push(now); return now; };
    let departedAt = null;
    while (secs() < 90 && departedAt === null) { const now = await step(); if (now.phase === 'move') departedAt = secs(); }
    must(departedAt !== null, `the bus never departed within ${secs()} s (phase ${samples.at(-1).phase})`);
    const first = samples.at(-1);
    let shotTaken = false, travelled = 0, arrived = false;
    while (secs() < departedAt + 120 && !arrived) {
      const now = await step();
      travelled = Math.max(travelled, now.bus && first.bus ? flat(first.bus, now.bus) : 0);
      if (!shotTaken && travelled > 15 && now.phase === 'move') { await shot('bus-riding'); shotTaken = true; }
      if (travelled >= 40 && now.phase === 'dwell' && /get off/.test(now.hud)) arrived = true;
      if (now.phase === 'dwell' && travelled < 40 && secs() > departedAt + 20) break;   // stopped again short of 40 m: report it below
    }
    if (!shotTaken) await shot('bus-riding');
    const during = (await pose()).position;
    const rode = flat(before, during);
    const seated = samples.every(x => x.riding);
    const inBus = Math.max(...samples.map(x => x.bus ? flat(x.player, x.bus) : 99));
    const camFollow = Math.max(...samples.map(x => flat(x.camera, x.player)));
    const camMoved = flat(first.camera, samples.at(-1).camera);
    must(travelled >= 40, `the bus moved ${travelled.toFixed(1)} m in the ${(secs() - departedAt).toFixed(0)} s after it departed`);
    must(seated, 'the player left the bus during the ride');
    must(inBus < 8, `the player was ${inBus.toFixed(1)} m from the bus`);
    must(camFollow < 25 && camMoved > 20, `the camera did not follow: ${camFollow.toFixed(1)} m from the player, moved ${camMoved.toFixed(1)} m`);
    const ridden = { departedAfterS: departedAt, rideS: +(secs() - departedAt).toFixed(1), busM: +travelled.toFixed(1), playerM: +rode.toFixed(1), maxPlayerToBusM: +inBus.toFixed(1),
      maxCameraToPlayerM: +camFollow.toFixed(1), cameraMovedM: +camMoved.toFixed(1), reachedNextStop: arrived, samples: samples.length };
    if (!arrived) await page.keyboard.press('KeyE');   // only when the next stop was not reached in time: the rider's own skip, so the check can get off
    await wait(() => /get off/.test(document.querySelector('.transit-hud')?.innerText ?? ''), 60_000);
    await page.keyboard.press('KeyF');
    await wait(() => !window.__opencityTest.transit.stats().riding, 20_000);
    must(rode > 5, `the ride moved ${rode.toFixed(1)} m`);
    return { stop: stop?.id ?? soon.id, anchor: anchor?.name ?? null, etaS: Math.round(soon.eta), summoned, waitedS: waited, totalS: lap(), rode: +rode.toFixed(1), ridden };
  });

  if (parts.has('wanted')) await check('wanted and chase', async () => {
    await goto('downtown-street');
    await lock().catch(() => {});
    await page.evaluate(() => window.__opencityTest.moneyFixture.wanted(2));
    await wait(() => window.__opencityTest.wanted().stars >= 2, 5000);
    await wait(() => window.__opencityTest.wanted().units > 0, 60_000);
    await delay(3000);
    const state = await page.evaluate(() => { const w = window.__opencityTest.wanted(); return { stars: w.stars, units: w.units }; });
    await shot('wanted-chase');
    await page.evaluate(() => window.__opencityTest.missionFixture.clearWanted());
    await wait(() => window.__opencityTest.wanted().stars === 0, 8000);
    return state;
  });

  if (parts.has('swim')) await check('swim', async () => {
    await goto('beach', { dx: -6 });
    await lock().catch(() => {});
    await page.evaluate(() => window.__opencity.player.teleport({ position: window.__opencityTest.anchor('beach', { dx: -6 }).position, yaw: Math.PI / 2 }));
    await frames(20);
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyW');
    let waded = false, swam = false; const trace = new Set();
    const started = Date.now();
    try {
      while (Date.now() - started < 45_000 && !swam) {
        await delay(200);
        const mode = (await page.evaluate(() => window.__opencity.water.inspect())).player?.mode;
        trace.add(mode);
        if (mode === 'wading') waded = true;
        if (mode === 'swimming') swam = true;
      }
    } finally { await page.keyboard.up('KeyW'); await page.keyboard.up('ShiftLeft'); }
    await delay(800);
    await shot('swim-beach');
    const at = (await pose()).position.map(v => Math.round(v));
    must(waded, `never waded off the beach: ${[...trace]} at ${at}`);
    // The real world's shelf is long and shallow (still wading 50 m out), so only the swim-bay anchor must show swimming there.
    if (world === 'legacy') must(swam, `never swam off the beach: ${[...trace]} at ${at}`);
    // R7-8b: the real swim is proven on the swim-bay anchor (the beach shelf is long and shallow, wading for 50 m): stand in the water, press W with real input and
    // the avatar must be swimming (not wading), still swimming a few seconds later, and have moved through the water with its own strokes.
    const bay = await goto('swim-bay');
    await delay(1200);
    const inspect = async () => (await page.evaluate(() => window.__opencity.water.inspect())).player;
    const entry = await inspect();
    const from = (await pose()).position;
    await page.keyboard.down('KeyW');
    let strokes = null;
    try { await delay(3500); strokes = await inspect(); } finally { await page.keyboard.up('KeyW'); }
    const to = (await pose()).position;
    await shot('swim-bay');
    const swum = flat(from, to);
    must(['swimming', 'diving'].includes(entry?.mode), `on the swim-bay anchor the mode is ${entry?.mode} (depth at feet ${entry?.depthAtFeet})`);
    must(['swimming', 'diving'].includes(strokes?.mode), `after W the mode is ${strokes?.mode}`);
    must(swum > 2, `swam ${swum.toFixed(1)} m`);
    swam = true;
    return { waded, swam, mode: strokes.mode, depthAtFeet: entry?.depthAtFeet ?? null, swum: +swum.toFixed(1), bay: bay.position.map(v => +v.toFixed(1)) };
  });

  if (parts.has('memory')) await check('memory', async () => {
    const memory = await measureMemory(page);
    const failures = overBudget(options.tier, memory);
    const detail = { heapMb: Math.round(memory.heapMb), textures: memory.textures, geometries: memory.geometries, budget: memoryBudget(options.tier) };
    console.log(`memory ${world} ${options.tier}: ${JSON.stringify(detail)}`);
    must(!failures.length, `over the ${options.tier} memory budget: ${failures.join('; ')}`);
    return detail;
  });

  if (parts.has('boot')) await check('no page errors', async () => { must(errors.length === 0, errors.slice(0, 3).join(' | ')); });
  report.errors.push(...errors.map(message => `${world}: ${message}`));
  await context.close().catch(() => {});
}

try {
  await mkdir(out, { recursive: true });
  const dist = resolve(root, options.dist);
  if (!options['existing-dist'] && !existsSync(resolve(dist, 'index.html'))) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 600_000, defaultViewport: { width: 1280, height: 800 }, args: chromeArgs({ extra: ['--enable-precise-memory-info'] }) });
  for (const world of worlds) await runWorld(world);
} catch (error) {
  report.fatal = String(error.stack ?? error);
  console.error(report.fatal);
} finally {
  report.passed = !report.fatal && report.checks.length > 0 && report.checks.every(row => row.ok);
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 1)).catch(() => {});
  console.log('\nworld   check              result   ms');
  for (const row of report.checks) console.log(`${row.world.padEnd(7)} ${row.name.padEnd(18)} ${(row.ok ? 'PASS' : 'FAIL').padEnd(8)} ${row.ms}`);
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  process.exit(report.passed ? 0 : 1);
}
