// W2 player smoke: every catalog weapon held and photographed, then real keys and mouse for firing, a suppressor, a 4x
// scope, the laser and light, a grenade, a bat swing and a quick save/load of the customised loadout, on every tier.
// Granting weapons and parts is setup (buying them through the store is scripts/w2-store-smoke.mjs); everything the
// player does is page.keyboard / page.mouse. Takes the shared build lock (OPENCITY_LOCK_ROOT) for the whole browser run.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { economyLocations } from '../src/game/economy/locations.js';
import { acquireBuildLock } from './build-lock.mjs';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const out = 'test-results/w2-weapons';
const outDir = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const catalog = JSON.parse(await readFile(new URL('../src/vendor/extensions/weapons/catalog.json', import.meta.url), 'utf8'));
const built = JSON.parse(await readFile(`${outDir}/weapon-assets/validation.json`, 'utf8'));
const SLOT_KEY = { sidearm: 'Digit1', primary: 'Digit2', melee: 'Digit3', throwable: 'Digit3' };
const slotOf = id => catalog.classes[catalog.weapons.find(weapon => weapon.id === id).class].slot;
const weaponIds = catalog.weapons.map(weapon => weapon.id);
const { armory } = economyLocations(generateCity());
const range = [armory[0], armory[1], armory[2] - 4.5];
const release = await acquireBuildLock(process.cwd());
const report = { renderer: null, tiers: [], held: [], checks: [], programs: {}, errors: [] };
let server, browser, page;

try {
  await mkdir(out, { recursive: true });
  server = await preview({ build: { outDir },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5584), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'], defaultViewport: { width: 1280, height: 800 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  // trace=1 exposes the renderer, to tell the weapon's own programs from the rest of the city's.
  const url = new URL('?debug=1&test=1&ambient=off&trace=1', server.resolvedUrls.local[0]);
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 20_000, polling: 30 }, ...args);
  const ready = () => wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2);
  const locked = () => wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  // The game renders on demand, so a quiet scene may submit no frame: wait for `count` frames or 1.5 s, whichever is first.
  const frames = async (count = 2) => {
    const frame = await page.evaluate(() => window.__opencity.getFrameCount());
    await page.waitForFunction((frame, count) => window.__opencity.getFrameCount() >= frame + count,
      { timeout: 1500, polling: 30 }, frame, count).catch(() => {});
  };
  const act = key => page.keyboard.press(key);
  const combat = () => page.evaluate(() => window.__opencity.combat.getState());
  const arsenal = (method, ...args) => page.evaluate((method, args) => {
    const value = window.__opencityTest.arsenal[method];
    return typeof value === 'function' ? value(...args) : value;
  }, method, args);
  // Every linked program, and the programs the held weapon's meshes (with their mounted parts) draw with.
  const programs = () => page.evaluate(() => {
    const { renderer, scene } = window.__opencityTrace;
    const weapon = new Set();
    scene.getObjectByName('Selected weapon')?.traverseVisible(node => {
      if (!node.isMesh) return;
      for (const material of [node.material].flat()) {
        const program = renderer.properties.get(material).currentProgram;
        if (program) weapon.add(program.id);
      }
    });
    return { all: renderer.info.programs.map(program => ({ id: program.id, name: program.name })), weapon: [...weapon] };
  });
  const snap = label => page.screenshot({ path: `${out}/${label}.png` });
  const onFoot = async (position, yaw = 0) => {
    await page.evaluate((position, yaw) => window.__opencity.player.teleport({ position, yaw }), position, yaw);
    await frames(3);
  };

  // Select `id` the way a player does: press its slot key until it comes up (each press cycles the slot).
  // A firearm then comes out through W1's weapon-pose layer: wait until the view shows it and the draw has finished.
  async function select(id) {
    const key = id === null ? 'Digit3' : SLOT_KEY[slotOf(id)];
    for (let press = 0; press < weaponIds.length + 1; press++) {
      if ((await combat()).selected === (id ?? 'fists')) break;
      await act(key);
      await frames(1);
    }
    assert.equal((await combat()).selected, id ?? 'fists', `slot key reached ${id}`);
    if (id) await wait(id => {
      const state = window.__opencity.combat.getState();
      return state.view.held === id && (!state.weaponPose || state.weaponPose.ready);
    }, id);
  }

  async function aim(down) {
    if (down) {
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().aiming);
    } else {
      await page.mouse.up({ button: 'right' });
      await wait(() => !window.__opencity.combat.getState().aiming);
    }
  }

  async function fire() {
    await wait(() => {
      const state = window.__opencity.combat.getState();
      return state.readyToFire && (!state.weaponPose || state.weaponPose.ready);
    });
    const before = (await combat()).shots;
    await page.mouse.down({ button: 'left' });
    await delay(40);
    await page.mouse.up({ button: 'left' });
    await wait(before => window.__opencity.combat.getState().shots > before, before);
    return page.evaluate(() => window.__w2Shots.at(-1));
  }

  // A fixed camera 0.8 m off the weapon's right side (its ejection side), looking at the grip from slightly above.
  async function heldShot(label, { side = .8, ahead = .22, up = .1, look = .2 } = {}) {
    await frames(2);
    const view = await page.evaluate(({ side, ahead, up, look }) => {
      const { scene, THREE, player } = window.__opencity;
      const root = scene.getObjectByName('Selected weapon');
      if (!root?.visible) return null;
      const grip = root.getWorldPosition(new THREE.Vector3());
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
      forward.y = 0;
      if (forward.lengthSq() < 1e-4) forward.set(Math.sin(player.getPose().yaw), 0, Math.cos(player.getPose().yaw));
      forward.normalize();
      const right = new THREE.Vector3(-forward.z, 0, forward.x);
      const eye = grip.clone().addScaledVector(right, side).addScaledVector(forward, ahead);
      eye.y += up;
      const target = grip.clone().addScaledVector(forward, look);
      return { eye: eye.toArray(), target: target.toArray() };
    }, { side, ahead, up, look });
    assert.ok(view, `${label}: the held weapon is drawn`);
    await page.evaluate(({ eye, target }) => window.__opencityTest.lookAt(eye, target), view);
    await frames(3);
    await delay(200);
    await snap(label);
    await page.evaluate(() => window.__opencityTest.clearLookAt());
    await frames(1);
  }

  await page.goto(url.href);
  await ready();
  assert.equal(await page.$eval('#quality', el => el.textContent), 'MEDIUM');
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  if (process.env.OPENCITY_SMOKE_GPU === '1') assert.doesNotMatch(report.renderer, /SwiftShader|llvmpipe|Software|Basic Render/i);
  console.log('Renderer:', report.renderer);
  await page.evaluate(() => {
    const { weather, on } = window.__opencity;
    weather.setDaySeconds(1e9);
    weather.setHour(13.5);
    weather.setWeather('clear');
    window.__w2Shots = [];
    on('combat:shot', shot => window.__w2Shots.push({ weapon: shot.weapon, suppressed: shot.suppressed, kind: shot.kind }));
  });
  await page.click('#capture');
  await locked();
  await onFoot(range, 0);

  // --- Setup: own every catalog weapon (store purchase is covered by the store smoke). Models load and compile off-frame.
  for (const id of weaponIds) await page.evaluate(id => window.__opencityTest.moneyFixture.grantWeapon(id), id);
  const builtCount = weaponIds.filter(id => built.assets?.[id]).length;
  await wait(count => window.__opencity.combat.getState().view.models >= count, builtCount);
  assert.equal(builtCount, weaponIds.length, 'every catalog weapon has a built model');
  report.checks.push(`Granted ${weaponIds.length} weapons; ${builtCount} GLB models loaded into the held view.`);

  // --- Every weapon held, fixed camera (MEDIUM, 13:30, clear).
  for (const id of weaponIds) {
    await select(id);
    await heldShot(`held-${id}`);
    report.held.push(id);
  }
  report.checks.push(`Selected all ${weaponIds.length} weapons with slot keys 1, 2 and 3 and photographed each held.`);
  // Small meshes within 3.5 m of the player (what else is in the held shots).
  report.near = await page.evaluate(() => {
    const { scene, THREE, player } = window.__opencity;
    const at = new THREE.Vector3(...player.getPose().position);
    const box = new THREE.Box3(), size = new THREE.Vector3(), centre = new THREE.Vector3();
    const found = [];
    scene.traverseVisible(node => {
      if (!node.isMesh || node.isInstancedMesh || node.isSkinnedMesh) return;
      box.setFromObject(node);
      box.getSize(size);
      box.getCenter(centre);
      if (centre.distanceTo(at) > 3.5 || size.length() > 6) return;
      const path = [];
      for (let n = node; n && n !== scene; n = n.parent) path.push(n.name || n.type);
      found.push({ path: path.slice(0, 4).join(' < '), size: size.toArray().map(v => +v.toFixed(2)), at: centre.toArray().map(v => +v.toFixed(2)) });
    });
    return { player: at.toArray(), found };
  });

  // --- Attachments: before/after on the Tern, with no new shader programs.
  await select('tern');
  await heldShot('attach-before-tern', { side: 1, ahead: .3 });
  const before = await programs();
  for (const part of ['scope4', 'supp-rifle', 'vgrip', 'light']) {
    assert.ok(await arsenal('addPart', 'tern', part), `add ${part}`);
    assert.ok(await arsenal('mount', 'tern', part), `mount ${part}`);
  }
  for (const finish of await arsenal('finishes', 'tern')) if (finish.id !== 'factory') { await arsenal('addFinish', 'tern', finish.id); await arsenal('setFinish', 'tern', finish.id); break; }
  await heldShot('attach-after-tern', { side: 1, ahead: .3 });
  const after = await programs();
  const known = new Set(before.all.map(program => program.id));
  const linked = after.weapon.filter(id => !known.has(id));
  const elsewhere = after.all.filter(program => !known.has(program.id) && !linked.includes(program.id)).map(program => program.name || program.id);
  report.programs.attach = { before: before.all.length, after: after.all.length, weapon: after.weapon, linked, elsewhere };
  assert.deepEqual(linked, [], 'mounting four parts and a finish linked no new shader program for the weapon');
  report.checks.push(`Mounted scope4, supp-rifle, vgrip and light plus a finish on the Tern: the weapon draws with ${after.weapon.length} `
    + `programs, none new (city total ${before.all.length} → ${after.all.length}${elsewhere.length ? `; new elsewhere: ${elsewhere.join(', ')}` : ''}).`);

  // --- Fire: the bare Kestrel is loud; with the pistol suppressor it is suppressed. Real mouse buttons.
  await select('kestrel');
  const hipFov = await page.evaluate(() => window.__opencity.camera.fov);
  await aim(true);
  // The camera takes the aim FOV on the next rendered frame after the aim state flips.
  await wait(hipFov => window.__opencity.camera.fov < hipFov - 1, hipFov);
  const aimFov = await page.evaluate(() => window.__opencity.camera.fov);
  const loud = await fire();
  assert.equal(loud.suppressed, false);
  await aim(false);
  await arsenal('addPart', 'kestrel', 'supp-pistol');
  await arsenal('mount', 'kestrel', 'supp-pistol');
  await aim(true);
  const quiet = await fire();
  assert.equal(quiet.weapon, 'kestrel');
  assert.equal(quiet.suppressed, true);
  report.checks.push('Kestrel fired loud, then suppressed after mounting supp-pistol (combat:shot.suppressed).');

  // --- Laser: T while aiming switches it on; the beam shows and T switches it off.
  await aim(false);
  await arsenal('addPart', 'kestrel', 'laser');
  await arsenal('mount', 'kestrel', 'laser');
  await aim(true);
  const lights = () => page.evaluate(() => {
    let count = 0;
    window.__opencity.scene.traverse(object => { if (object.isLight) count++; });
    return count;
  });
  const lightCount = await lights();
  await act('t');
  await wait(() => window.__opencity.combat.getState().device && window.__opencity.combat.getState().view.laser);
  await snap('laser-kestrel');
  await act('t');
  await wait(() => !window.__opencity.combat.getState().view.laser);
  await aim(false);
  report.checks.push('Kestrel laser: T while aiming showed the beam and T again hid it.');

  // --- Scope: the Tern's 4x scope narrows the FOV to the 4x field and shows the overlay; the shot is suppressed.
  // Facing up the street (the store counter fills a 4x view); the light is checked facing the store again.
  await onFoot(range, Math.PI);
  await page.evaluate(([x, , z]) => window.__opencityTest.aimAt([x, 1.6, z - 60]), range);
  await select('tern');
  await aim(true);
  await wait(() => window.__opencity.combat.getState().zoom === 4);
  await wait(() => !document.querySelector('#scope-overlay').hidden);
  await frames(3);
  const scopedFov = await page.evaluate(() => window.__opencity.camera.fov);
  const expected = 2 * Math.atan(Math.tan(aimFov * Math.PI / 360) / 4) * 180 / Math.PI;
  assert.ok(Math.abs(scopedFov - expected) < .2, `scoped fov ${scopedFov} ≈ ${expected}`);
  assert.equal(await page.$eval('#crosshair', el => el.hidden), true, 'the crosshair hides behind the scope');
  await snap('scope-tern');
  const scoped = await fire();
  assert.equal(scoped.suppressed, true);
  await aim(false);
  await page.evaluate(() => window.__opencityTest.missionFixture?.clearWanted?.());
  await onFoot(range, 0);
  await aim(true);
  // The flashlight on MEDIUM: one persistent SpotLight, switched by intensity; the light count does not change.
  await act('t');
  await wait(() => window.__opencity.combat.getState().device);
  await frames(2);
  const spot = await page.evaluate(() => window.__opencity.scene.getObjectByName('Weapon light')?.intensity ?? null);
  assert.ok(spot > 0, 'the weapon light is lit');
  assert.equal(await lights(), lightCount, 'switching the light kept the light count');
  await snap('light-tern');
  await act('t');
  await aim(false);
  report.checks.push(`Tern scope4: zoom 4, FOV ${aimFov.toFixed(1)}° → ${scopedFov.toFixed(2)}° (expected ${expected.toFixed(2)}°), overlay shown, crosshair hidden, suppressed shot; light lit with the light count steady at ${lightCount}.`);

  // --- Grenade: 5, aim, click throws; the fuse ends in a detonation and the count drops.
  await onFoot(range, Math.PI);
  await select('pip');
  const grenades = (await combat()).throwables.pip;
  await aim(true);
  // Aim setup: up the empty street, away from the shop front, so the 7 m blast lands well clear of the player.
  await page.evaluate(([x, , z]) => window.__opencityTest.aimAt([x, 3.5, z - 24]), range);
  await frames(2);
  await page.mouse.down({ button: 'left' });
  await delay(40);
  await page.mouse.up({ button: 'left' });
  await wait(() => window.__opencity.combat.getState().thrown.thrown > 0);
  await snap('grenade-flight');
  await wait(() => window.__opencity.combat.getState().thrown.live === 0);
  await aim(false);
  const afterThrow = await combat();
  assert.equal(afterThrow.throwables.pip, grenades - 1);
  assert.equal(afterThrow.dead, false);
  await page.evaluate(() => window.__opencityTest.missionFixture?.clearWanted?.());
  report.checks.push(`Threw a Pip grenade with real input: ${grenades} → ${afterThrow.throwables.pip}, detonated, player unhurt.`);

  // --- Bat: 4 selects it; a left click swings with the bat's move.
  await select('bat');
  const swings = (await combat()).melee.swings;
  await page.mouse.down({ button: 'left' });
  await delay(40);
  await page.mouse.up({ button: 'left' });
  await wait(swings => window.__opencity.combat.getState().melee.swings > swings, swings);
  await delay(120);
  await snap('bat-swing');
  report.checks.push('Bat: slot key 3 then a left click swung (melee swings counter).');

  // --- Quick save, change the build, quick load: the customised loadout comes back.
  await select('tern');
  await act('k');
  await delay(150);
  const saved = await page.evaluate(() => window.__opencityTest.inventory());
  await arsenal('unmount', 'tern', 'optic');
  await arsenal('unmount', 'kestrel', 'muzzle');
  assert.equal((await arsenal('attachments', 'tern')).optic, undefined);
  await act('l');
  await wait(() => window.__opencityTest.arsenal.attachments('tern').optic === 'scope4');
  const loaded = await page.evaluate(() => window.__opencityTest.inventory());
  assert.deepEqual(loaded.loadout, saved.loadout);
  assert.equal((await arsenal('attachments', 'kestrel')).muzzle, 'supp-pistol');
  report.checks.push('K saved, unmounting scope and suppressor changed the build, L restored scope4, supp-pistol and the finish.');

  // --- Every tier: chase-cam aim and a shot with real input; the weapon light exists only on HIGH and MEDIUM.
  for (const tier of ['MEDIUM', 'LOW', 'MINIMAL', 'HIGH']) {
    await wait(tier => document.querySelector('#quality').textContent === tier, tier);
    await onFoot(range, 0);
    await select('tern');
    await aim(true);
    await wait(() => window.__opencity.combat.getState().zoom === 4);
    const shot = await fire();
    assert.equal(shot.weapon, 'tern');
    await aim(false);
    await select('corvid');
    await aim(true);
    await fire();
    await frames(3);
    await snap(`chase-corvid-${tier.toLowerCase()}`);
    await aim(false);
    const flashlight = (await combat()).view.flashlight;
    assert.equal(flashlight, tier === 'HIGH' || tier === 'MEDIUM', `${tier} weapon light`);
    report.tiers.push(tier);
    await act('q');
  }
  report.checks.push('All four tiers: scoped Tern shot and Corvid chase-cam shot with real input; weapon light only on HIGH/MEDIUM.');

  assert.deepEqual(report.errors.filter(message => !/favicon|ERR_ABORTED/.test(message)), []);
} catch (error) {
  report.errors.push(String(error?.stack ?? error));
  if (page) {
    report.failure = await page.evaluate(() => ({ combat: window.__opencity?.combat.getState(),
      inventory: window.__opencityTest?.inventory() })).catch(() => undefined);
    await page.screenshot({ path: out + '/failed.png' }).catch(() => {});
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    try { await browser?.close(); } finally { await server?.close(); }
    await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ ...report, failure: undefined }, null, 2));
  } finally { release(); }
}
