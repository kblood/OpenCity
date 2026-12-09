// The player drives the service: a bus shift (the 12 m city bus at the stop, driven with the ordinary vehicle controls and
// held to the timetable and the stops) and a train shift (a cab on the rail: throttle and brake along the track, with the
// signalling's movement authority as automatic train protection). Both run the core's own run (driver 'player'), so passengers,
// dwell, headways and the other vehicles on the line behave exactly as when the AI drives, and both are scored by createShift.
import { createShift } from '../../vendor/extensions/transit/index.js';
import { sampleArc } from '../../systems/traffic/graph.js';

const STOPS_PER_SHIFT = 6;
const PAY = { base: 24, perStop: 9, perPassenger: 1.6 };
// The metro driver's seat in the front car's frame (vehicle-render/metro-train.js METRO_CAR_12M: the seat behind the desk, left
// of the centre line; `up` puts the seated pose's hips on its cushion as SEAT does for riders in transit/index.js).
const CAB = { forward: 4.85, left: 0.5, up: 0.94 };

/** Yaw from a physics quaternion [x, y, z, w]: heading of local +Z. */
const yawOf = ([x, y, z, w]) => Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));

export function createShifts({ core, layer, network, vehicles, wallet, navigation, life, host, input, player, message, stations }) {
  let shift = null; // { kind, run, line, score, carId?, stops, started, rail? }
  const off = [
    core.on('arrive', ({ run, stop, event, boarding, alighting }) => {
      if (!shift || shift.run !== run) return;
      const planned = run.dep + event.arrive;
      shift.score.stop({ lateness: core.time - planned, offset: shift.offset ?? 0, boarded: boarding, alighted: alighting });
      shift.stops++;
      message(`${stop.name}: ${boarding} on, ${alighting} off`);
      if (shift.stops >= STOPS_PER_SHIFT || event.role === 'end') finish('Shift done');
    }),
    host.on('combat:shot', () => {
      if (!shift) return;
      shift.score.violation('gunfire');
      if (shift.score.state.violations.length >= 2) finish('You were removed from the shift for firing a weapon');
    }),
  ];

  function nextEvent() {
    const line = shift.line;
    return shift.run.phase === 'move' ? line.profile.stops[shift.run.next] : shift.run.cur;
  }

  function finish(reason) {
    if (!shift) return;
    const summary = shift.score.summary();
    if (summary.pay > 0 && reason !== 'cancel') wallet.credit(summary.pay);
    layer.release(shift.run);
    core.setDriver(shift.run, 'ai');
    core.release(shift.run);
    if (shift.carId) vehicles.releaseMissionVehicle(shift.carId);
    if (shift.kind === 'rail') { player.setRider(null); player.setSeated(false); shift.leave?.(); }
    navigation.set(null);
    if (reason !== 'cancel') message(`${reason}: score ${summary.score}, ${summary.stops} stops, $${summary.pay}`);
    host.emit('transit:shift', { kind: shift.kind, line: shift.line.id, ...summary });
    shift = null;
  }

  function begin(kind, run, event, extra) {
    const line = core.line(run.line);
    layer.reserve(run, extra.provider);
    core.setDriver(run, 'player');
    core.skipTo(run, event.global);
    shift = { kind, run, line, score: createShift(PAY), stops: 0, started: core.time, ...extra };
    return shift;
  }

  /** J at a bus stop on foot: take out the bus that is next due there. */
  function startBus(stop) {
    const entry = core.arrivals(stop.id, 8, { ends: true }).find(item => item.run && item.run.driver === 'ai' && !item.run.riders.size && core.line(item.line).mode === 'bus');
    if (!entry) { message('There is no bus to take out right now'); return true; }
    const { run, event } = entry;
    const line = core.line(run.line);
    // at the stop, or behind a bus still standing there: a bus spawned into another one was shoved off the kerb with its
    // driver's door against the other bus, out of F's reach
    const place = layer.placeOf(line, event);
    const at = layer.clearPlace?.(place) ?? place;
    const spot = sampleArc(network.byId.get(at.edge), at.s);
    const carId = vehicles.spawnMissionVehicle([spot.x, spot.y ?? 0, spot.z], { modelId: 'city_bus', yaw: spot.yaw });
    const provider = () => {
      const car = vehicles.combatCar(carId);
      return car && { x: car.position[0], y: car.position[1], z: car.position[2], yaw: yawOf(car.quaternion), speed: car.speed };
    };
    begin('bus', run, event, { carId, provider });
    message(`Bus shift on ${line.name}: your bus is at the stop. Get in and serve ${STOPS_PER_SHIFT} stops.`);
    return true;
  }

  /** J on a platform: take the cab of the train that is next due. */
  function startRail(station) {
    const entry = core.arrivals(station.stop.id, 8, { ends: true }).find(item => item.run && item.run.driver === 'ai' && !item.run.riders.size && core.line(item.line).mode !== 'bus');
    if (!entry) { message('There is no train to take out right now'); return true; }
    const { run, event } = entry;
    const line = core.line(run.line);
    begin('rail', run, event, { rail: { v: 0, s: event.s } });
    player.setSeated(true);
    player.setRider({ kind: 'seated', render(dt, root, character) {
      const pose = shift && core.cars(shift.run)[0];
      if (!pose) return;
      // the cab of the metro car (vehicle-render/metro-train.js): the driver's seat behind the windscreen, on the left of the desk
      root.position.set(pose.x + Math.sin(pose.yaw) * CAB.forward + Math.cos(pose.yaw) * CAB.left, (pose.y ?? 0) + CAB.up,
        pose.z + Math.cos(pose.yaw) * CAB.forward - Math.sin(pose.yaw) * CAB.left);
      root.rotation.set(0, pose.yaw, 0);
      character.position.set(0, -0.42, 0);
    } });
    message(`Metro shift on ${line.name}: W accelerates, S brakes. Stop at the platform marks, serve ${STOPS_PER_SHIFT} stations.`);
    return true;
  }

  function stepRail(dt) {
    const { run, line, rail } = shift;
    const leg = line.legs[run.leg];
    const { accel, brake, cruise } = line.vehicle;
    const throttle = input.forward;
    const authority = core.authority(run);
    const dwelling = run.phase === 'dwell';
    // automatic train protection: the movement authority wins over the driver
    const room = authority - rail.s - 3;
    const safe = Math.sqrt(Math.max(0, 2 * brake * 0.8 * Math.max(0, room)));
    const limit = Math.min(cruise, leg.curve ? leg.curve(rail.s) : cruise, safe);
    if (dwelling && run.dwellLeft > 0) rail.v = 0; // the doors are open: the train holds until the dwell has run out
    else if (throttle > 0) rail.v = Math.min(limit, rail.v + accel * throttle * dt);
    else if (throttle < 0) rail.v = Math.max(0, rail.v + brake * throttle * dt);
    else rail.v = Math.max(0, rail.v - 0.18 * dt * Math.max(1, rail.v * 0.1));
    if (rail.v > limit) rail.v = Math.max(limit, rail.v - brake * dt);
    rail.s = Math.min(Math.max(rail.s, 0), Math.min(leg.path.length - 0.5, rail.s + rail.v * dt));
    const pose = leg.path.at(rail.s, {});
    const event = nextEvent();
    const atStop = event && rail.v < 0.5 && Math.abs(event.s - rail.s) < 5;
    core.report(run, { x: pose.x, z: pose.z, y: pose.y, yaw: pose.yaw, pitch: pose.pitch, v: rail.v, atStop });
    if (!shift) return; // the last stop of the shift was served by that report: the shift is over
    shift.offset = event ? rail.s - event.s : 0;
    shift.score.sample(dt, { v: rail.v, a: throttle < 0 ? -brake : throttle > 0 ? accel : 0, limit: cruise });
  }

  function stepBus(dt) {
    const { run, carId, provider } = shift;
    const car = provider();
    // the bus is a car the vehicle system builds over a few frames: until it exists the shift waits for it
    if (!car && core.time - shift.started < 6) return;
    if (!car || vehicles.combatCar(carId)?.destroyed) { finish('The bus was wrecked'); return; }
    const event = nextEvent();
    let atStop = false;
    if (event) {
      const at = layer.placeOf(shift.line, event);
      const spot = at && sampleArc(network.byId.get(at.edge), at.s);
      if (spot) {
        shift.offset = Math.hypot(spot.x - car.x, spot.z - car.z);
        atStop = car.speed < 0.6 && shift.offset < 9;
        shift.target = spot;
      }
    }
    core.report(run, { x: car.x, z: car.z, y: car.y, yaw: car.yaw, v: car.speed, atStop });
    if (!shift) return; // the last stop of the shift was served by that report: the shift is over
    shift.score.sample(dt, { v: car.speed, a: (car.speed - (shift.lastSpeed ?? car.speed)) / Math.max(dt, 1e-3), limit: 14 });
    shift.lastSpeed = car.speed;
    const driving = vehicles.current?.id === carId && vehicles.driver;
    shift.away = driving ? 0 : (shift.away ?? 0) + dt;
    if (shift.away > 45) finish('You left the bus');
  }

  let last;
  return {
    get active() { return Boolean(shift); },
    get shift() { return shift; },
    startBus, startRail, finish,
    cancel() { if (shift) finish('cancel'); },
    /** Per frame. */
    tick(now) {
      const dt = last === undefined ? 0 : Math.min(0.25, Math.max(0, now - last));
      last = now;
      if (!shift) return;
      if (life.wanted.stars > 0) { shift.score.violation('wanted'); finish('The company dismissed you: the police are after your bus'); return; }
      if (shift.kind === 'rail') stepRail(dt); else stepBus(dt);
      if (!shift) return;
      const event = nextEvent();
      if (event) {
        const stop = core.stop(event.id);
        if (shift.kind === 'bus' && shift.target) navigation.set({ x: shift.target.x, y: 0, z: shift.target.z });
        else if (stop) navigation.set({ x: stop.at[0], y: 0, z: stop.at[1] });
      }
    },
    /** Text for the HUD. */
    text() {
      if (!shift) return null;
      const { run, line } = shift;
      const event = nextEvent();
      const stop = event && core.stop(event.id);
      const late = event ? Math.round(core.time - (run.dep + event.arrive)) : 0;
      const timing = Math.abs(late) < 20 ? 'on time' : late > 0 ? `${late} s late` : `${-late} s early`;
      const head = `${line.name} shift - ${shift.stops}/${STOPS_PER_SHIFT} stops`;
      if (run.phase === 'dwell') return [head, `${stop ? core.stop(run.cur.id).name : ''} - doors open ${Math.max(0, Math.ceil(run.dwellLeft))} s - ${run.load}/${line.vehicle.capacity} aboard - ${timing}`];
      const distance = shift.target && shift.kind === 'bus' ? Math.round(shift.offset ?? 0) : Math.round(Math.abs((event?.s ?? 0) - (shift.rail?.s ?? run.s)));
      return [head, `next: ${stop?.name ?? ''} - ${distance} m - ${timing}${shift.kind === 'rail' ? ` - ${Math.round((shift.rail?.v ?? 0) * 3.6)} km/h` : ''}`];
    },
    dispose() { for (const unsubscribe of off) unsubscribe?.(); if (shift) finish('cancel'); },
    stationFor: id => stations?.get(id),
  };
}
