// Car scratches (GameSystems vehicle-damage scratch-*.js and vehicle-dynamics scratch-marks.js): the projection maths, stroke placement
// from contacts, painting, pool and LRU behaviour, persistence through the dynamics damage record, and the shared shader variant.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createVehicleSystem } from '../src/vendor/extensions/vehicle/index.js';
import { createVehicleDynamicsSystem } from '../src/vendor/extensions/vehicle-dynamics/index.js';
import { impactMarks, scrapeMarks, wantsImpactMarks } from '../src/vendor/extensions/vehicle-dynamics/scratch-marks.js';
import { newDamage } from '../src/vendor/extensions/vehicle-damage/index.js';
import {
  FACE_MIN_WEIGHT, MAX_STROKES, SCRATCH_TIERS, STROKE_KINDS, boundsOf, bumpStroke, faceTexel, faceWeights, gashStrokes, makeStroke,
  newTrail, outwardNormal, pushStrokes, reinforce, sanitizeStroke, sanitizeStrokes, scrapeSample, scrapeSpan, scratchLayout, surfaceSlide, tileUniforms,
} from '../src/vendor/extensions/vehicle-damage/scratch-model.js';
import { MASK_NEUTRAL, clearMask, markedTexels, paintAll, paintStroke } from '../src/vendor/extensions/vehicle-damage/scratch-paint.js';
import { createMaskPool, createScratchSystem } from '../src/vendor/extensions/vehicle-damage/scratch-gpu.js';
import { createDamageVisual } from '../src/vendor/extensions/vehicle-damage/visuals.js';

const BOX = { min: [-0.9, 0.2, -2.2], size: [1.8, 1.3, 4.4] };
const mask = size => ({ size, data: new Uint8Array(size * size * 4) });
const channelSum = (m, channel) => { let sum = 0; for (let i = channel; i < m.data.length; i += 4) sum += m.data[i]; return sum; };
const rect = tile => ({ x0: tile.x, y0: tile.y, x1: tile.x + tile.w, y1: tile.y + tile.h });
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

test('the mask layout packs five non-overlapping face tiles at one texel density', () => {
  for (const atlas of [128, 256, 384, 512]) {
    const layout = scratchLayout(BOX.min, BOX.size, atlas);
    assert.equal(layout.tiles.length, 5);
    layout.tiles.forEach((tile, i) => {
      assert.ok(tile.x >= 0 && tile.y >= 0 && tile.x + tile.w <= atlas && tile.y + tile.h <= atlas, `tile ${i} inside ${atlas}`);
      for (let j = i + 1; j < 5; j++) assert.ok(!overlaps(rect(tile), rect(layout.tiles[j])), `tiles ${i} and ${j} overlap at ${atlas}`);
    });
    // The side face is as long as the car: its width in texels is the car length times the density (to a texel).
    const side = layout.tiles[0];
    assert.ok(Math.abs(side.w - Math.floor(BOX.size[2] * layout.density)) <= 1);
    assert.ok(layout.density > atlas / 12, `density ${layout.density} at ${atlas}`);
  }
  // A full mask resolves better than a low one.
  assert.ok(scratchLayout(BOX.min, BOX.size, 512).density > scratchLayout(BOX.min, BOX.size, 256).density * 1.9);
});

test('a point projects to the tile of the face its normal selects, along the right axes', () => {
  const layout = scratchLayout(BOX.min, BOX.size, 512);
  // Side face (+x): u runs along z, v along y.
  const front = faceTexel(layout, 0, [0.9, 0.2, 2.2]), rear = faceTexel(layout, 0, [0.9, 0.2, -2.2]);
  assert.ok(front[0] > rear[0] + layout.tiles[0].w - 2, 'z maps along the tile width');
  assert.equal(front[1], rear[1], 'height is unchanged along z');
  const high = faceTexel(layout, 0, [0.9, 1.5, 0]);
  assert.ok(high[1] > faceTexel(layout, 0, [0.9, 0.2, 0])[1], 'y maps along the tile height');
  // The two flanks share their axes but not their tiles, so a left scratch never shows on the right.
  assert.notDeepEqual(faceTexel(layout, 0, [0, 0.8, 0]), faceTexel(layout, 1, [0, 0.8, 0]));
  assert.deepEqual(faceWeights(1, 0, 0), [{ face: 0, weight: 1 }]);
  assert.deepEqual(faceWeights(-1, 0, 0).map(f => f.face), [1]);
  assert.deepEqual(faceWeights(0, 0, -1).map(f => f.face), [4]);
  assert.deepEqual(faceWeights(0, 1, 0).map(f => f.face), [2]);
  assert.deepEqual(faceWeights(0, -1, 0), [], 'the underside has no tile');
  const corner = faceWeights(0.7071, 0, 0.7071);
  assert.deepEqual(corner.map(f => f.face), [0, 3]);
  assert.ok(Math.abs(corner[0].weight - 0.5) < 1e-9);
  assert.ok(faceWeights(0.99, 0, 0.1).every(f => f.weight >= FACE_MIN_WEIGHT));
  // Points outside the bounds clamp to the tile edge instead of leaving it.
  const outside = faceTexel(layout, 0, [0, 50, 50]);
  assert.ok(outside[0] <= layout.tiles[0].x + layout.tiles[0].w - 1 && outside[1] <= layout.tiles[0].y + layout.tiles[0].h - 1);
  assert.equal(tileUniforms(layout).length, 5);
  assert.deepEqual(outwardNormal([0.9, 0.7, 0], BOX.min, BOX.size), [1, 0, 0]);
  assert.deepEqual(outwardNormal([0, 0.7, -2.2], BOX.min, BOX.size), [0, 0, -1]);
  assert.deepEqual(boundsOf([[0, 0, 0], [2, 1, 4]], 0).size, [2, 1, 4]);
});

test('a scrape sample draws from where the contact was to where it is, along the slide', () => {
  const trail = newTrail();
  const point = [0.9, 0.7, 0.4], normal = [1, 0, 0];
  // The car drives forward (+z) along a wall on its right: the contact slid backwards along the car, so the older end is ahead.
  const { stroke, added } = scrapeSample(trail, { point, normal, slide: [0, 0, 1], speed: 10, dt: 0.1, serial: 1 });
  assert.ok(added);
  assert.equal(stroke.k, STROKE_KINDS.scrape);
  assert.deepEqual(stroke.b, point);
  assert.ok(stroke.a[2] > point[2] + 0.25, 'older end is ahead along +z');
  assert.ok(Math.abs(stroke.a[0] - point[0]) < 1e-9 && Math.abs(stroke.a[1] - point[1]) < 1e-9, 'the mark runs along the slide, not across');
  // Sliding that is not along the surface leaves no mark; a creep below the speed floor leaves none either.
  assert.equal(scrapeSample(newTrail(), { point, normal, slide: [1, 0, 0], speed: 10, dt: 0.1, serial: 2 }), null);
  assert.equal(scrapeSample(newTrail(), { point, normal, slide: [0, 0, 1], speed: 0.5, dt: 0.1, serial: 3 }), null);
  assert.deepEqual(surfaceSlide([1, 0, 1], [1, 0, 0]).map(v => Math.round(v * 1000) / 1000), [0, 0, 1]);
});

test('a scrape that carries on the same line grows one stroke; a new line starts another', () => {
  const trail = newTrail();
  const first = scrapeSample(trail, { point: [0.9, 0.7, 0.4], normal: [1, 0, 0], slide: [0, 0, 1], speed: 10, dt: 0.1, serial: 1 });
  const grown = scrapeSample(trail, { point: [0.9, 0.7, -0.3], normal: [1, 0, 0], slide: [0, 0, 1], speed: 10, dt: 0.1, serial: 2 });
  assert.equal(grown.added, false);
  assert.equal(grown.stroke, first.stroke, 'the same object grows');
  assert.deepEqual(grown.stroke.b, [0.9, 0.7, -0.3]);
  // Higher up the door: a separate line.
  const apart = scrapeSample(trail, { point: [0.9, 1.1, -0.6], normal: [1, 0, 0], slide: [0, 0, 1], speed: 10, dt: 0.1, serial: 3 });
  assert.ok(apart.added);
  assert.notEqual(apart.stroke, first.stroke);
  // A merged stroke is closed beyond its length cap.
  const long = newTrail();
  let strokes = 0;
  for (let i = 0; i < 80; i++) {
    const result = scrapeSample(long, { point: [0.9, 0.7, 2 - i * 0.25], normal: [1, 0, 0], slide: [0, 0, 1], speed: 12, dt: 0.1, serial: i });
    if (result?.added) strokes++;
  }
  assert.ok(strokes >= 3 && strokes <= 6, `20 m of scrape in ${strokes} strokes`);
});

test('bumps scuff and hard hits gash, scaled by speed and delta-v', () => {
  const small = bumpStroke({ point: [0, 0.6, 2.2], normal: [0, 0, 1], speed: 1.5, serial: 1 });
  const large = bumpStroke({ point: [0, 0.6, 2.2], normal: [0, 0, 1], speed: 8, serial: 1 });
  assert.equal(small.k, STROKE_KINDS.scuff);
  assert.ok(large.w > small.w && large.s > small.s);
  const first = gashStrokes({ point: [0, 0.6, 2.2], normal: [0, 0, 1], deltaV: 3.2, serial: 4, stage: 0 });
  const heavy = gashStrokes({ point: [0, 0.6, 2.2], normal: [0, 0, 1], deltaV: 8, serial: 4, stage: 1 });
  assert.ok(first.every(s => s.k === STROKE_KINDS.gash) && heavy.length > first.length);
  assert.ok(heavy[0].w > first[0].w);
  // The same inputs give the same strokes: a replay is a replay.
  assert.deepEqual(gashStrokes({ point: [0, 0.6, 2.2], normal: [0, 0, 1], deltaV: 3.2, serial: 4, stage: 0 }), first);
});

test('a stroke is validated before it reaches the painter, and the list is capped', () => {
  const good = makeStroke(0, [0.9, 0.7, 1], [0.9, 0.7, 0], [1, 0, 0], 0.04, 0.8, 7);
  assert.deepEqual(sanitizeStroke(JSON.parse(JSON.stringify(good))), good);
  for (const bad of [null, {}, { ...good, k: 9 }, { ...good, a: [NaN, 0, 0] }, { ...good, a: [500, 0, 0] }, { ...good, w: 0 }, { ...good, s: 2 },
    { ...good, seed: 1.5 }, { ...good, n: [9, 0, 0] }, { ...good, b: [0.9, 0.7, 200] }]) {
    assert.equal(sanitizeStroke(bad), null, JSON.stringify(bad));
  }
  assert.equal(sanitizeStrokes('nope').length, 0);
  const list = [];
  pushStrokes(list, Array.from({ length: MAX_STROKES + 20 }, (_, i) => makeStroke(1, [0, 0.5, i * 0.01], [0, 0.5, 0], [1, 0, 0], 0.1, 0.5, i)));
  assert.equal(list.length, MAX_STROKES);
  assert.equal(list[0].seed, 20, 'the oldest strokes go first');
});

test('painting is deterministic, idempotent and stays inside the face tile', () => {
  const layout = scratchLayout(BOX.min, BOX.size, 512);
  const stroke = makeStroke(0, [0.9, 0.7, 1.6], [0.9, 0.7, -1.4], [1, 0, 0], 0.045, 0.9, 12345);
  const a = mask(512), b = mask(512);
  paintStroke(a, layout, stroke);
  paintStroke(b, layout, stroke);
  assert.deepEqual(a.data, b.data, 'same stroke, same pixels');
  const once = Uint8Array.from(a.data);
  paintStroke(a, layout, stroke);
  assert.deepEqual(a.data, once, 'max-blending: painting twice changes nothing');
  assert.ok(channelSum(a, 0) > 0 && channelSum(a, 1) > 0, 'scuff and, for a strong scrape, gouge channels');
  assert.ok(channelSum(a, 1) < channelSum(a, 0) * 0.5, 'gouges only in the middle of the strip');
  // Only the +x tile is touched. The rest stays an empty field: no scuff, no gouge and no direction. (Fresh masks start at zero.)
  const tile = layout.tiles[0];
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    const inside = x >= tile.x && x < tile.x + tile.w && y >= tile.y && y < tile.y + tile.h;
    const at = (y * 512 + x) * 4;
    if (!inside) assert.equal(a.data[at] + a.data[at + 1], 0, `texel ${x},${y}`);
  }
  // The strip's direction is the scrape's: along u (doubled angle 0, so cos 2a = 1 and sin 2a = 0) at full coherence.
  let best = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data[i] > a.data[best]) best = i;
  assert.ok(a.data[best + 2] > 250 && Math.abs(a.data[best + 3] - MASK_NEUTRAL) <= 1, `direction ${a.data[best + 2]}, ${a.data[best + 3]}`);
  // The scrape runs along the tile's u axis: it covers many columns and few rows.
  const columns = new Set(), rows = new Set();
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) if (a.data[(y * 512 + x) * 4] > 100) { columns.add(x); rows.add(y); }
  assert.ok(columns.size > rows.size * 6, `a long streak: ${columns.size} columns, ${rows.size} rows`);
  clearMask(a);
  assert.equal(markedTexels(a), 0);
  assert.equal(a.data[2], MASK_NEUTRAL, 'a cleared texel has no direction');
  // The strip is the contact band: about as tall as the scrape's width allows, not spread over the panel.
  const rowsMarked = new Set();
  paintStroke(a, layout, stroke);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) if (a.data[(y * 512 + x) * 4] > 20) rowsMarked.add(y);
  assert.ok(rowsMarked.size / layout.density < 0.25, `band ${(rowsMarked.size / layout.density).toFixed(2)} m tall`);
});

test('impacts paint short chaotic gouges: low direction coherence, gouge at the centre', () => {
  const layout = scratchLayout(BOX.min, BOX.size, 512);
  const m = mask(512);
  clearMask(m);
  for (const stroke of gashStrokes({ point: [0, 0.6, 2.2], normal: [0, 0, 1], deltaV: 8, serial: 4, stage: 1 })) paintStroke(m, layout, stroke);
  let gouged = 0, coherence = 0;
  for (let i = 0; i < m.data.length; i += 4) {
    if (m.data[i + 1] < 128) continue;
    gouged++;
    coherence += Math.hypot(m.data[i + 2] / 127.5 - 1, m.data[i + 3] / 127.5 - 1);
  }
  assert.ok(gouged > 20, `${gouged} gouged texels`);
  assert.ok(coherence / gouged < 0.5, `coherence ${(coherence / gouged).toFixed(2)}`);
});

test('a glancing hit runs its gouges along the slide and stays at the struck spot', () => {
  const layout = scratchLayout(BOX.min, BOX.size, 512);
  const m = mask(512);
  clearMask(m);
  // The nose struck square-ish at 8 m/s of delta-v while sliding sideways (+x).
  for (const stroke of gashStrokes({ point: [0, 0.6, 2.2], normal: [0, 0, 1], deltaV: 8, serial: 4, stage: 1, slide: [1, 0, 0] })) {
    paintStroke(m, layout, stroke);
  }
  let gouged = 0, along = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    const i = (y * 512 + x) * 4;
    if (m.data[i] > 64 || m.data[i + 1] > 64) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (m.data[i + 1] < 128) continue;
    gouged++;
    along += m.data[i + 2] / 127.5 - 1; // cos of the doubled angle times coherence: 1 along the tile's u axis (model x on the nose)
  }
  assert.ok(gouged > 20 && along / gouged > 0.45, `gouges along the slide: ${(along / gouged).toFixed(2)}`);
  const wide = (x1 - x0) / layout.density, tall = (y1 - y0) / layout.density;
  assert.ok(wide < 0.7 && tall < 0.7, `a corner hit marks ${wide.toFixed(2)} x ${tall.toFixed(2)} m, not the whole panel`);
});

test('scrapes wear in: a longer scrape and a repeat over the same line raise the strength', () => {
  const trail = newTrail();
  const first = scrapeSpan(trail, { front: [0.9, 0.7, 2], rear: [0.9, 0.7, -1], normal: [1, 0, 0], speed: 8, serial: 1 }).stroke;
  const start = first.s;
  assert.ok(start < 0.8, 'a single touch at 30 km/h is worn clear coat, not bare metal');
  for (let i = 0; i < 30; i++) scrapeSpan(trail, { front: [0.9, 0.7, 2], rear: [0.9, 0.7, -1], normal: [1, 0, 0], speed: 8, serial: 2 + i });
  assert.ok(first.s > start + 0.2, `held for half a second: ${start} -> ${first.s}`);
  const list = [makeStroke(0, [0.9, 0.7, 1.5], [0.9, 0.7, -1.5], [1, 0, 0], 0.04, 0.4, 5)];
  const again = makeStroke(0, [0.9, 0.72, 1], [0.9, 0.72, -2], [1, 0, 0], 0.04, 0.4, 6);
  assert.equal(reinforce(list, again), list[0], 'a second pass over the same line deepens the first stroke');
  assert.ok(list[0].s > 0.5 && list[0].b[2] <= -1.99, 'stronger, and long enough to cover both');
  assert.equal(reinforce(list, makeStroke(0, [0.9, 1.1, 1], [0.9, 1.1, -1], [1, 0, 0], 0.04, 0.4, 7)), null, 'a line higher up is its own stroke');
  assert.equal(reinforce(list, makeStroke(0, [-0.9, 0.7, 1], [-0.9, 0.7, -1], [-1, 0, 0], 0.04, 0.4, 8)), null, 'and so is the other flank');
});

test('strokes paint on every face their normal samples, and a corner hit marks both', () => {
  const layout = scratchLayout(BOX.min, BOX.size, 512);
  const stroke = makeStroke(1, [0.8, 0.6, 2.1], [0.8, 0.6, 2.1], [0.7071, 0, 0.7071], 0.18, 0.8, 5);
  const m = mask(512);
  paintStroke(m, layout, stroke);
  const [side, nose] = [layout.tiles[0], layout.tiles[3]];
  const inTile = tile => { let sum = 0; for (let y = tile.y; y < tile.y + tile.h; y++) for (let x = tile.x; x < tile.x + tile.w; x++) sum += m.data[(y * 512 + x) * 4]; return sum; };
  assert.ok(inTile(side) > 0 && inTile(nose) > 0, 'scuff on the flank and on the nose');
  assert.equal(inTile(layout.tiles[1]), 0, 'and not on the far flank');
});

test('tiers: lower resolution, fewer masks, fewer strokes', () => {
  const order = ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL'].map(name => SCRATCH_TIERS[name]);
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i].size < order[i - 1].size && order[i].masks <= order[i - 1].masks && order[i].strokes < order[i - 1].strokes);
  }
  assert.equal(SCRATCH_TIERS.HIGH.size, 512);
});

test('the mask pool reuses released masks and evicts the least recently touched owner past its cap', () => {
  let made = 0;
  const pool = createMaskPool({ make: size => ({ size, data: new Uint8Array(size * size * 4), id: ++made }), capacity: 3 });
  const owners = Array.from({ length: 5 }, (_, i) => ({ name: i, evicted() { this.gone = true; } }));
  const [a, b, c, d, e] = owners;
  const held = [a, b, c].map(owner => pool.acquire(owner, 8));
  assert.equal(pool.live, 3);
  held[0].data[0] = 200;
  pool.touch(a);                      // a is now the most recent; b is the oldest
  pool.acquire(d, 8);
  assert.ok(b.gone && !a.gone && !c.gone, 'b was evicted');
  assert.equal(pool.live, 3);
  assert.equal(made, 3, 'the evicted mask was reused for d');
  pool.release(a);
  const reused = pool.acquire(e, 8);
  assert.equal(made, 3);
  assert.equal(reused.data[0], 0, 'a reused mask is cleared');
  assert.equal(pool.acquire(e, 8), reused, 'asking again returns the same mask');
  assert.equal(pool.evictions, 1);
  // A different size is a different mask.
  pool.acquire(c, 16);
  assert.equal(c.gone, undefined, 'resizing its own mask does not evict it');
});

// ---- the vehicle-dynamics side ----------------------------------------------------------------------------------------------
const identity = [0, 0, 0, 1];
const fakeCar = (id = 'car-1') => ({ id, motion: { quaternion: identity }, damage: newDamage() });
const worldContact = (over = {}) => ({ point: [1, 0.5, 0], normal: [1, 0, 0], speed: 5, ...over });

test('a scraping contact stores a stroke in the car damage record and reports it', () => {
  const car = fakeCar();
  // Moving +z at 10 m/s past a wall on the right (contact normal +x pointing out of the car).
  const events = scrapeMarks(car, worldContact(), [0, 0, 10], [0.9, 0.7, 0.3], 60);
  assert.equal(events.length, 1);
  assert.equal(events[0][0], 'vehicle:scratch');
  assert.equal(events[0][1].id, 'car-1');
  const [stroke] = events[0][1].strokes;
  assert.equal(stroke.k, STROKE_KINDS.scrape);
  assert.deepEqual(car.damage.scratches, [stroke]);
  assert.ok(stroke.a[2] > stroke.b[2], 'drawn along the slide');
  // The next sample on the same line extends it and does not add a second entry.
  const again = scrapeMarks(car, worldContact(), [0, 0, 10], [0.9, 0.7, -0.6], 66);
  assert.equal(again[0][1].extended, true);
  assert.equal(car.damage.scratches.length, 1);
  assert.ok(Math.abs(car.damage.scratches[0].b[2] + 0.6) < 1e-9);
  // Much later (a cold trail), the same line scraped again deepens the stored stroke instead of adding one.
  const before = car.damage.scratches[0].s;
  const later = scrapeMarks(car, worldContact(), [0, 0, 10], [0.9, 0.7, 0.2], 600);
  assert.equal(car.damage.scratches.length, 1);
  assert.equal(later[0][1].extended, true);
  assert.ok(car.damage.scratches[0].s > before);
});

test('a light bump scuffs once; a hard hit gashes at 3 and again at 7 m/s of delta-v', () => {
  const car = fakeCar();
  const crash = { id: 3, deltaV: 0.8, gashes: 0 };
  assert.equal(wantsImpactMarks({ speed: 0.5 }, crash, true), false, 'a nudge below the floor marks nothing');
  assert.equal(wantsImpactMarks({ speed: 1.6 }, crash, true), true);
  assert.equal(wantsImpactMarks({ speed: 1.6 }, crash, false), false, 'continuing contact adds no scuff');
  const bump = impactMarks(car, { speed: 1.6 }, crash, true, [0, 0.5, 2.2], [0, 0, 1]);
  assert.equal(bump.length, 1);
  assert.equal(car.damage.scratches[0].k, STROKE_KINDS.scuff);
  crash.deltaV = 3.4;
  assert.equal(wantsImpactMarks({ speed: 8 }, crash, false), true);
  const first = impactMarks(car, { speed: 8 }, crash, false, [0, 0.5, 2.2], [0, 0, 1]);
  assert.ok(first[0][1].strokes.every(s => s.k === STROKE_KINDS.gash));
  assert.equal(impactMarks(car, { speed: 8 }, crash, false, [0, 0.5, 2.2], [0, 0, 1]).length, 0, 'once per stage');
  crash.deltaV = 7.5;
  assert.equal(impactMarks(car, { speed: 8 }, crash, false, [0, 0.5, 2.2], [0, 0, 1]).length, 1);
  assert.equal(crash.gashes, 2);
});

test('scratches survive a dynamics capture and restore, and a bad record is dropped', async () => {
  const { vehicleModel } = await import('../src/game/vehicles/catalog.js');
  const core = createVehicleSystem();
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, quality: 'minimal' });
  core.add('c1', { definition: vehicleModel('aster_sedan').definition });
  dynamics.add('c1');
  const seen = [];
  const stroke = makeStroke(0, [0.9, 0.7, 1], [0.9, 0.7, -0.5], [1, 0, 0], 0.04, 0.9, 99);
  assert.equal(dynamics.state('c1').scratches, undefined, 'a clean car reports no scratches');
  assert.equal(dynamics.addScratches('c1', [stroke, { junk: true }]), 1);
  assert.equal(dynamics.state('c1').scratches.length, 1);
  const saved = JSON.parse(JSON.stringify(dynamics.capture()));
  assert.deepEqual(saved.vehicles[0].damage.scratches, [stroke]);
  saved.vehicles[0].damage.scratches.push({ k: 7 }, { ...stroke, a: [1e9, 0, 0] });
  dynamics.clearScratches('c1');
  assert.equal(dynamics.state('c1').scratches, undefined);
  dynamics.restore?.(saved);
  assert.deepEqual(dynamics.state('c1').scratches, [stroke], 'only the valid stroke came back');
  const repaired = dynamics.setBodyDamage('c1', newDamage());
  assert.equal(repaired.scratches, undefined, 'a repair resets the damage record and the scratches with it');
  void seen;
});

// ---- the GPU side: one shader variant, lazy masks, restore on dispose ----------------------------------------------------------
function carRoot(color = '#33aa66') {
  const root = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ name: 'Paint', color, roughness: 0.4, clearcoat: 1 });
  const glass = new THREE.MeshPhysicalMaterial({ name: 'Glass_Tinted', color: '#223344', transparent: true, opacity: 0.4 });
  const tire = new THREE.MeshStandardMaterial({ name: 'Rubber_Tire', color: '#111' });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 4.4, 4, 2, 8), paint);
  body.name = 'Body_Shell';
  body.position.y = 0.6;
  const pane = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2, 2, 2, 2), glass);
  pane.name = 'Glass_Windows';
  pane.position.y = 1.1;
  const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.2, 8), tire);
  wheel.name = 'Tire_FL';
  root.add(body, pane, wheel);
  root.updateWorldMatrix(true, true);
  return { root, body, pane, wheel, paint, glass };
}

test('a car allocates nothing until its first scratch, then swaps only paint and glass meshes onto the shared variant', () => {
  const system = createScratchSystem({ THREE });
  const { root, body, pane, wheel, paint, glass } = carRoot();
  glass.onBeforeCompile = shader => {
    assert.equal(shader.uniforms.uScratchMap, undefined);
    shader.uniforms.uRoofGlass = { value: 1 };
  };
  glass.customProgramCacheKey = function () { return this.onBeforeCompile.toString(); };
  const skin = system.attach(root, { quality: 'HIGH' });
  assert.equal(system.stats.created, 0);
  assert.equal(body.material, paint, 'untouched while pristine');
  skin.set([]);
  assert.equal(skin.active, false);
  assert.equal(system.stats.created, 0);
  skin.add([makeStroke(0, [0.9, 1, 1], [0.9, 1, -1], [1, 0, 0], 0.04, 0.9, 3)]);
  assert.equal(system.stats.created, 1);
  assert.equal(system.stats.live, 1);
  assert.notEqual(body.material, paint);
  assert.notEqual(pane.material, glass);
  assert.equal(wheel.material.name, 'Rubber_Tire', 'tyres keep their material');
  assert.equal(body.material.color.getHex(), paint.color.getHex());
  const key = body.material.customProgramCacheKey();
  assert.ok(key.startsWith(paint.customProgramCacheKey() + "|"));
  assert.match(key, /oc-scratch/);
  // Two different cars share one program key, so the renderer compiles one variant: no per-car shader.
  const second = carRoot('#aa3333');
  const other = system.attach(second.root, { quality: 'HIGH' });
  other.add([makeStroke(1, [0.9, 1, 0], [0.9, 1, 0], [1, 0, 0], 0.2, 0.8, 9)]);
  assert.equal(second.body.material.customProgramCacheKey(), key);
  assert.equal(system.stats.live, 2);
  // The shader patch is applied to the program source with the uniforms of its own car.
  const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader:
    '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>' };
  body.material.onBeforeCompile(shader, null);
  assert.match(shader.vertexShader, /vScratchP/);
  assert.match(shader.fragmentShader, /ocScratch\(\);/);
  assert.match(shader.fragmentShader, /material\.clearcoat \*=/);
  assert.equal(shader.uniforms.uScratchMap, skin.uniforms.uScratchMap);
  assert.notEqual(shader.uniforms.uScratchMap, other.uniforms.uScratchMap);
  assert.equal(shader.uniforms.uScratchMode.value, 0);
  assert.equal(skin.uniforms.uScratchDetail.value, 1, 'HIGH draws both direction bins and groove normals');
  const glassShader = { uniforms: {}, vertexShader: shader.vertexShader.slice(0, 0) + '#include <common>', fragmentShader: '#include <common>' };
  pane.material.onBeforeCompile(glassShader, null);
  assert.equal(glassShader.uniforms.uRoofGlass.value, 1);
  assert.ok(pane.material.customProgramCacheKey().startsWith(glass.customProgramCacheKey() + '|'));
  assert.equal(glassShader.uniforms.uScratchMode.value, 1, 'glass is scuffed, not scratched');
  skin.dispose();
  assert.equal(body.material, paint);
  assert.equal(pane.material, glass);
  assert.equal(system.stats.live, 1, 'the mask went back to the pool');
  assert.equal(system.stats.idle, 1);
  system.dispose();
});

test('set replaces a marked car\'s marks, and an empty list hands the mask back so the car draws clean', () => {
  const system = createScratchSystem({ THREE });
  const { root } = carRoot();
  const skin = system.attach(root, { quality: 'HIGH' });
  const blank = skin.uniforms.uScratchMap.value;
  const scrape = makeStroke(0, [0.9, 1, 1], [0.9, 1, -1], [1, 0, 0], 0.04, 0.9, 3);
  const scuff = makeStroke(1, [-0.9, 1, 0], [-0.9, 1, 0], [-1, 0, 0], 0.2, 0.8, 9);
  skin.set([scrape]);
  assert.notEqual(skin.uniforms.uScratchMap.value, blank);
  skin.set([scuff]);
  // The same car given only the scuff from the start: the scrape must be gone, not kept under the scuff.
  const fresh = system.attach(carRoot().root, { quality: 'HIGH' });
  fresh.set([scuff]);
  assert.deepEqual(Array.from(skin.mask.data), Array.from(fresh.mask.data));
  fresh.dispose();
  assert.equal(system.stats.live, 1);
  skin.set([]);
  assert.equal(skin.masked, false);
  assert.equal(skin.uniforms.uScratchMap.value, blank, 'the car samples the empty field again');
  assert.equal(system.stats.live, 0, 'the mask went back to the pool');
  skin.tick();
  assert.equal(skin.masked, false, 'a clean car does not take a mask back');
  system.dispose();
});

test('masks are evicted least recently drawn first and come back, repainted, when that car is drawn again', () => {
  let clock = 0;
  const system = createScratchSystem({ THREE, now: () => clock });
  const cars = Array.from({ length: SCRATCH_TIERS.MINIMAL.masks + 1 }, () => carRoot());
  const skins = cars.map(({ root }) => system.attach(root, { quality: 'MINIMAL' }));
  const stroke = i => makeStroke(0, [0.9, 1, 1], [0.9, 1, -1], [1, 0, 0], 0.05, 0.9, 40 + i);
  skins.forEach((skin, i) => { clock += 10; skin.add([stroke(i)]); });
  assert.equal(system.stats.live, SCRATCH_TIERS.MINIMAL.masks, 'capped');
  assert.equal(system.stats.evictions, 1);
  assert.equal(skins[0].masked, false, 'the first car lost its mask');
  assert.ok(skins[0].strokes.length === 1, 'but keeps its strokes');
  assert.equal(skins[0].uniforms.uScratchMap.value.image.width, 1, 'and draws with the blank mask meanwhile');
  clock += 100;
  skins[0].tick();
  assert.equal(skins[0].masked, false, 'it waits before taking a mask back, so two drawn cars cannot thrash');
  clock += 4000;
  skins[0].tick();
  assert.equal(skins[0].masked, true);
  assert.ok(markedTexels(skins[0].mask) > 50, 'repainted from its strokes');
  assert.equal(system.stats.live, SCRATCH_TIERS.MINIMAL.masks);
  assert.equal(system.stats.created, SCRATCH_TIERS.MINIMAL.masks, 'masks are recycled, never grown past the cap');
  system.dispose();
});

test('a growing scrape re-uploads at most every 90 ms', () => {
  let clock = 0;
  const system = createScratchSystem({ THREE, now: () => clock });
  const { root } = carRoot();
  const skin = system.attach(root, { quality: 'MEDIUM' });
  const stroke = makeStroke(0, [0.9, 1, 1], [0.9, 1, 0.5], [1, 0, 0], 0.04, 0.9, 77);
  skin.add([stroke]);
  skin.tick();
  const base = system.stats.uploads;
  for (let i = 0; i < 20; i++) {
    clock += 16;
    stroke.b = [0.9, 1, 0.5 - i * 0.1];
    skin.add([stroke]);
    skin.tick();
  }
  const uploads = system.stats.uploads - base;
  assert.ok(uploads >= 2 && uploads <= 5, `${uploads} uploads for 320 ms of scraping`);
  assert.equal(skin.strokes.length, 1, 'the grown stroke replaced itself');
  // The grown stroke is painted again at the upload cadence, not on each of the 20 contact ticks.
  assert.ok(system.stats.strokePaints <= 6, `${system.stats.strokePaints} repaints for 20 growth ticks`);
  // And what was painted late is what painting it at once would have given.
  const direct = { size: skin.mask.size, data: new Uint8Array(skin.mask.data.length) };
  clearMask(direct);
  clock += 1000;
  skin.tick();
  paintStroke(direct, skin.layout, stroke);
  assert.deepEqual(skin.mask.data, direct.data);
  system.dispose();
});

test('through a damage visual: a wreck repaint and a dispose put the real materials back and keep scratches on the wreck', () => {
  const system = createScratchSystem({ THREE });
  const { root, body, paint } = carRoot();
  const visual = createDamageVisual({ THREE, root, quality: 'MEDIUM', scratches: system });
  visual.scratch.set([makeStroke(0, [0.9, 1, 1], [0.9, 1, -1], [1, 0, 0], 0.04, 0.9, 3)]);
  const scratched = body.material;
  assert.notEqual(scratched, paint);
  visual.apply({ health: 0 }, { front: 1, rear: 1, left: 1, right: 1 });   // a wreck repaints every mesh
  assert.notEqual(body.material, scratched, 'the wreck coat is its own material');
  assert.match(body.material.customProgramCacheKey(), /oc-scratch/, 'and still carries the scratch patch');
  assert.equal(body.material.color.getHex(), new THREE.Color('#282726').getHex());
  visual.dispose();
  assert.equal(body.material, paint, 'dispose restores the original material, not a scratch clone');
  system.dispose();
});

test('a visual with no scratch system, or no scratches, costs nothing', () => {
  const { root, body, paint } = carRoot();
  const plain = createDamageVisual({ THREE, root, quality: 'LOW' });
  assert.equal(plain.scratch, undefined);
  plain.enforce();
  const system = createScratchSystem({ THREE });
  const visual = createDamageVisual({ THREE, root, quality: 'LOW', scratches: system });
  visual.enforce();
  assert.equal(body.material, paint);
  assert.equal(system.stats.created, 0);
  visual.dispose();
  system.dispose();
});

test('a material that already carries its own shader patch keeps it, in order, through the swap and a damage repaint', () => {
  const system = createScratchSystem({ THREE });
  const { root, body, paint } = carRoot();
  const seen = [];
  paint.onBeforeCompile = shader => { seen.push('own'); shader.fragmentShader = '// own\n' + shader.fragmentShader; };
  paint.customProgramCacheKey = () => 'own-key';
  const skin = system.attach(root, { quality: 'MEDIUM' });
  skin.add([makeStroke(0, [0.9, 1, 1], [0.9, 1, -1], [1, 0, 0], 0.04, 0.9, 3)]);
  const swapped = body.material;
  assert.notEqual(swapped, paint);
  assert.match(swapped.customProgramCacheKey(), /^own-key\|oc-scratch/);
  const shader = { uniforms: {}, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <color_fragment>' };
  swapped.onBeforeCompile(shader, null);
  assert.deepEqual(seen, ['own']);
  assert.match(shader.fragmentShader, /^\/\/ own/);
  assert.match(shader.fragmentShader, /ocScratch\(\);/);
  // The damage visual's repaint clones the patched material: both layers come along, once.
  const copy = swapped.clone();
  skin.inherit(copy, swapped);
  assert.equal(copy.customProgramCacheKey(), swapped.customProgramCacheKey());
  const again = { uniforms: {}, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <color_fragment>' };
  copy.onBeforeCompile(again, null);
  assert.equal(seen.length, 2);
  assert.equal(again.fragmentShader.split('uniform sampler2D uScratchMap').length - 1, 1, 'the scratch patch is applied once');
  system.dispose();
});

// ---- a real wall scrape (Jolt, the city physics) -----------------------------------------------------------------------------------
// The adapter only reports a contact while the bodies close on each other, so a car that settles into sliding along a wall goes quiet: the
// dynamics layer's sideways probe has to carry the scrape on, or a long rub would leave one short mark.
test('a car rubbing a wall leaves one long scrape along its slide, not a single short mark', async () => {
  const [{ generateCity }, { COLLISION, createCityPhysics, FIXED_STEP }, { vehicleModel }, { bodyTuning }, { createVehicleSystem }] = await Promise.all([
    import('../src/game/city/generate.js'), import('../src/game/physics.js'), import('../src/game/vehicles/catalog.js'),
    import('../src/game/vehicles/collider-tuning.js'), import('../src/vendor/extensions/vehicle/index.js')]);
  const physics = await createCityPhysics(generateCity({ seed: 1704 }), { backend: 'jolt', tier: 'medium' });
  const events = [];
  const core = createVehicleSystem({ emit() {} });
  const dynamics = createVehicleDynamicsSystem({ vehicle: core, physics: physics.adapter, stepPhysics: dt => physics.adapter.stepFixed(dt),
    isPedestrian: () => false, scrapeEvents: true, emit: (name, payload) => events.push([name, payload]) });
  const { definition } = vehicleModel('aster_sedan');
  core.add('car', { definition });
  dynamics.add('car', { tier: 'medium', tuning: bodyTuning(definition), group: COLLISION.vehicle, mask: -1,
    motion: { position: [0, 0.3, 0], quaternion: [0, 0, 0, 1], linear: [0, 0, 14], angular: [0, 0, 0] } });
  core.start?.('car');
  // A 60 m wall just left of the car (it heads along +z; negative steering drifts it onto the wall), starting level with the car.
  const wall = [-1.6, 1.5, 28];
  physics.adapter.addBody([{ type: 'box', size: [0.6, 3, 60], offset: [0, 0, 0] }], 0, { position: wall }, { userData: { surface: 'concrete' }, contacts: false, group: COLLISION.city });
  core.setControls('car', { throttle: 0.5, gear: 1, handbrake: false, steer: -0.12 });
  for (let i = 0; i < 120 * 4; i++) dynamics.step(FIXED_STEP);
  physics.dispose?.();
  const scratch = events.filter(([name]) => name === 'vehicle:scratch').flatMap(([, payload]) => payload.strokes);
  const scrapes = (dynamics.state('car').scratches ?? []).filter(stroke => stroke.k === STROKE_KINDS.scrape);
  assert.ok(scratch.length, 'the rub reported scratch strokes');
  assert.ok(scrapes.length > 0, 'a scrape stroke is stored on the car');
  const longest = Math.max(...scrapes.map(({ a, b }) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])));
  assert.ok(longest > 3.5, `the scrape is long (${longest.toFixed(2)} m)`);
  const [first] = scrapes.sort((p, q) => Math.hypot(...q.a.map((v, i) => v - q.b[i])) - Math.hypot(...p.a.map((v, i) => v - p.b[i])));
  const along = [first.b[0] - first.a[0], first.b[1] - first.a[1], first.b[2] - first.a[2]];
  assert.ok(Math.abs(along[2]) > 0.9 * Math.hypot(...along), 'it runs along the car (the slide direction), not across it');
});

test('a flank scrape covers the touching span at once, grows with more contact, and a new line starts another',() => {
  const trail = newTrail(), normal = [1, 0, 0];
  const first = scrapeSpan(trail, { front: [0.9, 0.6, 1], rear: [0.9, 0.6, -0.5], normal, speed: 9, serial: 1 });
  assert.equal(first.added, true);
  assert.equal(first.stroke.k, STROKE_KINDS.scrape);
  const grown = scrapeSpan(trail, { front: [0.9, 0.6, 2], rear: [0.9, 0.6, -2], normal, speed: 9, serial: 2 });
  assert.equal(grown.added, false);
  assert.equal(grown.stroke, first.stroke);
  assert.ok(Math.abs(first.stroke.a[2] - first.stroke.b[2]) >= 3.9, 'it grew to the larger span');
  assert.ok(Math.abs(first.stroke.a[2] - 2) < 0.02 && Math.abs(first.stroke.b[2] + 2) < 0.02);
  const other = scrapeSpan(trail, { front: [0.9, 1.2, 1], rear: [0.9, 1.2, -1], normal, speed: 9, serial: 3 });
  assert.equal(other.added, true, 'a line at another height is its own stroke');
  assert.equal(scrapeSpan(newTrail(), { front: [0.9, 0.6, 1], rear: [0.9, 0.6, -1], normal, speed: 0.4, serial: 4 }), null, 'too slow to mark');
});
