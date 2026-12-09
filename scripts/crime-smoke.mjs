// Browser check for ambient crime: forces incidents and waits for each to resolve.
// Needs an existing dist/ build. OPENCITY_SMOKE_GPU=1 uses the hardware GPU (same flags as opencity-smoke.mjs).
//   node scripts/crime-smoke.mjs [--types=carjack,mugging,pursuit,pit,parked,tyre,killed-foot,killed-car,refill] [--seed=21] [--attempts=4]
//
// carjack / mugging  one forced incident each (any outcome)
// pursuit            a traffic carjack that reaches `incident:pursuit`, is stopped (box or PIT) and ends `arrested`
// pit                a traffic carjack stopped physically: a unit's body touches the suspect car's (PIT or box) and both cars are dented
// parked             a parked, driverless car is broken into and driven off
// tyre               a traffic carjack whose car is shot out: the suspect bails and the incident becomes a foot chase
// killed-foot        a mugger killed during the foot chase: `suspect-killed`
// killed-car         a carjacker whose car is destroyed: `suspect-killed`
// refill             a stolen parked car is replaced by a fresh one out of view; a quick-load restores the saved parked set
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = process.env.OPENCITY_SMOKE_BUILD ?? 'dist';
const out = resolve(root, process.env.OPENCITY_SMOKE_OUT ?? 'test-results/crime');
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const types = arg('types', 'carjack,mugging,pursuit,pit,parked,tyre,killed-foot,killed-car,refill').split(',');
const seed = Number(arg('seed', '21'));
const attempts = Number(arg('attempts', '4'));
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const CORE = ['crime:committed', 'incident:reported', 'incident:dispatched', 'incident:pursuit', 'incident:resolved'];
const OUTCOMES = ['arrested', 'escaped', 'suspect-killed', 'abandoned'];
const report = { renderer: hardware ? 'hardware (ANGLE default)' : 'ANGLE SwiftShader', checks: [], errors: [] };
const sleep = ms => new Promise(done => setTimeout(done, ms));
let server, browser, page;

const incidentOf = id => page.evaluate(id => window.__opencityTest.crime.incidents().find(item => item.id === id), id);
const eventsOf = id => page.evaluate(id => window.__crimeEvents.filter(event => event.incidentId === id), id);

// Force an incident near the player, retrying while the ambient world has no suitable target yet.
async function start(type, options, attempt) {
  let started;
  for (let tries = 0; tries < 40 && !started?.id; tries++) {
    started = await page.evaluate((type, options) => {
      const [x, , z] = window.__opencityTest.player().position;
      return window.__opencityTest.crime.trigger(type, { near: options.near ?? [x, z], seed: options.seed, variant: options.variant });
    }, type, { ...options, near: options.locations?.[(attempt + tries) % options.locations.length] ?? options.near,
      seed: seed + attempt * 7 + tries });
    if (!started.id) await sleep(1500);
  }
  assert.ok(started?.id, `${type}: no incident could start (${started?.error})`);
  return started.id;
}

// Wait for the incident to close. `act(incident)` runs on every poll until it returns true (for example, to hurt the suspect).
async function resolve_(id, act, timeout = 240_000) {
  const until = Date.now() + timeout;
  let acted = !act;
  for (;;) {
    const incident = await incidentOf(id);
    if (incident.state === 'resolved' || incident.phase === 'cancelled') return incident;
    assert.ok(Date.now() < until, `${id} did not resolve in time (state ${incident.state}, phase ${incident.phase})`);
    if (!acted) acted = Boolean(await act(incident).catch(() => false));
    await sleep(300);
  }
}

async function finish(label, id, incident, extra = {}) {
  const events = await eventsOf(id);
  const wantedEvents = await page.evaluate(() => window.__crimeEvents.filter(event => /^(wanted|combat):/.test(event.event)));
  const wanted = await page.evaluate(() => window.__opencityTest.wanted());
  const sequence = events.map(event => event.event).filter(name => CORE.includes(name));
  const extras = events.filter(event => event.event === 'incident:foot-chase' || event.event === 'incident:suspect-stopped')
    .map(event => `${event.event.split(':')[1]}${event.reason ? `(${event.reason})` : ''}${event.method ? `(${event.method})` : ''}`);
  await page.screenshot({ path: resolve(out, `${label}.png`) });
  assert.equal(incident.state, 'resolved', `${label} did not resolve: ${incident.phase}`);
  assert.ok(OUTCOMES.includes(incident.outcome));
  assert.equal(sequence[0], 'crime:committed');
  assert.equal(sequence.at(-1), 'incident:resolved');
  assert.equal(wanted.stars, 0, `NPC crime must not raise the player wanted level (${JSON.stringify(wanted)}; ${JSON.stringify(wantedEvents)})`);
  assert.equal(wanted.heat, 0, 'NPC crime must not add player heat');
  assert.ok(!wantedEvents.some(event => event.event.startsWith('wanted:')), 'no wanted events from an NPC incident');
  const resolved = events.find(event => event.event === 'incident:resolved');
  const span = resolved.time - events.find(event => event.event === 'crime:committed').time;
  assert.ok(span < 150, `${label} took ${span.toFixed(1)} s, over the watchdog's 150 s`);
  // Why an abandoned incident lost its car: the traffic system says why a car despawned.
  const despawn = incident.outcome === 'abandoned' && incident.suspectVehicleId
    ? await page.evaluate(car => window.__despawns.filter(item => item.id === car).map(item => item.reason), incident.suspectVehicleId) : [];
  if (despawn.length) console.log('  events:', events.map(event => `${event.time.toFixed(1)} ${event.event}`).join(' | '));
  const record = { label, id, type: incident.type, variant: incident.variant, outcome: incident.outcome, phase: incident.phase, seconds: span,
    sequence, extras, units: resolved.unitIds, ...(despawn.length ? { despawn } : {}), ...extra };
  report.checks.push(record);
  console.log(`PASS ${label} ${id}: ${sequence.join(' → ')} (${incident.outcome}${extras.length ? `; ${extras.join(', ')}` : ''}, ${span.toFixed(0)} s${despawn.length ? `; car despawned: ${despawn.join(',')}` : ''})`);
  return { ...record, events };
}

// `ok(record)` says whether this attempt shows what the scenario is about; try a few seeds, as outcomes are random.
async function until(label, type, options, ok, act) {
  const failures = [];
  for (let attempt = 0; attempt < attempts; attempt++) {
    const id = await start(type, options, attempt);
    const incident = await resolve_(id, act);
    if (incident.phase === 'cancelled') { failures.push(`attempt ${attempt + 1}: cancelled`); continue; }
    const record = await finish(`${label}-${attempt + 1}`, id, incident);
    const reason = ok(record, incident);
    if (!reason) return record;
    failures.push(`attempt ${attempt + 1}: ${reason} (${incident.outcome})`);
    console.log(`  ${label} attempt ${attempt + 1} did not show it: ${reason}`);
  }
  assert.fail(`${label}: no attempt showed the behaviour. ${failures.join('; ')}`);
}

const hasEvent = (record, name, check = () => true) => record.events.some(event => event.event === name && check(event));

const parked = () => page.evaluate(() => window.__opencityTest.parked());
const carAt = id => page.evaluate(id => window.__opencityTest.car(id), id);
const refilled = () => page.evaluate(() => window.__crimeEvents.filter(event => event.event === 'city:parked-refilled').map(event => event.id));

// Steal one parked car (not `exclude`): stand beside it and force a parked carjack. Returns the stolen car id.
async function steal(label, exclude = []) {
  const { targets, population } = await parked();
  const candidates = population.filter(id => !exclude.includes(id));
  candidates.sort((a, b) => Number(targets.includes(b)) - Number(targets.includes(a)));
  const target = candidates[0];
  assert.ok(target, `${label}: no parked car to steal`);
  const positions = Object.fromEntries(await Promise.all(candidates.map(async id => [id, (await carAt(id)).position])));
  await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), target);
  await page.waitForFunction(id => window.__opencityTest.parked().targets.includes(id), {}, target);
  const record = await until(label, 'carjack', { variant: 'parked', near: positions[target] }, (item, incident) =>
    incident.variant !== 'parked' ? 'not a parked carjack' : !incident.suspectVehicleId ? 'the car was never driven off' : null);
  const incident = await incidentOf(record.id);
  assert.ok(candidates.includes(incident.suspectVehicleId), 'the stolen car came from the refill pool');
  assert.ok(!(await parked()).population.includes(incident.suspectVehicleId), 'the stolen car left the parked population');
  return { id: incident.suspectVehicleId, slot: positions[incident.suspectVehicleId] };
}

// Stand beside the parked car farthest from `from`, so the freed slot is far from the player and out of view.
async function standAwayFrom(from, targets) {
  let far, best = -1;
  for (const id of targets) {
    const { position } = await carAt(id);
    const distance = Math.hypot(position[0] - from[0], position[2] - from[2]);
    if (distance > best) { far = id; best = distance; }
  }
  await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), far);
  return far;
}

async function waitForRefill(known, timeout = 300_000) {
  const until = Date.now() + timeout;
  for (;;) {
    const fresh = (await refilled()).filter(id => !known.includes(id));
    if (fresh.length) return fresh[0];
    assert.ok(Date.now() < until, 'no parked car was refilled in time');
    await sleep(2000);
  }
}

async function waitForParkedCap() {
  for (let waited = 0; waited < 150; waited++) {
    const state = await parked();
    if (state.population.length >= 9) return state;
    await sleep(2000);
  }
  assert.fail(`the parked pool never recovered to nine cars (${JSON.stringify(await parked())})`);
}

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const scenarios = {
  // A stolen parked car is replaced at a free kerb slot out of view, and a quick-load puts the saved parked set back:
  // the stolen car returns to its kerb and the car refilled since the save is gone again.
  refill: async () => {
    // Keep scheduled incidents from stealing a second kerb car during the checkpoint fixture.
    await page.evaluate(() => {
      const crime = window.__opencityTest.crime;
      crime.setRate(0);
      crime.abandonAll();
    });
    const beforeFirst = await waitForParkedCap();
    const earlier = await refilled();
    const first = await steal('refill-1');
    const far = await standAwayFrom(first.slot, (await parked()).population);
    const fresh = await waitForRefill(earlier);
    const after = await waitForParkedCap();
    assert.match(fresh, /^aster-\d+$/, 'the replacement is a kerb car');
    assert.ok(!beforeFirst.kerb.includes(fresh), 'a refill takes a new id');
    assert.equal(after.population.length, 9, 'the population is topped up to the tier cap');
    assert.ok(after.population.includes(fresh) && !after.kerb.includes(first.id));
    const freshCar = await carAt(fresh);
    assert.equal(freshCar.ambient, false);
    console.log(`PASS refill: ${first.id} stolen, ${fresh} parked by the kerb (stood by ${far})`);

    // Save the topped-up set, steal another car, let it refill, then quick-load.
    const saved = (await parked()).kerb;
    await page.evaluate(() => window.__opencityTest.quickSave());
    const beforeSecond = await refilled();
    const second = await steal('refill-2', [fresh, far]);
    await standAwayFrom(second.slot, (await parked()).population);
    const next = await waitForRefill(beforeSecond);
    const changed = (await waitForParkedCap()).kerb;
    assert.ok(!same(changed, saved), 'the parked set changed after the save');
    await page.evaluate(() => window.__opencityTest.quickLoad());
    await sleep(1500);
    const loaded = (await parked()).kerb;
    assert.deepEqual([...loaded].sort(), [...saved].sort(), 'quick-load restores the saved parked set');
    assert.ok(loaded.includes(second.id), 'the stolen car is back at its kerb');
    const restoredCar = await carAt(second.id);
    assert.equal(restoredCar.ambient, false);
    assert.ok(Math.hypot(restoredCar.position[0] - second.slot[0], restoredCar.position[2] - second.slot[2]) < .2,
      'quick-load restores the stolen car at its saved kerb');
    assert.ok(!(await carAt(next)), 'the car refilled after the save is gone');
    console.log(`PASS refill quick-load: ${second.id} restored, ${next} removed, set ${loaded.length} cars`);
    report.checks.push({ label: 'refill', first: first.id, fresh, replacementLoaded: after.targets.includes(fresh),
      second: second.id, next, restored: loaded });
  },
  carjack: () => until('carjack', 'carjack', {}, () => null),
  mugging: () => until('mugging', 'mugging', {}, () => null),
  pursuit: () => until('pursuit', 'carjack', { variant: 'traffic' }, (record, incident) =>
    !record.sequence.includes('incident:pursuit') ? 'police never reached pursuit' :
      incident.outcome !== 'arrested' ? 'not arrested' : !hasEvent(record, 'incident:suspect-stopped') ? 'never stopped' : null),
  // A physical stop: a rolling civilian car gets a police car 17 m behind it and the stop controller drives that unit into its rear
  // quarter. The unit's body must touch the car's (the crime world records the contact), both cars take the stop's light damage
  // (cause 'pit') and the dents show on both models whenever they are close enough to be rendered in detail. (Free-running
  // pursuits end in this stop only where a clean approach lines up; the pursuit scenario covers the logical fallback.)
  pit: async () => {
    const playerPose = await page.evaluate(() => window.__opencity.player.getPose());
    const probe = staged => page.evaluate(({ suspect, unit }) => {
      const test = window.__opencityTest, game = window.__opencity, log = window.__stops;
      // Keep the staged stop in the camera frustum and within the player's streamed tiles.
      const target = test.car(suspect)?.position;
      if (target) {
        const [x, y, z] = target;
        const [px, , pz] = game.player.getPose().position;
        if (Math.hypot(x - px, z - pz) > 24) game.player.teleport({ position: [x + 8, y + 1, z + 8] });
        test.lookAt([x + 7, y + 5, z + 7], target);
      }
      const attempt = test.crime.maneuvers().attempts.findLast(item => item.suspect === suspect && item.units.includes(unit));
      const hits = log.filter(item => item.event === 'vehicle:damaged' && item.cause === 'pit' &&
        (item.id === suspect || item.id === unit));
      const damaged = [...new Set(hits.map(item => item.id))];
      const dents = damaged.map(id => ({ id, dentedMeshes: test.visualStats(id)?.dentedMeshes ?? null, vertices: test.dentField(id)?.vertices ?? null }));
      return { attempt, damaged, dents, hits, zones: Object.fromEntries(hits.map(item => [item.id, item.zone])),
        impact: log.findLast(item => item.event === 'vehicle:impact' &&
          ((item.id === suspect && item.other === unit) || (item.id === unit && item.other === suspect))) ?? null };
    }, staged);
    const clear = staged => page.evaluate(({ suspect, unit }, playerPose) => {
      window.__opencityTest.crime.clearPit(suspect, unit);
      window.__opencityTest.clearLookAt();
      window.__opencity.player.teleport(playerPose);
    }, staged, playerPose);
    let staged = null, proof = null;
    const failures = [];
    for (let attempt = 0; attempt < attempts + 2; attempt++) {
      staged = null;
      await page.evaluate(() => window.__opencityTest.crime.observe(null));
      // Prefer a car that is really driving; settle for a slower one when the traffic around the player is crawling.
      for (let n = 0; n < 300 && !staged; n++) {
        staged = await page.evaluate(speed => window.__opencityTest.crime.stagePit(speed), n < 60 ? 6 : 3);
        if (!staged) await sleep(500);
      }
      assert.ok(staged, 'pit: no rolling car with a physics body to stage a stop on');
      await page.evaluate(id => window.__opencityTest.crime.observe(id), staged.suspect);
      await probe(staged);
      let started = false;
      for (let n = 0; n < 40 && !started; n++) {
        started = await page.evaluate(({ suspect, unit }) => {
          if (!window.__opencityTest.crime.startPit(suspect, unit)) return false;
          window.__stops.length = 0;
          return true;
        }, staged);
        if (!started) await sleep(300);
      }
      if (!started) {
        const refusals = await page.evaluate(() => window.__opencityTest.crime.maneuvers().refusals);
        failures.push(`attempt ${attempt + 1}: the stop never started (${JSON.stringify(refusals)})`);
        await clear(staged);
        continue;
      }
      const trace = [];
      for (let n = 0; n < 90; n++) {
        proof = await probe(staged);
        if (n % 4 === 0) trace.push(proof.attempt?.plans?.[0]);
        if (proof.attempt?.contact && proof.damaged.length >= 2) break;
        if (proof.attempt?.state === 'failed') break;
        await sleep(500);
      }
      if (proof.attempt?.contact) break;
      // Where the unit sat in the suspect's frame (phase, along, across, speeds) every 2 s: a unit stuck behind tells a different
      // story from one that never committed beside the quarter.
      failures.push(`attempt ${attempt + 1}: ${proof.attempt?.state ?? 'no stop'} without contact (last ${JSON.stringify(proof.attempt?.plans)})`);
      console.log(`  pit attempt ${attempt + 1} did not touch: ${proof.attempt?.state}; unit trace ${JSON.stringify(trace)}`);
      await clear(staged);
    }
    assert.ok(proof?.attempt?.contact, `pit: ${failures.join('; ')}`);
    // The visual applies a dent on its next frame, and a car beyond the detail range gets it when its model loads: give both a moment.
    for (let n = 0; n < 16 && proof.dents.some(item => !item.dentedMeshes); n++) { await sleep(500); proof = await probe(staged); }
    await page.screenshot({ path: resolve(out, 'pit-1.png') });
    const dents = proof.dents;
    const physical = { suspect: staged.suspect, unit: staged.unit, state: proof.attempt?.state, contactKmh: proof.impact ? Math.round(proof.impact.speed * 36) / 10 : null,
      damaged: proof.damaged, zones: proof.zones, dents };
    assert.ok(proof.attempt?.contact, `pit: no police-suspect contact (${JSON.stringify(proof)})`);
    assert.ok(proof.damaged.includes(staged.suspect) && proof.damaged.includes(staged.unit), `pit: damage on ${proof.damaged.join(',') || 'no car'}`);
    assert.ok(dents.every(item => item.dentedMeshes > 0), `pit: a damaged car shows no dent ${JSON.stringify({ dents, hits: proof.hits })}`);
    report.checks.push({ label: 'pit-1', type: 'pit', variant: 'staged', ...physical });
    console.log(`PASS pit-1: unit ${staged.unit} touched ${staged.suspect} (${physical.state}, ${physical.contactKmh} km/h), zones ${JSON.stringify(physical.zones)}, dents ${JSON.stringify(dents)}`);
    await clear(staged);
  },
  parked: async () => {
    // Stand next to a parked car other than the player's own, so the forced incident has a driverless target.
    const target = await page.evaluate(() => {
      for (let n = 2; n <= 10; n++) {
        const car = window.__opencityTest.car(`aster-${n}`);
        if (car && !car.ambient && !car.destroyed) return `aster-${n}`;
      }
      return null;
    });
    assert.ok(target, 'no parked car to steal');
    await page.evaluate(id => window.__opencityTest.approachSeat(id, 'driver'), target);
    return until('parked', 'carjack', { variant: 'parked' }, (record, incident) => {
    if (incident.variant !== 'parked') return 'not a parked carjack';
    if (!incident.suspectVehicleId) return 'the car was never driven off';
    if (incident.victimId) return 'a parked car has no victim';
    return incident.outcome === 'abandoned' ? 'abandoned' : null;
    });
  },
  tyre: () => until('tyre', 'carjack', { variant: 'traffic' }, (record, incident) =>
    !hasEvent(record, 'incident:foot-chase', event => event.reason === 'disabled') ? 'no foot chase from the shot-out car' :
      incident.outcome === 'abandoned' ? 'abandoned' : null,
  // Shoot a front tyre once the car is rolling and physical.
  async incident => {
    if (!incident.suspectVehicleId || incident.phase !== 'drive') return false;
    await page.evaluate(id => window.__opencityTest.flatTire(id, 'FL'), incident.suspectVehicleId);
    return true;
  }),
  'killed-foot': async () => {
    // Earlier fixtures move the player to the kerb. Return to the populated starting area
    // so the forced mugging can use a pedestrian from the active simulation.
    await page.evaluate(() => window.__opencity.player.teleport(window.__crimeStartPose));
    return until('killed-foot', 'mugging', {}, (record, incident) =>
      incident.outcome !== 'suspect-killed' ? 'not suspect-killed' : null,
    async incident => {
      if (incident.phase !== 'foot' || incident.state === 'planned') return false;
      return page.evaluate(id => window.__opencityTest.crime.hurtPerson(id), incident.suspectActorId);
    });
  },
  'killed-car': () => until('killed-car', 'carjack', { variant: 'traffic' }, (record, incident) =>
    incident.outcome !== 'suspect-killed' ? 'not suspect-killed' : null,
  async incident => {
    if (!incident.suspectVehicleId || incident.phase !== 'drive') return false;
    return page.evaluate(id => window.__opencityTest.crime.destroyVehicle(id), incident.suspectVehicleId);
  }),
};

try {
  assert.ok(chrome, 'Set CHROME_PATH');
  assert.ok(existsSync(resolve(root, outDir, 'index.html')), 'Run npm run build first');
  for (const type of types) assert.ok(scenarios[type], `Unknown scenario ${type}`);
  await mkdir(out, { recursive: true });
  server = await preview({ root, build: { outDir },
    preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_CRIME_PORT ?? 5441), strictPort: true } });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
  page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  const url = new URL('?test=1&debug=1&seed=1704&quality=high&world=' + WORLD, server.resolvedUrls.local[0]);
  if (process.env.OPENCITY_PHYSICS) url.searchParams.set('physics', process.env.OPENCITY_PHYSICS);
  const booting = Date.now();
  await page.goto(url.href);
  // A HIGH boot is longer than the page's 30 s default today (a MEDIUM gate boot is 24 s on the 5090); the time is reported.
  await page.waitForFunction(() => window.__opencityTest && window.__opencity.getFrameCount() > 0, { polling: 100, timeout: 90_000 });
  report.bootSeconds = (Date.now() - booting) / 1000;
  console.log(`booted (${WORLD}, HIGH) in ${report.bootSeconds.toFixed(1)} s`);
  await page.click('#capture');
  await page.waitForFunction(() => Boolean(document.pointerLockElement), { polling: 100 });
  await page.evaluate(() => {
    window.__crimeStartPose = window.__opencity.player.getPose();
    window.__crimeEvents = [];
    window.__despawns = [];
    window.__stops = [];
    for (const type of ['vehicle:impact', 'vehicle:damaged']) {
      window.__opencity.on(type, detail => {
        window.__stops.push({ event: type, id: detail.id, other: detail.other?.userData?.vehicleId ?? null, cause: detail.cause, zone: detail.zone,
          speed: detail.speed, localPoint: detail.localPoint, damage: detail.damage });
        if (window.__stops.length > 4000) window.__stops.shift();
      });
    }
    window.__opencity.on('traffic:despawned', detail => window.__despawns.push({ ...detail, at: window.__opencity.time?.() }));
    for (const type of ['crime:committed', 'incident:reported', 'incident:dispatched', 'incident:pursuit', 'incident:resolved',
      'incident:cancelled', 'incident:unit-arrived', 'incident:unit-released', 'incident:suspect-stopped', 'incident:foot-chase',
      'city:parked-refilled',
      'wanted:stars', 'wanted:reported', 'combat:pedestrian-hit', 'combat:shot']) {
      window.__opencity.on(type, detail => window.__crimeEvents.push({ ...detail, event: type }));
    }
  });
  report.baselineWanted = await page.evaluate(() => window.__opencityTest.wanted());
  for (const type of types) await scenarios[type]();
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
