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
// No other car may stand this close (centre to centre) to a depot's service bay when it issues its vehicle, nor to a call site
// when a call opens there.
export const SITE_CLEARANCE = 5;
// How close to a depot's door the player must stand for J to request its vehicle.
export const DEPOT_REACH = 3.2;

/** The depot whose door `point` stands at: the nearest within DEPOT_REACH (the real rescue depot's two doors are only 3 m apart). */
export function depotAt(sites, point) {
  let best, bestDistance = DEPOT_REACH;
  for (const kind of Object.keys(SERVICES)) {
    const distance = flatDistance(sites[kind].position, point);
    if (distance < bestDistance) { best = kind; bestDistance = distance; }
  }
  return best;
}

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

/**
 * The depots' service bays and the call sites as no-parking circles. Both lie in the kerb lane, where street parking would otherwise
 * put cars: a car on a bay leaves the depot answering J with "The service bay is blocked.", and cars on the call sites leave a shift
 * with no call to open after its first level ("Waiting for a call"). Empty for a city without depot sites (the 6x6 test map).
 */
export function emergencySiteExclusions(city) {
  const sited = city.real && city.policeStations
    ? city.policeStations.some(s => s.id === 'rescue-central' || s.kind === 'rescue')
    : Boolean(city.grid && city.spawns?.hospitals?.length);
  if (!sited) return [];
  const sites = emergencySites(city);
  const bays = Object.keys(SERVICES).map(kind => {
    const [x, , z] = sites[kind].bay;
    return { x, z, r: SITE_CLEARANCE, source: 'service-bay' };
  });
  return [...bays, ...sites.calls.map(({ x, z }) => ({ x, z, r: SITE_CLEARANCE, source: 'emergency-call' }))];
}
