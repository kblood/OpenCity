// A7f: final verification, one lock-holding step at a time against a private build (test-results/a7f/dist-final).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquirePatiently } from './a7f-lock.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const dist = process.env.A7F_DIST ?? 'test-results/a7f/dist-cand3';
const steps = [
  ['build', ['scripts/a7f-build.mjs', dist], {}, false],
  ['vehicle-damage-smoke', ['scripts/vehicle-damage-smoke.mjs'], { OPENCITY_DAMAGE_BUILD: dist, OPENCITY_DAMAGE_PORT: '5642', OPENCITY_SMOKE_GPU: '1' }, true],
  ['vehicle-crash-smoke', ['scripts/vehicle-crash-smoke.mjs'], { OPENCITY_CRASH_DIST: dist, OPENCITY_SMOKE_GPU: '1' }, true],
  ['crime-smoke', ['scripts/crime-smoke.mjs'], { OPENCITY_SMOKE_BUILD: dist, OPENCITY_SMOKE_OUT: 'test-results/a7f/crime', OPENCITY_SMOKE_GPU: '1' }, true],
  ['c8-shops-smoke', ['scripts/c8-shops-smoke.mjs'], { OPENCITY_SMOKE_BUILD: dist, OPENCITY_SMOKE_PORT: '5643' }, true],
  ['city-loop-300s-medium', ['scripts/city-loop.mjs', '--tier', 'MEDIUM', '--seconds', '300', '--seed', '1704'], { OPENCITY_CITY_LOOP_BUILD: dist }, true],
];
const only = process.argv.slice(2);
for (const [name, args, env, wrap] of steps) {
  if (only.length && !only.includes(name)) continue;
  const unlock = wrap ? await acquirePatiently(root) : null;
  console.log(new Date().toISOString(), 'START', name);
  const r = spawnSync('node', args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env, ...(wrap ? { OPENCITY_LOCK_HELD: '1' } : {}) } });
  unlock?.();
  console.log(new Date().toISOString(), 'END', name, 'exit', r.status);
}
