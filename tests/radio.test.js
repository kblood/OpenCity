import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { oggDuration } from '../tools/radio-durations.mjs';
import { muffleCutoff } from '../src/game/sound/radio.js';
import { createSchedule, hashText, normalizeManifest } from '../src/game/sound/radio-schedule.js';

const base = 'http://localhost/audio/radio/stations.json';
const clip = (title, duration, extra = {}) => ({ title, src: [title + '.ogg', title + '.mp3'], duration, ...extra });
const station = (id, extra = {}) => ({
  id, name: id.toUpperCase(), frequency: '88.1', tracks: [clip('a', 100), clip('b', 80), clip('c', 120), clip('d', 60)],
  dj: [clip('dj1', 5), clip('dj2', 7)], ads: [clip('ad1', 20)], ...extra,
});
const build = (raw = station('one')) => {
  const { stations, problems } = normalizeManifest({ stations: [raw] }, base);
  assert.deepEqual(problems, []);
  return createSchedule(stations[0]);
};

test('the shipped manifest is valid and its durations match its files', () => {
  const file = new URL('../public/audio/radio/stations.json', import.meta.url);
  const { stations, problems } = normalizeManifest(JSON.parse(readFileSync(file, 'utf8')), base);
  assert.deepEqual(problems, []);
  assert.ok(stations.length >= 3);
  for (const item of stations) {
    // Placeholder stations are test signals with a DJ clip and an ad; real stations only need music (the voice lane adds dj/ads later).
    assert.equal(item.placeholder, item.id.startsWith('placeholder-'), item.id + ' placeholder flag matches its id');
    assert.ok(item.tracks.length);
    if (item.placeholder) assert.ok(item.dj.length && item.ads.length);
    for (const entry of [...item.tracks, ...item.dj, ...item.ads]) {
      assert.ok(entry.srcs[0].startsWith('http://localhost/audio/radio/'));
      const file = new URL('../public' + new URL(entry.srcs[0]).pathname, import.meta.url);
      assert.ok(Math.abs(oggDuration(readFileSync(file)) - entry.duration) < .05, entry.srcs[0] + ' duration');
    }
  }
});

test('manifest validation drops bad stations and clips and reports why', () => {
  const { stations, problems } = normalizeManifest({ stations: [
    station('ok'), station('ok'), { name: 'no id', tracks: [clip('a', 5)] }, { id: 'empty', tracks: [] },
    { id: 'bad-clips', tracks: [{ src: [], duration: 10 }, { src: ['x.ogg'], duration: 'long' }, clip('fine', 30)], rotation: { tracksPerBreak: 99 } },
  ] }, base);
  assert.deepEqual(stations.map(item => item.id), ['ok', 'bad-clips']);
  assert.equal(stations[1].tracks.length, 1);
  assert.equal(stations[1].rotation.tracksPerBreak, 8);
  assert.equal(problems.length, 5);
  assert.deepEqual(normalizeManifest({}, base).stations, []);
  assert.deepEqual(normalizeManifest(null, base).stations, []);
});

test('sources resolve against the manifest URL and keep their fallback order', () => {
  const { stations } = normalizeManifest({ stations: [station('one')] }, base);
  assert.deepEqual(stations[0].tracks[0].srcs, ['http://localhost/audio/radio/a.ogg', 'http://localhost/audio/radio/a.mp3']);
});

test('a cycle plays every track once with fixed break slots, so its length is constant', () => {
  const schedule = build();
  const total = 100 + 80 + 120 + 60;
  for (let cycle = 0; cycle < 6; cycle++) {
    const seen = [];
    let cursor = schedule.locate(cycle * schedule.length + .01);
    while (cursor.cycle === cycle) { seen.push(cursor.item); cursor = schedule.next(cursor); }
    assert.equal(seen.filter(item => item.kind === 'track').length, 4);
    assert.equal(new Set(seen.filter(item => item.kind === 'track').map(item => item.title)).size, 4);
    assert.ok(Math.abs(seen.reduce((sum, item) => sum + item.duration, 0) - schedule.length) < 1e-9);
    assert.ok(schedule.length > total);
    assert.ok(seen.some(item => item.kind === 'dj') && seen.some(item => item.kind === 'track'));
  }
});

test('the live clock is deterministic and lands mid-song on a switch', () => {
  const one = build(), two = build();
  const t = 1.7e9 + 12345.6;
  const a = one.locate(one.time(t)), b = two.locate(two.time(t));
  assert.equal(a.item.title, b.item.title);
  assert.equal(a.offset, b.offset);
  assert.ok(Math.abs(a.startsAt + a.offset - one.time(t)) < 1e-6);
  // Walking the programme second by second never skips or overlaps an item.
  let cursor = one.locate(one.time(t));
  for (let i = 0; i < 40; i++) {
    const next = one.next(cursor);
    assert.ok(Math.abs(next.startsAt - cursor.endsAt) < 1e-9);
    const probe = one.locate(next.startsAt + .001);
    assert.equal(probe.item.title, next.item.title);
    assert.equal(probe.index, next.index);
    cursor = next;
  }
  // Across many instants the offset always lies inside the item.
  for (let i = 0; i < 500; i++) {
    const at = one.locate(i * 37.31 + 1e6);
    assert.ok(at.offset >= 0 && at.offset <= at.item.duration);
  }
});

test('stations run out of step with one another', () => {
  const phases = ['neon', 'lowtide', 'pulse', 'dust'].map(id => build(station(id)).phase);
  assert.equal(new Set(phases.map(Math.round)).size, 4);
  assert.equal(hashText('neon'), hashText('neon'));
});

test('a station with one track and no breaks loops, and ads rotate through breaks', () => {
  const solo = build({ id: 'solo', tracks: [clip('only', 30)] });
  assert.equal(solo.length, 30);
  assert.equal(solo.locate(65).item.title, 'only');
  assert.ok(Math.abs(solo.locate(65).offset - 5) < 1e-9);
  const ads = build(station('ads', { rotation: { tracksPerBreak: 1, adEvery: 2 } }));
  const kinds = [];
  let cursor = ads.locate(ads.length * 2 + .01);
  while (cursor.cycle === 2) { kinds.push(cursor.item.kind); cursor = ads.next(cursor); }
  assert.deepEqual(kinds.filter(kind => kind !== 'track'), ['dj', 'ad', 'dj', 'ad']);
});

test('the camera muffle leaves the chase-camera range alone and dulls a camera that left the car', () => {
  for (const meters of [0, 2, 6.7, 10, 13]) assert.equal(muffleCutoff(meters), 20000, meters + ' m is clear');
  assert.ok(muffleCutoff(16) < 20000 && muffleCutoff(16) > muffleCutoff(18));
  assert.ok(Math.abs(muffleCutoff(20) - 650) < 1e-6);
  assert.equal(muffleCutoff(500), muffleCutoff(20));
});
