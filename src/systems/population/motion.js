const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Separation can balance all forward velocity at a shared corner. Blend it out as the strip narrows.
export function approachCorner(position, velocity, goal, dt, speed) {
  const dx = goal.x - position.x;
  const dz = goal.z - position.z;
  const distance = Math.hypot(dx, dz);
  if (distance >= 0.75 || distance === 0 || dt <= 0) return velocity;
  const direct = Math.min(speed / distance, 1 / dt);
  const weight = clamp((0.75 - distance) / 0.6, 0, 1);
  return {
    x: velocity.x * (1 - weight) + dx * direct * weight,
    z: velocity.z * (1 - weight) + dz * direct * weight,
  };
}

// Push through the narrow corner and keep the crossing clear even if lateral avoidance balances out.
export function keepWalkProgress(position, velocity, edge, speed) {
  const distance = Math.hypot(position.x - edge.from.x, position.z - edge.from.z);
  const minimum = speed * Math.max(edge.crossing ? 0.32 : 0, 0.75 * (1 - distance / 0.6));
  if (minimum === 0) return velocity;
  const ux = (edge.to.x - edge.from.x) / edge.length;
  const uz = (edge.to.z - edge.from.z) / edge.length;
  const forward = velocity.x * ux + velocity.z * uz;
  const needed = Math.max(0, minimum - forward);
  return { x: velocity.x + ux * needed, z: velocity.z + uz * needed };
}

// Keep the full lateral avoidance step within the walk strip, narrowing to the portal at each end.
export function stepSidewalk(position, velocity, dt, edge) {
  const { from, to, length, width } = edge;
  const ux = (to.x - from.x) / length;
  const uz = (to.z - from.z) / length;
  const x = position.x + velocity.x * dt - from.x;
  const z = position.z + velocity.z * dt - from.z;
  const along = clamp(x * ux + z * uz, 0, length);
  const halfWidth = Math.min(width, along, length - along);
  const lateral = clamp(z * ux - x * uz, -halfWidth, halfWidth);
  const y = edge.crossing ? from.y * Math.max(0, 1 - along / 0.48) +
    to.y * Math.max(0, 1 - (length - along) / 0.48) : to.y;
  return { x: from.x + along * ux - lateral * uz, y, z: from.z + along * uz + lateral * ux };
}

export function pedestrianMotion(before, after, dt, facing) {
  const x = after.x - before.x;
  const z = after.z - before.z;
  const speed = dt > 0 ? Math.hypot(x, z) / dt : 0;
  return { speed, moving: speed > 0.01, yaw: speed > 0.01 ? Math.atan2(x, z) : facing };
}
