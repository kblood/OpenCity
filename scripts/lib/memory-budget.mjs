// MEM-1: memory ceilings per quality tier, read by the farm gate (gate-smoke.mjs), the tier bench (r7-5-bench.mjs) and the
// load probe (load-memory-probe.mjs). A run over a ceiling FAILS: memory regressions used to pass unnoticed (one game load
// held 2.8-3.3 GB of JS heap on every tier before MEM-1, docs/evidence/mem-1/README.md).
//   heapMb    usedJSHeapSize after a forced full GC (what the game retains), MiB
//   textures  renderer.info.memory.textures (three.js textures alive on the GPU)
// The numbers are the MEM-1 measurements of both worlds plus headroom (docs/evidence/mem-1/README.md); lower them when
// a lane makes the game leaner, never raise them to let a regression through without saying why in that README.
export const MEMORY_BUDGETS = Object.freeze({
  HIGH: Object.freeze({ heapMb: 1024, textures: 700 }),
  MEDIUM: Object.freeze({ heapMb: 900, textures: 600 }),
  LOW: Object.freeze({ heapMb: 750, textures: 500 }),
  MINIMAL: Object.freeze({ heapMb: 600, textures: 450 }),
});

/** The ceilings of a tier (case-insensitive); unknown tiers get MEDIUM's. */
export const memoryBudget = tier => MEMORY_BUDGETS[String(tier ?? '').toUpperCase()] ?? MEMORY_BUDGETS.MEDIUM;

/** Failures (strings) of a measurement { heapMb, textures } against `tier`'s ceilings; [] when within budget. */
export function overBudget(tier, { heapMb, textures }) {
  const budget = memoryBudget(tier), failures = [];
  if (Number.isFinite(heapMb) && heapMb > budget.heapMb) failures.push(`JS heap ${Math.round(heapMb)} MiB > ${budget.heapMb} MiB (${tier})`);
  if (Number.isFinite(textures) && textures > budget.textures) failures.push(`${textures} textures > ${budget.textures} (${tier})`);
  return failures;
}

/** In-page (page.evaluate) after a CDP HeapProfiler.collectGarbage: { heapMb, textures, geometries }. */
export async function measureMemory(page) {
  const cdp = await page.createCDPSession();
  try { await cdp.send('HeapProfiler.collectGarbage'); } catch { /* best effort: the reading is then a little high */ }
  await cdp.detach().catch(() => {});
  return page.evaluate(() => {
    const memory = window.__opencity.getState().memory;
    return { heapMb: (performance.memory?.usedJSHeapSize ?? NaN) / 1048576, textures: memory.textures, geometries: memory.geometries };
  });
}
