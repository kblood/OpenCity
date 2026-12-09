// One place for the Chrome launch flags every OpenCity browser script uses.
//
// Rules (docs/GPU_FARM.md, "Test CPU budget"):
//  - Hardware GPU only. SwiftShader costs ~45x the CPU per frame and pins several cores, so there is no fallback:
//    a script that renders must be run through scripts/gpu-run.mjs (which sets OPENCITY_SMOKE_GPU=1 on the GPU
//    runner) or with OPENCITY_SMOKE_GPU=1 on a machine that has a GPU. Otherwise it fails fast.
//  - Vsynced at 60 by default. The uncapped flags (--disable-frame-rate-limit, --disable-gpu-vsync) cost ~5x the CPU,
//    so only benchmarks that measure uncapped frame time may use them, and only when the run says --uncapped
//    (or OPENCITY_UNCAPPED=1).
const BASE = ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'];
const UNCAPPED = ['--disable-frame-rate-limit', '--disable-gpu-vsync'];

export const gpuEnabled = () => process.env.OPENCITY_SMOKE_GPU === '1';

/** Fail fast with a clear message when a rendering script has no GPU requested. */
export function requireGpu(who = 'This script') {
  if (gpuEnabled()) return;
  throw new Error(`${who} renders WebGL and needs a hardware GPU; SwiftShader fallback was removed (45x CPU). `
    + 'Run it through "node scripts/gpu-run.mjs --lane=<lane> -- <cmd>" or set OPENCITY_SMOKE_GPU=1 on a machine with a GPU.');
}

/** True only when the run explicitly asked for uncapped frame rate (--uncapped or OPENCITY_UNCAPPED=1). */
export const uncappedRequested = () => process.argv.includes('--uncapped') || process.env.OPENCITY_UNCAPPED === '1';

/**
 * Chrome args for a rendering script.
 * @param {{uncapped?: boolean, extra?: string[]}} [options] uncapped: this run is a benchmark that wants it; honoured
 *   only together with an explicit --uncapped / OPENCITY_UNCAPPED=1.
 */
export function chromeArgs({ uncapped = false, extra = [] } = {}) {
  requireGpu();
  return [...BASE, ...(uncapped && uncappedRequested() ? UNCAPPED : []), ...extra];
}
