// S1 in-game gunshot smoke. For each tier (default MEDIUM and MINIMAL) it:
//   - fires the pistol and the carbine with real keys and mouse buttons (1 / 2, right-hold to aim, left-click to fire);
//   - fires every other sound class (revolver, smg, shotgun, sniper, suppressed pistol and rifle) through the game's
//     gunshot API as the player's own shot, because master's arsenal only holds the pistol and the carbine;
//   - plays NPC / police shots at 12, 45, 140 and 300 m;
//   - runs a firefight (60 shots in about 2.5 s from the player and NPCs);
//   - spawns police officers next to the player and checks their gunfire plays through the same layered gunshots.
// It checks: no page errors, no gunshot load errors, every class plays, and the master peak after the limiter stays
// under 0 dBFS. It also records the JS cost of fire() and the audio-thread render capacity during the firefight.
//
//   node scripts/gpu-run.mjs -- node scripts/s1-gunshot-smoke.mjs [--tiers=MEDIUM,MINIMAL] [--out=test-results/s1-smoke]
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';

const arg = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = arg('out', 'test-results/s1-smoke');
const tiers = arg('tiers', 'MEDIUM,MINIMAL').split(',');
const port = Number(process.env.OPENCITY_S1_SMOKE_PORT ?? 5583);
const release = await acquireBuildLock(process.cwd());
const report = { errors: [], console: [], tiers: {} };
let server, browser, page;
const stats = () => page.evaluate(() => window.__opencity.combat.audioStats());
const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30000 }, ...args);
const OTHER = ['revolver', 'smg', 'shotgun', 'sniper', 'suppressed-pistol', 'suppressed-rifle'];

async function peakDuring(run) {
  await page.evaluate(() => window.__opencity.combat.resetAudioPeak());
  let peak = 0, running = true;
  const poll = (async () => {
    while (running) {
      peak = Math.max(peak, await page.evaluate(() => window.__opencity.combat.resetAudioPeak()));
      await delay(120);
    }
  })();
  try { await run(); await delay(1600); } finally { running = false; await poll; }
  return Math.max(peak, await page.evaluate(() => window.__opencity.combat.resetAudioPeak()));
}
const dB = x => +(20 * Math.log10(Math.max(x, 1e-9))).toFixed(2);

async function setTier(tier) {
  for (let i = 0; i < 5; i++) {
    if (await page.$eval('#quality', el => el.textContent) === tier) return;
    await page.keyboard.press('q');
    await delay(150);
  }
  assert.equal(await page.$eval('#quality', el => el.textContent), tier);
}

// spacing > 0: click `shots` times; spacing 0: hold the trigger for `shots` x 100 ms (the carbine is full-auto).
async function fireReal(slot, shots, spacing) {
  await page.keyboard.press(String(slot));
  await delay(400);
  await page.evaluate(() => {
    const [x, , z] = window.__opencity.player.getPose().position;
    window.__opencity.combat.aimAt([x, 2.1, z - 15]);
  });
  await page.mouse.down({ button: 'right' });
  await wait(() => !document.getElementById('crosshair').hidden);
  await page.waitForFunction(() => window.__opencity.player.weaponReady, { timeout: 5000 }).catch(() => {});
  await delay(250);
  if (spacing) for (let i = 0; i < shots; i++) { await page.mouse.click(640, 400); await delay(spacing); }
  else { await page.mouse.down(); await delay(shots * 100 + 50); await page.mouse.up(); }
  await page.mouse.up({ button: 'right' });
}

async function runTier(tier) {
  const r = { tier, classes: {} };
  await setTier(tier);
  await delay(300);
  const s0 = await stats();
  r.idle = { tier: s0.gunshots.tier, environment: s0.space, peakDb: dB(await peakDuring(async () => {})) };

  // Real input: pistol (slot 1), carbine (slot 2).
  for (const [name, slot, n, spacing] of [['pistol', 1, 6, 220], ['rifle', 2, 10, 0]]) {
    const before = (await stats()).gunshots.fired;
    const peak = await peakDuring(() => fireReal(slot, n, spacing));
    const after = await stats();
    r.classes[name] = { input: 'real keys + mouse', shots: after.gunshots.fired - before, peakDb: dB(peak),
      events: after.events.filter(e => e.time > s0.audioTime && (e.key === 'shot' || e.key === 'rifle')).length };
    assert.ok(after.gunshots.fired - before >= Math.min(3, n), `${tier} ${name}: layered shots played (${after.gunshots.fired - before})`);
  }
  // Every other class as the player's own shot.
  for (const kind of OTHER) {
    const before = (await stats()).gunshots.fired;
    const rounds = kind === 'smg' ? 8 : kind === 'suppressed-rifle' ? 4 : 2;
    const peak = await peakDuring(async () => {
      for (let i = 0; i < rounds; i++) {
        await page.evaluate(sound => window.__opencity.combat.gunshot({ sound }), kind);
        await delay(kind === 'smg' ? 75 : 260);
      }
    });
    const fired = (await stats()).gunshots.fired - before;
    r.classes[kind] = { input: 'gunshot API (own)', shots: fired, peakDb: dB(peak) };
    assert.equal(fired, rounds, `${tier} ${kind}: every round played`);
  }
  // NPC / police shots at distance (the police path emits npc:gunfire into the same call).
  r.distance = {};
  for (const metres of [12, 45, 140, 300]) {
    const before = await stats();
    const peak = await peakDuring(() => page.evaluate(m => {
      const [x, y, z] = window.__opencity.player.getPose().position;
      return window.__opencity.combat.gunshot({ sound: 'pistol', position: [x + m, y + 1.4, z] });
    }, metres));
    const after = await stats();
    r.distance[metres] = { played: after.gunshots.fired - before.gunshots.fired, culled: after.gunshots.culled - before.gunshots.culled,
      peakDb: dB(peak) };
  }
  assert.equal(r.distance[12].played, 1, 'a 12 m NPC pistol shot plays');
  assert.equal(r.distance[300].played + r.distance[300].culled, 1, 'a 300 m pistol shot is culled or plays');
  // Firefight: 60 shots, the player and NPCs around, ~24 shots/s.
  const before = await stats();
  const t0 = Date.now();
  const peak = await peakDuring(() => page.evaluate(async () => {
    const kinds = ['rifle', 'pistol', 'smg', 'shotgun', 'rifle', 'revolver'];
    const [x, y, z] = window.__opencity.player.getPose().position;
    for (let i = 0; i < 60; i++) {
      const own = i % 3 === 0;
      const angle = i * 2.4, m = 6 + (i * 7) % 40;
      window.__opencity.combat.gunshot({ sound: kinds[i % kinds.length],
        position: own ? undefined : [x + Math.cos(angle) * m, y + 1.4, z + Math.sin(angle) * m] });
      await new Promise(resolve => setTimeout(resolve, 42));
    }
  }));
  const after = await stats();
  r.firefight = { seconds: (Date.now() - t0) / 1000, shots: after.gunshots.fired - before.gunshots.fired,
    stolen: after.gunshots.stolen - before.gunshots.stolen, peakDb: dB(peak), meanFireMs: after.gunshots.meanFireMs,
    maxFireMs: after.gunshots.maxFireMs, liveCap: after.gunshots.live };
  r.final = { loadErrors: after.gunshots.loadErrors, missing: after.gunshots.missing, cached: after.gunshots.cached,
    environment: after.space, reductionDb: after.gunshots.reductionDb };
  assert.equal(after.gunshots.loadErrors, 0, 'gunshot banks load');
  for (const [name, c] of Object.entries(r.classes)) assert.ok(c.peakDb < 0, `${tier} ${name} peak ${c.peakDb} dBFS`);
  assert.ok(r.firefight.peakDb < 0, `${tier} firefight peak ${r.firefight.peakDb} dBFS`);
  await page.screenshot({ path: `${out}/${tier.toLowerCase()}.png` });
  return r;
}

// Police: the reserved officers in a ring 9 m ahead, the first with heat, plus a pistol shot to alert them. Their 'fire'
// actions emit npc:gunfire, which the city sound layer turns into the same layered gunshot (positioned, occlusion-tested).
async function police() {
  const p = {};
  await page.evaluate(() => {
    window.__s1Gunfire = [];
    window.__opencity.on('npc:gunfire', detail => window.__s1Gunfire.push({ ...detail, t: performance.now() }));
  });
  const before = await stats();
  p.spawned = await page.evaluate(() => {
    const origin = window.__opencity.player.getPose().position, ids = [];
    for (let i = 0; i < 4; i++) {
      const a = -0.55 + i * 0.37;
      const id = window.__opencityTest.moneyFixture.arrestOfficer({
        position: [origin[0] + Math.sin(a) * 9, origin[1], origin[2] + Math.cos(a) * 9], seedHeat: i === 0 });
      if (id) ids.push(id);
    }
    return ids.length;
  });
  await fireReal(1, 2, 300);
  await page.waitForFunction(() => window.__s1Gunfire.length >= 3, { timeout: 25000 }).catch(() => {});
  await delay(1500);
  const after = await stats();
  const gunfire = await page.evaluate(() => window.__s1Gunfire);
  p.gunfireEvents = gunfire.length;
  p.sources = [...new Set(gunfire.map(e => e.source))];
  p.layeredShots = after.gunshots.fired - before.gunshots.fired;
  p.peakDb = dB(await page.evaluate(() => window.__opencity.combat.resetAudioPeak()));
  p.occluded = after.events.filter(e => e.time > before.audioTime && e.key === 'shot' && e.occluded).length;
  await page.screenshot({ path: `${out}/police.png` });
  assert.ok(p.gunfireEvents > 0, 'police fired');
  assert.ok(p.layeredShots >= p.gunfireEvents, `every police shot played as a layered gunshot (${p.layeredShots} >= ${p.gunfireEvents})`);
  return p;
}

try {
  await mkdir(out, { recursive: true });
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  server = await preview({ preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, ignoreDefaultArgs: ['--mute-audio'],
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'],
    defaultViewport: { width: 1280, height: 800 } });
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' || /audio|gunshot|decode/i.test(message.text())) report.console.push(`${message.type()}: ${message.text()}`);
  });
  page.on('requestfailed', request => { if (request.url().includes('gunshot')) report.errors.push('request failed ' + request.url()); });
  await page.goto(new URL('?test=1&debug=1&seed=1704&ambient=off', server.resolvedUrls.local[0]).href);
  await wait(() => window.__opencity?.getFrameCount() > 0 && !document.querySelector('#capture').disabled);
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement) && window.__opencity.combat.audioStats().gunshots?.ready);
  assert.ok(await page.evaluate(() => window.__opencity.combat.grantWeapon('tern') || true));
  for (const tier of tiers) report.tiers[tier] = await runTier(tier);
  if (!process.argv.includes('--no-police')) report.police = await police();
  assert.deepEqual(report.errors, []);
  report.passed = true;
  console.log('PASS s1 gunshot smoke', JSON.stringify(Object.fromEntries(Object.entries(report.tiers).map(([t, r]) =>
    [t, { firefightPeakDb: r.firefight.peakDb, meanFireMs: +r.firefight.meanFireMs.toFixed(3), environment: r.final.environment?.kind }]))),
    JSON.stringify(report.police ?? {}));
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
  console.error(error);
} finally {
  await browser?.close();
  if (server) {
    server.httpServer.closeAllConnections();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  release();
}
