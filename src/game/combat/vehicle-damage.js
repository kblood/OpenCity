import { handleImpact } from '../../vendor/extensions/vehicle-dynamics/damage.js';
import { DEFAULT_MODEL, vehicleModel } from '../vehicles/catalog.js';

// The Aster's tank is under the rear seat, ahead of the rear bumper.
export function hitsFuelTank([x, y, z], modelId = DEFAULT_MODEL) {
  const [width, height, length] = vehicleModel(modelId).definition.dimensionsM;
  x *= 2.28 / width;
  y *= 1.56 / height;
  z *= 4.82 / length;
  return Math.abs(x) <= 1.05 && y >= 0.39 && y <= 0.96 && z <= -1.02 && z >= -2.35;
}

export function vehicleDamageEvents(saved, { point, localPoint, normal }, amount, destroy = false) {
  const speed = 4 + Math.sqrt(amount / 0.0024);
  const contact = { point, normal, localPoint, speed, surface: 'bodywork', impulse: 0 };
  // Use the extension's zone, threshold and health rules for ballistic damage.
  const events = handleImpact(saved, contact, null, () => false).slice(1);
  if (destroy && saved.damage.health > 0) {
    saved.damage.zones.front = 1;
    saved.damage.health = 0;
    saved.damage.engine = 1;
    events.push(['vehicle:destroyed', { id: saved.id, point, health: 0, engineDamage: 1 }]);
  }
  return events.map(([name, detail]) => [name, { ...detail, cause: destroy ? 'explosion' : 'shot' }]);
}
