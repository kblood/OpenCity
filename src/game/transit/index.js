// T1 public transit, OpenCity side. The system itself (timetables, headways, queues, fares, the vehicle cycle, rail signalling)
// is extensions/transit and knows nothing about this game. This file is the thin adapter:
//   - the data (opencity.transit.json today, W0's macro layout later) is compiled onto the lane graph (roads.js);
//   - a bus near the player becomes a real traffic car (role 'bus', the same IDM/MOBIL/signal rules as every car) that is told where
//     to stop; far buses are only a timetable position; trains are followed by the core and drawn from their path;
//   - the player waits at a stop, boards (fare through the wallet), sits, watches, skips to a stop (fast travel) and gets off;
//   - everything drawn goes through visuals.js: the GameSystems city bus and metro train (vehicle-render) and the bus stop panes.
import { createTransit } from '../../vendor/extensions/transit/index.js';
import { compileOnRoads } from './roads.js';
import { createBusLayer } from './buses.js';
import { createPassengers } from './passengers.js';
import { createShifts } from './shifts.js';
import { createStations } from './stations.js';
import { createTransitVisuals } from './visuals.js';
import { stopPanes } from './structures.js';
import { vehicleModel } from '../vehicles/catalog.js';
import legacyData from './data/opencity.transit.json' with { type: 'json' };
import './style.css';

// Per quality tier: the radius inside which a vehicle is fully simulated, the cap on such vehicles, and how far buses and
// trains are drawn (schedule-only vehicles are drawn from the timetable, so a bus never pops when it is promoted).
const TIERS = {
  HIGH: { near: 260, maxNear: 14, draw: 255, trainDraw: 420, people: 6 },
  MEDIUM: { near: 220, maxNear: 10, draw: 215, trainDraw: 340, people: 4 },
  LOW: { near: 160, maxNear: 6, draw: 155, trainDraw: 240, people: 2 },
  MINIMAL: { near: 110, maxNear: 4, draw: 105, trainDraw: 150, people: 0 },
};
const FARES = { flat: 3, perMode: { metro: 4 }, transferWindow: 2400 };
const BOARD_REACH = 16; // metres from the player to a dwelling bus (or the platform of a train)
const TRAIN_REACH = 26; // the platform is along the whole train
// the rider's seat: on the city bus, the kerb-side window seat of the second row behind the front wheel (vehicle-render/city-bus.js);
// on the metro car, a place on the right-hand longitudinal bench of the middle bay, facing across the car (metro-train.js). `up`
// puts the seated pose's hips on the cushion; `turn` is the rider's heading from the way of travel.
const SEAT = { bus: { right: 1.0, forward: 1.55, up: 0.42, turn: 0 }, train: { right: 0.95, forward: 0.49, up: 0.89, turn: Math.PI / 2 } };
// The inside of each vehicle in its own frame (x across, y up from the road or the track bed, z along): the riding camera stays in it,
// so a rider sees the saloon, never the roof from above (a cut-away roof is gone).
export const CABIN = { bus: { min: [-1.15, 0.5, -5.6], max: [1.15, 2.26, 5.6] }, train: { min: [-1.1, 0.95, -5.4], max: [1.1, 2.6, 5.4] } };

export function mountTransit({ parent, scene, life, vehicles, player, pedestrians, wallet, host, navigation, timeWeather, input, message = () => {},
  tier = 'MEDIUM', test = false, data = legacyData, camera = null, beams = null, curb = 0.16, pavement = 0 }) {
  const traffic = life.traffic;
  const { net, maps } = compileOnRoads(traffic.network, data);
  let quality = TIERS[tier] ?? TIERS.MEDIUM;
  const stations = createStations(net);
  const layer = createBusLayer({ traffic, maps });
  const { buses } = layer;
  const core = createTransit(net, { seed: 7, fares: FARES, near: quality.near, maxNear: quality.maxNear, hooks: layer.hooks });
  layer.bind(core);
  const visuals = createTransitVisuals({ scene, tier, observer: () => camera?.position ?? vehicles.target, beams, stops: stopPanes(data, { curb, pavement }) });
  const passengers = createPassengers({ core, layer, pedestrians, life, cap: quality.people });
  const shifts = createShifts({ core, layer, network: traffic.network, vehicles, wallet, navigation, life, host, input, player, message, stations });
  const items = [];

  // ---- what is drawn this frame ------------------------------------------------------------------------------------------
  const tmp = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  /** A bus car's pose carried forward to now (traffic steps at a few Hz). */
  function extrapolate(car, pose) {
    const ahead = Math.min(0.35, Math.max(0, life.time - car.last)) * car.speed;
    tmp.x = pose.x + Math.sin(pose.yaw) * ahead;
    tmp.z = pose.z + Math.cos(pose.yaw) * ahead;
    tmp.y = pose.y ?? 0;
    tmp.yaw = pose.yaw;
    tmp.pitch = pose.pitch ?? 0;
    return tmp;
  }

  const pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  let riding = null; // { run, handle, ticket }
  let seatPose = null;
  function collect(now) {
    items.length = 0;
    for (const run of core.runs) {
      if (run.retired) continue;
      const line = core.line(run.line);
      const near = riding?.run === run;
      if (line.mode === 'bus') {
        if (run.driver === 'player') continue; // the vehicle system draws the player's own bus
        const bus = buses.get(run.id);
        if (bus) {
          const p = extrapolate(bus.car, bus.car.pose);
          pose.x = p.x; pose.y = p.y; pose.z = p.z; pose.yaw = p.yaw; pose.pitch = p.pitch;
        } else if (near || run.distance < quality.draw) {
          pose.x = run.pose.x; pose.y = run.pose.y; pose.z = run.pose.z; pose.yaw = run.pose.yaw; pose.pitch = run.pose.pitch;
        } else continue;
        const doors = run.phase === 'dwell' && (!bus || bus.car.speed < 0.6);
        items.push({ run, line, kind: 'bus', pose: { ...pose }, state: { doors, braking: Boolean(bus?.braking), lampsOn: timeWeather.lampsOn, ridden: riding?.run === run } });
      } else if (near || run.distance < quality.trainDraw) {
        const poses = core.cars(run).map(car => ({ ...car }));
        items.push({ run, line, kind: 'train', poses, state: { doors: run.phase === 'dwell', lampsOn: timeWeather.lampsOn, ridden: riding?.run === run } });
      }
    }
    visuals.sync(items, { now, lampsOn: timeWeather.lampsOn });
    const shift = shifts.shift;
    visuals.ownLine(shift?.kind === 'bus' ? core.line(shift.run.line) : null, shift?.run.leg ?? 0);
  }

  // ---- the player's side ---------------------------------------------------------------------------------------------------
  const hud = document.createElement('aside');
  hud.className = 'transit-hud';
  hud.hidden = true;
  const line1 = document.createElement('div');
  const line2 = document.createElement('div');
  hud.append(line1, line2);
  const fade = document.createElement('div');
  fade.className = 'transit-fade';
  parent.append(hud, fade);
  let fadeTimer = 0, boardTarget = null, lift = null, jobStop = null, hudText = '', nextPrompt = 0, ticket = null;
  const show = (a, b = '') => {
    const text = `${a}\n${b}`;
    if (text === hudText) return;
    hudText = text;
    hud.hidden = !a;
    line1.textContent = a;
    line2.textContent = b;
  };
  const minutes = seconds => {
    const s = Math.max(0, Math.round(seconds));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  };
  const money = value => `$${value}`;
  const arrivalText = id => {
    const list = core.arrivals(id, 2);
    return list.length ? list.map(entry => `${entry.line} to ${entry.headsign} in ${minutes(entry.eta)}`).join('   ·   ') : 'no service right now';
  };

  const rider = {
    kind: 'seated',
    render(dt, root, character) {
      if (!seatPose) return;
      root.position.set(seatPose.x, seatPose.y, seatPose.z);
      root.rotation.set(0, seatPose.yaw, 0);
      character.position.set(0, -0.42, 0);
    },
  };

  /** The seat's world position from the vehicle's pose (right of travel = (-cos yaw, sin yaw)). */
  function placeSeat(item) {
    const train = item.kind === 'train';
    const { x, y, z, yaw } = train ? item.poses[Math.min(item.poses.length - 1, item.poses.length >> 1)] : item.pose;
    const seat = train ? SEAT.train : SEAT.bus;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    seatPose ??= {};
    seatPose.x = x + sin * seat.forward - cos * seat.right;
    seatPose.z = z + cos * seat.forward + sin * seat.right;
    seatPose.y = (y ?? 0) + seat.up;
    seatPose.yaw = yaw + seat.turn;
  }

  /** The vehicle the camera must stay inside, as { x, y, z, yaw, min, max }: the ridden bus or car, or the cab of a driven train. */
  function cabin() {
    if (riding) {
      const item = items.find(entry => entry.run === riding.run);
      if (!item) return null;
      const train = item.kind === 'train';
      const pose = train ? item.poses[Math.min(item.poses.length - 1, item.poses.length >> 1)] : item.pose;
      return { x: pose.x, y: pose.y ?? 0, z: pose.z, yaw: pose.yaw, ...CABIN[train ? 'train' : 'bus'] };
    }
    const shift = shifts.shift;
    if (shift?.kind === 'rail') {
      const pose = core.cars(shift.run)[0];
      return pose && { x: pose.x, y: pose.y ?? 0, z: pose.z, yaw: pose.yaw, ...CABIN.train };
    }
    return null;
  }

  /** Where a run is, for reach tests: the car of a bus, the middle car of a train. */
  function centreOf(run) {
    const item = items.find(entry => entry.run === run);
    if (!item) return null;
    return item.kind === 'train' ? item.poses[item.poses.length >> 1] : item.pose;
  }

  /** A run the player could step into: at a stop with its doors open, close enough. */
  function boardable(x, z, y) {
    let best = null;
    for (const run of core.runs) {
      if (run.retired || run.phase !== 'dwell' || run.level === 'schedule' || run.driver === 'player') continue;
      const bus = buses.get(run.id);
      if (bus && bus.car.speed > 0.6) continue;
      const at = centreOf(run);
      if (!at || Math.abs((at.y ?? 0) - y) > 4) continue;
      const distance = Math.hypot(at.x - x, at.z - z);
      if (distance < (bus ? BOARD_REACH : TRAIN_REACH) && (!best || distance < best.distance)) best = { run, distance };
    }
    return best?.run ?? null;
  }

  function board(run) {
    const line = core.line(run.line);
    const next = core.fares.charge(ticket, { lineId: line.id, mode: line.mode }, core.time);
    if (next.amount > 0 && wallet.spend(next.amount) !== next.amount) {
      message(`The fare is ${money(next.amount)} - you can't pay it`);
      return true;
    }
    ticket = next;
    const handle = core.board(run);
    riding = { run, handle, mode: line.mode };
    player.setSeated(true);
    player.setRider(rider);
    seatPose = null;
    const item = items.find(entry => entry.run === run);
    if (item) placeSeat(item);
    message(next.transfer ? `Transfer - free. ${line.name}` : `Fare ${money(next.amount)} paid. ${line.name}`);
    host.emit('transit:boarded', { line: line.id, run: run.id, mode: line.mode });
    return true;
  }

  function endRide() {
    core.alight(riding.handle);
    riding = null;
    seatPose = null;
    player.setRider(null);
    player.setSeated(false);
  }

  function alight() {
    const { run } = riding;
    if (run.phase !== 'dwell') { message('Wait for the stop'); return true; }
    const stop = core.stop(run.cur.id);
    const station = stations.get(stop.id);
    endRide();
    if (station) {
      const spot = station.platform[Math.min(1, run.cur.leg)];
      player.teleport({ position: [spot.x, spot.y + 0.02, spot.z], yaw: spot.yaw });
    } else {
      const [x, z] = stop.at;
      const dir = stop.dir ?? [1, 0];
      // the stop's own spot is on the pavement, to the right of the bus: step off beside the door
      player.teleport({ position: [x + dir[0] * 1.5, 0, z + dir[1] * 1.5], yaw: Math.atan2(-dir[1], dir[0]) });
    }
    host.emit('transit:alighted', { stop: stop.id });
    message(stop.name);
    return true;
  }

  const blackout = () => {
    fade.dataset.on = '1';
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => { fade.dataset.on = '0'; }, 420);
  };

  /** Fast travel: the vehicle is taken to the next stop and the world fades while it happens. */
  function skip() {
    const { run } = riding;
    const line = core.line(run.line);
    if (run.next >= line.profile.stops.length) { message('End of the line'); return true; }
    core.skipTo(run, run.next);
    layer.relocate(run);
    blackout();
    return true;
  }

  /** The lift between a station's street entrance and its platforms. */
  function useLift() {
    const { station, up, leg } = lift;
    blackout();
    if (up) {
      const spot = station.platform[leg];
      player.teleport({ position: [spot.x, spot.y + 0.02, spot.z], yaw: spot.yaw });
    } else {
      const spot = station.street;
      player.teleport({ position: [spot.x, 0.02, spot.z], yaw: spot.yaw });
    }
    return true;
  }

  /** The station whose gate or platform the player is at: { station, where: 'gate' | 'platform' } or null. */
  function stationAt(x, y, z) {
    for (const station of stations.values()) {
      if (y > 4) {
        if (Math.abs(station.y - (y - 0.8)) < 2.5 && Math.hypot(x - station.centre.x, z - station.centre.z) < station.length / 2 + 6) return { station, where: 'platform' };
      } else if (Math.hypot(x - station.gate.x, z - station.gate.z) < 4.6) return { station, where: 'gate' };
    }
    return null;
  }

  function prompts(position, now) {
    const working = shifts.text();
    if (working) { boardTarget = null; lift = null; show(working[0], working[1]); return; } // on shift: F is the vehicle's, not a ride
    if (riding) {
      const { run } = riding;
      const line = core.line(run.line);
      const upcoming = run.phase === 'move' ? line.profile.stops[run.next] : run.cur;
      const name = upcoming ? core.stop(upcoming.id).name : '';
      if (run.phase === 'dwell') show(`${line.name} - ${core.stop(run.cur.id).name}`, 'F  get off   ·   E  skip to the next stop   ·   7  talk');
      else show(`${line.name} - next: ${name}`, `${minutes(core.etaTo(run, run.next))}   ·   E  skip to the next stop   ·   7  talk`);
      return;
    }
    if (now < nextPrompt) return;
    nextPrompt = now + 0.2;
    boardTarget = boardable(position.x, position.z, position.y);
    lift = null;
    jobStop = null;
    if (boardTarget) {
      const line = core.line(boardTarget.line);
      const preview = core.fares.charge(ticket, { lineId: line.id, mode: line.mode }, core.time);
      show(`F  board ${line.id} ${line.name}`, `to ${boardTarget.cur ? line.legs[boardTarget.cur.leg].stops.at(-1).name : ''} · ${preview.amount ? money(preview.amount) : 'free transfer'}`);
      return;
    }
    const here = stationAt(position.x, position.y, position.z);
    if (here) {
      const { station, where } = here;
      const next = core.arrivals(station.stop.id, 1)[0];
      if (where === 'gate') {
        lift = { station, up: true, leg: Math.min(1, next?.event.leg ?? 0) };
        show(`F  take the lift to the ${station.stop.name} platform`, arrivalText(station.stop.id));
      } else {
        lift = { station, up: false, platform: true };
        show(`${station.stop.name} platform`, `${arrivalText(station.stop.id)}   ·   F  lift down   ·   J  drive a train`);
      }
      return;
    }
    const hit = core.nearestStop(position.x, position.z, { kind: 'bus', within: 22 });
    jobStop = hit?.stop ?? null;
    if (hit) show(hit.stop.name, `${arrivalText(hit.stop.id)}   ·   J  drive a bus shift`);
    else show('');
  }

  // ---- trouble on board ------------------------------------------------------------------------------------------------------
  // The police after the player, or a weapon fired on board: a bus is pulled over and the rider put off at the roadside, a train
  // lets the rider off at its next station. Nothing here raises the wanted level: the city's own witnesses do that.
  const offs = [host.on('combat:shot', () => { if (riding) riding.fired = true; })];
  function trouble(now) {
    if (!riding) return;
    const { run } = riding;
    if (!riding.reason && (life.wanted.stars >= 2 || riding.fired)) {
      riding.reason = riding.fired ? 'A weapon was fired on board' : 'The police are after you';
      if (riding.mode === 'bus') {
        traffic.halt(`bus:${run.id}`, 18);
        riding.ejectAt = now + 4;
        message(`${riding.reason}: the driver stops the bus`);
      } else message(`${riding.reason}: you will be put off at the next station`);
    }
    if (!riding.reason) return;
    if (riding.mode === 'bus' && now >= riding.ejectAt) {
      const at = layer.poseOf(run), reason = riding.reason;
      endRide();
      if (at) {
        player.teleport({ position: [at.x - Math.cos(at.yaw) * 3.6, at.y, at.z + Math.sin(at.yaw) * 3.6], yaw: at.yaw });
        host.emit('transit:ejected', { reason });
      }
    } else if (riding.mode !== 'bus' && run.phase === 'dwell') alight();
  }

  // ---- map markers --------------------------------------------------------------------------------------------------------
  for (const stop of net.stops.values()) {
    host.emit('map:marker', { id: `transit-${stop.id}`, position: [stop.at[0], 0, stop.at[1]], kind: stop.kind === 'bus' ? 'transit-bus' : 'transit-metro' });
  }

  // ---- per frame ----------------------------------------------------------------------------------------------------------
  let last;
  let cost = 0, costMax = 0; // the whole per-frame transit cost in ms (smoothed, and the worst recent frame), for the debug panel and the bench
  const observers = [{ x: 0, z: 0 }];
  /** `ambient: false` (?debug=1&ambient=off, the ambient-free fixture) holds the timetable still and draws no buses or trains, as the
   *  city's other ambient traffic is held; the player's own ride or driver shift still runs, and the stops still offer J and F. */
  function tick(now, { ambient = true } = {}) {
    const began = performance.now();
    const dt = last === undefined ? 0 : Math.min(0.25, Math.max(0, now - last));
    last = now;
    const target = vehicles.target;
    observers[0].x = target.x;
    observers[0].z = target.z;
    // something else took the player out of the seat (a teleport, a respawn): the ride is over
    if (riding && !player.isSeated) { core.alight(riding.handle); riding = null; seatPose = null; player.setRider(null); }
    const running = ambient || Boolean(riding) || Boolean(shifts.active);
    if (running) {
      core.update(dt, { hour: timeWeather.hour, observers });
      layer.sync();
    }
    shifts.tick(now);
    if (running) collect(now);
    else if (items.length) {
      items.length = 0;
      visuals.sync(items, { now, lampsOn: timeWeather.lampsOn });
    }
    if (riding) {
      const item = items.find(entry => entry.run === riding.run);
      if (item) placeSeat(item);
    }
    if (running) passengers.tick(target);
    trouble(now);
    prompts(target, now);
    const spent = performance.now() - began;
    cost += (spent - cost) * 0.05;
    costMax = Math.max(spent, costMax * 0.995);
  }

  function action(code) {
    if (code === 'KeyF') {
      if (riding) return alight();
      if (vehicles.driving || shifts.active) return false;
      if (boardTarget) return board(boardTarget);
      return lift ? useLift() : false;
    }
    if (code === 'KeyE' && riding) return skip();
    return false;
  }

  /** J (after the missions and activities have had their say): start a driver shift from a stop or a platform. */
  function job(code) {
    if (code !== 'KeyJ' || riding || vehicles.driving) return false;
    if (shifts.active) { shifts.cancel(); return true; }
    if (lift?.platform) return shifts.startRail(lift.station);
    if (jobStop) return shifts.startBus(jobStop);
    return false;
  }

  function setQuality(next) {
    quality = TIERS[next] ?? TIERS.MEDIUM;
    core.configure({ near: quality.near, maxNear: quality.maxNear });
    passengers.setCap(quality.people);
    visuals.setQuality(next);
  }

  function dispose() {
    clearTimeout(fadeTimer);
    if (riding) { player.setRider(null); player.setSeated(false); riding = null; }
    for (const unsubscribe of offs) unsubscribe?.();
    shifts.dispose();
    passengers.dispose();
    layer.dispose();
    visuals.dispose();
    core.dispose();
    hud.remove();
    fade.remove();
  }

  const api = {
    core, net, visuals, stations, shifts, action, job, tick, setQuality, dispose,
    /** After the vehicle system has drawn its cars: places the player's bus and advances every bus and train (`now` in seconds). */
    render(now) { visuals.flush(now); },
    get cabin() { return cabin(); },
    get riding() { return riding; },
    /** V1 talk: a fellow passenger while the player rides (one per run), or null. */
    talkPassenger() {
      if (!riding) return null;
      const id = riding.run?.id ?? riding.run?.index ?? 'ride';
      return { id: `${riding.mode ?? 'bus'}-${id}`, name: 'Passenger', position: vehicles.target.toArray() };
    },
    get active() { return Boolean(riding) || items.length > 0; },
    stats: () => ({ ...core.stats, buses: buses.size, stuck: layer.stuck, drawn: visuals.count, people: passengers.count, riding: riding?.run.id ?? null, shift: shifts.active, tickMs: +cost.toFixed(3), tickMaxMs: +costMax.toFixed(3) }),
    debug: () => ({
      stats: api.stats(), period: core.period(), time: Math.round(core.time),
      cars: [...traffic.cars].filter(car => Math.hypot(car.pose.x - vehicles.target.x, car.pose.z - vehicles.target.z) < 90).map(car => ({ id: car.id, role: car.role, speed: Math.round(car.speed * 10) / 10, edge: car.edge, s: Math.round(car.s), x: Math.round(car.pose.x), z: Math.round(car.pose.z) })),
      runs: core.runs.map(run => ({ id: run.id, line: run.line, level: run.level, phase: run.phase, leg: run.leg, s: Math.round(run.s), next: run.next,
        load: run.load, dist: Math.round(run.distance ?? -1), refused: run.refused ? Math.round(core.time - run.refused) : null, x: Math.round(run.pose.x), z: Math.round(run.pose.z), v: Math.round(run.pose.v ?? run.v ?? 0), speed: buses.get(run.id) ? Math.round(buses.get(run.id).car.speed * 10) / 10 : null,
        edge: buses.get(run.id)?.car.edge ?? null, stopAt: buses.get(run.id)?.car.stopAt ? { ...buses.get(run.id).car.stopAt } : null })),
    }),
  };
  if (test) {
    api.test = {
      /** Put the player beside a bus stop (on the pavement, a few paces before the post), or at a station's street gate. */
      goToStop(id) {
        const stop = core.stop(id);
        const station = stations.get(id);
        if (station) {
          player.teleport({ position: [station.street.x, 0.02, station.street.z], yaw: station.street.yaw });
          return stop;
        }
        const dir = stop.dir ?? [1, 0];
        player.teleport({ position: [stop.at[0] - dir[0] * 5, 0, stop.at[1] - dir[1] * 5], yaw: Math.atan2(dir[0], dir[1]) });
        return stop;
      },
      /** Stand beside the bus a bus shift took out (so F can take the driver's seat). */
      toHeroBus(dx = 0, dz = 0) {
        const car = shifts.shift?.carId && vehicles.combatCar(shifts.shift.carId);
        if (!car) return false;
        // the driver's entry point of the city bus (vehicle-render/city-bus-vehicle.js: outside the front door), facing the door
        const [qx, qy, qz, qw] = car.quaternion;
        const yaw = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy));
        const [ex, , ez] = vehicleModel('city_bus').driver.entry;
        const lx = ex + dx, lz = ez + dz;
        player.teleport({ position: [car.position[0] + lx * Math.cos(yaw) + lz * Math.sin(yaw), 0.02, car.position[2] - lx * Math.sin(yaw) + lz * Math.cos(yaw)], yaw: yaw + Math.PI / 2 });
        return true;
      },
      /** Whether the player sits in the shift bus' driver seat, and how the bus moves. */
      driveState() {
        const id = shifts.shift?.carId;
        const car = id && vehicles.combatCar(id);
        return { shift: Boolean(shifts.shift), inBus: Boolean(id) && vehicles.current?.id === id, driver: Boolean(vehicles.driver), speed: car ? Math.round(car.speed * 10) / 10 : null,
          x: car ? Math.round(car.position[0] * 10) / 10 : null, z: car ? Math.round(car.position[2] * 10) / 10 : null, stops: shifts.shift?.stops ?? null, phase: shifts.shift?.run.phase ?? null };
      },
      /** The bus stop whose next bus is due soonest (a test waits there instead of at a quiet one). */
      soonestStop() {
        let best = null;
        for (const stop of net.stops.values()) {
          if (stop.kind !== 'bus') continue;
          const next = core.arrivals(stop.id, 1)[0];
          if (next && (!best || next.eta < best.eta)) best = { id: stop.id, eta: next.eta };
        }
        return best;
      },
      boardable: () => boardTarget?.id ?? null,
      /** R7-8b gate: bring the next bus due at a stop to that stop now (the same fast travel the rider's E uses), so a smoke need not wait out the timetable. */
      summon(id) {
        const entry = core.arrivals(id, 8, { ends: true }).find(item => item.run && item.run.driver === 'ai' && core.line(item.line).mode === 'bus');
        if (!entry) return null;
        core.skipTo(entry.run, entry.event.global);
        layer.relocate(entry.run);
        return { run: entry.run.id, line: entry.line };
      },
      /** The bus fleet as drawn (buses per level, draw calls, triangles per level) and the pose of the boardable bus, else the
       *  nearest one, so a camera can be put beside it. */
      busView() {
        const { fleet } = visuals;
        let id = boardTarget?.id ?? null;
        if (!id) {
          let best = Infinity;
          for (const run of core.runs) {
            const pose = fleet.pose(run.id);
            const d = pose ? Math.hypot(pose.x - vehicles.target.x, pose.z - vehicles.target.z) : Infinity;
            if (d < best) { best = d; id = run.id; }
          }
        }
        return { id, pose: id ? fleet.pose(id) : null, count: fleet.count, levels: fleet.levels, draws: fleet.draws, triangles: fleet.triangles, signRows: fleet.signRows };
      },
      /** The train fleet as drawn, and the nearest train's car poses (to put a camera beside it): `id` picks a run. */
      trainView(id = null) {
        const { trains } = visuals;
        if (!id) {
          let best = Infinity;
          for (const run of core.runs) {
            const pose = trains.pose(run.id);
            const car = pose?.cars[pose.cars.length >> 1];
            const d = car ? Math.hypot(car.x - vehicles.target.x, car.z - vehicles.target.z) : Infinity;
            if (d < best) { best = d; id = run.id; }
          }
        }
        const run = id && core.runs.find(entry => entry.id === id);
        return { id, phase: run?.phase ?? null, pose: id ? trains.pose(id) : null, count: trains.count, levels: trains.levels, draws: trains.draws,
          triangles: trains.triangles, panes: visuals.panes.drawn, cabin: cabin() };
      },
      /** A shot fired on board (what the trouble rule watches for). */
      /** A shot as the combat system reports it (position, no witnesses), so every listener sees a well-formed event. */
      fire: () => host.emit('combat:shot', { weapon: 'pistol', kind: null, id: null, surface: null, blocked: false, end: [0, 0, 0], position: [vehicles.target.x, 1.3, vehicles.target.z], witnesses: [] }),
      prompt: () => hudText,
    };
  }
  return api;
}
