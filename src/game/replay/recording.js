import { PARKING_WEIGHTS, vehicleModel } from '../vehicles/catalog.js';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';

export const REPLAY_LENGTH = 20_000;
export const REPLAY_TIERS = Object.freeze({
  HIGH: { hz: 15, cars: 14, people: 20, debris: 12, radius: 64 },
  MEDIUM: { hz: 12, cars: 10, people: 12, debris: 8, radius: 52 },
  LOW: { hz: 8, cars: 5, people: 6, debris: 4, radius: 35 },
  MINIMAL: { hz: 0, cars: 0, people: 0, debris: 0, radius: 0 },
});
export const PANELS = new Map(PARKING_WEIGHTS.map(([id]) => [id, Object.keys(vehicleModel(id).definition.parts)]));
const MAX_PANELS = Math.max(...[...PANELS.values()].map(parts => parts.length));
const FRAME_COUNT = Math.ceil(REPLAY_LENGTH / 1000 * REPLAY_TIERS.HIGH.hz) + 2;
const EVENT_COUNT = 1024;
const PROFILE_COUNT = 4096;

const pose = () => ({ id: null, position: new Float32Array(3), quaternion: new Float32Array(4), distance: 0 });
const carPose = () => ({ ...pose(), panels: new Float32Array(MAX_PANELS),
  hubs: new Float32Array(12), tireScale: new Float32Array(4), tireDrop: new Float32Array(4), damage: undefined });
const personPose = () => ({ ...pose(), color: new Float32Array(3), skin: new Float32Array(3) });
const { cars, people, debris } = REPLAY_TIERS.HIGH;
const makeFrame = () => ({ time: 0, carCount: 0, peopleCount: 0, debrisCount: 0, focus: new Float32Array(3),
  cars: Array.from({ length: cars }, carPose), people: Array.from({ length: people }, personPose),
  debris: Array.from({ length: debris }, pose) });

function framePose(out, id, root, distance) {
  out.id = id;
  root.position.toArray(out.position);
  root.quaternion.toArray(out.quaternion);
  out.distance = distance;
}

// Keep the nearest entries ordered using only the frame's preallocated slots.
function candidate(list, count, limit, distance) {
  if (count === limit && list[count - 1].distance <= distance) return -1;
  let at = Math.min(count, limit - 1);
  const unused = list[at];
  while (at > 0 && list[at - 1].distance > distance) {
    list[at] = list[at - 1];
    at--;
  }
  list[at] = unused;
  return at;
}

export function createReplayRecording({ vehicles, pedestrians, player, burning, timing = false }) {
  let frames, events;
  let head = 0, length = 0, eventHead = 0, eventLength = 0;
  let tier = REPLAY_TIERS.MINIMAL, interval = Infinity, next = -Infinity;
  let target, current, writing;
  const profile = timing ? new Float32Array(PROFILE_COUNT) : null;
  let profileHead = 0, profileLength = 0;
  let maxCars = 0, maxPeople = 0, maxDebris = 0;
  let radiusSquared = 0;

  function distanceTo(root) {
    const dx = root.position.x - target.x, dz = root.position.z - target.z;
    return dx * dx + dz * dz;
  }

  function recordCar(id, visual, damage, occupied) {
    const root = visual.root, state = visual.replayPose, core = visual.replayCore;
    if (!root || !state || !core) return;
    const distance = id === current ? -1 : distanceTo(root);
    if (distance > radiusSquared) return;
    const at = candidate(writing.cars, writing.carCount, tier.cars, distance);
    if (at < 0) return;
    const out = writing.cars[at];
    framePose(out, id, root, distance);
    out.modelId = visual.modelId;
    out.paint = visual.paint;
    out.damage = damage;
    out.stage = state.engineStage;
    out.fire = burning(id);
    out.occupied = occupied ?? (id === current);
    out.speed = Math.abs(state.speed ?? 0);
    out.roll = core.wheelAngle ?? 0;
    out.steer = state.steerRad ?? 0;
    out.drop = state.tireRideDropM ?? 0;
    out.health = state.health ?? 1;
    out.zones = state.zones;
    out.lights = core.lights;
    out.electrics = core.electrics;
    out.brake = core.controls.brake;
    out.gear = core.controls.gear;
    out.indicators = core.indicators;
    out.phase = core.indicatorPhase;
    const keys = PANELS.get(out.modelId);
    for (let i = 0; i < keys.length; i++) out.panels[i] = core.parts[keys[i]]?.fraction ?? 0;
    out.wheelMask = out.detachedMask = 0;
    for (let i = 0; i < WHEEL_NAMES.length; i++) {
      const position = state.wheels?.[i]?.position;
      if (position) {
        out.hubs.set(position, i * 3);
        out.wheelMask |= 1 << i;
      }
      const tire = state.tires?.[WHEEL_NAMES[i]];
      if (tire?.state === 'detached') out.detachedMask |= 1 << i;
      out.tireScale[i] = tire?.radiusScale ?? 1;
      out.tireDrop[i] = tire?.radiusDropM ?? 0;
    }
    writing.carCount = Math.min(writing.carCount + 1, tier.cars);
  }

  function recordPerson(id, generation, root, color, skin, speed, mode, phase) {
    const distance = id === 'player' ? -1 : distanceTo(root);
    if (distance > radiusSquared) return;
    const at = candidate(writing.people, writing.peopleCount, tier.people, distance);
    if (at < 0) return;
    const out = writing.people[at];
    framePose(out, id, root, distance);
    out.generation = generation;
    out.speed = speed ?? 0;
    out.mode = mode;
    out.phase = phase ?? 0;
    if (color) color.toArray(out.color);
    else { out.color[0] = 0.1; out.color[1] = 0.19; out.color[2] = 0.25; }
    if (skin) skin.toArray(out.skin);
    else { out.skin[0] = 0.55; out.skin[1] = 0.31; out.skin[2] = 0.21; }
    writing.peopleCount = Math.min(writing.peopleCount + 1, tier.people);
  }

  function sample(time, observer, playerCar, final = false) {
    if (!tier.hz || (!final && time + 0.25 < next) || (length && time <= frameAt(length - 1).time)) return;
    const started = timing ? performance.now() : 0;
    const frame = frames[head];
    for (let i = 0; i < frame.carCount; i++) {
      frame.cars[i].damage = undefined;
      frame.cars[i].zones = undefined;
    }
    frame.time = time;
    frame.carCount = frame.peopleCount = frame.debrisCount = 0;
    observer.toArray(frame.focus);
    frame.playerCar = playerCar;
    target = observer;
    current = playerCar;
    writing = frame;
    vehicles.replayVehicles(recordCar);
    player.replayPose(recordPerson);
    pedestrians.replayPeople(recordPerson);
    const fragments = vehicles.replayDebris;
    for (let i = 0; i < fragments.length; i++) {
      const root = fragments[i];
      const distance = distanceTo(root);
      if (distance > radiusSquared) continue;
      const at = candidate(frame.debris, frame.debrisCount, tier.debris, distance);
      if (at < 0) continue;
      const out = frame.debris[at];
      framePose(out, root.id, root, distance);
      out.kind = root.name.startsWith('Wheel') ? 'wheel' : root.name ? 'panel' : 'glass';
      frame.debrisCount = Math.min(frame.debrisCount + 1, tier.debris);
    }
    writing = target = null;
    next = final || time - next >= interval ? time + interval : next + interval;
    head = (head + 1) % FRAME_COUNT;
    length = Math.min(length + 1, FRAME_COUNT);
    if (profile) {
      profile[profileHead] = performance.now() - started;
      profileHead = (profileHead + 1) % PROFILE_COUNT;
      profileLength = Math.min(profileLength + 1, PROFILE_COUNT);
      maxCars = Math.max(maxCars, frame.carCount);
      maxPeople = Math.max(maxPeople, frame.peopleCount);
      maxDebris = Math.max(maxDebris, frame.debrisCount);
    }
  }

  const frameAt = index => frames[(head - length + index + FRAME_COUNT) % FRAME_COUNT];
  return {
    sample,
    setTier(name) {
      const config = REPLAY_TIERS[name];
      if (config === tier) return;
      tier = config;
      interval = 1000 / tier.hz;
      next = -Infinity;
      radiusSquared = tier.radius ** 2;
      profileHead = profileLength = maxCars = maxPeople = maxDebris = 0;
      if (tier.hz) {
        frames ??= Array.from({ length: FRAME_COUNT }, makeFrame);
        events ??= Array.from({ length: EVENT_COUNT }, () => ({}));
      } else {
        frames = events = undefined;
        length = head = eventLength = eventHead = 0;
      }
    },
    get enabled() { return tier.hz > 0; },
    event(time, type, id, data) {
      if (!tier.hz) return;
      const event = events[eventHead];
      event.time = time;
      event.type = type;
      event.id = id;
      event.data = data;
      eventHead = (eventHead + 1) % EVENT_COUNT;
      eventLength = Math.min(eventLength + 1, EVENT_COUNT);
    },
    session() {
      if (length < 2) return null;
      const end = frameAt(length - 1).time, start = Math.max(frameAt(0).time, end - REPLAY_LENGTH);
      const timeline = [];
      for (let i = 0; i < eventLength; i++) {
        const event = events[(eventHead - eventLength + i + EVENT_COUNT) % EVENT_COUNT];
        if (event.time >= start - 1500 && event.time <= end) timeline.push(event);
      }
      return {
        start, end, timeline,
        bracket(cursor) {
          let lo = 0, hi = length - 1;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (frameAt(mid).time <= cursor) lo = mid;
            else hi = mid;
          }
          const a = frameAt(lo), b = frameAt(hi);
          return { a, b, t: Math.max(0, Math.min(1, (cursor - a.time) / (b.time - a.time))) };
        },
      };
    },
    metrics() {
      const sorted = profile?.slice(0, profileLength).sort();
      const at = p => sorted?.[Math.ceil(sorted.length * p) - 1] ?? 0;
      return { samples: profileLength, p50: at(.5), p95: at(.95), max: at(1),
        captures: length, events: eventLength, rate: tier.hz, maxCars, maxPeople, maxDebris };
    },
  };
}
