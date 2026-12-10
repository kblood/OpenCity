import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';
import { preview } from 'vite';
import { DISTRICTS, districtAt } from '../src/game/city/districts.js';
import { districtParking, parkedCars } from '../src/game/vehicles/parking.js';
import { kerbSlots, lotSlots } from '../src/game/parking/city-slots.js';
import { insideAny } from '../src/game/city/anchors.js';
import { createTrafficGraph, projectArc, sampleArc } from '../src/systems/traffic/graph.js';
import { acquireBuildLock } from './build-lock.mjs';
import { WORLD, gameCity } from './lib/world.mjs';

// C2: one continuous keyboard drive through every district of the world (and the Outer Reach where the world has it), then a photo per
// district and a GPS route across the city. R7-8b port: the start and the photo spots are anchors (city.anchors, the same names in
// both worlds), the stages are the world's own districts, nothing is a legacy coordinate.
//   node scripts/c2-districts-smoke.mjs [--world=legacy|real] [--photos-only] [--ambient] [--plan-only]
const city = await gameCity();
const anchors = city.anchors;
const legacyParking = parkedCars(city);
// The lanes the game's traffic drives 1.25 m off the kerb (vehicles.curbLanes, read by life.js): the parked cars' lanes and, since T2,
// every lane with a street-parking slot (the kerb and lot slots registered at start). Without the slots the drive kept to the kerb
// line of a legacy street and ran into a parked car (stalled at 88.9 m, a kerb car at (52.55, -15.15)).
const curbLanes = new Set([...legacyParking, ...districtParking(city, legacyParking.length + 1), ...kerbSlots(city), ...lotSlots(city)]
  .map(car => car.lane).filter(Boolean));
const graph = createTrafficGraph(city.laneGraph, { parallelSpacing: 2.65, laneOffsets: edge => curbLanes.has(edge.id) ? [-1.25] : undefined });
// The tour, by the game's district ids. Legacy: the four outer districts, the Outer Reach between the park and Cinderworks (the
// inner on-ramp nearest the park, the inner off-ramp nearest Cinderworks). Real: round the arterial crossing from downtown.
const TOUR = city.real ? ['midrise', 'corridor', 'suburb'] : ['suburbs', 'docks', 'park', 'highway', 'industrial'];
const DISTRICT_IDS = city.real ? city.districts.map(d => d.id) : ['downtown', 'suburbs', 'docks', 'industrial', 'park', ...(city.highway ? ['highway'] : [])];
const out = resolve(process.env.OPENCITY_C2_OUTPUT ?? 'test-results/c2-districts');
const port = Number(process.env.OPENCITY_C2_PORT ?? 5663);
const outDir = process.env.OPENCITY_C2_BUILD ?? 'dist';
const executablePath = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium',
].find(existsSync);
const photosOnly = process.argv.includes('--photos-only');
const planOnly = process.argv.includes('--plan-only');
const ambient = process.argv.includes('--ambient');
// --profile: a CPU profile of the drive's first seconds; each long task in it is reported with the functions that ran in it.
// --profile=<seconds> profiles that much of the drive (sampled every millisecond past 10 s, to keep the profile small): with a
// build that keeps its names (vite build --minify=false) it names what ran in a long task anywhere on the route.
const profileArg = process.argv.find(arg => arg === '--profile' || arg.startsWith('--profile='));
const profileSeconds = !profileArg ? 0 : profileArg === '--profile' ? 10 : Number(profileArg.slice('--profile='.length)) || 10;

/** Stops the CPU profile and lists, per long task, the functions with the most samples in it (self) and the hottest stacks. */
async function longTaskProfile(session, tasks) {
  const { profile } = await session.send('Profiler.stop');
  await session.detach().catch(() => {});
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const label = node => `${node.callFrame.functionName || '(anon)'} ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber + 1}`;
  // profile time is in microseconds from its own origin; performance.now() at Profiler.start anchors it
  const base = session.startedAt - profile.startTime / 1000;
  let time = profile.startTime / 1000;
  const samples = profile.samples.map((id, i) => ({ id, at: base + (time += profile.timeDeltas[i] / 1000) }));
  return tasks.map(([start, duration]) => {
    const inside = samples.filter(sample => sample.at >= start && sample.at <= start + duration);
    const self = new Map(), stacks = new Map(), total = new Map();
    for (const { id } of inside) {
      const leaf = nodes.get(id);
      self.set(label(leaf), (self.get(label(leaf)) ?? 0) + 1);
      const seen = new Set();
      for (let at = id; at; at = parent.get(at)) seen.add(label(nodes.get(at)));
      for (const name of seen) total.set(name, (total.get(name) ?? 0) + 1);
      const stack = [];
      for (let at = id; at && stack.length < 9; at = parent.get(at)) {
        const node = nodes.get(at);
        if (node.callFrame.functionName !== '(root)') stack.push(label(node));
      }
      const key = stack.join(' < ');
      stacks.set(key, (stacks.get(key) ?? 0) + 1);
    }
    const top = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, 10);
    return { start, duration, samples: inside.length, self: top(self), total: [...total].sort((a, b) => b[1] - a[1]).slice(0, 25),
      stacks: top(stacks) };
  });
}
const report = { world: WORLD, errors: [], assets: [], photos: [], checks: {}, visited: {}, labels: {}, drive: [] };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const keys = new Map();
await mkdir(out, { recursive: true });
const release = planOnly ? () => {} : await acquireBuildLock(process.cwd());
let server, browser, page;

function nearest(point, yaw, filter = () => true) {
  let best, low = Infinity;
  for (const lane of graph.lanes) {
    if (!filter(lane)) continue;
    const at = projectArc(lane, point);
    const score = at.distance + 18 * (1 - Math.cos(at.yaw - yaw));
    if (score < low) { best = lane; low = score; }
  }
  return best;
}

/** The block of a district nearest a point (legacy: the district blocks; real: the blocks of that district polygon). */
function districtBlock(id, near) {
  const blocks = city.real ? city.blocks.filter(block => block.realDistrict === id) : city.districtBlocks.filter(block => block.district === id);
  assert.ok(blocks.length, `the ${WORLD} world has blocks in ${id}`);
  const { x, z } = blocks.reduce((best, b) => Math.hypot(b.x - near.x, b.z - near.z) < Math.hypot(best.x - near.x, best.z - near.z) ? b : best);
  return { x, z };
}

/** The stages: a street lane of each district on the tour (inside it, by its block nearest the last stage), the highway as its two ramps. */
function stages() {
  const list = [];
  const startAt = { x: anchors['drive-downtown'].position[0], z: anchors['drive-downtown'].position[2] };
  let last = startAt;
  const blockOf = id => districtBlock(id, last);
  for (const [i, id] of TOUR.entries()) {
    if (id !== 'highway') {
      const point = last = blockOf(id);
      // A lane the game itself places in the district (districtAt, what the HUD names and `visited` reads): a street on the
      // district's edge carries its tag but its traffic side can lie in the next cell (legacy Brindle Quay's i:2:6 to i:3:6).
      list.push({ name: DISTRICTS[id].name, district: id, point,
        filter: edge => !edge.type && edge.district === id &&
          [0.2, 0.5, 0.8].every(f => districtAt(city, sampleArc(edge, edge.length * f)) === id) });
      continue;
    }
    const before = last, after = districtBlock(TOUR[i + 1], last);
    const ramp = (on, to) => city.rampEnds.filter(r => r.on === on && !r.outer).sort((a, b) => Math.hypot(a.x - to.x, a.z - to.z) - Math.hypot(b.x - to.x, b.z - to.z))[0];
    const on = ramp(true, before), off = ramp(false, after);
    list.push({ name: DISTRICTS.highway.name, district: 'highway', id: on.id, ratio: 0.99 });
    list.push({ name: `${DISTRICTS.highway.name} exit`, district: 'highway', id: off.id, ratio: 0.98 });
    last = { x: off.x, z: off.z };
  }
  return list;
}

function plan() {
  const startAnchor = anchors['drive-downtown'];
  const start = { x: startAnchor.position[0], y: 0, z: startAnchor.position[2] };
  const first = nearest(start, startAnchor.yaw);
  const position = { ...sampleArc(first, projectArc(first, start).s) };
  const parts = [];
  let previous = first;
  let from = projectArc(first, start).s;
  const highwayAt = stages().findIndex(stage => stage.district === 'highway');
  for (const stage of stages()) {
    // the street stages before the highway keep off it (closed ramps), so the drive reaches the districts on their streets
    const closed = !stage.id && highwayAt >= 0 && parts.length < highwayAt;
    for (const ramp of city.rampEnds) graph.setClosed(ramp.id, closed);
    const lane = stage.id ? graph.byId.get(stage.id) : closestReachable(previous, stage.point, stage.filter);
    assert.ok(lane, `a lane for ${stage.name}`);
    const route = graph.route(previous.id, lane.id);
    assert.ok(route, `route to ${stage.name}`);
    const to = stage.ratio === undefined ? projectArc(lane, stage.point).s : lane.length * stage.ratio;
    parts.push({ stage, lane, route, from, to });
    previous = lane;
    from = to;
  }
  const segments = [];
  let end = 0;
  for (const { stage, route, from, to } of parts) {
    for (const [i, id] of route.entries()) {
      const edge = graph.byId.get(id);
      const lo = i ? 0 : from;
      const hi = i === route.length - 1 ? to : edge.length;
      const points = [sampleArc(edge, lo), ...edge.segments.filter(segment => segment.start > lo && segment.start < hi)
        .map(segment => segment.a), sampleArc(edge, hi)];
      const limit = edge.type === 'mainline' ? 22 : edge.type === 'ramp' ? 10 : edge.turn && edge.turn !== 'straight' ? 4.7 : 12.5;
      for (let j = 1; j < points.length; j++) {
        const a = points[j - 1], b = points[j], size = distance(a, b);
        if (size < 0.001) continue;
        segments.push({ a, b, size, offset: end, limit, stage: stage.name });
        end += size;
      }
    }
  }
  const stops = [{ name: 'start', at: position }, ...parts.filter(({ stage }) => !stage.id).map(({ stage, lane, to }) => ({ name: stage.name, at: sampleArc(lane, to) }))];
  return { position, segments, end, stops, stages: parts.map(({ stage, lane, route }) => ({ name: stage.name, lane: lane.id, edges: route.length,
    metres: Math.round(segments.filter(s => s.stage === stage.name).reduce((sum, s) => sum + s.size, 0)) })) };
}

/** Of the district's lanes within 60 m of the one nearest `point`, the one the shortest route from `previous` reaches (no U-turn round a block). */
function closestReachable(previous, point, filter) {
  const lanes = graph.lanes.filter(filter).map(lane => ({ lane, distance: projectArc(lane, point).distance }));
  const nearestMetres = Math.min(...lanes.map(item => item.distance));
  let best, low = Infinity;
  for (const { lane, distance } of lanes) {
    if (distance > nearestMetres + 60) continue;
    const route = graph.route(previous.id, lane.id);
    const metres = route?.reduce((sum, id) => sum + graph.byId.get(id).length, 0) ?? Infinity;
    if (metres < low) { best = lane; low = metres; }
  }
  return best;
}

async function setKey(key, down) {
  if ((keys.get(key) ?? false) === down) return;
  if (down) await page.keyboard.down(key);
  else await page.keyboard.up(key);
  keys.set(key, down);
}

const wait = (fn, ...args) => page.waitForFunction(fn, { timeout: 30_000 }, ...args);
const state = () => page.evaluate(() => {
  const game = window.__opencity;
  const { car } = game.getDriveState();
  if (!car) return null;
  const [x, y, z] = car.position, [qx, qy, qz, qw] = car.quaternion;
  return { x, y, z, speed: car.speed, yaw: Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy)),
    district: document.querySelector('.district-label')?.textContent };
});

async function capture(name) {
  const filename = resolve(out, `${name}.png`);
  await page.screenshot({ path: filename });
  report.photos.push(filename);
}

/** A photo pair per stop of the tour (the drive-downtown anchor and every stage's street point): the player stands on that road point
 *  (so its tiles stream in), the camera looks at it from behind and from high to the side. Then the viewpoint-high anchor. */
async function photos() {
  const { stops } = plan();
  const shots = stops.map(({ name, at }) => {
    const [fx, fz] = [Math.sin(at.yaw), Math.cos(at.yaw)];
    const target = [at.x, (at.y ?? 0) + 1, at.z];
    return [name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), target, [
      [at.x - fx * 22, (at.y ?? 0) + 7, at.z - fz * 22],
      [at.x + fz * 38 - fx * 10, (at.y ?? 0) + 26, at.z - fx * 38 - fz * 10],
    ], at];
  });
  const view = anchors['viewpoint-high'];
  if (view) shots.push(['viewpoint-high', view.look, [view.position], { x: view.look[0], y: 0, z: view.look[2] }]);
  for (const [name, at, eyes, stand] of shots) {
    for (const [i, eye] of eyes.entries()) {
      await page.evaluate(({ at, eye, stand }) => {
        window.__opencity.player.teleport({ position: [stand.x, (stand.y ?? 0) + 0.16, stand.z], yaw: 0 });
        window.__opencityTest.lookAt(eye, [at[0], at[1] + 2.4, at[2]]);
      }, { at, eye, stand });
      await delay(700);
      await capture(`${name}-${i + 1}`);
    }
  }
  await page.evaluate(() => window.__opencityTest.clearLookAt());
}

async function drive() {
  const { position, segments, end } = plan();
  // A ?test=1 page opens its entry at once and runs the activation warm-up (shader links, facade links: main-thread tasks of
  // 50-150 ms) in the background since A7h; the timed drive starts after it, as the opencity smoke's tier sampling does.
  await page.evaluate(() => window.__opencity.waitForActivation());
  const id = await page.evaluate(at => {
    const fixture = window.__opencityTest;
    window.__opencity.on('vehicle:seated', () => { window.__c2SeatedAt ??= performance.now(); });
    const id = fixture.spawnCar([at.x, 0.02, at.z], { yaw: at.yaw });
    fixture.approachSeat(id, 'driver');
    return id;
  }, position);
  // --profile starts sampling before the F: Profiler.start is itself a main-thread stall (a 114 ms task with no samples when it
  // started at the drive), and the drive's first long task comes from the seat latch about a second after the entry.
  let profiler = null;
  if (profileSeconds) {
    profiler = await page.target().createCDPSession();
    await profiler.send('Profiler.enable');
    await profiler.send('Profiler.setSamplingInterval', { interval: profileSeconds > 10 ? 1000 : 250 });
    await profiler.send('Profiler.start');
    profiler.startedAt = await page.evaluate(() => performance.now());
    await delay(500);
  }
  await page.keyboard.press('f');
  await wait(id => window.__opencityTest.player().car === id, id);
  // The drive, and its frame budget, starts at the seat latch: since B1 the entry is a walk-in clip of about 3.5 s, and keys
  // pressed before the latch drive nothing. Timed from 350 ms after the F, the budget took in the clip's first second, where a
  // 50-66 ms task (5090, both worlds) was the only frame over 50 ms in the run.
  await wait(() => window.__c2SeatedAt != null);
  await delay(350);
  await page.evaluate(() => {
    let last = performance.now();
    window.__c2Frames = [];
    window.__c2SlowFrames = [];
    window.__c2LongTasks = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__c2LongTasks.push([entry.startTime, entry.duration]);
    });
    observer.observe({ type: 'longtask' });
    window.__c2Observer = observer;
    // A slow frame with no long task: was the main thread descheduled (a heartbeat gap too) or free while the frame waited on
    // the GPU or compositor? A long-animation-frame entry names the scripts and the render work in a frame over 50 ms.
    window.__c2Frames50 = [];
    window.__c2Gaps = [];
    try {
      const frames = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__c2Frames50.push({ start: entry.startTime, duration: entry.duration,
          blocking: entry.blockingDuration, render: entry.renderStart ? entry.startTime + entry.duration - entry.renderStart : null,
          styleAndLayout: entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : null,
          scripts: entry.scripts.slice().sort((a, b) => b.duration - a.duration).slice(0, 4).map(script => ({ duration: script.duration,
            invoker: script.invoker, source: `${script.sourceFunctionName}@${String(script.sourceURL).split('/').pop()}:${script.sourceCharPosition}`,
            forcedLayout: script.forcedStyleAndLayoutDuration })) });
      });
      frames.observe({ type: 'long-animation-frame' });
      window.__c2FrameObserver = frames;
    } catch { window.__c2Frames50 = null; /* no LoAF in this browser */ }
    let beat = performance.now();
    window.__c2Heartbeat = setInterval(() => {
      const now = performance.now();
      if (now - beat > 30) window.__c2Gaps.push([beat, now - beat]);
      beat = now;
    }, 8);
    window.__c2Capture = true;
    // the programs linked so far: a slow frame names the ones that linked in it (a first draw nothing warmed links on the main thread)
    const programs = () => window.__opencity.water?.programs() ?? [];
    let linked = new Set(programs());
    // The JS heap at each frame: a slow frame with no script in it whose heap fell is a garbage collection pause.
    const heap = () => performance.memory?.usedJSHeapSize ?? null;
    let heapBefore = heap();
    function frame(now) {
      if (!window.__c2Capture) return;
      const interval = now - last;
      window.__c2Frames.push(interval);
      const heapNow = heap();
      if (interval > 40) {
        const debug = window.__opencity;
        const car = debug.getDriveState().car;
        const names = programs(), fresh = names.filter(name => !linked.has(name));
        linked = new Set(names);
        window.__c2SlowFrames.push({ start: last, end: now, position: car?.position, speed: car?.speed, linked: fresh,
          transfer: window.__opencityTest?.player().transfer?.kind ?? null, seatedAt: window.__c2SeatedAt ?? null,
          district: document.querySelector('.district-label')?.textContent, streaming: debug.getStreaming?.(),
          heapMB: heapBefore === null ? null : [+(heapBefore / 2 ** 20).toFixed(1), +(heapNow / 2 ** 20).toFixed(1)],
          hour: debug.weather ? +debug.weather.hour.toFixed(3) : null });
      }
      heapBefore = heapNow;
      last = now;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  const started = Date.now();
  let latest = started, lastAdvance = started, checkedDistance = 0, cursor = 0, progress = 0, checkpoint;
  report.drive.push({ at: 0, ...await state() });
  while (Date.now() - started < 205_000) {
    const at = await state();
    assert.ok(at, 'player remains at the wheel');
    report.visited[districtAt(city, at)] = true;
    if (at.district) report.labels[at.district] = true;
    let best = Infinity, chosen = cursor, advance = progress;
    for (let i = Math.max(0, cursor - 2); i < segments.length; i++) {
      const s = segments[i];
      if (s.offset > progress + 30) break;
      const dx = s.b.x - s.a.x, dz = s.b.z - s.a.z;
      const t = Math.max(0, Math.min(1, ((at.x - s.a.x) * dx + (at.z - s.a.z) * dz) / s.size ** 2));
      const along = s.offset + s.size * t;
      const height = (s.a.y ?? 0) + ((s.b.y ?? 0) - (s.a.y ?? 0)) * t;
      const gap = Math.hypot(at.x - s.a.x - dx * t, at.z - s.a.z - dz * t, (at.y - height) * 2);
      if (gap < best) { best = gap; chosen = i; advance = along; }
    }
    cursor = Math.max(cursor, chosen);
    progress = Math.max(progress, advance);
    if (progress - checkedDistance > 2) {
      checkedDistance = progress;
      lastAdvance = Date.now();
    }
    if (!checkpoint && at.y > 5.3) {
      checkpoint = { x: at.x, y: at.y, z: at.z };
      await page.keyboard.press('k');
    }
    if (Date.now() - latest > 1200) {
      report.drive.push({ at: Date.now() - started, progress, stage: segments[cursor].stage, ...at });
      latest = Date.now();
    }
    if (progress > end - 3 && best < 4) break;
    assert.ok(Date.now() - lastAdvance < 12_000, `stalled at ${progress.toFixed(1)} m, ${JSON.stringify(at)}`);
    assert.ok(best < 10, `left planned route at ${progress.toFixed(1)} m, ${JSON.stringify(at)}`);
    const look = Math.min(end, progress + 3.2 + Math.max(0, at.speed) * 0.51);
    let i = cursor, speed = segments[cursor].limit;
    while (i + 1 < segments.length && segments[i].offset + segments[i].size < look) i++;
    for (let j = cursor; j < segments.length && segments[j].offset < progress + 40; j++) {
      const left = Math.max(0, segments[j].offset - progress);
      speed = Math.min(speed, Math.sqrt(segments[j].limit ** 2 + 2 * 4.0 * left));
    }
    const s = segments[i], t = Math.min(1, Math.max(0, (look - s.offset) / s.size));
    const yaw = Math.atan2(s.a.x + (s.b.x - s.a.x) * t - at.x, s.a.z + (s.b.z - s.a.z) * t - at.z);
    const angle = wrap(yaw - at.yaw);
    await setKey('a', angle > 0.048);
    await setKey('d', angle < -0.048);
    await setKey('w', at.speed < speed - 0.25);
    await setKey('s', at.speed > speed + 1.15);
    if (profiler && Date.now() - started > profileSeconds * 1000) {
      report.profile = await longTaskProfile(profiler, await page.evaluate(() => window.__c2LongTasks));
      profiler = null;
    }
    await delay(38);
  }
  if (profiler) {
    report.profile = await longTaskProfile(profiler, await page.evaluate(() => window.__c2LongTasks));
    profiler = null;
  }
  for (const key of keys.keys()) await setKey(key, false);
  report.checks.metres = progress;
  report.checks.plannedMetres = end;
  report.checks.reachedGoal = progress > end - 3;
  report.checks.frames = await page.evaluate(() => {
    window.__c2Capture = false;
    window.__c2Observer.disconnect();
    window.__c2FrameObserver?.disconnect();
    clearInterval(window.__c2Heartbeat);
    // the long animation frames and heartbeat gaps that overlap a slow frame
    for (const slow of window.__c2SlowFrames) {
      const overlaps = (start, end) => start < slow.end && end > slow.start;
      slow.animationFrames = window.__c2Frames50?.filter(entry => overlaps(entry.start, entry.start + entry.duration)) ?? 'unsupported';
      slow.heartbeatGaps = window.__c2Gaps.filter(([start, gap]) => overlaps(start, start + gap));
    }
    const ordered = window.__c2Frames.slice(1).sort((a, b) => a - b);
    return { samples: ordered.length, p95: ordered[Math.ceil(ordered.length * 0.95) - 1],
      max: ordered.at(-1), over50: ordered.filter(ms => ms > 50).length,
      slow: window.__c2SlowFrames, longTasks: window.__c2LongTasks };
  });
  report.checks.streaming = await page.evaluate(() => window.__opencity.getState().streaming);
  await capture('keyboard-drive-finish');
  if (checkpoint && report.checks.reachedGoal) {
    await page.keyboard.press('l');
    await wait(expected => {
      const position = window.__opencity.getDriveState().car?.position;
      return position && Math.hypot(position[0] - expected.x, position[2] - expected.z) < 7 && position[1] > 4.9;
    }, checkpoint);
    report.checks.highwayQuickLoad = await state();
  }
}

if (planOnly) {
  const { position, end, stages: route, segments } = plan();
  // metres of the planned line where a car (0.9 m either side) would touch a street-parking slot
  const slots = [...kerbSlots(city), ...lotSlots(city)].map(({ position: [x, , z], yaw, size: [w, l] }) =>
    ({ center: [x, 0.7, z], size: [w, 1.4, l], orientation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] }));
  let slotMetres = 0;
  const districtMetres = {};
  for (const { a, b, size } of segments) {
    for (let t = 0; t < size; t++) {
      const x = a.x + (b.x - a.x) * t / size, z = a.z + (b.z - a.z) * t / size;
      if (insideAny(slots, x, 0.2, z, 1, 0.9)) slotMetres++;
      const id = districtAt(city, { x, z });
      districtMetres[id] = (districtMetres[id] ?? 0) + 1;
    }
  }
  console.log(JSON.stringify({ world: WORLD, start: [position.x, position.z, position.yaw], metres: Math.round(end), slotMetres, districtMetres, stages: route }, null, 1));
  process.exit(0);
}

try {
  server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port, strictPort: true } });
  browser = await puppeteer.launch({ executablePath, headless: true,
    args: ['--enable-gpu', '--enable-webgl', '--ignore-gpu-blocklist'], defaultViewport: { width: 1280, height: 800 } });
  const session = await browser.target().createCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  report.renderer = gpu.auxAttributes?.glRenderer;
  assert.ok(report.renderer && !/swiftshader|llvmpipe/i.test(report.renderer));
  page = await browser.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) report.assets.push(response.url()); });
  await page.goto(`http://127.0.0.1:${port}/?debug=1&test=1&seed=1704&world=${WORLD}&hour=12${ambient ? '' : '&ambient=off'}`);
  await wait(() => window.__opencity?.getFrameCount() > 0);
  report.quality = await page.evaluate(() => window.__opencity.getState().quality);
  assert.equal(report.quality, 'MEDIUM');
  await page.click('#capture');
  await wait(() => Boolean(document.pointerLockElement));
  await page.mouse.move(640, 396);
  await page.evaluate(() => window.__opencity.waitForActivation());
  let driveError;
  if (!photosOnly) {
    try { await drive(); }
    catch (error) {
      driveError = error;
      await capture('keyboard-drive-failure');
    }
    for (const key of keys.keys()) await setKey(key, false);
    await page.evaluate(() => {
      window.__c2Capture = false;
      window.__opencityTest.reset();
    });
  }
  await photos();
  await page.evaluate(pose => window.__opencity.player.teleport(pose), city.spawns.player);
  await delay(250);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pause-menu[open]');
  await capture('pause-map');
  const map = await page.$eval('.pause-menu canvas', (canvas, edge) => {
    const r = canvas.getBoundingClientRect();
    return { x: r.x + r.width / 2, z: r.y + r.height / 2, scale: r.height / (edge * 2.12) };
  }, city.cityEdge);
  // Legacy: a click on the Outer Reach's south straight routes up a ramp onto the deck (a point above 4 m). Real (no highway): a click on
  // the tour's last street routes there across the city, ending at the click.
  const goal = city.highway ? { x: -26, z: city.highway.edge - 5 } : plan().stops.at(-1).at;
  await page.mouse.click(map.x + goal.x * map.scale, map.z + goal.z * map.scale);
  await page.click('[data-tab="resume"]');
  if (city.highway) await wait(() => window.__opencity.navigation.route().some(point => point.y > 4));
  else await wait(() => window.__opencity.navigation.route().length > 2);
  report.checks.gps = await page.evaluate(goal => {
    const route = window.__opencity.navigation.route(), last = route.at(-1);
    return { points: route.length, maxHeight: Math.max(...route.map(point => point.y ?? 0)), goal, endGap: Math.hypot(last.x - goal.x, last.z - goal.z) };
  }, { x: goal.x, z: goal.z });
  if (!city.highway) assert.ok(report.checks.gps.endGap < 15, `the GPS route ends at the clicked street: ${JSON.stringify(report.checks.gps)}`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pause-menu[open]');
  await capture('pause-gps');
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.assets, []);
  if (driveError) throw driveError;
  if (!photosOnly) {
    assert.ok(report.checks.reachedGoal, `continuous keyboard drive reached the last stage (${TOUR.at(-1)})`);
    assert.deepEqual(Object.keys(report.visited).sort(), [...DISTRICT_IDS].sort(), `every district${city.highway ? ' and the highway' : ''} was visited`);
    const names = TOUR.map(id => DISTRICTS[id].name);
    assert.deepEqual(names.filter(name => !report.labels[name]), [], 'the HUD named every district on the tour');
    assert.equal(report.checks.frames.over50, 0, 'no frame above 50 ms during the drive');
  }
} catch (error) {
  report.failure = error.stack;
  if (page) await capture('failure').catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  release();
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ renderer: report.renderer, quality: report.quality, visited: report.visited, checks: report.checks,
    last: report.drive.at(-1), failure: report.failure }, null, 2));
}
