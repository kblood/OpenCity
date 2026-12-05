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
//   nice          Linux nice level for job steps (default 10 when yield is configured, else 0).
import { existsSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from './core.mjs';

export const farmHome = () => join(homedir(), '.opencity');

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

/** fetch() against the broker with the shared secret and a timeout. Returns parsed JSON (or text for log reads). */
export async function call(config, path, { method = 'GET', body, raw, timeout = 15_000, headers = {} } = {}) {
  const response = await fetch(config.broker + path, {
    method,
    headers: { ...(config.secret ? { 'x-farm-secret': config.secret } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  if (headers.accept === 'text/plain') return text;
  return text ? JSON.parse(text) : null;
}
