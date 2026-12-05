function paintName(hex) {
  const [r, g, b] = [16, 8, 0].map(shift => (hex >> shift & 255) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min;
  if (max < .18) return 'black';
  if (chroma < .12) return max > .72 ? 'white' : 'gray';
  const hue = 60 * (max === r ? (g - b) / chroma + (g < b ? 6 : 0) :
    max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma);
  if (hue < 18 || hue >= 335) return 'red';
  if (hue < 49) return max < .77 ? 'tan' : 'orange';
  if (hue < 70) return 'yellow';
  if (hue < 170) return 'green';
  if (hue < 190) return 'teal';
  if (hue < 255) return 'blue';
  return 'purple';
}

export function describeVehicle(vehicle) {
  if (!vehicle?.modelId) return null;
  const { id, modelId, label } = vehicle;
  const input = vehicle.paint;
  const paint = typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 0xffffff
    ? input : typeof input === 'string' && /^#[\da-f]{6}$/i.test(input) ? Number.parseInt(input.slice(1), 16) : null;
  if (paint === null) return null;
  return { id, modelId, label, paint, color: paintName(paint) };
}

export function matchesDescription(report, current) {
  return Boolean(report && current && report.modelId === current.modelId && report.paint === current.paint);
}

export function searchStatus({ origin, position, unseenSeconds, radius, quietSeconds, changedDescription }) {
  const searchRadius = changedDescription ? radius * .4 : radius;
  const requiredQuiet = changedDescription ? quietSeconds * .3 : quietSeconds;
  const outside = Math.hypot(position.x - origin.x, position.z - origin.z) > searchRadius;
  return { searchRadius, outside, lost: outside && unseenSeconds >= requiredQuiet };
}
