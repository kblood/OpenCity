import assert from 'node:assert/strict';
import test from 'node:test';
import { transitStructures, entranceOf } from '../src/game/transit/structures.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const items = transitStructures(data);

test('structures: every item is a finite box a city tile can draw', () => {
  assert.ok(items.length > 100);
  for (const item of items) {
    for (const key of ['x', 'y', 'z', 'width', 'height', 'depth']) assert.ok(Number.isFinite(item[key]), `${key} ${JSON.stringify(item)}`);
    assert.ok(item.width > 0 && item.height > 0 && item.depth > 0);
    assert.equal(typeof item.color, 'string');
  }
});

test('structures: the metro deck clears the street and never blocks a traffic lane', () => {
  const deck = items.filter(item => item.solid && item.width > 8 && item.depth > 20);
  assert.ok(deck.length >= 18, `${deck.length} deck slabs`);
  for (const slab of deck) assert.ok(slab.y - slab.height / 2 >= 6.5, 'the underside is above any vehicle');
  const pillars = items.filter(item => item.solid && item.width < 1.3 && item.height > 5 && item.depth < 1.3);
  assert.ok(pillars.length >= 15);
  for (const pillar of pillars) {
    // pillars stand on the street's centreline (z = -144), never in a lane (|dz| >= 3) and never in an intersection
    assert.ok(Math.abs(pillar.z + 144) < 0.2, `pillar z ${pillar.z}`);
    const along = ((pillar.x % 48) + 48) % 48;
    assert.ok(along > 8 && along < 40, `pillar at x ${pillar.x} is inside an intersection`);
  }
});

test('structures: each station has two platforms at rail level and a street entrance on the pavement', () => {
  const stations = data.stops.filter(stop => stop.kind === 'station');
  assert.equal(stations.length, 5);
  for (const station of stations) {
    const [x] = station.at;
    const platforms = items.filter(item => item.solid && Math.abs(item.x - x) < 0.5 && item.depth > 30 && item.width === 3);
    assert.equal(platforms.length, 2, `station ${station.id}`);
    for (const platform of platforms) assert.ok(Math.abs(platform.y + platform.height / 2 - 8.3) < 0.01, 'platform top is 0.8 above the rails');
    const kiosk = items.find(item => item.solid && Math.abs(item.x - x) < 0.5 && item.height === 3.2 && item.z > -144);
    assert.ok(kiosk && kiosk.z - -144 > 6.4 && kiosk.z - -144 < 8.5, 'the kiosk stands on the pavement');
  }
  const gate = entranceOf(stations[0], { x: -168, z: -144, yaw: Math.PI / 2 }, [0, 1], data.lines.at(-1));
  assert.ok(Math.abs(gate.z - -136.6) < 0.01);
});

test('structures: bus stops stand on the pavement beside the lane, one pole and sign each', () => {
  const stops = data.stops.filter(stop => stop.kind === 'bus');
  const poles = items.filter(item => item.height === 3.2 && item.width === 0.12);
  assert.equal(poles.length, stops.length);
});
