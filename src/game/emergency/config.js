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

export function emergencySites(city) {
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
