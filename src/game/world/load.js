// Browser entry for the world adapter: the full-state layout is a separate chunk, fetched only with ?world=solvarra.
import { REAL_GRID, createWorld, legacyLayoutDoc, realLayoutDoc, solvarraLayoutDoc } from './index.js';
export { worldFrom } from './index.js';

export async function loadWorld(world, city) {
  if (world === 'real') return createWorld(city, realLayoutDoc(city), { name: 'real', gridSpec: REAL_GRID });
  if (world !== 'solvarra') return createWorld(city, legacyLayoutDoc(city), { name: 'legacy' });
  const { default: json } = await import('../../../docs/evidence/w0/world-macro.v1.json');
  return createWorld(city, solvarraLayoutDoc(json, city), { name: 'solvarra' });
}
