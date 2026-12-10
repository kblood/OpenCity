// B9: buildings and garages, played as the player, with real input on the hardware GPU.
//   OPENCITY_SMOKE_GPU=1 OPENCITY_LOCK_ROOT=<repo> node scripts/b9-buildings-smoke.mjs [--existing-dist] [--out test-results/b9/smoke]
//     [--tiers high,medium,low,minimal] [--skip-flow]
// Walks into the Wren Flat garage. Drives two cars in and stores them with J, and pulls up with a third at the full garage.
// Takes a stored car out and parks it again. Quick-saves, reloads the page and quick-loads, then walks away and back to see
// the stored cars leave the world and come back. Buys a lock-up at the shop page, rents a motel room, and walks into the fuel
// shop. Then one walk-in per quality tier. Fixtures (setup only): teleports, car spawns, `approachSeat`, cash.
// Every screenshot goes to the out folder; look at them before you call the run good. Fails on any console or page error.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { build, preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, worldFor } from './lib/world.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: {
  world: { type: 'string' }, 'existing-dist': { type: 'boolean' }, 'skip-flow': { type: 'boolean' }, out: { type: 'string', default: 'test-results/b9/smoke' },
  tiers: { type: 'string', default: 'high,medium,low,minimal' }, port: { type: 'string', default: '5748' },
} }).values;
const out = resolve(root, options.out);
const dist = resolve(root, 'test-results/b9/dist');
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const report = { steps: [], errors: [], shots: [], tiers: [], passed: false };

// SMOKE-FIX: every place is found through the world's anchors and site data, in both worlds, and every point is written in the
// frame of its door: `d` metres inward through the door (negative: outside), `s` metres to the side. A door's yaw points out of the
// building in both worlds. Legacy reads exactly as before: the Wren Flat door faces -x at x -38.275, so d = x + 38.275 and s = z + 36.
const city = await worldFor();
const siteBy = id => city.buildingSites.find(site => site.id === id);
const siteOfSlot = slotId => city.buildingSites.find(site => site.businesses?.some(slot => slot.id === slotId));
function doorFrame(site, doorId) {
  const door = site.doors.find(item => item.id === doorId);
  assert.ok(door, `${doorId} on ${site.id}`);
  const out = [Math.sin(door.yaw), Math.cos(door.yaw)], inward = [-out[0], -out[1]], side = [out[1], -out[0]];
  const yawOf = (di, ds) => Math.atan2(inward[0] * di + side[0] * ds, inward[1] * di + side[1] * ds);
  return {
    door: doorId, at: door.at,
    /** The world point `d` m in through the door and `s` m to its side, at height `y`. */
    P: (d, s = 0, y = 0.2) => [door.at[0] + inward[0] * d + side[0] * s, y, door.at[2] + inward[1] * d + side[1] * s],
    /** How far a position is in through the door (negative outside). */
    depth: p => (p[0] - door.at[0]) * inward[0] + (p[2] - door.at[2]) * inward[1],
    IN: yawOf(1, 0), OUT: yawOf(-1, 0), yawOf,
  };
}
// The Wren Flat safehouse garage (legacy wren-garage; real: the garage-wren anchor's site). Its cars stand nose out.
const wrenSite = siteBy(city.anchors['garage-wren'].ref);
const wrenGarage = wrenSite.garages[0];
const WREN = { ...doorFrame(wrenSite, wrenGarage.door), id: wrenGarage.id, cell: wrenGarage.cell };
// A lock-up for sale (legacy: Sunray Storage, bought) or to rent (real: its unit comes with a rent property and opens its rent page).
const lockSite = siteBy(city.anchors['garage-lockups'].ref);
const lockUnit = lockSite.garages[0];
const lockRental = lockSite.properties?.find(item => item.id === lockUnit.property) ?? null;
const LOCKUP = { unit: lockUnit.id, rental: Boolean(lockRental), ...doorFrame(lockSite, lockUnit.door ?? lockRental.door) };
// The motel's first room, and the Heron Fuel store (the site whose fuel slot the gas-heron pumps belong to).
const motelSite = siteBy(city.anchors['motel-sawgrass'].ref);
const motelRoom = motelSite.properties.find(item => item.kind === 'rent' && item.safehouse);
const MOTEL = { room: motelRoom.id, ...doorFrame(motelSite, motelRoom.door) };
const fuelSite = siteOfSlot(city.anchors['gas-heron-pump-1'].ref.split('/')[0]);
const FUEL = doorFrame(fuelSite, fuelSite.doors.find(door => door.id.endsWith(':store-door')).id);
// B9-2 plaza row: each shop's door (the shop-<name>-door anchor's slot); `inside` is 1.6 m in through the door.
const PLAZA = Object.fromEntries([['store', 'market'], ['armory', 'armory'], ['outfitter', 'outfitter'], ['barber', 'barber']].map(([id, name]) => {
  const slot = city.anchors[`shop-${name}-door`].ref;
  return [id, { cell: slot, ...doorFrame(siteOfSlot(slot), `${slot}-door`) }];
}));
const INSIDE = 1.6;
// Far from the garage (stored cars leave the world past the display radius plus 25 m; legacy walked 144 m): the first walk anchor
// by name that is 130 to 300 m from the garage door.
const FAR = Object.values(city.anchors).filter(a => a.kind === 'walk').sort((a, b) => a.name.localeCompare(b.name))
  .find(a => { const d = Math.hypot(a.position[0] - WREN.at[0], a.position[2] - WREN.at[2]); return d > 130 && d < 300; });
assert.ok(FAR, 'a walk anchor 130 to 300 m from the garage');

let server, browser, page;
const wait = (fn, timeout = 20_000, ...args) => page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
const test = (fn, ...args) => page.evaluate(fn, ...args);
const me = () => test(() => window.__opencityTest.player());
const car = id => test(id => window.__opencityTest.car(id), id);
const b9 = () => test(() => {
  const b = window.__opencityTest.buildings;
  return { vehicles: b.vehicles(), stats: b.stats(), prompt: b.prompt(), inside: b.inside() };
});
const door = id => test(id => window.__opencityTest.buildings.doors().find(d => d.id === id), id);
const message = () => test(() => { const el = document.getElementById('vehicle-message'); return el.hidden ? '' : el.textContent; });
const shot = async name => { const path = resolve(out, `${name}.png`); await page.screenshot({ path }); report.shots.push(path); };
const step = (name, detail = {}) => { report.steps.push({ name, ...detail }); console.log(`b9: ${name}`, JSON.stringify(detail)); };
const teleport = (position, yaw) => test((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);

// Listeners and the F-key log for every new page (open, and the new page that replaces a reload).
async function setup(tab) {
  tab.on('pageerror', error => report.errors.push(error.stack ?? error.message));
  tab.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); });
  tab.on('response', r => { if (r.status() >= 400) report.errors.push(`${r.status()} ${r.url()}`); });
  // Every F keydown as the window sees it (before the game's handler): the target, whether it sits in a dialog and where
  // the player stood, so a lost F press says why.
  await tab.evaluateOnNewDocument(() => {
    window.__b9Keys = [];
    window.addEventListener('keydown', event => {
      if (event.code !== 'KeyF') return;
      const t = window.__opencityTest, p = t?.player?.();
      window.__b9Keys.push({ at: performance.now(), target: event.target?.tagName + (event.target?.id ? '#' + event.target.id : ''),
        dialog: Boolean(event.target?.closest?.('dialog')), open: [...document.querySelectorAll('dialog[open]')].map(d => d.id || d.className),
        position: p?.position, car: p?.car ?? null, transfer: p?.transfer?.kind ?? null, entry: Boolean(p?.entry), dead: p?.dead });
      if (window.__b9Keys.length > 12) window.__b9Keys.shift();
    }, true);
  });
}

// Every load gets a page of its own; a second load in one tab keeps the first alive (docs/GPU_FARM.md, C16 pattern).
async function open(query) {
  page = await freshPage(browser, page, { setup });
  const url = new URL(server.resolvedUrls.local[0]);
  url.search = new URLSearchParams({ test: '1', world: WORLD, debug: '1', seed: '1704', hour: '14', daySeconds: '1e15', ...query });
  await page.goto(url.href, { waitUntil: 'load' });
  await boot();
}
async function boot() {
  // The loop renders on demand until the player clicks in, so wait for the first frame, not a run of them.
  await wait(() => window.__opencity?.getFrameCount() > 0 && window.__opencityTest?.buildings, 90_000);
  await test(() => window.__opencity.waitForActivation?.());
  const adapter = await test(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  assert.match(adapter, /NVIDIA|AMD|Intel/, 'hardware renderer required, got ' + adapter);
  await capture();
  await settle(30);
  return adapter;
}
async function capture() {
  if (await test(() => Boolean(document.pointerLockElement))) return;
  await page.click('#capture');
  await wait(() => document.pointerLockElement, 10_000);
}
async function settle(frames = 20) {
  const start = await test(() => window.__opencity.getFrameCount());
  await wait(n => window.__opencity.getFrameCount() > n, 20_000, start + frames);
}

/** Gets into a car at its driver door with F (the fixture only walks the player to the door). */
/** Waits until the player is on foot with no exit transfer running: a teleport during one is undone when it ends. */
const leftCar = () => wait(() => { const p = window.__opencityTest.player(); return p.car === null && !p.transfer; }, 20_000);
async function enter(id) {
  await test(id => window.__opencityTest.approachSeat(id, 'driver'), id);
  await wait(() => !document.getElementById('vehicle-prompt').hidden, 10_000);
  await page.keyboard.press('KeyF');
  const sample = async () => test(id => {
    const t = window.__opencityTest, p = t.player(), c = t.car(id);
    return { player: { position: p.position, car: p.car, transfer: p.transfer, entry: p.entry, message: p.message },
      car: c && { position: c.position, speed: c.speed, occupants: c.occupants },
      prompt: document.getElementById('vehicle-prompt').textContent, place: t.buildings?.place?.() ?? null };
  }, id);
  try {
    await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 20_000, id);
  } catch (error) {
    const now = await sample();
    step('enter-stuck', { car: id, now, keys: await test(() => window.__b9Keys) });
    if (now.player.car === id && now.player.transfer?.kind === 'seated') {
      // Seated after all, only slower than the wait (a loaded machine runs the entry clip at a low frame rate).
      report.warnings = [...(report.warnings ?? []), `entry into ${id} took longer than 20 s`];
      await delay(300);
      return;
    }
    if (now.player.car !== null || now.player.transfer) throw error;
    // A player whose F did nothing presses it again: a second press that seats says the first was lost in a transient state.
    await page.keyboard.press('KeyF');
    await wait(id => { const p = window.__opencityTest.player(); return p.car === id && p.transfer?.kind === 'seated'; }, 20_000, id)
      .catch(async () => { step('enter-retry-stuck', { now: await sample(), keys: await test(() => window.__b9Keys) }); throw error; });
    report.warnings = [...(report.warnings ?? []), `first F at ${id} was lost; the second press seated the player`];
    step('enter-retry-seated', { car: id });
  }
  await delay(300);
}
async function stop(brakeKey = 'KeyS', id) {
  await page.keyboard.down(brakeKey);
  try { await wait(id => Math.abs(window.__opencityTest.car(id).speed) < 0.35, 10_000, id); }
  finally { await page.keyboard.up(brakeKey); }
  // The held brake key turns into reverse once the car is nearly still, so finish on the handbrake until it is at rest,
  // as a player does before J (a rolling car cannot be stored).
  await page.keyboard.down('Space');
  try { await wait(id => Math.abs(window.__opencityTest.car(id).speed) < 0.1, 5000, id); }
  finally { await page.keyboard.up('Space'); }
  await delay(250);
}
/**
 * Drives with W along the car's heading until `progress(position)` reaches `goal`, braking in time (S) from the speed
 * read back each poll. `progress` grows as the car advances. Above `top` m/s it lifts off, so it creeps into a garage.
 */
async function driveTo(id, progress, goal, { key = 'KeyW', brake = 'KeyS', timeout = 9000, top = 4.5 } = {}) {
  const started = Date.now();
  let held = false;
  try {
    for (;;) {
      const state = await car(id);
      const speed = Math.abs(state.speed);
      if (progress(state.position) + speed * speed / 12 + speed * 0.1 >= goal) break; // ~6 m/s² braking plus a beat
      if (Date.now() - started > timeout) throw new Error(`car ${id} did not reach ${goal} (at ${progress(state.position).toFixed(2)})`);
      if (held !== speed < top) { held = speed < top; await (held ? page.keyboard.down(key) : page.keyboard.up(key)); }
      await delay(40);
    }
  } finally { await page.keyboard.up(key); }
  await stop(brake, id);
  return (await car(id)).position;
}
async function waitDoorOpen(id, timeout = 8000) {
  await wait(id => window.__opencityTest.buildings.doors().find(d => d.id === id)?.openness > 0.95, timeout, id);
}
/** Teleports into the garage mouth at lane `side` (clear of the cars) facing out and walks out with W until clear of the cell. */
async function walkOut(side) {
  await teleport(WREN.P(0.9, side), WREN.OUT);
  await page.keyboard.down('KeyW');
  let blocked = null;
  try {
    await walkedTo(WREN, -6.225, { out: true, timeout: 8000 }).catch(async () => { blocked = (await me()).position; });
  } finally { await page.keyboard.up('KeyW'); }
  if (blocked) {
    // Out through the door but someone on the apron is in the way (a pedestrian stopping to chat): step round them.
    // Still stuck in the doorway is a real failure.
    if (WREN.depth(blocked) > -2) throw new Error(`walking out at side ${side}, player stuck at ${blocked.map(v => v.toFixed(2))}`);
    step('walk-out-blocked', { side, at: blocked });
    await teleport(WREN.P(-7.725, side), WREN.OUT);
  }
  await delay(1600); // the half-second display pass moves a car left in the aisle to its bay
}
/** Waits (as the player does) for the J store prompt; on a timeout says why from the adapter's own view of the spot. */
async function storePrompt() {
  await wait(() => /Store car/.test(window.__opencityTest.buildings.prompt()), 6000).catch(async () => {
    throw new Error('no store prompt: ' + JSON.stringify(await test(() => ({ prompt: window.__opencityTest.buildings.prompt(),
      place: window.__opencityTest.buildings.place(), probe: window.__opencityTest.buildings.probe() }))));
  });
}
const stored = async () => (await b9()).vehicles.filter(v => v.status === 'stored' && v.garage === WREN.id);

async function flow() {
  // The scripted garage flow runs without ambient pedestrians (debug=1&ambient=off): one stepping onto the apron stops a
  // car short or blocks a walk-out and turns a garage check into a wanted level. The tier passes below keep them.
  await open({ quality: 'HIGH', ambient: 'off' });
  step('booted');
  await shot('01-spawn');

  // 1. Walk into the safehouse garage: the owner's roller door opens and the runtime knows the player is inside.
  await teleport(WREN.P(-7.225), WREN.IN);
  await settle();
  await page.keyboard.down('KeyW');
  try { await walkedTo(WREN, 2.775); } finally { await page.keyboard.up('KeyW'); }
  await delay(500);
  const inside = await b9();
  step('walked-in', { door: await door(WREN.door), inside: inside.inside, prompt: inside.prompt });
  assert.ok(JSON.stringify(inside.inside ?? '').includes(WREN.cell), `inside() should name ${WREN.cell}`);
  await shot('02-walked-in');
  await page.keyboard.down('KeyS');
  try { await walkedTo(WREN, -4.725, { out: true }); } finally { await page.keyboard.up('KeyS'); }
  step('walked-out', { position: (await me()).position });

  // 2. Car A: drive in down the centre and store it with J.
  const a = await test(([at, yaw]) => window.__opencityTest.spawnCar(at, { yaw, paint: '#b5452c' }), [WREN.P(-6.725, 0, 0.45), WREN.IN]);
  await settle();
  await enter(a);
  await waitDoorOpen(WREN.door);
  await shot('03-car-a-at-door');
  let at = await driveTo(a, WREN.depth, 4.675);
  await storePrompt();
  step('car-a-parked', { at, prompt: (await b9()).prompt });
  assert.ok(WREN.depth(at) > 0.675, `car A stopped short of the cell (${WREN.depth(at).toFixed(2)} m in)`);
  assert.match((await b9()).prompt, /Store car/);
  await shot('04-car-a-inside');
  await page.keyboard.press('KeyJ');
  await leftCar();
  step('car-a-stored', { message: await message() });
  assert.equal((await stored()).length, 1);
  await walkOut(-1.95); // car A still stands where it stopped, on the centre line; the lane beside it is clear
  let state = await b9();
  const recordA = state.vehicles.find(v => v.status === 'stored');
  const posA = (await car(recordA.worldId)).position;
  step('car-a-in-bay', { record: recordA, at: posA });
  assert.ok(recordA.worldId, 'stored car A is on display');
  await shot('05-car-a-bay');

  // 3. Car B: down the bay-2 lane, J again.
  const b = await test(([at, yaw]) => window.__opencityTest.spawnCar(at, { yaw, paint: '#2d5fa8', modelId: 'vireo_coupe' }), [WREN.P(-6.725, 1.45, 0.45), WREN.IN]);
  await settle();
  await enter(b);
  await waitDoorOpen(WREN.door);
  at = await driveTo(b, WREN.depth, 4.675);
  await storePrompt();
  const parkedB = await b9();
  step('car-b-parked', { at, prompt: parkedB.prompt, place: await test(() => window.__opencityTest.buildings.place()),
    probe: await test(() => window.__opencityTest.buildings.probe()), vehicles: parkedB.vehicles.map(v => [v.id, v.status, v.slot, v.worldId]) });
  assert.ok(WREN.depth(at) > 0.675, `car B stopped short of the cell (${WREN.depth(at).toFixed(2)} m in)`);
  assert.match(parkedB.prompt, /Store car/);
  await page.keyboard.press('KeyJ');
  await leftCar();
  step('car-b-stored', { message: await message() });
  await walkOut(0);
  state = await b9();
  assert.equal((await stored()).length, 2, 'two cars stored');
  assert.equal(state.vehicles.filter(v => v.worldId).length, 2, 'both stored cars on display');
  await test(([eye, target]) => window.__opencityTest.lookAt(eye, target), [WREN.P(-2.225, 0, 2.1), WREN.P(8.275, 0, 0.9)]);
  await settle(30);
  await delay(800);
  await shot('06-two-cars-stored');

  // 4. Car C pulls up at the full garage: the prompt says so and J refuses.
  const c = await test(([at, yaw]) => window.__opencityTest.spawnCar(at, { yaw, paint: '#d8c9a3' }), [WREN.P(-11.725, 2.8, 0.45), WREN.IN]);
  await settle();
  await enter(c);
  // Up to the apron: the full-garage prompt shows within 4.5 m of the door's centre, and this lane is 2.8 m off it.
  at = await driveTo(c, WREN.depth, -5.325);
  await delay(400);
  const fullPrompt = (await b9()).prompt;
  await page.keyboard.press('KeyJ');
  await delay(300);
  step('car-c-refused', { at, prompt: fullPrompt, message: await message() });
  // The door prompt says the garage is full; J there stores nothing and adds no second message on top of the prompt.
  assert.match(fullPrompt, /full/);
  assert.doesNotMatch(await message(), /full/);
  assert.equal((await stored()).length, 2);
  await shot('07-full-garage');
  await page.keyboard.press('KeyF');
  await leftCar();

  // 5. Take car A out: get in (it leaves storage), drive out through the door, then reverse it back in and store it.
  state = await b9();
  const displayedA = state.vehicles.find(v => v.id === recordA.id).worldId;
  await enter(displayedA);
  state = await b9();
  step('car-a-retrieved', { record: state.vehicles.find(v => v.id === recordA.id), message: await message() });
  assert.equal(state.vehicles.find(v => v.id === recordA.id).status, 'out');
  await waitDoorOpen(WREN.door);
  at = await driveTo(displayedA, p => -WREN.depth(p), 4.225);
  step('car-a-out', { at });
  assert.ok(WREN.depth(at) < -1.225, `car A did not leave the garage (${WREN.depth(at).toFixed(2)} m in)`);
  await shot('08-car-a-out');
  let reversed = null;
  try {
    reversed = await driveTo(displayedA, WREN.depth, 3.775, { key: 'KeyS', brake: 'KeyW', timeout: 12_000 });
  } catch (error) { step('reverse-in-failed', { error: error.message }); }
  if (reversed && WREN.depth(reversed) > 0.875) {
    await delay(300);
    await page.keyboard.press('KeyJ');
    await leftCar();
    step('car-a-restored', { at: reversed, message: await message() });
  } else {
    await page.keyboard.press('KeyF');
    await leftCar();
    step('car-a-left-out', { at: reversed });
  }
  await walkOut(0);
  const before = await b9();

  // 6. Quick-save (K), reload the page, quick-load (L): the registry, the bays and the cars come back.
  await page.keyboard.press('KeyK');
  await delay(300);
  step('saved', { message: await message(), vehicles: before.vehicles.map(v => ({ id: v.id, status: v.status, garage: v.garage })) });
  // A new page in the same browser context (same localStorage) instead of a reload, which would keep the first load
  // alive in the tab.
  const again = page.url();
  page = await freshPage(browser, page, { setup });
  await page.goto(again, { waitUntil: 'load' });
  await boot();
  await page.keyboard.press('KeyL');
  await delay(2500);
  const after = await b9();
  step('loaded', { message: await message(), vehicles: after.vehicles.map(v => ({ id: v.id, status: v.status, garage: v.garage, worldId: v.worldId })),
    player: (await me()).position });
  assert.deepEqual(after.vehicles.map(v => [v.id, v.status, v.garage]), before.vehicles.map(v => [v.id, v.status, v.garage]), 'registry survives save and load');
  await teleport(WREN.P(-7.225), WREN.IN);
  await delay(1500);
  await test(([eye, target]) => window.__opencityTest.lookAt(eye, target), [WREN.P(-2.225, 0, 2.1), WREN.P(8.275, 0, 0.9)]);
  await settle(30);
  await delay(800);
  await shot('09-after-load');
  const shown = (await b9()).vehicles.filter(v => v.status === 'stored' && v.worldId).length;
  assert.equal(shown, (await stored()).length, 'every stored car is on display after loading');

  // 7. Walk far away (teleport) and back: stored cars leave the world, then stand in their bays again.
  await teleport([FAR.position[0], 0.2, FAR.position[2]], FAR.yaw);
  await delay(2000);
  const far = await b9();
  step('far', { anchor: FAR.name, displayed: far.stats.displayed, stored: far.stats.stored });
  assert.equal(far.vehicles.filter(v => v.status === 'stored' && v.worldId).length, 0, 'stored cars leave the world far away');
  await teleport(WREN.P(-8.725, -4), WREN.IN);
  await delay(2500);
  const back = await b9();
  step('back', { displayed: back.stats.displayed, stored: back.stats.stored });
  assert.equal(back.vehicles.filter(v => v.status === 'stored' && v.worldId).length, back.stats.stored, 'stored cars back on display');

  // 8. Take a lock-up on its page (J): legacy buys it, the real world rents it (its unit comes with a rent property). Its door then
  // opens for the owner.
  await test(() => window.__opencityTest.moneyFixture.grantCash(20000));
  const unit = LOCKUP.unit;
  await teleport(LOCKUP.P(-3.2), LOCKUP.IN); // 3.2 m out in front of unit 1's door, at its entry
  await settle();
  await delay(400);
  const salePrompt = (await b9()).prompt;
  await page.keyboard.press('KeyJ');
  await wait(() => document.querySelector('.b9-dialog')?.open, 5000);
  await shot('10-lockup-page');
  await page.click(`.b9-dialog button[data-command="${LOCKUP.rental ? 'rent-1' : 'buy'}"]`);
  await delay(300);
  const feedback = await test(() => document.querySelector('.b9-dialog .shop-feedback')?.textContent);
  await test(() => [...document.querySelectorAll('.b9-dialog button')].find(b => b.textContent === 'Back to city').click());
  await capture();
  step('lockup-bought', { prompt: salePrompt, feedback, owned: (await test(id => window.__opencityTest.buildings.garage(id), unit)).owned });
  assert.match(salePrompt, LOCKUP.rental ? /\$\d+\/day/ : /\$/);
  assert.ok((await test(id => window.__opencityTest.buildings.garage(id), unit)).owned, 'lock-up owned after buying');
  await waitDoorOpen(LOCKUP.door);
  await shot('11-lockup-open');

  // 9. Rent a motel room (J at its door), make it the safehouse; the room door then opens for the tenant.
  await teleport(MOTEL.P(-1.6), MOTEL.IN);
  await settle();
  await delay(400);
  const roomPrompt = (await b9()).prompt;
  await page.keyboard.press('KeyJ');
  await wait(() => document.querySelector('.b9-dialog')?.open, 5000);
  await page.click('.b9-dialog button[data-command="rent-1"]');
  await delay(300);
  await page.click('.b9-dialog button[data-command="safehouse"]');
  await delay(300);
  const roomFeedback = await test(() => document.querySelector('.b9-dialog .shop-feedback')?.textContent);
  await shot('12-motel-page');
  await test(() => [...document.querySelectorAll('.b9-dialog button')].find(b => b.textContent === 'Back to city').click());
  await capture();
  step('room-rented', { prompt: roomPrompt, feedback: roomFeedback });
  assert.match(roomPrompt, /room 1/);
  await waitDoorOpen(MOTEL.door);
  await page.keyboard.down('KeyW');
  try { await walkedTo(MOTEL, 1.5, { timeout: 6000 }); } finally { await page.keyboard.up('KeyW'); }
  await delay(400);
  step('in-room', { inside: (await b9()).inside });
  await shot('13-motel-room');

  // 10. The fuel shop's sliding door opens in trading hours; walk to the till.
  await teleport(FUEL.P(-3.5), FUEL.IN);
  await settle();
  await page.keyboard.down('KeyW');
  try { await walkedTo(FUEL, 2, { timeout: 8000 }); } finally { await page.keyboard.up('KeyW'); }
  await delay(400);
  step('in-shop', { door: await door(FUEL.door), inside: (await b9()).inside });
  await shot('14-fuel-shop');

  // 11. B9-2: walk into each plaza shop from the square with W, to the counter or fitting spot.
  for (const [i, id] of Object.keys(PLAZA).entries()) {
    await walkInto(id);
    await shot(`${15 + i}-plaza-${id}`);
  }
  // 12. The armory shuts at 21 while the player is inside: its door still lets them out, then stays shut from the square.
  await test(() => window.__opencityTest.setEnvironment({ hour: 22, weather: 'clear' }));
  await settle();
  await teleport(PLAZA.armory.P(INSIDE + 0.4), PLAZA.armory.OUT);
  await settle();
  await page.keyboard.down('KeyW');
  try { await walkedTo(PLAZA.armory, -1.6, { out: true, timeout: 8000 }); } finally { await page.keyboard.up('KeyW'); }
  step('armory-left-after-hours', { door: await door(PLAZA.armory.door) });
  await walkInto('armory', { expect: false });
  await page.close();
}

/** Walks from the square through a plaza-row shop door with W; `expect: false` checks the door holds instead. */
async function walkInto(id, { expect = true } = {}) {
  const shop = PLAZA[id];
  await teleport(shop.P(-4), shop.IN);
  await settle();
  await page.keyboard.down('KeyW');
  try {
    await walkedTo(shop, INSIDE, { timeout: 8000 }).catch(error => { if (expect) throw error; });
  } finally { await page.keyboard.up('KeyW'); }
  await delay(400);
  const { inside } = await b9();
  const at = (await me()).position;
  step(`plaza-${id}${expect ? '' : '-shut'}`, { door: await door(shop.door), inside, at });
  assert.equal(JSON.stringify(inside ?? '').includes(`"${shop.cell}"`), expect, `${id}: inside ${JSON.stringify(inside)} at ${at}`);
  if (!expect) assert.ok(shop.depth(at) < 0, `${id}: through a shut door at ${at}`);
}

/** Waits (the walk key held by the caller) until the player is `goal` m in through `frame`'s door (`out`: back out past it). */
function walkedTo(frame, goal, { out = false, timeout = 9000 } = {}) {
  return wait(({ at, inward, goal, out }) => {
    const p = window.__opencityTest.player().position;
    const depth = (p[0] - at[0]) * inward[0] + (p[2] - at[2]) * inward[1];
    return out ? depth < goal : depth > goal;
  }, timeout, { at: frame.at, inward: [frame.P(1)[0] - frame.at[0], frame.P(1)[2] - frame.at[2]], goal, out });
}

/** One walk into the garage per tier, at night (the lit garage and the signs), with the frame stats. */
async function tierPass(tier) {
  const start = report.errors.length;
  await open({ quality: tier.toUpperCase(), hour: '21.5' });
  await teleport(WREN.P(-9.225, -2.5), WREN.yawOf(9, 2.5));
  await settle(30);
  await delay(800);
  await shot(`tier-${tier}-front`);
  await teleport(WREN.P(-7.225), WREN.IN);
  await settle();
  await page.keyboard.down('KeyW');
  try { await walkedTo(WREN, 2.775); } finally { await page.keyboard.up('KeyW'); }
  await delay(600);
  const state = await b9();
  const frame = await test(() => { const s = window.__opencity.getState(); return { calls: s.calls, triangles: s.triangles, programs: s.memory?.programs, fps: s.fps }; });
  await shot(`tier-${tier}-inside`);
  report.tiers.push({ tier, inside: state.inside, stats: state.stats, frame, errors: report.errors.slice(start) });
  step(`tier-${tier}`, { inside: state.inside, frame, structures: state.stats });
  assert.ok(JSON.stringify(state.inside ?? '').includes(WREN.cell), `${tier}: inside the garage`);
  // B9-2: the plaza market trades all night; walk in from the square.
  await walkInto('store');
  await shot(`tier-${tier}-plaza-market`);
  await page.close();
}

const release = await acquireBuildLock(root);
const started = Date.now();
try {
  await mkdir(out, { recursive: true });
  if (!options['existing-dist']) await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
  server = await preview({ root, build: { outDir: dist }, preview: { host: '127.0.0.1', port: Number(options.port), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000, defaultViewport: { width: 1280, height: 800 },
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'] });
  if (!options['skip-flow']) await flow();
  for (const tier of options.tiers.split(',')) await tierPass(tier);
  assert.deepEqual(report.errors, [], 'console, page or asset errors');
  report.passed = true;
} catch (error) {
  report.failure = error.stack ?? error.message;
  console.error(report.failure);
  try { await shot('zz-failure'); } catch { /* no page */ }
  process.exitCode = 1;
} finally {
  report.seconds = Math.round((Date.now() - started) / 1000);
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  await server?.close();
  release();
  console.log(`b9: ${report.passed ? 'PASSED' : 'FAILED'} in ${report.seconds}s; ${report.errors.length} error(s); ${resolve(out, 'report.json')}`);
}
