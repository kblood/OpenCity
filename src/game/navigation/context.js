// What the player is doing right now, for the HUD: which hint bar applies and which interaction prompts may show. One place
// decides it, so a state cannot leak into another (a bus rider was offered the carjack prompt of the car alongside, under the
// on-foot keys).
//   mode   'driver' (at a car's wheel, the shift bus included), 'passenger' (a car seat), 'rider' (a bus or train seat, transit)
//          or 'foot'
//   prompts: the car, seat, panel and cargo prompts from vehicles.hud(); none while riding transit, aiming or dead

/**
 * @param {{ driver: boolean, inCar: boolean, ridingTransit: boolean, aiming?: boolean, dead?: boolean,
 *           hud?: { nearby?: string|null, passenger?: string|null, panel?: string|null, cargo?: object|null } }} state
 */
export function hudContext({ driver, inCar, ridingTransit, aiming = false, dead = false, hud = {} }) {
  const mode = driver ? 'driver' : inCar ? 'passenger' : ridingTransit ? 'rider' : 'foot';
  const reach = mode === 'foot' && !aiming && !dead; // only a player on foot can reach a car's door, seat, panel or boot
  return {
    mode,
    hidePrompt: !reach,
    nearby: reach ? hud.nearby ?? null : null,
    passenger: reach ? hud.passenger ?? null : null,
    panel: reach ? hud.panel ?? null : null,
    cargo: reach ? hud.cargo ?? null : null,
  };
}
