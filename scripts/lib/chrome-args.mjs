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

/**
 * Why a Chrome started now could show on (or take the focus of) a Windows user's desktop, or null. On Windows a local
 * Chrome must run on a private desktop (gpu-run and the lock wrappers start every local step there; private-desktop.ps1
 * sets OPENCITY_DESKTOP) or in a farm job (OPENCITY_FARM_JOB); OPENCITY_ALLOW_VISIBLE=1 is the explicit opt-out.
 */
export function desktopProblem(env = process.env, platform = process.platform) {
  if (platform !== 'win32' || env.OPENCITY_DESKTOP || env.OPENCITY_FARM_JOB || env.OPENCITY_ALLOW_VISIBLE === '1') return null;
  return `Chrome would start on the user's desktop of this PC. Run it through "node scripts/gpu-run.mjs --lane=<lane> -- <cmd>" `
    + `(a farm runner, or this PC's private desktop with --local); OPENCITY_ALLOW_VISIBLE=1 accepts a window the user sees.`;
}

/**
 * Why a HEADED Chrome (a real browser window) may not start now, or null. Only on a private desktop (OPENCITY_DESKTOP:
 * gpu-run's local steps, or a Windows runner that started the step there), or, outside a farm job, with the explicit
 * OPENCITY_ALLOW_VISIBLE=1 of the person at this PC. A farm job without a private desktop is refused even with that
 * opt-in (it is the client's env, forwarded; the runner's desktop belongs to someone else).
 */
export function headedProblem(env = process.env) {
  if (env.OPENCITY_DESKTOP) return null;
  if (env.OPENCITY_FARM_JOB) {
    return `a headed Chrome in farm job ${env.OPENCITY_FARM_JOB} would open on the desktop of ${env.OPENCITY_FARM_MACHINE ?? 'the runner'}; `
      + 'it runs only on a Windows runner that starts it on its private desktop (gpu-run routes it there)';
  }
  if (env.OPENCITY_ALLOW_VISIBLE === '1') return null;
  return 'a headed Chrome opens a window on the user desktop. Run it through "node scripts/gpu-run.mjs --lane=<lane> -- <cmd>" '
    + '(a private desktop here with --local, or on a runner), or set OPENCITY_ALLOW_VISIBLE=1 to accept a window the user sees';
}

/** Fail fast with a clear message when a rendering script has no GPU requested, or would open Chrome on the user's desktop. */
export function requireGpu(who = 'This script') {
  if (!gpuEnabled()) {
    throw new Error(`${who} renders WebGL and needs a hardware GPU; SwiftShader fallback was removed (45x CPU). `
      + 'Run it through "node scripts/gpu-run.mjs --lane=<lane> -- <cmd>" or set OPENCITY_SMOKE_GPU=1 on a machine with a GPU.');
  }
  const problem = desktopProblem();
  if (problem) throw new Error(`${who}: ${problem}`);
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
