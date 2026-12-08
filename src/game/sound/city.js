import { createSound } from './mixer.js';
import { createScanner } from './scanner.js';
import { createRadio } from './radio.js';
import { createEnvironmentTracker, PROBE_RANGE } from '../../vendor/extensions/gunshot-audio/environment.js';

const xyz = p => [p.x ?? p[0], p.y ?? p[1], p.z ?? p[2]];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const trafficCaps = { HIGH: 4, MEDIUM: 2, LOW: 1, MINIMAL: 0 };
const jetCaps = { HIGH: 2, MEDIUM: 2, LOW: 1, MINIMAL: 1 };
// S1: one environment probe ray per interval (seconds); five rays (+x, +z, -x, -z, up) make one reading of the space.
const probeEvery = { HIGH: .2, MEDIUM: .2, LOW: .3, MINIMAL: .4 };
const probeDirections = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [0, 1, 0]];

export function createCitySound({ host, city, player, blocked, probe, trace }) {
  const audio = createSound({ blocked, trace });
  // S1: gunshot tails follow the space around the listener: street canyon, open ground or a room.
  const space = createEnvironmentTracker({ hold: 2 });
  const reading = { walls: [null, null, null, null], ceiling: null };
  let probeIndex = 0, nextProbe = 0, probes = 0;
  function probeSpace(now, origin) {
    if (!probe || now < nextProbe) return;
    nextProbe = now + probeEvery[tier];
    const [dx, dy, dz] = probeDirections[probeIndex];
    const range = dy ? 30 : PROBE_RANGE;
    const from = [origin[0], origin[1] + 1.6, origin[2]];
    const fraction = probe(from, [from[0] + dx * range, from[1] + dy * range, from[2] + dz * range]);
    probes++;
    const hit = Number.isFinite(fraction) ? fraction * range : null;
    if (dy) reading.ceiling = hit; else reading.walls[probeIndex] = hit;
    probeIndex = (probeIndex + 1) % probeDirections.length;
    if (probeIndex === 0) audio.setEnvironment(space.update(reading));
  }
  // ?radio=off keeps the radio out of a build, for A/B frame-time runs.
  const radio = createRadio({ audio, manifestURL: () => new URL('audio/radio/stations.json', document.baseURI).href,
    enabled: !new URLSearchParams(globalThis.location?.search).has('radio', 'off') });
  const panels = new Set(), impacts = new Map(), traffic = new Map(), jets = new Map();
  let listener = [0, 0, 0], stepAt = null, stride = 0, previousGear, shiftUntil = 0;
  let previousCar, siren, emergency, tier = 'MEDIUM', nextMix = -Infinity;
  const plaza = city.blocks.find(block => block.plaza);
  // R7-7b: the real city's sound zones (`city.zones`: park, shore, beach, alley). The legacy city has none and is unchanged.
  const AMBIENCE = { park: [.3, .5], shore: [.28, .6], beach: [.34, .42], alley: [.18, 1.15] };
  const zoneAt = (x, z) => city.zones?.find(zone => AMBIENCE[zone.kind] && x >= zone.rect[0] && x <= zone.rect[2] && z >= zone.rect[1] && z <= zone.rect[3]);

  function stepCue(position, gain, sourceId) {
    const onSoil = position[1] > city.grid.curb + .5 && plaza?.trees.some(tree =>
      Math.abs(position[0] - tree.x) < 1.08 && Math.abs(position[2] - tree.z) < 1.08)
      || (city.real && ['park', 'beach'].includes(zoneAt(position[0], position[2])?.kind) && position[1] < city.grid.curb + .6);
    const onRoad = position[1] < city.grid.curb / 2;
    audio.play(onSoil ? 'footstep_grass' : onRoad ? 'footstep' : 'footstep_concrete',
      { position: sourceId === 'player' ? undefined : [position[0], position[1] + .2, position[2]],
        bus: 'sfx', gain, minGap: .07 });
  }
  const off = [
    createScanner(audio, host),
    // S1: NPC and police gunfire goes through the same layered gunshots as the player's.
    host.on('npc:gunfire', ({ position, sound }) => { if (position) audio.gunshot({ sound: sound ?? 'pistol', position }); }),
    host.on('police:spiked', ({ position }) => audio.play('contact_metal_light',
      { position, bus: 'vehicles', gain: .52, priority: 8, minGap: .12 })),
    host.on('vehicle:impact', ({ id, other, point, impulse, speed, surface }) => {
      if (!audio.audible() || !point || speed < 1.4) return;
      const otherId = other?.userData?.vehicleId;
      const key = otherId ? [id, otherId].sort().join('/') : id + '/wall';
      const now = performance.now() / 1000;
      if ((impacts.get(key) ?? -Infinity) + .23 > now) return;
      impacts.set(key, now);
      if (impacts.size > 64) impacts.delete(impacts.keys().next().value);
      const energy = (impulse && Math.hypot(...impulse)) || speed * 950;
      const strength = energy > 6500 ? 'hard' : energy > 2200 ? 'medium' : 'light';
      const metal = otherId || surface === 'vehicle' || surface === 'metal';
      audio.play('contact_' + (metal ? 'metal' : 'concrete') + '_' + strength,
        { position: point, bus: 'vehicles', gain: clamp(.18 + energy / 14000, .18, 1.15), priority: 7 });
    }),
    host.on('damage:glass', ({ point, state }) => {
      if (!point) return;
      audio.play(state === 'detached' ? 'glass_shatter_large' : 'glass_shatter_small',
        { position: point, bus: 'vehicles', gain: .58, minGap: .18 });
    }),
    host.on('vehicle:scrape', ({ id, other, point, speed }) => {
      const otherId = other?.userData?.vehicleId;
      if (otherId && id > otherId) return;
      audio.loop('scrape-' + id, 'slide_loop_hard', { position: point, gain: clamp(speed * .055, .14, .55),
        rate: clamp(.8 + speed * .065, .8, 1.65), ttl: .2 });
    }),
    // Street furniture (B8): the crash cue follows the prop's material, a hydrant keeps hissing while its jet runs.
    host.on('prop:smash', ({ id, kind, mode, surface, speed, point, jetSeconds }) => {
      if (!point) return;
      const wood = surface === 'wood';
      if (kind === 'hydrant') jets.set(id, { position: point, until: performance.now() / 1000 + (jetSeconds ?? 25), seconds: jetSeconds ?? 25 });
      if (!audio.audible()) return;
      const gain = clamp(.32 + speed * .045, .32, 1);
      if (mode === 'snap') {
        audio.play('prop-snap', { position: point, bus: 'sfx', gain: .95, priority: 7 });
        audio.play('contact_metal_hard', { position: point, bus: 'vehicles', gain: .7, priority: 6 });
      } else if (mode === 'pop') {
        audio.play('prop-pop', { position: point, bus: 'sfx', gain: .95, priority: 7 });
        audio.play('contact_metal_medium', { position: point, bus: 'vehicles', gain: .6, priority: 6 });
      } else audio.play(wood ? 'contact_wood_light' : speed > 6 ? 'contact_metal_medium' : 'contact_metal_light',
        { position: point, bus: 'sfx', gain, priority: 6 });
    }),
    host.on('prop:clatter', ({ surface, speed, point }) => {
      if (!audio.audible() || !point) return;
      audio.play(surface === 'wood' ? 'contact_wood_light' : speed > 5 ? 'contact_metal_medium' : 'contact_metal_light',
        { position: point, bus: 'sfx', gain: clamp(.18 + speed * .05, .18, .8), minGap: .12 });
    }),
    host.on('prop:reset', ({ id }) => { jets.delete(id); audio.stopLoop('spray-' + id); }),
    host.on('city:quick-load', () => {
      for (const id of jets.keys()) audio.stopLoop('spray-' + id);
      jets.clear();
      panels.clear(); traffic.clear(); impacts.clear(); siren = null;
      emergency = null;
      stepAt = null; stride = 0;
      audio.cancelPendingStarts();
    }),
    host.on('vehicle:part', ({ id, part, fraction, position }) => {
      if (!audio.audible()) return;
      const key = id + '/' + part;
      if (fraction > 0 && !panels.has(key)) {
        panels.add(key);
        audio.play('door_hinge_creak', { position, bus: 'vehicles', gain: .7 });
      } else if (fraction === 0 && panels.delete(key)) {
        audio.play('latch', { position, bus: 'vehicles', gain: .8 });
      }
    }),
    host.on('vehicle:lock', ({ position }) => audio.play('latch', { position, rate: 1.8, bus: 'vehicles', gain: .5 })),
    host.on('vehicle:removed', ({ id }) => {
      for (const key of panels) if (key.startsWith(id + '/')) panels.delete(key);
    }),
    host.on('pedestrian:step', ({ id, position }) => {
      const range = { HIGH: 12, MEDIUM: 8, LOW: 5, MINIMAL: 0 }[tier];
      if (audio.audible() && range && distance(listener, xyz(position)) < range) stepCue(xyz(position), .35, id);
    }),
    host.on('pedestrian:panic', ({ position }) => audio.play('scream', { position, bus: 'voice', gain: .57, minGap: .7 })),
    host.on('combat:melee-contact', ({ position, surface, kind }) => {
      const cue = surface === 'body' ? 'melee-body' : surface === 'guard' ? 'melee-guard' :
        surface === 'glass' ? 'glass_shatter_small' : surface === 'metal' ? 'contact_metal_light' :
        surface === 'wood' ? 'contact_wood_light' : 'contact_concrete_light';
      audio.play(cue, { position, priority: 7, gain: kind === 'kick' || kind === 'takedown' ? .95 : .7 });
    }),
    host.on('traffic:honk', ({ pose }) => audio.play('honk', { position: xyz(pose), bus: 'vehicles', gain: .8 })),
    // A parked car's alarm: short honks on a steady beat while it sounds (see game/parking).
    host.on('vehicle:alarm-pulse', ({ position }) => position && audio.play('honk', { position: xyz(position), bus: 'vehicles', gain: .7, minGap: .3 })),
    host.on('traffic:audio', ({ id, pose, speed, modelId }) => {
      if (!audio.audible()) return;
      const position = xyz(pose);
      if (siren?.id === id) siren.position = position;
      if (emergency?.id === id) emergency.position = position;
      if (distance(listener, position) < 31) traffic.set(id, { position, speed, modelId, time: performance.now() / 1000 });
    }),
    host.on('economy:store-alarm', ({ position }) =>
      audio.play('siren', { position, bus: 'sfx', gain: 0.85, priority: 8 })),
    host.on('police:on-foot', ({ vehicleId }) => {
      if (siren?.id === vehicleId) { siren = null; audio.stopLoop('police'); }
    }),
    host.on('police:siren', ({ id, pose }) => {
      if (!audio.audible()) return;
      const position = xyz(pose), now = performance.now() / 1000;
      const range = distance(listener, position);
      const radial = siren?.id === id ? (range - siren.range) / Math.max(.1, now - siren.time) : 0;
      siren = { id, position, range, radial, time: now };
    }),
    host.on('emergency:siren', ({ id, pose, role }) => {
      if (audio.audible()) emergency = { id, position: xyz(pose), role, time: performance.now() / 1000 };
    }),
    host.on('emergency:siren-stop', ({ id }) => {
      if (emergency?.id !== id) return;
      emergency = null;
      audio.stopLoop('emergency');
    }),
  ];

  let mixUpdates = 0, mixMs = 0;
  function update(now, drive, camera, rain) {
    radio.update(now, drive, camera);
    if (!audio.audible()) { stepAt = null; return; }
    if (!drive) {
      const pose = player.getPose();
      const point = pose.position;
      const delta = stepAt && distance(point, stepAt);
      if (!pose.grounded || !stepAt || delta > 1.5) stride = 0;
      else {
        stride += delta;
        if (stride >= (pose.gait === 'run' ? 1.02 : .75)) {
          stepCue(point, pose.gait === 'run' ? .74 : .55, 'player');
          stride = 0;
        }
      }
      stepAt = pose.grounded ? point : null;
    } else { stepAt = null; stride = 0; }

    if (now < nextMix) return;
    nextMix = now + .045;
    const matrix = camera.matrixWorld.elements;
    listener = drive?.position ?? [matrix[12], matrix[13], matrix[14]];
    probeSpace(now, drive?.position ?? player.getPose().position);
    audio.setListener(listener, [-matrix[8], -matrix[9], -matrix[10]], [matrix[4], matrix[5], matrix[6]]);
    if (drive?.rpm > 0 && !drive.destroyed) {
      if (previousCar === drive.id && drive.gear > 0 && previousGear > 0 && drive.gear !== previousGear) shiftUntil = now + .12;
      const truck = drive.massKg > 2400;
      const load = clamp(Math.abs(drive.driveForceN) / (truck ? 22000 : 10000), 0, 1);
      const damage = drive.engineDamage;
      const sputter = damage > .38 ? 1 - damage * .8 * Number(Math.sin(now * (damage > .72 ? 38 : 23)) > .45) : 1;
      audio.loop('own-engine', truck ? 'truck' : 'engine', { gain: (.23 + load * .27) * sputter * (now < shiftUntil ? .44 : 1),
        rate: clamp(drive.rpm / (truck ? 720 : 820), .8, 7), priority: 6, ttl: 1.1 });
      const slip = drive.wheels.reduce((max, wheel) => wheel.grounded ?
        Math.max(max, Math.abs(wheel.slipAngle) * 1.3, Math.abs(wheel.slipRatio) * .75) : max, 0);
      const speed = Math.hypot(drive.linear[0], drive.linear[2]);
      if (speed > 3 && slip > .23) audio.loop('skid', 'skid',
        { gain: clamp(slip * .42, .12, .55), rate: clamp(.71 + speed / 42, .75, 1.38), ttl: .27 });
    } else {
      audio.stopLoop('own-engine');
      audio.stopLoop('skid');
    }
    previousCar = drive?.id;
    previousGear = drive?.gear;
    const wallTime = performance.now() / 1000;
    for (const [id, car] of traffic) if (wallTime - car.time > .6) traffic.delete(id);
    const cap = trafficCaps[tier];
    const nearby = cap ? [...traffic].sort((a, b) =>
      distance(a[1].position, listener) - distance(b[1].position, listener)).slice(0, cap) : [];
    for (const [id, car] of nearby) {
      audio.loop(id, car.modelId === 'tolvan_box' ? 'truck' : 'engine', { position: car.position,
        rate: 1 + Math.abs(car.speed ?? 0) * .18, gain: .28, priority: 1, ttl: .52 });
    }
    if (siren && wallTime - siren.time < 1.65) {
      const elapsed = wallTime - siren.time;
      const pattern = Math.floor(wallTime / 5) % 3;
      const sweep = pattern === 2 ? (Math.sin(wallTime * 6) > 0 ? 1.58 : 1) :
        1.18 + .52 * Math.sin(wallTime * (pattern === 0 ? 3.2 : 19));
      audio.loop('police', 'pursuit', { position: siren.position, gain: 1.1,
        rate: sweep * clamp(343 / (343 + siren.radial * Math.max(0, 1 - elapsed)), .86, 1.15), priority: 7, ttl: 1.1 });
    } else audio.stopLoop('police');
    if (emergency && wallTime - emergency.time < .8) {
      const fire = emergency.role === 'fire';
      const sweep = fire ? (Math.sin(wallTime * 5) > 0 ? 1.24 : .93) : 1.31 + .28 * Math.sin(wallTime * 12);
      audio.loop('emergency', 'pursuit', { position: emergency.position, gain: siren ? .46 : .83,
        rate: sweep, priority: 6, ttl: .7 });
    } else audio.stopLoop('emergency');
    if (jets.size) {
      // The nearest jets hiss; each dies down over its last seconds. Out of earshot a jet costs nothing but this loop.
      const live = [];
      for (const [id, jet] of jets) {
        const left = jet.until - wallTime;
        if (left <= 0) { jets.delete(id); audio.stopLoop('spray-' + id); continue; }
        live.push([id, jet, left, distance(jet.position, listener)]);
      }
      live.sort((a, b) => a[3] - b[3]);
      live.forEach(([id, jet, left, away], index) => {
        if (index >= jetCaps[tier] || away > 70) { audio.stopLoop('spray-' + id); return; }
        audio.loop('spray-' + id, 'spray', { position: jet.position, gain: clamp(.62 - away * .0075, .08, .6) * Math.min(1, left / 4),
          rate: .9 + .2 * Math.min(1, left / 8), bus: 'sfx', priority: 3, ttl: .2 });
      });
    }
    if (traffic.size || drive || poseMoving(player)) {
      const inPlaza = plaza && distance(listener, [plaza.x, 0, plaza.z]) < city.grid.pitch * .48;
      const zone = city.zones ? zoneAt(listener[0], listener[2]) : undefined, mix = zone ? AMBIENCE[zone.kind] : null;
      audio.loop('wind', 'wind', { gain: inPlaza ? .42 : mix ? mix[0] : .22, bus: 'ambience', priority: 0, ttl: .56 });
      audio.loop('city', 'rumble', { gain: (inPlaza ? .6 : mix ? mix[1] : 1) * (.13 + Math.min(.38, traffic.size * .045)),
        bus: 'ambience', priority: 0, ttl: .56 });
    }
    if (rain > 0.01) audio.loop('rain', 'rain', { gain: rain * .65, bus: 'ambience', priority: 1, ttl: .6 });
    else audio.stopLoop('rain');
    audio.step();
  }

  return {
    ...audio,
    radio,
    setQuality(next) { tier = next; audio.setQuality(next); radio.setTier(next); },
    update(now, drive, camera, rain) {
      if (!trace) return update(now, drive, camera, rain);
      const start = performance.now();
      update(now, drive, camera, rain);
      mixUpdates++;
      mixMs += performance.now() - start;
    },
    stats: () => ({ ...audio.stats(), mixUpdates, mixMs, radio: radio.stats(), space: { ...space.current, probes } }),
    dispose() { for (const unsubscribe of off) unsubscribe(); radio.dispose(); audio.dispose(); },
  };
}

function poseMoving(player) {
  return player.getPose().gait !== 'idle';
}
