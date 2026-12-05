// C12: which driver rig a traffic seat showed, so the carjack puppet and the pedestrian who lands wear the look the
// player saw through the window (life-view writes, vehicles reads). Keys are traffic car ids and seat ids.
import { driverLook } from './appearance.js';

const shown = new Map();

export function noteOccupant(carId, seatId, cast) {
  let seats = shown.get(carId);
  if (!seats) shown.set(carId, seats = new Map());
  seats.set(seatId, cast);
}

export function forgetOccupants(carId) {
  shown.delete(carId);
}

/** The look of a traffic car's occupant, on the rig the seat last showed (else its preferred rig). */
export function occupantLook(carId, seatId, role = null) {
  return driverLook(`${carId}:${seatId}`, role, shown.get(carId)?.get(seatId));
}

export const occupantRole = car => (car?.role === 'police' || car?.role === 'roadblock' ? 'police' : null);
