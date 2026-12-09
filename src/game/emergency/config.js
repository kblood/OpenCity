export const SERVICES = Object.freeze({
  ambulance: { modelId: 'halden_suv', paint: '#f1ebda', name: 'Quay Medical', id: 'aster-900001' },
  fire: { modelId: 'tolvan_box', paint: '#9e2931', name: 'Slate Fire & Rescue', id: 'aster-900002' },
});

export const RESPONSE_CAP = Object.freeze({ HIGH: 4, MEDIUM: 3, LOW: 2, MINIMAL: 1 });
export const RESPONSE_FUSE = 28;
const serviceIds = new Map(Object.entries(SERVICES).map(([role, { id }]) => [id, role]));
export const serviceRole = role => Object.hasOwn(SERVICES, role);
export const serviceForVehicle = id => serviceIds.get(id);
export const pointOf = ([x, y, z]) => ({ x, y, z });
export const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** The real city's sites: the rescue depot's door and the road in front of it, and calls spread over the downtown and mid-rise streets. */
function realEmergencySites(city) {
  const depot = city.policeStations.find(s => s.id === 'rescue-central') ?? city.policeStations.find(s => s.kind === 'rescue');
  const [dx, dz] = depot.door, [rx, rz] = depot.road;
  const point = (x, z, yaw = Math.PI / 2) => ({ x, y: 0, z, yaw });
  const lanes = city.streets.filter(s => s.class === 'collector' || s.class === 'downtown' || s.class === 'local')
    .map(s => { const [a, b] = s.line; return { x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2, yaw: a[1] === b[1] ? Math.PI / 2 : 0 }; })
    .sort((p, q) => Math.hypot(p.x - dx, p.z - dz) - Math.hypot(q.x - dx, q.z - dz)).slice(1, 6);
  return {
    ambulance: { position: { x: dx + 3, y: depot.door[2] ?? 0.16, z: dz }, bay: [rx + 6, 0, rz], yaw: depot.yaw },
    fire: { position: { x: dx, y: 0.16, z: dz }, bay: [rx, 0, rz], yaw: depot.yaw },
    calls: lanes.map(l => point(l.x, l.z, l.yaw)),
    hospitals: city.spawns.hospitals.map(({ id, position: [hx, hy, hz] }) => ({ id, x: hx, y: hy, z: hz })),
  };
}

export function emergencySites(city) {
  if (city.real && city.policeStations) return realEmergencySites(city);
  const [x, y, z] = city.spawns.hospitals[0].position;
  const road = x - city.grid.sidewalk / 2 - 1.65;
  const depot = { x, y, z: z + 15 };
  const { pitch } = city.grid;
  const crossing = z - 20;
  const calls = [
    { x: road, y: 0, z: crossing - 25, yaw: Math.PI },
    { x: road, y: 0, z: crossing + pitch + 21, yaw: Math.PI },
    { x: road - pitch, y: 0, z: crossing + 22, yaw: Math.PI },
    { x: road + pitch, y: 0, z: crossing - 21, yaw: Math.PI },
    { x: road, y: 0, z: crossing - pitch - 22, yaw: Math.PI },
  ];
  return {
    ambulance: { position: { x, y, z: z - 8 }, bay: [road, 0, z - 7], yaw: Math.PI },
    fire: { position: depot, bay: [road, 0, depot.z - 1], yaw: Math.PI },
    calls,
    hospitals: city.spawns.hospitals.map(({ id, position: [hx, hy, hz] }) => ({
      id, x: hx - city.grid.sidewalk / 2 - 2.1, y: hy, z: hz,
    })),
  };
}
