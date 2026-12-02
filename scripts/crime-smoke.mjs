// Browser check for ambient crime: forces a carjack and a mugging and waits for each to resolve.
// Needs an existing dist/ build. OPENCITY_SMOKE_GPU=1 uses the hardware GPU (same flags as opencity-smoke.mjs).
//   node scripts/crime-smoke.mjs [--types=carjack,mugging] [--seed=21]
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/crime');
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const types = arg('types', 'carjack,mugging').split(',');
const seed = Number(arg('seed', '21'));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const CORE = ['crime:committed', 'incident:reported', 'incident:dispatched', 'incident:pursuit', 'incident:resolved'];
const report = { renderer: hardware ? 'hardware (ANGLE default)' : 'ANGLE SwiftShader', checks: [], errors: [] };
let server, browser;

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  assert.ok(existsSync(resolve(root, 'dist/index.html')), 'Run npm run build first');
  await mkdir(out, { recursive: true });
  server = await preview({ root, preview: { host: '127.0.0.1', port: 5441, strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: hardware ? ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu']
      : ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  await page.goto(new URL('?test=1&debug=1&seed=1704&quality=high', server.resolvedUrls.local[0]).href);
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling: 100 });
  await page.click('#capture');
  await page.waitForFunction(() => Boolean(document.pointerLockElement), { polling: 100 });
  await page.evaluate(() => {
    window.__crimeEvents = [];
    for (const type of ['crime:committed', 'incident:reported', 'incident:dispatched', 'incident:pursuit', 'incident:resolved',
      'incident:cancelled', 'incident:unit-arrived', 'incident:unit-released', 'wanted:stars', 'wanted:reported']) {
      window.__opencity.on(type, detail => window.__crimeEvents.push({ ...detail, event: type }));
    }
  });
  report.baselineWanted = await page.evaluate(() => window.__opencityTest.wanted());
  for (const type of types) {
    // Wait for the ambient world to have a suitable victim, then force the incident.
    let started;
    for (let attempt = 0; attempt < 40 && !started?.id; attempt++) {
      started = await page.evaluate((type, seed) => window.__opencityTest.crime.trigger(type, { seed: seed + 0 }), type, seed + attempt);
      if (!started.id) await new Promise(done => setTimeout(done, 1500));
    }
    assert.ok(started?.id, `${type}: no incident could start (${started?.error})`);
    const started_at = Date.now();
    await page.waitForFunction(id => window.__opencityTest.crime.incidents().find(item => item.id === id)?.state === 'resolved' ||
      window.__opencityTest.crime.incidents().find(item => item.id === id)?.phase === 'cancelled', { polling: 250, timeout: 240_000 }, started.id);
    const incident = await page.evaluate(id => window.__opencityTest.crime.incidents().find(item => item.id === id), started.id);
    const events = await page.evaluate(id => window.__crimeEvents.filter(event => event.incidentId === id), started.id);
    const wanted = await page.evaluate(() => window.__opencityTest.wanted());
    const sequence = events.map(event => event.event).filter(name => CORE.includes(name));
    await page.screenshot({ path: resolve(out, `${type}.png`) });
    report.checks.push({ type, id: started.id, wallSeconds: (Date.now() - started_at) / 1000, incident, sequence, wanted,
      units: events.at(-1)?.unitIds });
    assert.equal(incident.state, 'resolved', `${type} did not resolve: ${incident.phase}`);
    assert.ok(['arrested', 'escaped', 'suspect-killed', 'abandoned'].includes(incident.outcome));
    assert.equal(sequence[0], 'crime:committed');
    assert.equal(sequence.at(-1), 'incident:resolved');
    assert.equal(wanted.stars, 0, 'NPC crime must not raise the player wanted level');
    assert.equal(wanted.heat, 0, 'NPC crime must not add player heat');
    assert.ok(!events.some(event => event.event.startsWith('wanted:')), 'no wanted events from an NPC incident');
    console.log(`PASS ${type} ${started.id}: ${sequence.join(' → ')} (${incident.outcome})`);
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  console.log(`FAIL ${error.message}`);
  process.exitCode = 1;
} finally {
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  if (server) {
    server.httpServer.closeAllConnections();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
  console.log(`Report ${out}`);
}
