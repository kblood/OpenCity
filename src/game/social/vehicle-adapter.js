// V2 social layer: the one place it touches the car system. A rebuilt vehicle kit only needs this file changed
// (docs/V2_SOCIAL_NOTES.md, "Vehicle dependencies", lists every property and event used here).
//
// Reads only the public vehicle API (vehicles.driving, vehicles.current.{id, linear, class}, vehicles.target, vehicles.heading),
// ambient traffic entries in the shared spatial hash (kind 'traffic': id, role, pose, speed), and host events
// (vehicle:carjacked, vehicle:carjack-landed, vehicle:pedestrian-hit, vehicle:impact). Driver reactions go through
// life.reactTraffic (the traffic system's own react()). Nothing here edits cars, meshes, damage or vehicle internals.
import { driverLook } from '../people/appearance.js';

/**
 * What the social layer allows per vehicle class (docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md section 13: `vehicles.current.class`,
 * the seat's `carjack` mode). yell: verbs reach people outside. nearMiss: speeding past a pedestrian scares them, from
 * nearMissSpeed m/s. carjack: how a rider loses the vehicle ('door' = pulled out of a car, 'knock_off' = yanked off a bike,
 * null = no street carjack). A class not listed behaves as a car.
 */
export const VEHICLE_CLASS_RULES = Object.freeze({
  car: Object.freeze({ yell: true, nearMiss: true, nearMissSpeed: 7, carjack: 'door' }),
  motorcycle: Object.freeze({ yell: true, nearMiss: true, nearMissSpeed: 7, carjack: 'knock_off' }),
  bicycle: Object.freeze({ yell: true, nearMiss: true, nearMissSpeed: 4.5, carjack: 'knock_off' }),
  boat: Object.freeze({ yell: true, nearMiss: false, nearMissSpeed: Infinity, carjack: null }),
  heli: Object.freeze({ yell: false, nearMiss: false, nearMissSpeed: Infinity, carjack: null }),
  plane: Object.freeze({ yell: false, nearMiss: false, nearMissSpeed: Infinity, carjack: null }),
});
export const vehicleRules = cls => VEHICLE_CLASS_RULES[cls] ?? VEHICLE_CLASS_RULES.car;

export function createVehicleAdapter({ vehicles, host, life, scheduler }) {
  const found = [];
  /** A vehicle's class: the player's from vehicles.current, traffic from its spatial entry; 'car' when nobody says. */
  const classOf = id => (id != null && vehicles.current?.id === id ? vehicles.current.class : null) ?? 'car';
  return {
    classOf,
    /** The player's vehicle, or null on foot: { id, class, rules, speed (m/s over ground), x, y, z, heading }. */
    playerCar() {
      if (!vehicles.driving) return null;
      const state = vehicles.current;
      if (!state) return null;
      const [vx = 0, , vz = 0] = state.linear ?? [];
      const { x, y, z } = vehicles.target;
      const cls = state.class ?? 'car';
      return { id: state.id ?? null, class: cls, rules: vehicleRules(cls), speed: Math.hypot(vx, vz), x, y, z, heading: vehicles.heading };
    },
    /** Civilian traffic near a point: [{ id, class, x, z, yaw, speed }]. */
    trafficNear(x, z, radius) {
      found.length = 0;
      scheduler.spatial.query(x, z, radius, item => item.kind === 'traffic' && item.role === 'civilian' && item.pose, found);
      return found.map(car => ({ id: car.id, class: car.class ?? 'car', x: car.pose.x, z: car.pose.z, yaw: car.pose.yaw ?? 0, speed: Math.abs(car.speed ?? 0) }));
    },
    /** The look of a traffic car's driver (stable per car), for a voice. */
    driverLook(carId) { return driverLook(`${carId}:driver`); },
    /** Ask the traffic system to make a car drive off ('flee'). False when it cannot. */
    react(carId, reaction = 'flee', seconds = 10) { return Boolean(life.reactTraffic?.(carId, reaction, seconds)); },
    /**
     * Vehicle events the social layer reacts to. handlers: carjacked({ carId, mode, position, look, fight, police }),
     * pedestrianHit({ pedestrianId, byPlayer }), impact({ point, speed, byPlayer }). Returns an unsubscribe.
     * mode is the seat's carjack mode when the event carries it, else the class rule ('door', 'knock_off'); null skips it.
     */
    on({ carjacked, pedestrianHit, impact }) {
      const jack = d => {
        const mode = d.carjack !== undefined ? d.carjack : vehicleRules(d.class ?? classOf(d.id)).carjack;
        if (mode) carjacked?.({ carId: d.id, mode, position: d.position, look: d.look, fight: d.fight, police: d.police });
      };
      const offs = [
        host.on('vehicle:carjacked', d => { if (!d.animated) jack(d); }),
        host.on('vehicle:carjack-landed', jack),
        host.on('vehicle:pedestrian-hit', d => {
          const id = d.other?.userData?.pedestrianId;
          if (id) pedestrianHit?.({ pedestrianId: id, byPlayer: d.id === vehicles.current?.id });
        }),
        host.on('vehicle:impact', d => { if (d.point) impact?.({ point: d.point, speed: d.speed ?? 0, byPlayer: d.id === vehicles.current?.id }); }),
      ];
      return () => { for (const off of offs) off?.(); };
    },
  };
}
