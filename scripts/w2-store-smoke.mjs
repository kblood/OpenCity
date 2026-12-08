// W2 gun store and workbench, driven with real input only: keyboard, mouse and clicks. State is read for assertions and
// never changed through the arsenal. Fixtures are used only to teleport, grant cash, set the clock and set wanted stars.
//   OPENCITY_LOCK_ROOT=C:/Devstuff/GameDev/OpenCity OPENCITY_SMOKE_GPU=1 OPENCITY_SMOKE_PORT=5583 node scripts/w2-store-smoke.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { generateCity } from '../src/game/city/generate.js';
import { economyLocations } from '../src/game/economy/locations.js';
import { acquirePatiently } from './a7f-lock.mjs';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const out = 'test-results/w2-store';
// R7-8: the run no longer rewrites the committed docs/evidence/w2; set OPENCITY_W2_EVIDENCE=docs/evidence/w2 to refresh it on purpose.
const evidence = process.env.OPENCITY_W2_EVIDENCE ?? `${out}/evidence`;
const city = generateCity();
const { armory } = economyLocations(city);
const release = await acquirePatiently(process.env.OPENCITY_LOCK_ROOT ?? process.cwd());
const report = { checks: [], shots: [], errors: [], consoleErrors: [] };
let server, browser, page;

try {
  await mkdir(out, { recursive: true });
  await mkdir(evidence, { recursive: true });
  server = await preview({ build: { outDir: process.env.OPENCITY_SMOKE_BUILD ?? 'dist' },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_SMOKE_PORT ?? 5583), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
    defaultViewport: { width: 1280, height: 800 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
  const url = new URL('?debug=1&test=1', server.resolvedUrls.local[0]);
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 20_000, polling: 30 }, ...args);
  const ready = () => wait(() => window.__opencityTest && window.__opencity?.getFrameCount() > 2);
  const locked = () => wait(() => document.pointerLockElement?.tagName === 'CANVAS');
  const act = key => page.keyboard.press(key);
  const fixture = (method, ...args) => page.evaluate((method, args) => window.__opencityTest[method](...args), method, args);
  const money = (method, ...args) => page.evaluate((method, args) => window.__opencityTest.moneyFixture[method](...args), method, args);
  const cash = async () => (await money('funds')).cash;
  const combatState = () => page.evaluate(() => window.__opencity.combat.getState());
  const onFoot = async (position, yaw = 0) => {
    const frame = await page.evaluate((position, yaw) => {
      const { player, getFrameCount } = window.__opencity;
      player.teleport({ position, yaw });
      return getFrameCount();
    }, position, yaw);
    await wait(frame => window.__opencity.getFrameCount() > frame, frame);
  };
  const shop = '.shop-dialog[open]';
  // Screenshots: PNG for the run, and a JPEG copy in docs/evidence/w2 for the ones worth keeping.
  async function snap(label, { keep = false } = {}) {
    await page.screenshot({ path: `${out}/${label}.png` });
    report.shots.push(`${out}/${label}.png`);
    if (!keep) return;
    await page.screenshot({ path: `${evidence}/w2-store-${label}.jpg`, type: 'jpeg', quality: 86 });
    report.shots.push(`${evidence}/w2-store-${label}.jpg`);
  }
  const click = id => page.click(`${shop} [data-command="${id}"]`);
  const disabled = id => page.$eval(`${shop} [data-command="${id}"]`, node => node.disabled);
  const back = async () => { await page.click(shop + ' > button:last-child'); await locked(); };
  const status = text => wait(text => document.querySelector('.shop-feedback')?.textContent.includes(text), text);
  const openShop = async () => {
    await act('j');
    await wait(() => document.querySelector('.shop-dialog[open] h2')?.textContent === 'Latch & Lead');
  };
  const tab = async name => {
    await click('tab-' + name);
    await wait(name => document.querySelector('.shop-dialog[open] .shop-panel')?.dataset.tab === name, name);
  };
  const rows = () => page.$$eval(`${shop} .shop-panel .shop-offer`, nodes => nodes.map(node => ({
    name: node.querySelector('strong')?.textContent, button: node.querySelector('button')?.textContent,
    command: node.querySelector('button')?.dataset.command, disabled: node.querySelector('button')?.disabled })));
  const benchShown = (id, includes = []) => wait((id, includes) => {
    const stage = document.querySelector('.shop-dialog[open] .bench-stage');
    const canvas = stage?.querySelector('canvas');
    return stage?.dataset.state === 'ready' && stage.dataset.shown?.startsWith(id + '|') &&
      includes.every(part => stage.dataset.shown.includes(part)) && Number(canvas?.dataset.frames) > 0;
  }, id, includes);
  const benchCanvas = () => page.$eval(`${shop} .bench-canvas`, canvas => ({ ...canvas.dataset, url: canvas.toDataURL('image/png') }));
  const bars = () => page.$$eval(`${shop} .bench-bar`, nodes => Object.fromEntries(nodes.map(node => [node.dataset.stat,
    { value: Number(node.querySelector('[role="meter"]').getAttribute('aria-valuenow')), delta: node.querySelector('.delta').dataset.delta,
      color: getComputedStyle(node.querySelector('.delta')).color }])));
  const build = async id => (await fixture('inventory')).loadout.weapons[id];
  const mouseAt = async selector => {
    const box = await (await page.$(selector)).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  async function aim(down) {
    await page.mouse[down ? 'down' : 'up']({ button: 'right' });
  }

  await page.goto(url.href);
  await ready();
  report.renderer = await page.evaluate(() => {
    const gl = document.querySelector('#game canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  assert.doesNotMatch(report.renderer, /SwiftShader|llvmpipe|Software|Basic Render/i);
  console.log('Hardware GPU:', report.renderer);
  await page.click('#capture');
  await locked();
  await page.evaluate(() => {
    window.__shots = [];
    window.__opencity.on('combat:shot', detail => window.__shots.push({ weapon: detail.weapon, suppressed: detail.suppressed }));
  });
  await money('grantCash', 1500);
  const funds = await cash();
  const expectSpent = async spent => assert.equal(await cash(), funds - spent, `cash after spending ${spent}`);

  // 1. Walk to the counter. The prompt names the shop and J opens it.
  await fixture('setEnvironment', { hour: 12 });
  await onFoot([armory[0], armory[1], armory[2] - 4.5]);
  await page.keyboard.down('w');
  try { await wait(z => window.__opencityTest.player().position[2] > z - 2.15 &&
    document.querySelector('.wallet-prompt').textContent.includes('Latch & Lead'), armory[2]); }
  finally { await page.keyboard.up('w'); }
  await snap('armory-counter');
  await openShop();
  assert.match(await page.$eval('.shop-balances', node => node.textContent), /12:\d\d/, 'the header shows the game clock');
  report.checks.push('Walked up to Latch & Lead with W and opened it with J; the header shows the game clock.');

  // 2. The tabs list the catalog by department, with a price or Owned on every row.
  const tabs = await page.$$eval(`${shop} [role="tab"]`, nodes => nodes.map(node => node.textContent));
  assert.deepEqual(tabs, ['Sidearms', 'Long guns', 'Melee', 'Throwables', 'Ammo', 'Workbench']);
  const sidearms = await rows();
  assert.deepEqual(sidearms.map(row => row.command), ['kestrel', 'pipit', 'morrow', 'vesper']);
  assert.equal(sidearms[0].button, 'Owned');
  assert.equal(sidearms[0].disabled, true);
  assert.equal(sidearms[1].button, '$80');
  await snap('tab-sidearms', { keep: true });
  await tab('primary');
  const long = await rows();
  assert.ok(long.length >= 8 && long.some(row => row.command === 'tern' && row.button === '$165'));
  await snap('tab-long-guns', { keep: true });
  await tab('melee');
  assert.ok((await rows()).length >= 10);
  await snap('tab-melee');
  await tab('throwable');
  assert.deepEqual((await rows()).map(row => row.command), ['pip']);
  await snap('tab-throwables');
  report.checks.push('Tabs Sidearms, Long guns, Melee, Throwables, Ammo and Workbench list every catalog weapon once, each with a price or Owned.');

  // 3. Buy the Tern with a loaded magazine, a grenade, and ammunition by box.
  await tab('primary');
  await click('tern');
  await status('Paid $165');
  await expectSpent(165);
  const tern = (await combatState()).weapons.find(weapon => weapon.id === 'tern');
  assert.equal(tern.rounds, 30, 'the Tern comes with a loaded 30-round magazine');
  assert.equal(await page.$eval(`${shop} [data-command="tern"]`, node => node.textContent), 'Owned');
  await tab('throwable');
  await click('pip');
  await status('Paid $120');
  await delay(420);
  await click('pip');
  await status('Paid $60');
  assert.equal((await combatState()).throwables.pip, 2);
  await tab('ammo');
  assert.deepEqual((await rows()).map(row => row.command), ['kestrel-ammo', 'tern-ammo']);
  await click('tern-ammo');
  await status('Paid $45');
  assert.equal((await combatState()).weapons.find(weapon => weapon.id === 'tern').reserve, 60, 'a Tern box is 60 rounds');
  await click('kestrel-ammo');
  await status('Paid $30');
  await delay(420);
  await click('kestrel-ammo');
  await status('Paid $15');
  assert.equal(await disabled('kestrel-ammo'), true, 'a full reserve blocks the pistol box');
  assert.equal((await combatState()).weapons.find(weapon => weapon.id === 'kestrel').reserve, 75);
  await snap('tab-ammo', { keep: true });
  report.checks.push('Bought the Tern ($165, loaded 30-round magazine), two grenades ($120 then $60), a Tern box ($45) and two pistol boxes; the second was a $15 top-up and the full reserve disabled the button.');

  // 4. The workbench: open, orbit, zoom and fit.
  await tab('workbench');
  await benchShown('kestrel');
  await click('bench-tern');
  await benchShown('tern');
  const fitted = await benchCanvas();
  assert.ok(Number(fitted.distance) > 0.3 && Math.abs(Number(fitted.distance) - Number(fitted.fitted)) < 0.002, 'the weapon is fitted to its bounds on open');
  const centre = await mouseAt(shop + ' .bench-canvas');
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 90, centre.y + 24, { steps: 6 });
  await page.mouse.up();
  await wait(yaw => document.querySelector('.bench-canvas').dataset.yaw !== yaw, fitted.yaw);
  const dragged = await benchCanvas();
  assert.notEqual(dragged.yaw, fitted.yaw, 'dragging orbits the preview');
  await page.mouse.wheel({ deltaY: -240 });
  await wait(distance => Number(document.querySelector('.bench-canvas').dataset.distance) < distance, Number(fitted.distance));
  const zoomed = await benchCanvas();
  assert.ok(Number(zoomed.distance) < Number(fitted.distance), 'the wheel zooms in');
  await click('bench-fit');
  await benchShown('tern');
  await wait(() => { const c = document.querySelector('.bench-canvas'); return Math.abs(Number(c.dataset.distance) - Number(c.dataset.fitted)) < 0.002; });
  const refit = await benchCanvas();
  assert.equal(refit.yaw, fitted.yaw);
  const emptyBars = await bars();
  assert.deepEqual(Object.keys(emptyBars), ['damage', 'rate', 'range', 'accuracy', 'control', 'handling', 'mobility', 'capacity']);
  assert.ok(Object.values(emptyBars).every(bar => bar.delta === ''), 'the current build shows no deltas');
  const plainView = (await benchCanvas()).url;
  await snap('workbench-before', { keep: true });
  report.checks.push('Workbench opened on a fitted Tern; a mouse drag orbited it, the wheel zoomed it and Reset view refitted it.');

  // 5. Hovering a part compares it without changing the build; buying mounts it.
  await page.hover(`${shop} [data-command="part-scope4"]`);
  await wait(() => document.querySelector('.bench-caption').textContent.includes('If fitted: Vista 4'));
  const scopeBars = await bars();
  assert.match(scopeBars.accuracy.delta, /^\+\d+$/, 'the scope improves accuracy in green');
  assert.match(scopeBars.handling.delta, /^\u2212\d+$/, 'and slows handling in red');
  assert.notEqual(scopeBars.accuracy.color, scopeBars.handling.color);
  assert.equal(Object.keys((await build('tern')).attachments).length, 0, 'hovering changes nothing');
  await snap('workbench-hover-scope', { keep: true });
  await page.mouse.move(5, 5);
  await wait(() => document.querySelector('.bench-caption').textContent === 'Current build');

  await click('part-supp-rifle');
  await status('Paid $520');
  await benchShown('tern', ['supp-rifle']);
  await delay(450);
  await click('part-scope4');
  await status('Paid $420');
  await benchShown('tern', ['supp-rifle', 'scope4']);
  assert.deepEqual((await build('tern')).attachments, { muzzle: 'supp-rifle', optic: 'scope4' });
  assert.equal(await page.$eval(`${shop} [data-part="scope4"] button`, node => node.textContent), 'Remove');
  await delay(450);
  await click('finish-nitride');
  await status('Paid $90');
  await benchShown('tern', ['nitride']);
  assert.equal((await build('tern')).finish, 'nitride');
  await expectSpent(165 + 120 + 60 + 45 + 30 + 15 + 520 + 420 + 90);
  const builtView = (await benchCanvas()).url;
  assert.notEqual(builtView, plainView, 'the preview shows the suppressor, scope and finish');
  const builtBars = await bars();
  assert.ok(builtBars.accuracy.value > emptyBars.accuracy.value);
  await page.mouse.move(5, 5);
  await snap('workbench-after', { keep: true });
  report.checks.push('Hover showed the 4x scope\'s effect (accuracy up in green, handling down in red) without changing the build. Bought and mounted the suppressor and scope, bought the Black Nitride finish; the preview changed and the cash balance matched.');

  // 6. Leave, equip the Tern with 2, aim: the field of view narrows to 4x. Fire: the shot is suppressed.
  await back();
  await act('2');
  await wait(() => window.__opencity.combat.getState().selected === 'tern');
  await delay(900);
  const fovHip = await page.evaluate(() => window.__opencity.getState().camera.fov);
  await aim(true);
  await wait(() => window.__opencity.combat.getState().zoom === 4);
  await wait(fov => window.__opencity.getState().camera.fov < fov - 8, fovHip);
  const fovAim = await page.evaluate(() => window.__opencity.getState().camera.fov);
  await delay(600);
  await snap('scoped-view', { keep: true });
  const shotsBefore = (await combatState()).shots;
  await page.mouse.down({ button: 'left' });
  await wait(shots => window.__opencity.combat.getState().shots > shots, shotsBefore);
  await page.mouse.up({ button: 'left' });
  const shot = (await page.evaluate(() => window.__shots)).at(-1);
  assert.deepEqual(shot, { weapon: 'tern', suppressed: true });
  await aim(false);
  await wait(() => window.__opencity.combat.getState().zoom === 1);
  assert.ok(fovAim < fovHip, `aimed field of view ${fovAim} is narrower than ${fovHip}`);
  report.checks.push(`Equipped the Tern with 2; right mouse aimed (zoom 4, field of view ${fovHip.toFixed(1)} to ${fovAim.toFixed(1)}); left mouse fired a suppressed shot.`);

  // 7. K saves; remove the scope in the workbench; L loads and the scope is back, with the suppressor and finish.
  await act('k');
  await openShop();
  await tab('workbench');
  await benchShown('kestrel');
  await click('bench-tern');
  await benchShown('tern', ['scope4']);
  await click('part-scope4');
  await status('removed');
  await benchShown('tern', ['supp-rifle']);
  assert.equal((await build('tern')).attachments.optic, undefined);
  await snap('workbench-scope-removed');
  await back();
  await act('l');
  await wait(() => window.__opencityTest.inventory().loadout.weapons.tern?.attachments.optic === 'scope4');
  const loaded = await build('tern');
  assert.deepEqual(loaded.attachments, { muzzle: 'supp-rifle', optic: 'scope4' });
  assert.equal(loaded.finish, 'nitride');
  assert.ok(loaded.parts.includes('scope4') && loaded.finishes.includes('nitride'));
  await delay(900);
  await aim(true);
  await wait(() => window.__opencity.combat.getState().zoom === 4);
  await snap('scoped-after-load');
  await aim(false);
  report.checks.push('K saved, the scope was removed in the workbench, L loaded: the scope, suppressor and Black Nitride finish were mounted again.');

  // 8. Opening hours and wanted stars close the counter. The shots above may have left heat, so clear it before each check.
  const calm = async () => {
    await money('wanted', 0);
    await wait(() => window.__opencityTest.wanted().stars === 0);
  };
  await calm();
  for (const hour of [8.6, 22, 3]) {
    await fixture('setEnvironment', { hour });
    await calm();
    await openShop();
    const closed = await page.$eval(`${shop} .shop-closed`, node => node.textContent);
    assert.match(closed, /closed/);
    assert.match(closed, /09:00/);
    assert.equal(await page.$(`${shop} [role="tab"]`), null, `no counter at ${hour}`);
    if (hour === 22) await snap('closed-night', { keep: true });
    await back();
  }
  await fixture('setEnvironment', { hour: 9.02 });
  await calm();
  await openShop();
  assert.ok(await page.$(`${shop} [role="tab"]`), 'open at 09:00');
  await back();
  await fixture('setEnvironment', { hour: 20.9 });
  await calm();
  await openShop();
  assert.ok(await page.$(`${shop} [role="tab"]`), 'open until 21:00');
  await tab('ammo');
  // The clock passes closing time while the dialog is open: the next action is refused and the counter closes.
  await fixture('setEnvironment', { hour: 21.4 });
  await click('tab-primary');
  await wait(() => document.querySelector('.shop-dialog[open] .shop-closed'));
  await expectSpent(165 + 120 + 60 + 45 + 30 + 15 + 520 + 420 + 90);
  await back();
  await fixture('setEnvironment', { hour: 12 });
  report.checks.push('Closed before 09:00 and from 21:00 (message names 09:00), open at 09:02 and 20:54, and closed mid-dialog when the clock passed 21:00.');

  await money('wanted', 1, { x: armory[0] + 29, y: armory[1], z: armory[2] });
  assert.equal((await fixture('wanted')).stars, 1);
  await openShop();
  assert.match(await page.$eval(`${shop} .shop-closed`, node => node.textContent), /wanted/);
  assert.equal(await page.$(`${shop} [role="tab"]`), null);
  await snap('closed-wanted', { keep: true });
  await back();
  await money('wanted', 0);
  await wait(() => window.__opencityTest.wanted().stars === 0);
  await openShop();
  assert.ok(await page.$(`${shop} [role="tab"]`), 'open again once the stars are gone');
  await back();
  report.checks.push('One wanted star closed the counter; clearing it reopened it.');

  // 9. Keyboard: Escape leaves, arrow keys move between tabs.
  await openShop();
  await page.focus(`${shop} [data-command="tab-sidearm"]`);
  await act('ArrowRight');
  await wait(() => document.querySelector('.shop-dialog[open] .shop-panel')?.dataset.tab === 'primary');
  await act('End');
  await wait(() => document.querySelector('.shop-dialog[open] .shop-panel')?.dataset.tab === 'workbench');
  await benchShown('kestrel');
  const contexts = await page.evaluate(() => document.querySelectorAll('.shop-dialog canvas').length);
  assert.equal(contexts, 1);
  await act('Escape');
  await wait(() => !document.querySelector('.shop-dialog[open]'));
  assert.equal(await page.evaluate(() => document.querySelectorAll('.shop-dialog canvas').length), 0, 'the preview is disposed with the dialog');
  await locked();
  report.checks.push('Arrow keys and End moved between tabs, and Escape closed the shop and disposed the preview canvas.');

  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  if (page) {
    report.last = await page.evaluate(() => ({
      modal: document.querySelector('dialog[open]')?.innerText, prompt: document.querySelector('.wallet-prompt')?.textContent,
      player: window.__opencityTest?.player().position,
    })).catch(() => undefined);
    await page.screenshot({ path: out + '/failed.png' }).catch(() => {});
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    try { await browser?.close(); } finally { await server?.close(); }
    await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally { release(); }
}
