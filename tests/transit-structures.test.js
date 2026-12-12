import assert from 'node:assert/strict';
import test from 'node:test';
import { transitStructures, entranceOf, stopPanes, stopLayout, platformCentre, RAIL } from '../src/game/transit/structures.js';
import { BUS_SHELTER } from '../src/vendor/extensions/transit/index.js';
import { busStopExclusions } from '../src/game/parking/city-slots.js';
import { LEGACY_SCALE } from '../src/game/city/scale.js';
import data from '../src/game/transit/data/opencity.transit.json' with { type: 'json' };

const CURB = 0.16;
const PAVEMENT = LEGACY_SCALE.grid.sidewalk;
const items = transitStructures(data, { curb: CURB, pavement: PAVEMENT });
// SMOKE-FIX: a shelter stands only where it leaves the walk line and a clear footway free (structures.js stopLayout); the legacy
// grid's 2.45 m pavements hold none (a shelter there closed the pavement: pedestrian-smoke stallEvents 9), so the shelter checks
// below run on the real city's stops, which keep theirs (on the arterials' verge, at the back of the 3.7 m downtown pavement).
let real;
const realStops = async () => {
  if (!real) {
    const city = (await import('../src/game/city/real-city.js')).generateRealCity();
    real = { data: city.transitData, items: transitStructures(city.transitData, { curb: CURB }) };
  }
  return real;
};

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

test('structures: bus stops stand on the pavement beside the lane: one stop pole each, on the kerb; no shelter on the legacy pavement', () => {
  const stops = data.stops.filter(stop => stop.kind === 'bus');
  const { pole } = BUS_SHELTER;
  const poles = items.filter(item => Math.abs(item.height - pole.height) < 1e-9 && item.width === 0.076);
  assert.equal(poles.length, stops.length);
  for (const item of poles) assert.ok(Math.abs(item.y - item.height / 2 - CURB) < 1e-9, 'the pole stands on the pavement, not in it');
  for (const stop of stops) {
    assert.equal(stopLayout(stop, PAVEMENT).shelter, false, `${stop.id}: 2.45 m leaves no clear footway beside a shelter`);
    const near = items.filter(item => Math.hypot(item.x - stop.at[0], item.z - stop.at[1]) < 6);
    assert.ok(!near.some(item => item.solid && item.hidden), `${stop.id}: no shelter wall on the pavement`);
  }
});

test('structures: real stops have a shelter, a bench and one stop pole each, off the footway', async () => {
  const { data: realData, items: realItems } = await realStops();
  const stops = realData.stops.filter(stop => stop.kind === 'bus');
  assert.ok(stops.length >= 10);
  const { pole } = BUS_SHELTER;
  assert.equal(realItems.filter(item => Math.abs(item.height - pole.height) < 1e-9 && item.width === 0.076).length, stops.length);
  // the shelter's walls and panel collide (the hidden colliders and the panel housing); the roof, frame and bench are drawn only
  for (const stop of stops) {
    assert.ok(stopLayout(stop).shelter, `${stop.id}: a ${stop.pavement} m pavement with a ${stop.verge} m verge holds a shelter`);
    const near = realItems.filter(item => Math.hypot(item.x - stop.at[0], item.z - stop.at[1]) < 6);
    assert.ok(near.some(item => item.solid && item.hidden), `${stop.id}: a shelter wall collider`);
    assert.ok(near.some(item => !item.solid && item.width > 1.2 && item.depth > 4 && item.height < 0.2), `${stop.id}: a roof`);
    assert.ok(near.some(item => item.color === BUS_SHELTER.colors.bench), `${stop.id}: a bench`);
  }
});

test('structures: each stop has the flag and a timetable; each real stop its glass, a lit map and advert for the shelter view', async () => {
  const stops = data.stops.filter(stop => stop.kind === 'bus');
  const panes = stopPanes(data, { curb: CURB, pavement: PAVEMENT });
  for (const kind of ['flag', 'timetable']) assert.ok(panes.filter(pane => pane.kind === kind).length >= stops.length, kind);
  for (const kind of ['glass', 'map', 'advert']) assert.equal(panes.filter(pane => pane.kind === kind).length, 0, `no ${kind} without a shelter`);
  const { data: realData } = await realStops();
  const realPanes = stopPanes(realData, { curb: CURB });
  const realCount = realData.stops.filter(stop => stop.kind === 'bus').length;
  for (const kind of ['glass', 'map', 'advert', 'flag', 'timetable']) assert.ok(realPanes.filter(pane => pane.kind === kind).length >= realCount, kind);
  for (const pane of [...panes, ...realPanes]) for (const key of ['x', 'y', 'z', 'width', 'height', 'yaw']) assert.ok(Number.isFinite(pane[key]), key);
  const flag = panes.find(pane => pane.kind === 'flag' && pane.row?.stop === stops[0].name || pane.kind === 'flag');
  assert.ok(flag.row.lines.length >= 1, 'the flag lists the lines serving the stop');
});

test('structures: the metro runs on real track under an overhead line, platforms clear of the car body', () => {
  const line = data.lines.find(entry => entry.mode === 'metro');
  const track = line.track;
  // two rails per track at standard gauge, their tops 0.15 above the bed
  const rails = items.filter(item => item.width === 0.07 && Math.abs(item.y + item.height / 2 - (7.5 + RAIL.top)) < 1e-6);
  const across = [...new Set(rails.map(item => Math.round((item.z + 144) * 1000) / 1000))].sort((a, b) => a - b);
  assert.equal(across.length, 4, `rail lines ${across}`);
  for (const side of [-1, 1]) {
    const pair = across.filter(z => Math.sign(z) === side).map(Math.abs).sort((a, b) => a - b);
    assert.ok(Math.abs(pair[1] - pair[0] - (RAIL.gauge + 0.067)) < 1e-6, 'rail centres at the gauge plus a railhead');
  }
  // the contact wire at the pantograph's working height over each track
  const wires = items.filter(item => item.width === 0.025 && Math.abs(item.y - (7.5 + RAIL.wire + 0.012)) < 1e-6);
  assert.ok(wires.length >= 2 * 18, `${wires.length} contact wire spans`);
  // the platform's inner edge leaves the 2.5 m car a gap of a few centimetres
  assert.ok(platformCentre(track) - RAIL.platformWidth / 2 - track - RAIL.carHalfWidth > 0.03);
  // every station is 40 m: the 3-car train (36.8 m) fits along it
  for (const stop of data.stops.filter(entry => entry.kind === 'station')) assert.equal(stop.platform, 40);
  assert.ok(line.vehicle.length - 0.4 <= 40);
});

test('parking: no car is parked where a bus pulls in to a stop', () => {
  const zones = busStopExclusions(data);
  const stops = data.stops.filter(stop => stop.kind === 'bus');
  assert.ok(zones.length >= stops.length * 10);
  for (const stop of stops) {
    // a car parked 2.65 m out from the stop line (the kerb lane) is blocked from 16 m before the pole to 14 m past it
    const [dx, dz] = stop.dir;
    const kerbSide = [-dz * -1, dx * -1]; // toward the road from the pavement: the left of the stop's travel
    for (const along of [-15, -6, 0, 6, 13]) {
      const x = stop.at[0] + dx * along + kerbSide[0] * 2.65, z = stop.at[1] + dz * along + kerbSide[1] * 2.65;
      assert.ok(zones.some(zone => Math.hypot(zone.x - x, zone.z - z) < zone.r), `${stop.id} at ${along} m`);
    }
    // the far side of the street is free (unless the return leg stops there too)
    const fx = stop.at[0] + kerbSide[0] * 11.7, fz = stop.at[1] + kerbSide[1] * 11.7;
    assert.ok(!busStopExclusions({ stops: [stop] }).some(zone => Math.hypot(zone.x - fx, zone.z - fz) < zone.r), `${stop.id}: far side`);
  }
});
