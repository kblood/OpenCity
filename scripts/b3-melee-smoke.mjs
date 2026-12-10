import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { freshPage } from './lib/fresh-page.mjs';
import { capTiers } from './lib/tier-cap.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, yardAt } from './lib/world.mjs';

const root = process.cwd();
const out = resolve(root, process.env.OPENCITY_B3_OUT ?? 'test-results/b3-melee');
const build = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const release = await acquireBuildLock(root);
const report = { checks: [], tiers: {}, errors: [], passed: false };
// Case names only: world-matrix passes --world=<world>, which is not a case and must not filter every case out.
const cases = new Set(process.argv.slice(2).filter(arg => !arg.startsWith('--')));
let server, browser, page;

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 9000 }, ...args);
const read = () => page.evaluate(() => window.__opencity.combat.getState());
const snap = name => page.screenshot({ path: resolve(out, name + '.png') });
const person = id => page.evaluate(id => window.__opencityTest.person(id), id);
async function trigger() {
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
}

const watch = tab => {
  tab.on('pageerror', error => report.errors.push(error.message));
  tab.on('response', response => {
    if (response.status() >= 400) report.errors.push(response.status() + ' ' + response.url());
  });
};
let loads = 0;
async function start(tier, isolated = true) {
  if (loads++) page = await freshPage(browser, page, watch); // one document per tab (docs/GPU_FARM.md, Mint)
  const params = new URLSearchParams({ test: '1', debug: '1', seed: '1704', world: WORLD });
  if (tier) params.set('quality', tier);
  if (isolated) params.set('ambient', 'off');
  await page.goto(new URL('?' + params, server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencity?.getFrameCount() > 0, { timeout: 30_000 });
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.evaluate(() => {
    window.__b3 = [];
    for (const type of ['combat:melee-swing', 'combat:melee-contact', 'combat:pedestrian-hit', 'police:melee',
      'police:on-foot', 'wanted:reported', 'economy:mugging-resolved']) {
      window.__opencity.on(type, detail => window.__b3.push({ ...detail, type }));
    }
  });
  assert.equal((await read()).selected, 'fists');
}

// The fights stand 2 m west and 7.2 m south of `plaza-centre`: in legacy that is the plaza block centre [24, 24] (the same point as
// `fixture-yard`), so nothing moves there. Off `fixture-yard` (the spawn) the real offset landed on the street among kerb-parked
// cars, where a parked car stood between the player and the fixture, so the pistol whip never reached it; the real plaza pavement
// in front of the plaza row is open slab.
const YARD = 'plaza-centre';

async function place(type, yaw = 0, reach = 1.04, spot = { name: YARD, dx: -2, dz: -7.2 }) {
  const player = await yardAt(page, spot);
  const target = [player[0] + Math.sin(yaw) * reach, player[1], player[2] + Math.cos(yaw) * reach];
  const id = await page.evaluate(({ type, player, target, yaw }) => {
    window.__opencity.player.teleport({ position: player, yaw });
    return window.__opencityTest.moneyFixture.person(target, type);
  }, { type, player, target, yaw });
  await wait(id => window.__opencityTest.person(id)?.visible, id);
  await wait(() => window.__opencity.player.getPose().grounded);
  return id;
}

async function captureMelee(name, move, at) {
  await wait((move, at) => {
    const melee = window.__opencity.combat.getState().melee;
    return melee.move === move && melee.elapsed >= at;
  }, move, at);
  await snap(name);
}

// Resolves once the page has drawn `span` ms of frames none longer than 50 ms. The first draw of each people rig LOD with body
// morphs builds its morph texture on the main thread (three.js morph targets: 250-360 ms tasks on the 5090), and a rig drawn
// for the first time right after a load or a fixture spawn stalls input for that long.
const steady = (span = 1000) => page.evaluate(span => new Promise((done, fail) => {
  const give = setTimeout(() => fail(new Error('frames never settled under 50 ms')), 20_000);
  let last = null, since = null;
  const tick = now => {
    if (last !== null && now - last > 50) since = now;
    since ??= now;
    last = now;
    if (now - since >= span) { clearTimeout(give); done(); } else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), span);

async function sideCamera(id, side = 1) {
  await page.evaluate((id, side) => {
    const [x, y, z] = window.__opencity.player.getPose().position;
    const target = window.__opencityTest.person(id).position;
    const dx = target[0] - x, dz = target[2] - z;
    const distance = Math.hypot(dx, dz) || 1;
    const focus = [x + dx / 2, y + .95, z + dz / 2];
    window.__opencityTest.lookAt([
      focus[0] + side * dz / distance * 3.3 - dx * .5,
      y + 1.65,
      focus[2] - side * dx / distance * 3.3 - dz * .5,
    ], focus);
  }, id, side);
}

async function register(name, label, fn) {
  if (cases.size && !cases.has(name)) return;
  console.log('RUN ' + label);
  try {
    await fn();
    report.checks.push(label);
    console.log('PASS ' + label);
  } catch (error) {
    report.errors.push(label + '\n' + error.stack);
    report[name] = { last: await read().catch(() => null), events: await page.evaluate(() => window.__b3).catch(() => null) };
    await snap('failure-' + name).catch(() => {});
    console.error('FAIL ' + label, error.message);
  }
}

try {
  assert.ok(chrome, 'Set CHROME_PATH to Chrome or Edge');
  await mkdir(out, { recursive: true });
  server = await preview({
    root, build: { outDir: build },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_B3_PORT ?? 5597), strictPort: true },
  });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1200, height: 760, deviceScaleFactor: 1 },
  });
  page = await freshPage(browser, null, watch);
  await start();
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  assert.ok(report.renderer && !/swiftshader|llvmpipe|basic render/i.test(report.renderer), report.renderer);
  assert.equal(await page.evaluate(() => window.__opencity.getState().quality), 'MEDIUM');

  for (const [index, tier] of capTiers(['MEDIUM', 'HIGH', 'LOW', 'MINIMAL']).entries()) {
    await register('tiers', tier + ' contact and guard', async () => {
      if (index) await start(tier);
      if (tier === 'MEDIUM') {
        const ids = await page.evaluate(yard => {
          const at = (dx, dz) => window.__opencityTest.anchor(yard, { dx, dz }).position;
          window.__opencity.player.teleport({ position: at(-2, -7.2), yaw: 0 });
          return window.__opencityTest.meleeTargets([at(-2.65, -6), at(-1.35, -6)]);
        }, YARD);
        await wait(ids => ids.every(id => window.__opencityTest.person(id)?.visible), ids);
        await page.mouse.down({ button: 'right' });
        await wait(ids => ids.includes(window.__opencity.combat.getState().melee.target), ids);
        const target = (await read()).melee.target;
        await page.keyboard.press('.');
        await wait(id => window.__opencity.combat.getState().melee.target &&
          window.__opencity.combat.getState().melee.target !== id, target);
        await page.mouse.up({ button: 'right' });
      }
      const id = await place(3, index * .42 - .2);
      await trigger();
      await wait(id => window.__opencityTest.person(id).health < 100, id);
      await page.mouse.down({ button: 'right' });
      await wait(() => window.__opencity.combat.getState().melee.blocking);
      await snap('guard-' + tier.toLowerCase());
      await sideCamera(id, index % 2 ? -1 : 1);
      await delay(190);
      await snap('guard-side-' + tier.toLowerCase());
      await page.mouse.up({ button: 'right' });
      const state = await read();
      assert.equal(state.melee.landed, 1);
      assert.equal((await person(id)).health, 89);
      assert.ok(state.audio.events.some(event => event.key === 'melee-body'));
      report.tiers[tier] = { health: (await person(id)).health, melee: state.melee };
    });
  }

  await register('fight', 'civilian counter, block, sidestep, takedown and get-up', async () => {
    await start('MEDIUM');
    const id = await place(2);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await page.mouse.down({ button: 'right' });
    await wait(() => window.__opencity.combat.getState().melee.blocks > 0);
    await snap('civilian-counter');
    await page.mouse.up({ button: 'right' });
    let avoided = false;
    // The jab opens its contact window 145 ms after the swing event and the sidestep evades from 35 ms,
    // so the sidestep key is dispatched inside the page on the swing event. A round trip from the test
    // process adds enough delay on a loaded GPU host to let the first punch land.
    await page.evaluate(id => {
      window.__b3Dodge = false;
      window.__opencity.on('combat:melee-swing', event => {
        if (!window.__b3Dodge || event.source !== 'pedestrian' || event.id !== id || event.kind === 'dodge') return;
        window.__b3Dodge = false;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Comma', key: ',', bubbles: true }));
      });
    }, id);
    for (let tries = 0; tries < 4 && !avoided; tries++) {
      let before, origin;
      // A civilian stops fighting 13 s after the last punch. Hit them again when that happens so the test
      // measures the sidestep and not how long the earlier waits took.
      for (let attempt = 0; attempt < 3; attempt++) {
        await wait(() => { const melee = window.__opencity.combat.getState().melee; return !melee.move && melee.reaction === 'standing'; });
        if (!(await person(id)).mode.includes('fight')) {
          await trigger();
          await wait(id => window.__opencityTest.person(id).mode.includes('fight'), id);
          await wait(() => { const melee = window.__opencity.combat.getState().melee; return !melee.move && melee.reaction === 'standing'; });
        }
        before = await read();
        origin = await page.evaluate(() => {
          window.__b3Dodge = true;
          return window.__opencity.player.getPose().position;
        });
        try {
          await wait(() => !window.__b3Dodge);
          break;
        } catch (error) {
          if (attempt === 2) throw error;
          await page.evaluate(() => { window.__b3Dodge = false; });
        }
      }
      await delay(440);
      const after = await read();
      const at = await page.evaluate(() => window.__opencity.player.getPose().position);
      avoided = Math.hypot(at[0] - origin[0], at[2] - origin[2]) > .30 && before.health === after.health && before.armor === after.armor;
    }
    await snap('sidestep-fight');
    const stats = (await read()).melee;
    assert.ok(stats.blocks > 0);
    assert.ok(avoided || stats.dodges > 0, 'Sidestep avoided a telegraphed attack');
    report.defense = { avoided, ...stats };

    // Measure the pair with a cowering civilian at a known start distance. The regular above can keep the player staggered.
    await start('MEDIUM');
    const victim = await place(3, 0, .78);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, victim);
    await wait(() => !window.__opencity.combat.getState().melee.move);
    await page.keyboard.press('n');
    await wait(id => window.__opencity.combat.getState().pedestrians.actors.some(actor => actor.id === id && actor.reaction === 'downed'), victim);
    await wait(() => !window.__opencity.combat.getState().melee.move);
    await sideCamera(victim);
    await snap('knockdown');
    const downedHealth = (await person(victim)).health;
    await page.keyboard.press('c');
    await wait(() => window.__opencity.combat.getState().melee.move === 'takedown');
    await wait((id, health) => window.__opencityTest.person(id).health === health - 16, victim, downedHealth);
    await snap('takedown');
    await wait(id => window.__opencity.combat.getState().pedestrians.actors.some(actor => actor.id === id && actor.reaction === 'recovering'), victim);
    await delay(365);
    await snap('get-up');
    await wait(id => window.__opencity.combat.getState().pedestrians.actors.some(actor => actor.id === id && actor.reaction === 'standing'), victim);
  });

  await register('mug', 'punch then demand and collect wallet', async () => {
    await start('MEDIUM');
    const id = await place(3);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await page.keyboard.press('u');
    await wait(() => document.querySelector('.wallet-prompt').textContent === 'Hands up');
    await snap('punch-and-demand');
    await wait(id => window.__b3.some(event => event.type === 'economy:mugging-resolved' && event.id === id && event.outcome === 'pay'), id);
    await page.keyboard.down('w');
    try { await wait(() => window.__opencity.economy.cash === 411); }
    finally { await page.keyboard.up('w'); }
  });

  await register('weapons', 'firearm switch interrupts swing; whip and reload preserve ammo', async () => {
    await start('MEDIUM');
    const id = await place(3);
    // The switch has to reach the game inside the jab's first 145 ms, so the swing waits until the fixture's rig has drawn.
    await steady();
    // The jab opens its contact window 145 ms after its swing event. Seen from the test process (the 100 ms polling floor
    // plus a round trip), the swing is often reported after it has already landed, so the switch key (Digit1, a real
    // keydown on the window as the input layer reads it) is sent inside the page as its own task right after the swing
    // event, as a player pressing 1 mid-swing.
    await page.evaluate(() => {
      window.__b3Switch = null;
      window.__opencity.on('combat:melee-swing', event => {
        if (window.__b3Switch !== null || event.source !== 'player' || event.kind !== 'jab') return;
        window.__b3Switch = { at: performance.now() };
        setTimeout(() => {
          window.__b3Switch.sent = performance.now();
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit1', key: '1', bubbles: true }));
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit1', key: '1', bubbles: true }));
        }, 0);
      });
    });
    await trigger();
    await wait(() => window.__b3Switch?.sent);
    const switched = await page.evaluate(() => window.__b3Switch.sent - window.__b3Switch.at);
    assert.ok(switched < 145, `the switch key went in ${switched.toFixed(0)} ms after the swing, after the jab's contact window opened`);
    await wait(() => window.__opencity.combat.getState().selected !== 'fists');
    await delay(360);
    assert.equal((await read()).melee.landed, 0, 'the interrupted jab never landed');
    assert.equal((await person(id)).health, 100);
    await page.keyboard.press('i');
    await captureMelee('pistol-whip', 'whip', .19);
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    assert.equal((await read()).weapons[0].rounds, 15);
    await wait(() => !window.__opencity.combat.getState().melee.move);
    await page.mouse.down({ button: 'right' });
    await trigger();
    await wait(() => window.__opencity.combat.getState().weapons[0].rounds === 14);
    await page.mouse.up({ button: 'right' });
    await page.keyboard.press('r');
    await wait(() => window.__opencity.combat.getState().weapons[0].reloadAt !== null);
    await page.keyboard.press('i');
    assert.equal((await read()).melee.move, null);
    await wait(() => window.__opencity.combat.getState().weapons[0].rounds === 15);
    assert.equal((await read()).weapons[0].reserve, 29);
  });

  await register('arrest', 'assault witness generates one star; responding police arrest player', async () => {
    await start('MEDIUM', false);
    // The responding patrol car is dispatched through traffic and deploys within 22 m of the scene, so this fight stands on a
    // street's pavement (`downtown-street`, beside the lanes in both worlds). The real plaza-centre lies 37 m from the nearest lane,
    // out of a car's reach: the unit drove round the block for 90 s and never arrived (probe, ?world=real).
    const id = await place(3, 0, 1.04, { name: 'downtown-street' });
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await wait(() => window.__opencityTest.wanted().stars === 1);
    await page.waitForFunction(() => !document.querySelector('.wallet-busted').hidden, { timeout: 55_000 });
    await snap('assault-arrest');
    const events = await page.evaluate(() => window.__b3);
    assert.ok(events.some(event => event.type === 'wanted:reported' && event.heat === 22));
    report.arrest = events;
  });

  await register('police', 'one-star officer strikes a resisting player before arrest', async () => {
    await start('MEDIUM', false);
    const id = await place(3);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await wait(() => window.__opencityTest.wanted().stars === 1);
    await trigger();
    await wait(() => window.__opencity.combat.getState().melee.move === 'jab');
    const officer = await page.evaluate(() => {
      const [x, y, z] = window.__opencity.player.getPose().position;
      return window.__opencityTest.moneyFixture.arrestOfficer({ position: [x + 1.08, y, z], seedHeat: false });
    });
    assert.ok(officer);
    await wait(id => window.__b3.some(event => event.type === 'police:melee' && event.id === id), officer);
    await wait(() => !document.querySelector('.wallet-busted').hidden);
    await snap('police-melee-arrest');
    const state = await read();
    const cash = await page.evaluate(() => window.__opencity.economy.cash);
    assert.ok(state.melee.policeHits > 0);
    assert.equal(cash, 200);
    report.police = { hits: state.melee.policeHits, health: state.health, armor: state.armor, cash };
  });

  await register('police-approach', 'one-star officer approaches from beyond civilian fight range', async () => {
    await start('MEDIUM', false);
    const id = await place(3);
    await trigger();
    await wait(id => window.__opencityTest.person(id).health < 100, id);
    await wait(() => window.__opencityTest.wanted().stars === 1);
    const officer = await page.evaluate(() => {
      const [x, y, z] = window.__opencity.player.getPose().position;
      return window.__opencityTest.moneyFixture.arrestOfficer({ position: [x + 18, y, z], seedHeat: false });
    });
    assert.ok(officer);
    await page.waitForFunction(id => {
      const person = window.__opencityTest.person(id);
      const [x, , z] = window.__opencity.player.getPose().position;
      return person && Math.hypot(person.position[0] - x, person.position[2] - z) < 4;
    }, { timeout: 25_000 }, officer);
    await wait(() => !document.querySelector('.wallet-busted').hidden);
    await snap('police-approach-arrest');
  });

  // a run in which no case ran (a stray argument filtered them all out) proves nothing
  report.passed = report.errors.length === 0 && report.checks.length > 0;
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.errors.push(error.stack);
  if (page) {
    await snap('failure').catch(() => {});
    report.last = await read().catch(() => null);
    report.events = await page.evaluate(() => window.__b3).catch(() => null);
  }
  throw error;
} finally {
  try {
    await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser?.close();
    await server?.close();
  } finally { release(); }
}
