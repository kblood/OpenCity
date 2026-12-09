// C12: the look a traffic seat showed, so the carjack puppet and the pedestrian who lands wear the person the player saw
// through the window (life-view writes, vehicles reads). Keys are traffic car ids and seat ids.
import { driverLook } from './appearance.js';

const shown = new Map();

/** `look` is the driver look (people/appearance.js driverLook, with `cast`) the seat's rig wore. */
export function noteOccupant(carId, seatId, look) {
  let seats = shown.get(carId);
  if (!seats) shown.set(carId, seats = new Map());
  seats.set(seatId, look);
}

export function forgetOccupants(carId) {
  shown.delete(carId);
}

/** The look of a traffic car's occupant: what the seat last showed, else the seat's own look (the distant proxy's colours). */
export function occupantLook(carId, seatId, role = null) {
  const look = shown.get(carId)?.get(seatId);
  return look && look.role === role ? look : driverLook(`${carId}:${seatId}`, role);
}

export const occupantRole = car => (car?.role === 'police' || car?.role === 'roadblock' ? 'police' : null);
