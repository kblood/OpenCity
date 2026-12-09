// The city bus as a drivable vehicle: a schema 2 vehicle definition and seat layout generated from the same measurements as the
// procedural body (city-bus.js), for the vehicle extension's loadVehicleDefinition. There is no GLB: a host draws the bus with the
// bus fleet (bus-fleet.js) at the physics body's pose, and the part nodes below name nothing in a file.
//
//   const { definition, seats } = cityBusVehicle();           // plain JSON objects
//   const vehicle = loadVehicleDefinition(definition, seats);
//
// The vehicle extension calls -X "left" (door_fl): that is the kerb side of this bus (spec.kerbSide -1), where the front entrance
// door is. The driver sits on the other side (+X) behind the windscreen; door_fr is the cab's own small door on that side.
import { CITY_BUS_12M } from './city-bus.js';

const round = value => Math.round(value * 1000) / 1000;
const vec = values => values.map(round);

/** The driver's eye in the bus frame (for a cab camera). */
export function cityBusCabEye(spec = CITY_BUS_12M) {
  const front = spec.doors.reduce((p, q) => (q.z > p.z ? q : p));
  return vec([-spec.kerbSide * 0.72, spec.floor + 1.3, front.z - 0.18]);
}

export function cityBusVehicle(spec = CITY_BUS_12M, { id = 'city_bus' } = {}) {
  const hw = spec.width / 2, hz = spec.length / 2;
  const kerb = spec.kerbSide, driver = -kerb;
  const front = spec.doors.reduce((p, q) => (q.z > p.z ? q : p));
  const [frontAxle, rearAxle] = spec.axles;
  const wheelbase = frontAxle - rearAxle;
  const centreZ = (frontAxle + rearAxle) / 2;
  const definition = {
    asset: id,
    schema: 2,
    dimensionsM: vec([spec.width, spec.height, spec.length]),
    forward: [0, 0, 1],
    up: [0, 1, 0],
    wheelRadiusM: spec.wheelRadius,
    wheelbaseM: round(wheelbase),
    parts: {
      // the front entrance (a double plug door on the kerb side), hinged for the vehicle core as a single panel
      door_fl: { node: 'Door_Front', kind: 'door', side: 'left', pivot: vec([kerb * hw, 1.6, front.z1 ?? front.z + front.width / 2]),
        axis: [0, 1, 0], openAngleRad: 1.2, openSeconds: 1.1, lockable: true },
      door_fr: { node: 'Door_Cab', kind: 'door', side: 'right', pivot: vec([driver * hw, 1.6, front.z + 0.4]),
        axis: [0, 1, 0], openAngleRad: -1.1, openSeconds: 0.9, lockable: true },
      hood: { node: 'Front_Flap', kind: 'hood', side: 'front', pivot: vec([0, 0.95, hz - 0.02]),
        axis: [1, 0, 0], openAngleRad: -1.0, openSeconds: 1.0, lockable: false },
      tailgate: { node: 'Engine_Hatch', kind: 'tailgate', side: 'rear', pivot: vec([0, 1.5, -hz + 0.02]),
        axis: [1, 0, 0], openAngleRad: -1.2, openSeconds: 1.6, lockable: true },
      fuel_flap: { node: 'Fuel_Flap', kind: 'fuel_flap', side: 'right', pivot: vec([driver * hw, 0.7, rearAxle - 1.1]),
        axis: [0, 0, -1], openAngleRad: 1.3, openSeconds: 0.5, lockable: true },
    },
    // the luggage space: the rear saloon's rack over the engine, reached through the engine hatch for the core's purposes
    cargo: { node: 'Cargo', part: 'tailgate', sizeM: [2.2, 0.5, 1.6], offsetM: vec([0, 1.2, -hz + 1.0]), capacityL: 1760, accessFraction: 0.5,
      maxItemM: [2.0, 0.45, 1.5] },
    fuel: { capacityL: 300, amountL: 200, kind: 'diesel' },
    battery: { capacityWh: 4800, voltage: 25.2 },
    dynamics: {
      massKg: 12500, wheelbaseM: round(wheelbase), trackM: 2.1, radiusM: spec.wheelRadius,
      centerM: vec([0, 1.05, centreZ]),
      chassisSizeM: vec([spec.width - 0.05, spec.height - spec.skirt - 0.1, spec.length - 0.08]),
      chassisOffsetM: vec([0, spec.skirt + (spec.height - spec.skirt - 0.1) / 2, 0]),
      chassisClearance: 0.12, chassisBelly: 0.1, chassisBellyLength: 1.6,
      restM: 0.3, compressionM: 0.18, droopM: 0.12,
      springNPerM: 300000, damperNsPerM: 18000, antiRollNPerM: 90000,
      grip: 0.8, longitudinalStiffnessN: 380000, corneringStiffnessN: 240000,
      wheelInertia: 22, brakeN: 26000, handbrakeN: 30000, rollingN: 260, handbrakeGrip: 0.56, maxSteerRad: 0.62,
      drag: 4.2, downforce: 0,
      finalDrive: 5.2, reverseRatio: 5.5, efficiency: 0.86, reverseLimitMps: 4,
      ratios: [3.4, 1.9, 1.4, 1.0, 0.74, 0.62],
      torqueCurve: [[600, 600], [1100, 1250], [1600, 1250], [2100, 980], [2300, 0]],
      idleRpm: 600, launchRpm: 950, shiftUpRpm: 1950, shiftDownRpm: 1050, rearDrive: 1,
      crushThresholdMps: 5.5, crushStrength: 4.5,
    },
    vehicleClass: 'bus',
    axles: [
      { id: 'front', zM: frontAxle, wheels: ['FL', 'FR'], steer: true, driven: false, trackM: 2.1, tires: 1 },
      { id: 'rear', zM: rearAxle, wheels: ['RL', 'RR'], steer: false, driven: true, trackM: 1.86, tires: 2, dualSpacingM: 0.32 },
    ],
    payloadKg: 6500,
    source: 'extensions/vehicle-render/city-bus.js',
    license: 'MIT - original geometry generated in code by extensions/vehicle-render/city-bus.js',
  };
  const seatY = spec.floor + 0.56;
  const seats = {
    schema: 'gamesystems.vehicle-seats.v1',
    seats: [
      // the driver walks in at the front door and sits across the aisle behind the windscreen
      { id: 'driver', door: 'door_fl', position: vec([driver * 0.72, seatY, front.z - 0.1]), quaternion: [0, 0, 0, 1],
        entry: vec([kerb * (hw + 0.45), 0, front.z]), exit: vec([kerb * (hw + 0.85), 0, front.z]) },
      // the front-row seat behind the cab, for a second rider (it is reached through the cab door for the core's purposes)
      { id: 'front-passenger', door: 'door_fr', position: vec([driver * 0.62, spec.floor + 0.84, frontAxle - 0.05]), quaternion: [0, 0, 0, 1],
        entry: vec([driver * (hw + 0.45), 0, front.z + 0.4]), exit: vec([driver * (hw + 0.85), 0, front.z + 0.4]) },
    ],
  };
  return { definition, seats };
}
