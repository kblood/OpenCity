// MEM-1: memory ceilings per quality tier, read by the farm gate (gate-smoke.mjs), the tier bench (r7-5-bench.mjs) and the
// load probe (load-memory-probe.mjs). A run over a ceiling FAILS: memory regressions used to pass unnoticed (one game load
// held 2.8-3.3 GB of JS heap on every tier before MEM-1, docs/evidence/mem-1/README.md).
//   heapMb    usedJSHeapSize after a forced full GC (what the game retains), MiB
//   textures  renderer.info.memory.textures (three.js textures alive on the GPU)
// The numbers are the MEM-1 measurements of both worlds plus headroom (docs/evidence/mem-1/README.md); lower them when
// a lane makes the game leaner, never raise them to let a regression through without saying why in that README.
// Measured after MEM-1 (crowd walk at the plaza, after a GC, RTX 3080 Ti): legacy HIGH 505 MiB / 285 textures, MEDIUM 489/259,
// LOW 459/224, MINIMAL 374/200; the real world adds ~280 MiB of city data (HIGH 778/241, MEDIUM 757/237, LOW 737/235).
// The tier bench (r7-5-bench, 1600x900, sprinting through the city) loads more textures: 345-353 on HIGH/MEDIUM/LOW,
// 298 on MINIMAL, heap 414-509 MiB. Before MEM-1 both held 2660-2980 MiB and 820-970 textures on every tier.
export const MEMORY_BUDGETS = Object.freeze({
  HIGH: Object.freeze({ heapMb: 1000, textures: 450 }),
  MEDIUM: Object.freeze({ heapMb: 950, textures: 440 }),
  LOW: Object.freeze({ heapMb: 925, textures: 430 }),
  MINIMAL: Object.freeze({ heapMb: 850, textures: 380 }),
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
