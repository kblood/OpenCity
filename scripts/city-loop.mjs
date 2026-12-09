import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { generateRealCity } from '../src/game/city/real-city.js';
import { CITY_LOOP_RULES, summarizeIncidents } from '../src/game/city-loop.js';
import { chromeArgs } from './lib/chrome-args.mjs';

const { values } = parseArgs({ options: {
  tier: { type: 'string', default: 'MEDIUM' }, seconds: { type: 'string', default: '300' },
  seed: { type: 'string', default: String(DEFAULT_SEED) },
  'soft-screenshots': { type: 'string', default: '6' },
  world: { type: 'string', default: 'legacy' }, // R7-8: legacy (the frozen fixture) or real; the run starts from the `spawn` anchor in either
} });
const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = process.env.OPENCITY_CITY_LOOP_BUILD ?? 'dist';
const tier = values.tier.toUpperCase(), seconds = Number(values.seconds), seed = Number(values.seed);
const softLimit = Number(values['soft-screenshots']);
if (!Object.hasOwn(CITY_LOOP_RULES.growth, tier) || !Number.isInteger(seconds) || seconds < 1 || seconds > 300 ||
    !Number.isSafeInteger(seed) || !Number.isInteger(softLimit) || softLimit < 0) {
  throw new Error('Use a valid tier, 1–300 seconds, a safe integer seed and a nonnegative screenshot count');
}
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
if (!chrome) throw new Error('Set CHROME_PATH to Chrome or Edge');
if (!existsSync(resolve(root, outDir, 'index.html'))) throw new Error('Build the city before running city-loop');

const unlock = await acquireBuildLock(root);

const timestamp = new Date().toISOString().replaceAll(':', '-');
const out = resolve(root, 'test-results/city-loop', timestamp);
const events = [], anomalies = [], errors = [];
const eventFile = resolve(out, 'events.jsonl');
let server, browser, page, renderer, elapsed = 0, dropped = 0, softScreenshots = 0;
const deadline = Date.now() + 398_000;
let timer, stopping = false;

async function capture(event, index) {
  const name = `anomaly-${index + 1}.png`;
  try {
    const focus = [event.pos, ...event.extra.history.map(sample => sample.pos).reverse()]
      .find(pos => pos?.every(Number.isFinite));
    await page.evaluate(async pos => {
      window.__opencityTest.cityLoop.focus(pos);
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, focus ?? null);
    await page.screenshot({ path: resolve(out, name) });
    event.screenshot = name;
  } catch (error) {
    errors.push(`Screenshot ${name}: ${error.message}`);
  } finally {
    await page.evaluate(() => window.__opencityTest.cityLoop.focus(null)).catch(() => {});
  }
}

let debrisPeak = 0, debrisFinal = 0;

async function run() {
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_CITY_LOOP_PORT ?? 5431), strictPort: true } });
  if (stopping) { await server.close(); return; }
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 45_000, timeout: 15_000,
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    args: chromeArgs(),
    defaultViewport: { width: 1000, height: 650, deviceScaleFactor: 1 },
  });
  if (stopping) { await browser.close(); return; }
  page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const query = new URLSearchParams({ test: '1', telemetry: '1', seed: String(seed), quality: tier });
  if (values.world !== 'legacy') query.set('world', values.world);
  if (process.env.OPENCITY_PHYSICS) query.set('physics', process.env.OPENCITY_PHYSICS);
  await page.goto(`${server.resolvedUrls.local[0]}?${query}`, { timeout: 30_000 });
  const readyBy = Date.now() + 55_000;
  for (;;) {
    const status = await page.evaluate(() => ({
      ready: Boolean(window.__opencityTest?.cityLoop),
      entry: document.getElementById('entry-message')?.textContent,
      capture: document.getElementById('capture')?.textContent,
    }));
    if (status.ready) break;
    if (status.capture === 'OpenCity failed to load' || Date.now() >= readyBy) {
      throw new Error(`City loop did not initialize (${status.capture}): ${status.entry || 'no startup message'}`);
    }
    await delay(250);
  }
  renderer = await page.evaluate(() => {
    const context = document.querySelector('#game canvas').getContext('webgl2');
    const info = context.getExtension('WEBGL_debug_renderer_info');
    return context.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : context.RENDERER);
  });
  await page.evaluate(() => { window.__opencityTest.goto('spawn'); window.__opencityTest.cityLoop.start(); });
  const end = performance.now() + seconds * 1000;
  do {
    const batch = await page.evaluate(() => {
      const fixture = window.__opencityTest;
      return { ...fixture.cityLoop.drain(), debris: fixture.damageDebris() };
    });
    debrisFinal = batch.debris;
    debrisPeak = Math.max(debrisPeak, debrisFinal);
    if (debrisPeak > 10 && tier === 'MEDIUM') throw new Error('Vehicle debris exceeds the medium-tier cap');
    dropped += batch.dropped;
    events.push(...batch.events);
    elapsed = events.at(-1)?.t ?? 0;
    for (const event of batch.events) {
      if (event.type !== 'anomaly') continue;
      const index = anomalies.push(event) - 1;
      if (event.extra.severity === 'hard' || softScreenshots < softLimit) {
        if (event.extra.severity === 'soft') softScreenshots++;
        if (Date.now() < deadline - 12_000) await capture(event, index);
        else errors.push(`No time to capture anomaly ${index + 1}`);
      }
    }
    if (batch.events.length) {
      await appendFile(eventFile, batch.events.map(event => JSON.stringify(event)).join('\n') + '\n');
    }
    if (stopping || performance.now() >= end || Date.now() >= deadline - 12_000) break;
    await delay(150);
  } while (true);
}

function summarize() {
  const counts = {}, agentHours = {}, eventCounts = {}, frameTimes = [];
  const lifetimes = new Set();
  for (const event of events) {
    eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
    if (event.type === 'agent:spawn' || event.type === 'agent:role') {
      const key = JSON.stringify([event.kind, event.agentId, event.extra.generation]);
      if (!lifetimes.has(key)) counts[event.kind] = (counts[event.kind] ?? 0) + 1;
      lifetimes.add(key);
    }
    if (event.type === 'city:sample') {
      for (const [kind, count] of Object.entries(event.extra.exposure)) {
        agentHours[kind] = (agentHours[kind] ?? 0) + count * event.extra.dt / 3600;
      }
      frameTimes.push(...event.extra.frameTimes);
    }
  }
  const totalHours = Object.values(agentHours).reduce((sum, hours) => sum + hours, 0);
  const opened = new Map(), closed = new Map(), incidentDispatches = new Set();
  for (const event of events) {
    const id = event.extra.incidentId ?? event.agentId;
    if (event.type.startsWith('incident:')) {
      for (const unitId of event.extra.unitIds ?? []) incidentDispatches.add(JSON.stringify([id, unitId]));
    }
    if (event.type === 'incident:opened' || event.type === 'crime:committed') {
      if (!opened.has(id)) opened.set(id, event.t);
    }
    if (['incident:closed', 'incident:resolved', 'incident:cancelled'].includes(event.type)) {
      if (!closed.has(id)) closed.set(id, event.t);
    }
  }
  counts.incident = opened.size;
  agentHours.incident = [...opened].reduce((sum, [id, t]) => sum + ((closed.get(id) ?? elapsed) - t) / 3600, 0);
  const rules = {};
  for (const rule of new Set([...CITY_LOOP_RULES.hardRules, ...Object.keys(CITY_LOOP_RULES.rates), ...anomalies.map(event => event.extra.rule)])) {
    const matching = anomalies.filter(event => event.extra.rule === rule);
    const hard = CITY_LOOP_RULES.hardRules.includes(rule) || matching.some(event => event.extra.severity === 'hard');
    const scope = {
      flipped: ['car', 'police'], overlap: ['car', 'police'], roadway: ['pedestrian', 'police', 'criminal'],
      'dispatch-timeout': ['police'], 'pursuit-timeout': ['police'], 'incident-timeout': ['incident'],
      'abandoned-after-pursuit': ['incident'],
    }[rule];
    const hours = scope ? scope.reduce((sum, kind) => sum + (agentHours[kind] ?? 0), 0) : totalHours;
    const rate = hours ? matching.length / hours : null;
    const threshold = CITY_LOOP_RULES.rates[rule] ?? 0;
    rules[rule] = { severity: hard ? 'hard' : 'soft', count: matching.length, hours, rate, threshold,
      passed: !matching.length || !hard && rate !== null && rate <= threshold };
  }
  frameTimes.sort((a, b) => a - b);
  const percentile = p => frameTimes[Math.floor((frameTimes.length - 1) * p)] ?? null;
  return { tier, seed, requestedSeconds: seconds, elapsed, renderer, rendererMode: 'hardware',
    counts, agentHours, rules, dropped, errors, debris: { peak: debrisPeak, final: debrisFinal },
    tripsCompleted: eventCounts['traffic:trip'] ?? 0,
    police: {
      dispatches: (eventCounts['police:dispatched'] ?? 0) + incidentDispatches.size,
      arrivals: (eventCounts['police:arrived'] ?? 0) + (eventCounts['incident:unit-arrived'] ?? 0),
      resolutions: (eventCounts['police:resolved'] ?? 0) + (eventCounts['wanted:escaped'] ?? 0) +
        (eventCounts['incident:resolved'] ?? 0),
    },
    incidents: Object.fromEntries(Object.entries(eventCounts).filter(([type]) => /^(crime|incident):/.test(type))),
    incidentBreakdown: summarizeIncidents(events),
    perf: { frameMsP50: percentile(0.5), frameMsP95: percentile(0.95) },
    passed: !dropped && !errors.length && elapsed >= seconds - 1 && Object.values(rules).every(rule => rule.passed) };
}

async function report(summary) {
  const screenshots = {};
  for (const event of anomalies) {
    if (event.screenshot) screenshots[event.screenshot] = (await readFile(resolve(out, event.screenshot))).toString('base64');
  }
  // R7-8b: the map of the world the run was in. Real: the sites' footprints, block slabs, street rectangles and water holes (no grid, no highway ring).
  const real = values.world === 'real';
  const city = real ? generateRealCity() : generateCity({ seed, expanded: true });
  const map = real
    ? { buildings: city.buildingSites.map(site => ({ x: (site.bounds.min[0] + site.bounds.max[0]) / 2, z: (site.bounds.min[1] + site.bounds.max[1]) / 2,
        width: site.bounds.max[0] - site.bounds.min[0], depth: site.bounds.max[1] - site.bounds.min[1] })),
      roads: [], highway: [], width: 0, slabs: city.blocks.flatMap(block => block.islandPieces ?? []),
      streets: [...(city.roadSurfaces ?? []), ...(city.alleySurfaces ?? [])],
      water: (city.water?.holes ?? []).map(hole => [hole.min[0], hole.min[1], hole.max[0], hole.max[1]]) }
    : { buildings: [...city.blocks, ...city.districtBlocks].flatMap(block => block.buildings), roads: city.roadCoordinates.x, highway: city.highway.stations, width: city.grid.roadWidth };
  const data = JSON.stringify({ summary, events, screenshots, edge: city.cityEdge, ...map }).replaceAll('<', '\\u003c');
  const template = await readFile(new URL('./city-loop-report.html', import.meta.url), 'utf8');
  return template.replace('/* CITY_LOOP_DATA */', () => data);
}

let rejectRun;
const cancelled = new Promise((_, reject) => { rejectRun = reject; });
cancelled.catch(() => {});
const interrupt = () => rejectRun(new Error('City loop interrupted'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  await mkdir(out, { recursive: true });
  await writeFile(eventFile, '');
  console.log(`Recording ${tier}, seed ${seed}, to ${out}`);
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('City loop exceeded its execution deadline')), deadline - Date.now());
  });
  await Promise.race([run(), expired, cancelled]);
} catch (error) {
  errors.push(error.message);
} finally {
  stopping = true;
  clearTimeout(timer);
  try {
    try {
      if (browser) {
        const forceClose = setTimeout(() => browser.process()?.kill(), 5000);
        try { await browser.close(); }
        finally { clearTimeout(forceClose); }
      }
    } finally {
      await server?.close();
    }
    const summary = summarize();
    await writeFile(resolve(out, 'anomalies.json'), JSON.stringify(anomalies, null, 2));
    await writeFile(resolve(out, 'summary.json'), JSON.stringify(summary, null, 2));
    await writeFile(resolve(out, 'report.html'), await report(summary));
    console.log(JSON.stringify({ out, ...summary }, null, 2));
    if (!summary.passed) process.exitCode = 1;
  } finally {
    unlock();
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}
