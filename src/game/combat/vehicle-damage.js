import { DEFAULT_MODEL, vehicleModel } from '../vehicles/catalog.js';

// The Aster's tank is under the rear seat, ahead of the rear bumper.
export function hitsFuelTank([x, y, z], modelId = DEFAULT_MODEL) {
  const [width, height, length] = vehicleModel(modelId).definition.dimensionsM;
  x *= 2.28 / width;
  y *= 1.56 / height;
  z *= 4.82 / length;
  return Math.abs(x) <= 1.05 && y >= 0.39 && y <= 0.96 && z <= -1.02 && z >= -2.35;
}
