// R3 GPU farm: per-user config. Nothing machine- or user-specific lives in the repo; each machine has
//   ~/.opencity/gpu-farm.json    (or the file OPENCITY_GPU_FARM_CONFIG names)
// Fields (all optional):
//   broker        URL runners and clients use, e.g. "http://<this-pc-lan-ip>:47710". Clients default to 127.0.0.1.
//   listen        { host, port } for the broker (default 0.0.0.0:47710).
//   secret        shared secret sent as x-farm-secret; when the broker's config has one, every call must carry it.
//   machine       name this runner reports (default: hostname).
//   checkout      the runner's job checkout (default ~/.opencity/gpu-farm/work).
//   lockRoot      where this machine's .build-lock lives (default: the runner's own repo root).
//   chrome        Chrome/Chromium binary for puppeteer (becomes CHROME_PATH).
//   env           extra env for job steps, e.g. { "DISPLAY": ":0" } on Linux.
//   yield         { vramMb, util, quietSeconds } GPU back-off for shared GPUs (Mint's TTS), see core.shouldYield.
//                 minFreeVramMb (Linux): video memory that stays free for another program, during a job too: a job that leaves
//                 less for asideSeconds (default 0) is stopped and goes back to the queue, no attempt counted. A job is
//                 claimed only with jobVramMb (what one takes) free on top. See core.stepAside and claimRoom.
//                 beside (Linux, NVIDIA): { process, minFreeVramMb, jobVramMb, programs, env }: while the program of that name
//                 (a model) is on the card, a job may run beside it under these limits, with this env. See core.besideLimits.
//   nice          Linux nice level for job steps (default 10 when yield is configured, else 0).
//   maxTier       heaviest quality tier this runner takes (MINIMAL, LOW, MEDIUM, HIGH); jobs above it go elsewhere.
//   browser       false: no browser jobs (smokes, benches) unless pinned here with --machine=; builds and Blender only.
//   tmpDir        folder for <tmpDir>/job-tmp/<job>, each job's own TMPDIR (Chrome profiles, crash dumps), deleted after
//                 the job; default ~/.opencity/gpu-farm. Put it on a tmpfs or another disk when the main disk is full.
//   memoryGuard   { minAvailableMb, maxVramPercent } (Linux; default 3072 and 85): a running step whose machine drops
//                 under that much free RAM, or whose GPU fills past that share of VRAM, is stopped (core.memoryGuardReason).
//   unityEditor   the Unity editor version this machine runs OpenCityUnity editor jobs with (e.g. "6000.3.27f1"); set
//                 only on the one PC with the Unity licence. Absent: the runner never claims a unity-editor job.
//   unitySlots    editor slots unity-run may use there (default 2, max 3).
//   cpuPercent    Windows: CPU cap for the runner and its jobs, percent of all cores (default 50; 100 = no cap, 0 = no
//                 cap and normal priority). OPENCITY_CPU_PERCENT overrides it. See governor.mjs.
//   slots         { gpu, cpu }: how many jobs the runner runs at once (default { gpu: 1, cpu: 0 }, one at a time). A cpu
//                 job may also take a free gpu slot; exclusive jobs run alone. See docs/GPU_FARM.md "stage 2".
//   admission     overrides for scripts/lib/admission.mjs on this runner: { reserve: { vramMb, commitMb }, staggerMs, ... }.
//   home          the runner's state folder (PAUSE, STOP, status.json, runner.pid, job-tmp; default ~/.opencity/gpu-farm).
//   autoUpdate    false: never exit 75 for a code change on origin/master (a private test runner on a lane branch).
import { existsSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { DEFAULT_PORT } from './core.mjs';

export const farmHome = () => join(homedir(), '.opencity');
/** The runner's state folder: `home` in its config, else ~/.opencity/gpu-farm. */
export const runnerHome = config => resolve(config?.home || join(farmHome(), 'gpu-farm'));

/**
 * Every repo file the given entry modules load through relative imports (static `import`/`export ... from` and
 * `import('...')` with a literal path), as repo-relative POSIX paths, entries included. The runner exits for an update
 * when any of them changed on origin/master: scripts/lib/** modules too, not only scripts/gpu-farm/**.
 */
export function moduleClosure(root, entries, read = file => readFileSync(file, 'utf8')) {
  const seen = new Set();
  const missing = new Set();
  const visit = rel => {
    if (seen.has(rel) || missing.has(rel)) return;
    let text = '';
    try { text = read(join(root, ...rel.split('/'))); } catch { missing.add(rel); return; } // e.g. a path in a comment
    seen.add(rel);
    const specs = [...text.matchAll(/(?:^|[;\s])(?:import|export)\s[^;'"`]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|(?:^|[;\s])import\s*['"](\.{1,2}\/[^'"]+)['"]|\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm)]
      .map(match => match[1] ?? match[2] ?? match[3]);
    for (const spec of specs) {
      const next = posix.normalize(posix.join(posix.dirname(rel), spec));
      if (!next.startsWith('..')) visit(next);
    }
  };
  for (const entry of entries) visit(entry.replace(/\\/g, '/'));
  return [...seen].sort();
}

// Ends the process with `code` without calling process.exit() now. On Windows, process.exit() shortly after a fetch()
// can abort Node inside libuv (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`, src\win\async.c) and exit 127
// instead of `code`. So set the code and let the event loop drain; an unref'd timer forces the exit only if some handle
// keeps the process alive past `graceMs`.
export function exitWith(code, graceMs = 10_000) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), graceMs).unref();
}

export function loadConfig() {
  const file = process.env.OPENCITY_GPU_FARM_CONFIG || join(farmHome(), 'gpu-farm.json');
  let config = {};
  if (existsSync(file)) {
    try { config = JSON.parse(readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`gpu-farm: cannot parse ${file}: ${error.message}`); }
  }
  const listen = { host: '0.0.0.0', port: DEFAULT_PORT, ...config.listen };
  return {
    ...config,
    file,
    listen,
    broker: (process.env.OPENCITY_GPU_FARM_URL || config.broker || `http://127.0.0.1:${listen.port}`).replace(/\/+$/, ''),
    secret: process.env.OPENCITY_GPU_FARM_SECRET || config.secret || null,
    machine: config.machine || hostname(),
    spool: config.spool || join(farmHome(), 'gpu-farm', 'broker'),
  };
}

// Failures where the request never reached the broker's handler: refused, or a pooled keep-alive socket the broker had
// already closed. Retrying them cannot do anything twice.
const DROPPED = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ECONNABORTED', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED']);
export const droppedConnection = error => error?.name === 'TypeError' && DROPPED.has(error.cause?.code ?? error.cause?.cause?.code);

/**
 * fetch() against the broker with the shared secret and a timeout. Returns parsed JSON (or text for log reads).
 * A dropped connection is retried `retries` times (100 ms, 200 ms, ...); timeouts and HTTP errors are not.
 */
export async function call(config, path, { method = 'GET', body, raw, timeout = 15_000, headers = {}, retries = 2 } = {}) {
  let response;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await fetch(config.broker + path, {
        method,
        headers: { ...(config.secret ? { 'x-farm-secret': config.secret } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
        body: raw ?? (body ? JSON.stringify(body) : undefined),
        signal: AbortSignal.timeout(timeout),
      });
      break;
    } catch (error) {
      if (attempt >= retries || !droppedConnection(error)) throw error;
      await new Promise(done => setTimeout(done, 100 * 2 ** attempt));
    }
  }
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  if (headers.accept === 'text/plain') return text;
  return text ? JSON.parse(text) : null;
}
