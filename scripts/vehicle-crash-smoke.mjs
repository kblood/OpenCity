// Real physical crashes: does vehicle-dynamics `physics.onContact` -> `vehicle:damaged` -> `car.visual.impact()` dent cars?
// No damage is forced anywhere: cars are placed and given a velocity, the contacts and damage are the physics' own.
//   OPENCITY_SMOKE_GPU=1 node scripts/vehicle-crash-smoke.mjs [--cases=side,head-on,traffic,pursuit,bump]
// Needs an existing dist/ build (npm run build, with GAMESYSTEMS_DIR pointing at a checkout that has vehicle-damage).
// Holds the shared .build-lock for the whole run (OPENCITY_LOCK_HELD=1 when the caller already holds it).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { acquireBuildLock } from './build-lock.mjs';
import { chromeArgs } from './lib/chrome-args.mjs';
import { WORLD } from './lib/world.mjs';
import { waitForBoot } from './lib/boot.mjs';
import { freshPage } from './smoke-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(root, 'test-results/vehicle-crash');
const arg = (name, fallback) => process.argv.find(item => item.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const cases = arg('cases', 'side,head-on,traffic,pursuit,bump').split(',');
const hardware = process.env.OPENCITY_SMOKE_GPU === '1';
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);
// OPENCITY_CRASH_DIST: serve a private build (exploration while another run holds the lock); it skips the lock.
const dist = process.env.OPENCITY_CRASH_DIST;
const report = { renderer: hardware ? 'hardware (ANGLE default)' : 'ANGLE SwiftShader', cases: {}, errors: [], passed: false };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const KMH = 1 / 3.6;
let server, browser, page, unlock = () => {};

const wait = async (predicate, ...args) => {
  const where = new Error('wait').stack.split('\n')[2]?.replace(/^.*scripts[/\\]/, '').trim();
  try { return await page.waitForFunction(predicate, { polling: 80, timeout: 40_000 }, ...args); }
  catch (error) { error.message += ` @ ${where}`; throw error; }
};
// --crush=<thresholdMps>,<coefficient> overrides the per-car crash tuning (exploration; default is the game's own).
const crush = arg('crush') && Object.fromEntries(arg('crush').split(',').map((value, i) => [['crushThresholdMps', 'crushCoefficient'][i], Number(value)]));
const fixture = (name, options) => page.evaluate((name, options) => window.__opencityTest.run(name, options), name, crush ? { ...options, tuning: crush } : options);
const shot = async (name, record) => {
  await page.screenshot({ path: resolve(out, `${name}.png`) });
  if (record) (record.screenshots ??= []).push(`test-results/vehicle-crash/${name}.png`);
};
const frames = async count => {
  const start = await page.evaluate(() => window.__opencity.getFrameCount());
  await wait((start, count) => window.__opencity.getFrameCount() >= start + count, start, count);
};

// Everything the contact solver and damage layers announce, with the struck car's pose at that moment.
async function installLog() {
  await page.evaluate(() => {
    window.__crash = [];
    const names = ['vehicle:impact', 'vehicle:damaged', 'damage:glass', 'damage:part-detached', 'vehicle:tire-detached',
      'vehicle:engine-smoke', 'vehicle:engine-fire', 'vehicle:destroyed'];
    const near = value => value?.map(number => Math.round(number * 1000) / 1000);
    for (const name of names) {
      window.__opencity.on(name, detail => {
        const state = name === 'vehicle:damaged' ? window.__opencityTest.car(detail.id) : null;
        window.__crash.push({
          event: name, id: detail.id, speed: detail.speed === undefined ? undefined : Math.round(detail.speed * 100) / 100,
          zone: detail.zone, damage: detail.damage, health: detail.health, point: near(detail.point), localPoint: near(detail.localPoint),
          localNormal: near(detail.localNormal), deltaV: detail.deltaV, other: detail.other?.userData?.vehicleId ?? null, cause: detail.cause,
          part: detail.part, state: detail.state, wheel: detail.wheel, frame: window.__opencity.getFrameCount(),
          pose: state && { position: near(state.position), quaternion: near(state.quaternion) } });
      });
    }
  });
}
const events = () => page.evaluate(() => window.__crash.slice());
const clearLog = () => page.evaluate(() => { window.__crash.length = 0; });

// Damage record of one car: engine-side state, the visual's dents and parts, and where each part sits in model space.
async function inspect(id, watchedParts = []) {
  return page.evaluate((id, parts) => {
    const test = window.__opencityTest;
    const state = test.car(id);
    const visual = test.visualStats(id);
    const names = [...new Set([...Object.keys(visual?.parts ?? {}), ...parts])];
    return { id, modelId: state.modelId, health: state.health, engineDamage: state.engineDamage, zones: state.zones,
      speed: state.speed, position: state.position, quaternion: state.quaternion, lod: state.lod, ambient: state.ambient,
      dentedMeshes: visual?.dentedMeshes ?? null, parts: visual?.parts ?? {}, dent: test.dentField(id) ?? null,
      partCentres: test.partCentres(id, names) ?? {} };
  }, id, watchedParts);
}

// World <-> model space for a pose { position, quaternion }, computed here and independent of the extension.
const rotate = ([qx, qy, qz, qw], [x, y, z]) => {
  const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
  return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
};
const localOf = (pose, point) => rotate([-pose.quaternion[0], -pose.quaternion[1], -pose.quaternion[2], pose.quaternion[3]],
  point.map((value, i) => value - pose.position[i]));
const worldOf = (pose, local) => rotate(pose.quaternion, local).map((value, i) => value + pose.position[i]);

// Photograph `point` from `distance` metres away on the side given by the unit world vector `from`, `lateral` metres to one side
// and `lift` above it, through a fixed camera. The avatar is parked just behind the camera (out of shot, but close enough for the
// observer-driven detailed model LOD to be up).
async function frame(point, from, { distance = 3.4, lateral = 0.9, lift = 0.7 } = {}) {
  const before = await page.evaluate(() => window.__opencity.getFrameCount());
  await page.evaluate((point, from, distance, lateral, lift) => {
    const side = [-from[1], from[0]];
    const eye = [point[0] + from[0] * distance + side[0] * lateral, point[1] + lift, point[2] + from[1] * distance + side[1] * lateral];
    const back = Math.hypot(eye[0] - point[0], eye[2] - point[2]);
    const stand = [eye[0] + (eye[0] - point[0]) / back * 0.7, 0, eye[2] + (eye[2] - point[2]) / back * 0.7];
    const ground = window.__opencity.player.getPose().position[1];
    window.__opencity.player.teleport({ position: [stand[0], ground, stand[2]], yaw: Math.atan2(point[0] - stand[0], point[2] - stand[2]) });
    window.__opencityTest.lookAt(eye, point);
  }, point, from, distance, lateral, lift);
  await wait(start => window.__opencity.getFrameCount() > start + 3, before);
}

// Wait for the cars to be (almost) at rest after the crash, up to `limit` ms.
async function settle(ids, limit = 9000) {
  const until = Date.now() + limit;
  while (Date.now() < until) {
    const speeds = await page.evaluate(ids => ids.map(id => Math.hypot(...(window.__opencityTest.car(id)?.linear ?? [0, 0, 0]))), ids);
    if (speeds.every(speed => speed < 0.25)) return;
    await sleep(200);
  }
}
const lod0 = ids => wait(ids => ids.every(id => window.__opencityTest.visualLod(id) === 0), ids);

// Unit world vector (x, z) from a car's centre out towards the struck point, for looking at it from outside the car.
const outward = (pose, local) => {
  const [x, , z] = rotate(pose.quaternion, [local[0], 0, local[2] * 0.6]);
  const length = Math.hypot(x, z);
  return [x / length, z / length];
};

// Frame a car's struck spot in its present pose and photograph it once the detailed model is up. `hide` lists the other participants
// whose models are hidden for the exposure (the struck flank is otherwise behind the car that hit it; physics is untouched).
async function photograph(name, record, id, pose, local, from, options, hide = []) {
  await frame(worldOf(pose, local), from, options);
  await lod0([id]);
  const toggle = hidden => page.evaluate((ids, hidden) => ids.forEach(id => window.__opencityTest.setHidden(id, hidden)), hide, hidden);
  await toggle(true);
  await frames(8);
  await toggle(true);
  await shot(name, record);
  await toggle(false);
}

// The dent's centroid and mean push sit on the struck face and push inwards (model space). The struck face comes from the
// contact normal (a flat nose or flank is reported at a box corner, so the point alone cannot tell front from side).
function checkDent(label, info, contactLocal, normal) {
  assert.ok(info.dentedMeshes > 0, `${label}: no dented meshes (parts ${JSON.stringify(info.parts)})`);
  assert.ok(info.dent?.vertices > 0, `${label}: dent field is empty`);
  const [cx, , cz] = info.dent.centroid, [px, , pz] = info.dent.push;
  const alongZ = Math.abs(normal[2]) >= Math.abs(normal[0]);
  if (alongZ) {
    assert.equal(Math.sign(cz), Math.sign(contactLocal[2]), `${label}: dent centroid z ${cz} is at the wrong end (contact z ${contactLocal[2]})`);
    assert.equal(Math.sign(pz), -Math.sign(contactLocal[2]), `${label}: dent pushes ${pz} along z, expected inwards`);
  } else {
    assert.equal(Math.sign(cx), Math.sign(contactLocal[0]), `${label}: dent centroid x ${cx} is on the wrong flank (contact x ${contactLocal[0]})`);
    assert.equal(Math.sign(px), -Math.sign(contactLocal[0]), `${label}: dent pushes ${px} along x, expected inwards`);
  }
}

// Side parts (doors, door glass, quarter glass) that took damage must sit on the flank that was struck.
function checkSideParts(label, info, contactLocal) {
  const sided = Object.entries(info.parts).filter(([name]) => /^(Door_|Glass_Door|Glass_Quarter)/.test(name) && info.partCentres[name]);
  for (const [name, mode] of sided) {
    const [x] = info.partCentres[name];
    assert.equal(Math.sign(x), Math.sign(contactLocal[0]), `${label}: ${name} (${mode}) is on the ${x < 0 ? '-X' : '+X'} flank, contact was at x ${contactLocal[0]}`);
  }
  return sided.map(([name, mode]) => `${name}:${mode}`);
}

const caseRecord = name => (report.cases[name] = { passed: false, screenshots: [] });
const summary = info => info && { health: info.health, engineDamage: info.engineDamage, zones: info.zones, dentedMeshes: info.dentedMeshes,
  dent: info.dent && { vertices: info.dent.vertices, peakM: info.dent.peak, centroid: info.dent.centroid, push: info.dent.push, meshes: info.dent.meshes },
  parts: info.parts, partCentres: info.partCentres };
const launch = (id, speed) => page.evaluate((id, speed) => window.__opencityTest.launchCar(id, speed), id, speed);
const firstDamage = (log, id) => log.find(item => item.event === 'vehicle:damaged' && item.id === id);

async function openPlaza(entries, watch, z = 0) {
  // A north-south strip of the yard that is clear 1.2 m either side from z - 20 to z + 20 in both worlds (R7-8b): the old x + 3.8,
  // between the market and the armory, now runs through C16's plaza shop row (legacy) and a street post at x + 3.5 (real).
  const x = -15.5;
  const { cars, origin } = await fixture('vehicle-crash', {
    cars: entries.map(car => ({ ...car, at: [x + car.at[0], z + car.at[1]] })),
    watch: [x + watch[0], z + watch[1]],
  });
  return { cars, origin: [origin[0] + x, origin[1], origin[2] + z] };
}

function flankSetup(gap) {
  return openPlaza([{ modelId: 'aster_sedan', at: [0, 0], yaw: Math.PI / 2 },
    { modelId: 'vireo_coupe', at: [0, gap], yaw: Math.PI }], [-4, -3.5], -4);
}

const flankView = { distance: 3.6, lateral: 0.8 };

// ---- Case 1: a car rams the flank of a parked car at ~40 km/h ----
async function sideCase() {
  const record = caseRecord('side');
  const { cars: [victim, rammer], origin } = await flankSetup(20);
  Object.assign(record, { victim, rammer, targetKmh: 40 });
  await clearLog();
  // Before: the victim's flank that the rammer will hit (world +Z side), nothing has moved yet.
  await photograph('side-1-before', record, victim, { position: origin, quaternion: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
    [-0.9, 0.55, 0], [0.55, 0.84], flankView);
  record.before = { victim: summary(await inspect(victim)), rammer: summary(await inspect(rammer)) };
  await launch(rammer, 40 * KMH);
  await wait(id => window.__crash.some(item => item.event === 'vehicle:damaged' && item.id === id), victim);
  await settle([victim, rammer]);
  const log = record.events = await events();
  const victimHit = firstDamage(log, victim), rammerHit = firstDamage(log, rammer);
  assert.ok(rammerHit, 'the rammer never reported vehicle:damaged');
  record.impactSpeedKmh = Math.round(Math.max(...log.filter(item => item.event === 'vehicle:impact').map(item => item.speed)) * 3.6 * 10) / 10;
  // Where each car was struck, in each car's own frame at the moment of impact, from the world point alone.
  const victimContact = localOf(victimHit.pose, victimHit.point), rammerContact = localOf(rammerHit.pose, rammerHit.point);
  record.contact = { victimLocal: victimContact, rammerLocal: rammerContact, victimEvent: victimHit.localPoint, rammerEvent: rammerHit.localPoint,
    victimZone: victimHit.zone, rammerZone: rammerHit.zone, victimDamage: victimHit.damage, rammerDamage: rammerHit.damage };
  assert.ok(victimContact[0] < -0.6, `victim contact ${victimContact}: a +X-facing car struck from +Z is hit on local -X`);
  assert.ok(rammerContact[2] > 1.5, `rammer contact ${rammerContact} is not at its nose`);
  assert.ok(Math.sign(victimHit.localPoint[0]) === Math.sign(victimContact[0]), `victim localPoint ${victimHit.localPoint} is mirrored against ${victimContact}`);
  assert.equal(victimHit.zone, 'left');
  assert.equal(rammerHit.zone, 'front');
  const now = { victim: await inspect(victim), rammer: await inspect(rammer) };
  await photograph('side-2-after-victim', record, victim, now.victim, victimContact, outward(now.victim, victimContact), { distance: 2.45, lateral: 0.9, lift: 0.9 }, [rammer]);
  await photograph('side-3-after-rammer', record, rammer, now.rammer, rammerContact, outward(now.rammer, rammerContact), { distance: 2.45, lateral: 0.9, lift: 0.9 }, [victim]);
  const after = { victim: await inspect(victim, ['Door_FL', 'Door_FR', 'Door_RL', 'Door_RR']), rammer: await inspect(rammer, ['Bumper_Front', 'Hood']) };
  record.after = { victim: summary(after.victim), rammer: summary(after.rammer) };
  checkDent('victim', after.victim, victimContact, victimHit.localNormal);
  checkDent('rammer', after.rammer, rammerContact, rammerHit.localNormal);
  record.victimSideParts = checkSideParts('victim', after.victim, victimContact);
  record.passed = true;
}

// ---- Case 5: a low-speed bump does nothing ----
async function bumpCase() {
  const record = caseRecord('bump');
  const { cars: [victim, bumper], origin } = await flankSetup(8);
  Object.assign(record, { victim, bumper, targetKmh: 4 });
  await clearLog();
  const pose = { position: origin, quaternion: [0, Math.SQRT1_2, 0, Math.SQRT1_2] };
  await photograph('bump-1-before', record, victim, pose, [-0.9, 0.55, 0], [0.55, 0.84], flankView);
  await launch(bumper, 1.2);
  // Rolls ~4.5 m at 1.2 m/s and touches the flank, then stops against it. Wall-clock time buys less simulation on a slow renderer,
  // so wait for the car to arrive (bounded) instead of for a fixed time, then let it settle against the flank.
  await wait((id, limit) => window.__opencityTest.car(id).position[2] < limit, bumper, origin[2] + 3.6);
  await sleep(2000);
  const log = record.events = await events();
  record.finalBumperZ = await page.evaluate(id => window.__opencityTest.car(id).position[2], bumper);
  const now = await inspect(victim);
  await photograph('bump-2-after', record, victim, now, [-0.9, 0.55, 0], [0.55, 0.84], flankView);
  const after = { victim: await inspect(victim), bumper: await inspect(bumper) };
  record.after = { victim: summary(after.victim), bumper: summary(after.bumper) };
  // The bump did touch: the rolling car was stopped by the parked one (its nose is at the victim's flank, z ~ origin + 0.9 + 2.2).
  assert.ok(record.finalBumperZ < origin[2] + 3.6, `the bumper car never reached the flank (z ${record.finalBumperZ})`);
  assert.equal(log.filter(item => item.event === 'vehicle:damaged').length, 0, 'a < 2 m/s bump produced vehicle:damaged');
  assert.equal(log.filter(item => item.event === 'vehicle:impact').length, 0, 'a < 2 m/s bump produced vehicle:impact');
  for (const state of Object.values(after)) {
    assert.equal(state.health, 1);
    assert.equal(state.engineDamage, 0);
    assert.ok(Object.values(state.zones).every(zone => zone === 0));
    assert.equal(state.dentedMeshes, 0);
  }
  record.passed = true;
}

// ---- Case 2: head-on at ~50 km/h each ----
async function headOnCase() {
  const record = caseRecord('head-on');
  const { cars: [a, b], origin } = await openPlaza([
    { modelId: 'aster_sedan', at: [-0.08, -17], yaw: 0 }, { modelId: 'halden_suv', at: [0.08, 17], yaw: Math.PI },
  ], [-5, .5]);
  Object.assign(record, { a, b, targetKmhEach: 50 });
  await clearLog();
  await frame([origin[0], origin[1] + 0.7, origin[2]], [-1, 0], { distance: 7.5, lateral: 0.6 });
  await shot('head-on-1-before', record);
  await page.evaluate((ids, speed) => ids.forEach(id => window.__opencityTest.launchCar(id, speed)), [a, b], 50 * KMH);
  await wait((a, b) => window.__crash.some(item => item.event === 'vehicle:damaged' && item.id === a && item.other === b), a, b);
  await settle([a, b]);
  const log = record.events = await events();
  const hits = { a: log.find(item => item.event === 'vehicle:damaged' && item.id === a && item.other === b),
    b: log.find(item => item.event === 'vehicle:damaged' && item.id === b && item.other === a) };
  assert.ok(hits.a && hits.b, 'both cars report vehicle:damaged');
  record.impactSpeedKmh = Math.round(Math.max(...log.filter(item => item.event === 'vehicle:impact').map(item => item.speed)) * 3.6 * 10) / 10;
  const contacts = { a: localOf(hits.a.pose, hits.a.point), b: localOf(hits.b.pose, hits.b.point) };
  record.contact = { a: contacts.a, b: contacts.b, aZone: hits.a.zone, bZone: hits.b.zone, aDamage: hits.a.damage, bDamage: hits.b.damage };
  const after = {};
  for (const [key, id, label] of [['a', a, 'aster'], ['b', b, 'halden']]) {
    const now = await inspect(id);
    await photograph(`head-on-${key === 'a' ? 2 : 3}-after-${label}`, record, id, now, contacts[key], [-0.88, key === 'a' ? 0.48 : -0.48],
      { distance: 2.45, lateral: 0.45, lift: 0.9 }, [key === 'a' ? b : a]);
    after[key] = await inspect(id, ['Bumper_Front', 'Hood', 'Glass_Windshield']);
  }
  record.after = { a: summary(after.a), b: summary(after.b) };
  for (const key of ['a', 'b']) {
    // A flat nose is reported at a box corner; the extension files it by the contact normal, so a head-on is the front zone.
    assert.equal(hits[key].zone, 'front', `${key}: a head-on crash is filed under zone ${hits[key].zone} (normal ${hits[key].localNormal}, point ${contacts[key]})`);
    assert.ok(Math.abs(hits[key].localNormal?.[2]) > 0.7, `${key}: the contact normal ${hits[key].localNormal} is not along the car`);
    assert.ok(contacts[key][2] > 1.2, `${key} contact z ${contacts[key][2]} is not at its nose`);
    checkDent(key, after[key], contacts[key], hits[key].localNormal);
  }
  // 100 km/h of closing speed under the shipped crush calibration: the hood buckles open and the front bumper comes away (or at
  // least hangs open) on the car that took the nose hit; it takes a harsher calibration for the bumper to fall off outright.
  const loosened = mode => ['open', 'detached'].includes(mode);
  assert.ok(loosened(after.a.parts.Bumper_Front) || loosened(after.b.parts.Bumper_Front), 'no front bumper came loose');
  assert.ok(loosened(after.a.parts.Hood) || loosened(after.b.parts.Hood), 'no hood opened');
  record.passed = true;
}

// ---- Case 3: AI traffic cars are dynamics bodies and crash like any other (rammer and victim) ----
async function trafficCase() {
  const record = caseRecord('traffic');
  record.runs = {};
  for (const role of ['rammer', 'victim']) {
    const run = record.runs[role] = {};
    await clearLog();
    // Stage both cars at rest in the same lane. Give the striking car speed just before contact,
    // so the traffic controller has no approach in which to brake or steer around the other car.
    const setup = await page.evaluate(role => {
      const test = window.__opencityTest;
      const setup = test.run('traffic-crash', { role, gap: 5.6, speed: 0 });
      const { start: [x, y, z], heading: [dx, , dz], traffic, other } = setup;
      // Start upstream of the seed's queued traffic at the next intersection.
      for (const id of [traffic, other]) {
        const [px, py, pz] = test.car(id).position;
        test.placeCar(id, [px - 7 * dx, py, pz - 7 * dz], setup.yaw);
      }
      window.__opencity.player.teleport({ position: [x - 7 * dx + 5.5 * dz, y, z - 7 * dz - 5.5 * dx], yaw: setup.yaw });
      test.launchCar(role === 'rammer' ? traffic : other, role === 'rammer' ? 15 : 17);
      return setup;
    }, role);
    const { traffic, other } = setup;
    Object.assign(run, { traffic, other, heading: setup.heading });
    const trafficBody = await page.evaluate(id => window.__opencityTest.car(id), traffic);
    run.trafficBody = { tier: trafficBody.tier, ambient: trafficBody.ambient, speed: trafficBody.speed };
    assert.ok(trafficBody.ambient && trafficBody.physicalMassKg > 0, `${role}: the traffic car has no dynamics body`);
    try {
      await wait((a, b) => window.__crash.some(item => item.event === 'vehicle:damaged' && item.id === a && item.other === b),
        role === 'rammer' ? other : traffic, role === 'rammer' ? traffic : other);
    } catch (error) {
      run.events = await events();
      run.final = { traffic: await inspect(traffic), other: await inspect(other) };
      throw error;
    }
    await settle([traffic, other]);
    const log = run.events = await events();
    const pairDamage = (id, partner) => log.find(item => item.event === 'vehicle:damaged' && item.id === id && item.other === partner);
    const hits = { traffic: pairDamage(traffic, other), other: pairDamage(other, traffic) };
    assert.ok(hits.traffic && hits.other, `${role}: both cars report vehicle:damaged (traffic ${Boolean(hits.traffic)}, other ${Boolean(hits.other)})`);
    run.impactSpeedKmh = Math.round(Math.max(...log.filter(item => item.event === 'vehicle:impact').map(item => item.speed)) * 3.6 * 10) / 10;
    const contacts = { traffic: localOf(hits.traffic.pose, hits.traffic.point), other: localOf(hits.other.pose, hits.other.point) };
    run.contact = { ...contacts, zones: { traffic: hits.traffic.zone, other: hits.other.zone }, damage: { traffic: hits.traffic.damage, other: hits.other.damage } };
    const nose = role === 'rammer' ? 'traffic' : 'other', tailKey = role === 'rammer' ? 'other' : 'traffic';
    assert.ok(contacts[nose][2] > 1.5, `${role}: the rammer was hit at ${contacts[nose]}, not at its nose`);
    assert.ok(contacts[tailKey][2] < -1.5, `${role}: the struck car was hit at ${contacts[tailKey]}, not at its tail`);
    const ids = { traffic, other };
    const after = {};
    for (const key of ['traffic', 'other']) {
      // The traffic AI carries on driving once it is free of the wreck (or waits at a red light), so look where the car is now,
      // and skip the exposure when it is still rolling or its detailed model is not up in time: the stats below still count.
      const now = await inspect(ids[key]);
      const name = `traffic-${role}-${key === 'traffic' ? 2 : 3}-after-${key}`;
      if (now.speed > 1) (run.unphotographed ??= []).push(`${name}: still moving (${now.speed.toFixed(1)} m/s)`);
      else {
        try {
          await photograph(name, record, ids[key], now, contacts[key], outward(now, contacts[key]),
            { distance: 2.35, lateral: 0.9, lift: 0.9 }, [ids[key === 'traffic' ? 'other' : 'traffic']]);
        } catch (error) { (run.unphotographed ??= []).push(`${name}: ${error.message}`); }
      }
      const parts = ['Bumper_Front', 'Bumper_Rear', 'Hood', 'Trunk'];
      after[key] = await inspect(ids[key], parts);
      // A rolling car can outrun the observer's detailed model radius during the settle window.
      // Follow its current pose long enough for the accumulated dent to replay on LOD0.
      for (let chase = 0; chase < 6 && !after[key].dent; chase++) {
        const pose = await inspect(ids[key]);
        await frame(worldOf(pose, contacts[key]), outward(pose, contacts[key]), { distance: 2.35, lateral: 0.5, lift: 0.9 });
        await page.waitForFunction(id => window.__opencityTest.visualLod(id) === 0, { polling: 80, timeout: 4_000 }, ids[key]).catch(() => {});
        after[key] = await inspect(ids[key], parts);
      }
    }
    run.after = { traffic: summary(after.traffic), other: summary(after.other) };
    for (const key of ['traffic', 'other']) {
      // A shoved traffic car goes on to hit whatever is ahead of it (see the secondary victim below), so its dent field mixes both
      // ends: there the struck end's panels are checked by name instead.
      if (role === 'victim' && key === 'traffic') {
        assert.ok(after.traffic.dent?.meshes.some(name => /Trunk|Bumper_Rear/.test(name)), `${role}/traffic: no tail panel was dented (${after.traffic.dent?.meshes})`);
      } else checkDent(`${role}/${key}`, after[key], contacts[key], (key === 'traffic' ? hits.traffic : hits.other).localNormal);
    }
    // Traffic against traffic: a car shoved into the ambient traffic ahead of it.
    const secondaryHit = log.find(item => item.event === 'vehicle:damaged' &&
      ![traffic, other].includes(item.id) && [traffic, other].includes(item.other));
    if (secondaryHit) {
      const secondary = secondaryHit.id, contact = localOf(secondaryHit.pose, secondaryHit.point);
      const pose = await inspect(secondary);
      try {
        if (pose.speed > 1) throw new Error(`still moving (${pose.speed.toFixed(1)} m/s)`);
        await photograph(`traffic-${role}-4-secondary`, record, secondary, pose, contact, outward(pose, contact),
          { distance: 2.35, lateral: 0.9, lift: 0.9 }, [traffic]);
      } catch (error) { (run.unphotographed ??= []).push(`secondary ${secondary}: ${error.message}`); }
      run.secondary = { id: secondary, contact, zone: secondaryHit.zone, ...summary(await inspect(secondary, ['Bumper_Rear', 'Trunk'])) };
      assert.ok(run.secondary.dentedMeshes > 0, `${role}: the ambient car that was shoved into (${secondary}) shows no dent`);
    }
    await page.evaluate(() => window.__opencityTest.clearLookAt());
  }
  record.passed = true;
}

// ---- Case 4: police against an ambient-crime suspect (PIT / box) ----
// Near the observer a stop is a physical PIT or box (units steer into the suspect, `crime.maneuvers()` reports them); elsewhere, or
// after a failed attempt, it is the state machine (`pitRange`, `boxSeconds`, `haltCar`). This case records every contact of the suspect's car during a pursuit, photographs the suspect where
// it stops, and reports whether any police contact dented it.
async function pursuitCase() {
  const record = caseRecord('pursuit');
  await page.evaluate(() => {
    if (window.__crimeEvents) return;
    window.__crimeEvents = [];
    for (const type of ['crime:committed', 'incident:pursuit', 'incident:suspect-stopped', 'incident:resolved', 'incident:cancelled']) {
      window.__opencity.on(type, detail => window.__crimeEvents.push({ ...detail, event: type }));
    }
  });
  record.attempts = [];
  const attempts = Number(arg('pursuit-attempts', 3));
  // Every attempt starts where the first did: photographing a suspect moves the player to wherever it stopped, and the real city's
  // traffic is sparse enough away from the yard that no slow civilian car was within the carjack's 70 m there (R7-8b: "no carjack
  // could start" on attempt 2).
  const start = await page.evaluate(() => ({ position: window.__opencityTest.player().position, yaw: window.__opencity.player.getPose().yaw }));
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await page.evaluate(start => { window.__opencityTest.clearLookAt(); window.__opencity.player.teleport(start); }, start);
    await clearLog();
    await page.evaluate(() => { window.__crimeEvents.length = 0; });
    let started;
    for (let tries = 0; tries < 40 && !started?.id; tries++) {
      started = await page.evaluate(seed => {
        const [x, , z] = window.__opencityTest.player().position;
        return window.__opencityTest.crime.trigger('carjack', { near: [x, z], seed, variant: 'traffic' });
      }, 1704 + attempt * 7 + tries);
      if (!started.id) await sleep(1500);
    }
    assert.ok(started?.id, `no carjack could start (${started?.error})`);
    const run = { id: started.id };
    record.attempts.push(run);
    const until = Date.now() + 170_000;
    let incident;
    for (;;) {
      incident = await page.evaluate(id => window.__opencityTest.crime.incidents().find(item => item.id === id), started.id);
      if (incident.state === 'resolved' || incident.phase === 'cancelled' || Date.now() > until) break;
      await sleep(400);
    }
    const crimeEvents = (await page.evaluate(id => window.__crimeEvents.filter(event => event.incidentId === id), started.id));
    const log = await events();
    run.outcome = incident.outcome;
    run.phase = incident.phase;
    run.sequence = crimeEvents.map(event => event.event);
    run.stoppedBy = crimeEvents.find(event => event.event === 'incident:suspect-stopped')?.method ?? null;
    run.suspect = incident.suspectVehicleId ?? null;
    run.units = crimeEvents.find(event => event.event === 'incident:resolved')?.unitIds ?? [];
    run.contacts = log.filter(item => item.event === 'vehicle:impact').map(item => ({ id: item.id, other: item.other, speedKmh: Math.round(item.speed * 36) / 10 }));
    run.damagedCars = [...new Set(log.filter(item => item.event === 'vehicle:damaged').map(item => item.id))];
    run.policeContact = run.contacts.some(item => run.units.includes(item.id) && item.other === run.suspect || item.id === run.suspect && run.units.includes(item.other));
    // A stop's contact scrapes both cars (light, mass-aware damage reported as cause 'pit'): the suspect and a unit each report a dent.
    run.stops = await page.evaluate(() => window.__opencityTest.crime.maneuvers());
    run.pitDamage = [...new Set(log.filter(item => item.event === 'vehicle:damaged' && item.cause === 'pit').map(item => item.id))];
    run.pitZones = Object.fromEntries(log.filter(item => item.event === 'vehicle:damaged' && item.cause === 'pit').map(item => [item.id, item.zone]));
    const suspectHit = run.suspect && firstDamage(log, run.suspect);
    // Where the suspect ended up: photograph it (its first struck spot when it was hit, otherwise its flank).
    const now = run.suspect && await inspect(run.suspect, ['Bumper_Front', 'Bumper_Rear', 'Hood', 'Trunk']).catch(() => null);
    if (now?.position && now.speed < 1) {
      const local = suspectHit ? localOf(suspectHit.pose, suspectHit.point) : [-1, 0.7, 0];
      try {
        await photograph(`pursuit-${attempt + 1}-suspect`, record, run.suspect, now, local, outward(now, local),
          { distance: 3.4, lateral: 1.0, lift: 1.0 });
        run.suspectAfter = summary(now);
      } catch (error) { run.unphotographed = error.message; }
    } else run.unphotographed = now ? `suspect still moving (${now.speed?.toFixed(1)} m/s)` : 'suspect car is gone';
    await page.evaluate(() => window.__opencityTest.clearLookAt());
    console.log(`  pursuit ${attempt + 1}: ${run.sequence.join(' > ')} (${run.outcome}, stopped by ${run.stoppedBy}); contacts ${run.contacts.length}, police contact ${run.policeContact}`);
    // Done once an attempt reached a stop; keep trying other seeds when it never got to one.
    if (run.stoppedBy && (run.policeContact || attempt === attempts - 1)) break;
  }
  assert.ok(record.attempts.some(run => run.sequence.includes('incident:pursuit')), 'no attempt reached a police pursuit');
  record.physicalContact = record.attempts.some(run => run.policeContact);
  // Free-running pursuits only sometimes end in a clean physical stop (crime-smoke stages one deterministically). When a unit did
  // touch the suspect, both cars must show it: damage on the suspect and on a unit (the stop's light 'pit' damage or the physics').
  const touched = record.attempts.filter(run => run.policeContact);
  for (const run of touched) {
    assert.ok(run.damagedCars.includes(run.suspect) && run.damagedCars.some(id => run.units.includes(id)),
      `a police-suspect contact left damage on ${run.damagedCars.join(', ') || 'no car'}, not on the suspect and a unit`);
  }
  record.physicalAttempt = touched.length ? record.attempts.indexOf(touched[0]) + 1 : null;
  record.passed = true;
}

const scenarios = { side: sideCase, 'head-on': headOnCase, traffic: trafficCase, pursuit: pursuitCase, bump: bumpCase };

try {
  assert.ok(chrome, 'Set CHROME_PATH to a Chrome or Edge executable');
  assert.ok(existsSync(resolve(dist ?? resolve(root, 'dist'), 'index.html')), 'Run npm run build first');
  for (const name of cases) assert.ok(scenarios[name], `Unknown case ${name}`);
  await mkdir(out, { recursive: true });
  if (!dist) unlock = await acquireBuildLock(root);
  server = await preview({ root, build: dist ? { outDir: dist } : undefined, preview: { host: '127.0.0.1', port: Number(process.env.OPENCITY_CRASH_PORT ?? 5461), strictPort: true } });
  browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 120_000,
    args: chromeArgs(),
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  });
  report.browser = await browser.version();
  // Cases that need ambient traffic (traffic AI, pursuits) load the city alive; the others keep it empty so nothing else drives into the crash.
  const ambient = { traffic: true, pursuit: true };
  let loaded;
  const open = async name => {
    const live = Boolean(ambient[name]);
    if (loaded === live) return;
    const url = new URL(`?test=1&debug=1&quality=high${live ? '&seed=1704' : '&ambient=off'}&world=${WORLD}`, server.resolvedUrls.local[0]);
    if (process.env.OPENCITY_PHYSICS) url.searchParams.set('physics', process.env.OPENCITY_PHYSICS);
    // Each load gets its own page (R7-8b): reloading the same tab keeps the previous game's wasm and buffers alive, and
    // the real city's second load in one tab stalled after the player stage on HIGH (scripts/smoke-page.mjs).
    page = await freshPage(browser, page);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
    await page.goto(url.href);
    await waitForBoot(page);
    await page.click('#capture');
    await wait(() => Boolean(document.pointerLockElement));
    await installLog();
    loaded = live;
  };
  for (const name of cases) {
    try { await open(name); await scenarios[name](); console.log(`PASS ${name}`); }
    catch (error) {
      (report.cases[name] ??= {}).failure = error.message;
      console.log(`FAIL ${name}: ${error.message}`);
      try { await shot(`${name}-failure`); } catch { /* the page may be gone */ }
      process.exitCode = 1;
    }
  }
  report.passed = !process.exitCode && report.errors.length === 0;
} finally {
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
  await browser?.close();
  if (server) {
    server.httpServer.closeAllConnections?.();
    await new Promise(done => server.httpServer.close(done));
  }
  unlock();
  console.log(`Vehicle crash smoke ${report.passed ? 'passed' : 'failed'}: ${out}`);
}
if (!report.passed) process.exitCode = 1;
