// R3 GPU farm broker: the job queue. Runs on the PC where the lanes are (clients talk to it over loopback; runners on
// the other machines over the LAN). State survives a restart (spool/state.json); logs and result files are spooled
// under ~/.opencity/gpu-farm/broker/jobs/<id>/ until the client copies them into its own test-results/.
//   node scripts/gpu-farm/broker.mjs            (gpu-run.mjs starts it on demand; see docs/GPU_FARM.md)
// Unity player builds come as artifacts: the client PUTs the zip to /artifacts/<sha256> (loopback only; the broker checks
// the hash) and names it in the job; runners GET it from the same path and check the hash again. Artifacts no job has
// used for 7 days are deleted.
// Stage 2 (docs/GPU_FARM.md "Farm scheduling, stage 2"): runners with slots get admission on /claim; a runner gives a job
// back with POST /jobs/<id>/release (a reservation window began; no attempt counted); a gate job is cancelled only with
// its own ?lane=; /health shows each runner's running jobs and idleSince.
// Security: submitting, cancelling, uploading artifacts and reading results is loopback-only. Runner calls are accepted from private LAN
// addresses only, and every runner write is fenced by the claim token of the job it holds. With `secret` in the
// config, every call must also send it. The broker never executes anything.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { homedir, hostname } from 'node:os';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { JobQueue, repoInfo, safeResultPath, validateSteps } from './core.mjs';
import { loadConfig } from './config.mjs';
import { LAUNCHER_VERSION, MIN_CLIENT_LAUNCHER, MIN_RUNNER_LAUNCHER, clientProblem, runnerProblem } from '../lib/launcher-version.mjs';
import { keepMainFresh, unityMainCheckout } from './main-ff.mjs';

const config = loadConfig();
const queue = new JobQueue({ file: join(config.spool, 'state.json') });
const jobDir = id => join(config.spool, 'jobs', id.replace(/[^\w-]/g, ''));
const MAX_FILE = 200 * 1024 * 1024;
const MAX_ARTIFACT = 4 * 1024 ** 3;
const ARTIFACT_DAYS = 7;
const artifactDir = join(config.spool, 'artifacts');
const artifactFile = sha => join(artifactDir, `${sha}.zip`);
const isSha256 = text => /^[0-9a-f]{64}$/.test(text ?? '');
function pruneArtifacts() {
  try {
    for (const name of readdirSync(artifactDir)) {
      const file = join(artifactDir, name);
      if (Date.now() - statSync(file).mtimeMs > ARTIFACT_DAYS * 86_400_000) rmSync(file, { force: true });
    }
  } catch { /* none yet */ }
}

const loopback = address => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
function privateAddress(address = '') {
  const v4 = address.replace(/^::ffff:/, '');
  if (loopback(address) || /^10\./.test(v4) || /^192\.168\./.test(v4) || /^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v4)) return true; // CGNAT / tailnet
  return /^f[cd]/i.test(address);
}

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
async function readJson(req, limit = 1 << 20) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

/**
 * Owner holds: ~/.opencity/gpu-farm/broker/hold.json is {"<machine>": {"by": "...", "until": "<ISO>"|null}}.
 * A held machine gets no new job from this broker (its running job finishes). Read on every claim, so editing the
 * file takes effect without a restart. A hold whose until has passed is ignored.
 */
export function heldMachine(machine, file = join(homedir(), '.opencity', 'gpu-farm', 'broker', 'hold.json'), now = Date.now()) {
  let holds;
  try { holds = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  const hold = holds?.[machine];
  if (!hold) return null;
  if (hold.until && Date.parse(hold.until) <= now) return null;
  return { by: hold.by ?? 'owner', until: hold.until ?? null };
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://broker');
  const address = req.socket.remoteAddress;
  if (!privateAddress(address)) return send(res, 403, { error: 'not a private address' });
  if (config.secret && req.headers['x-farm-secret'] !== config.secret) return send(res, 401, { error: 'bad secret' });
  const local = loopback(address);
  const parts = url.pathname.split('/').filter(Boolean);
  const token = url.searchParams.get('token');
  reap();

  if (req.method === 'GET' && url.pathname === '/health') {
    const counts = {};
    for (const job of queue.jobs.values()) counts[job.status] = (counts[job.status] ?? 0) + 1;
    // launcherVersion: gpu-run refuses to start anything from a checkout older than the broker (scripts/lib/launcher-version.mjs).
    return send(res, 200, { ok: true, pid: process.pid, launcherVersion: LAUNCHER_VERSION, minClientLauncher: MIN_CLIENT_LAUNCHER, minRunnerLauncher: MIN_RUNNER_LAUNCHER, runners: queue.liveRunners(), stale: queue.staleRunners(), jobs: counts,
      lastStall: queue.lastStall ?? null });
  }
  if (req.method === 'GET' && url.pathname === '/runners') return send(res, 200, queue.liveRunners());
  if (req.method === 'GET' && url.pathname === '/jobs') {
    return send(res, 200, [...queue.jobs.values()].sort((a, b) => b.created - a.created).slice(0, 50).map(job => queue.view(job)));
  }

  // Runner: claim the next eligible job, waiting up to 15 s for one (long poll). A runner with slots also reports what it
  // runs and its free memory, and gets admission (JobQueue.claim); `waiting` says why nothing started. `admission: 2` tells
  // the runner this broker does admission and has /release (it claims a second job, or releases one, only then).
  if (req.method === 'POST' && url.pathname === '/claim') {
    const runner = queue.normalizeRunner(await readJson(req));
    if (!runner.machine) return send(res, 400, { error: 'machine required' });
    // A runner on an older launcher gets nothing: it could start a job's windows on its desktop the old way.
    const stale = runnerProblem(runner.launcherVersion);
    if (stale) {
      if (!refusedRunners.has(runner.machine)) { refusedRunners.add(runner.machine); console.log(`${new Date().toISOString()} gpu-farm broker: ${runner.machine}: ${stale}`); }
      await delay(Math.min(Number(runner.waitMs ?? 15_000), 25_000));
      return send(res, 200, { job: null, refused: stale });
    }
    refusedRunners.delete(runner.machine);
    const hold = heldMachine(runner.machine);
    if (hold) {
      await delay(Math.min(Number(runner.waitMs ?? 15_000), 25_000));
      return send(res, 200, { job: null, held: hold, admission: 2 });
    }
    const until = Date.now() + Math.min(Number(runner.waitMs ?? 15_000), 25_000);
    for (;;) {
      reap();
      const job = queue.claim(runner);
      if (job) {
        mkdirSync(jobDir(job.id), { recursive: true });
        const where = job.slot ? ` in a ${job.slot} slot (index ${job.slotIndex})` : '';
        appendFileSync(join(jobDir(job.id), 'log.txt'), `[farm] ${job.id} claimed by ${runner.machine} (${runner.gpu})${where}\n`);
        // expectedMs lets the runner re-check a reservation written while this long poll was in flight.
        return send(res, 200, { job: { ...queue.view(job), token: job.token, expectedMs: queue.expectedMs(job) }, admission: 2 });
      }
      // The socket, not req: on Node 24 req.destroyed is true as soon as the body has been read, which ended every long
      // poll at once (runners polled about once a second instead of waiting up to 15 s).
      if (Date.now() >= until || req.socket.destroyed) return send(res, 200, { job: null, waiting: queue.runners.get(runner.machine)?.waiting ?? null, admission: 2 });
      await delay(500);
    }
  }

  // Artifacts (Unity player zips), content-addressed: PUT from the broker host, GET by runners.
  if (parts[0] === 'artifacts' && parts.length === 2) {
    const sha = parts[1];
    if (!isSha256(sha)) return send(res, 400, { error: 'artifacts are named by their sha256' });
    const file = artifactFile(sha);
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!existsSync(file)) return send(res, 404, { error: 'no such artifact' });
      const size = statSync(file).size;
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(size) });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(file).pipe(res);
    }
    if (req.method === 'PUT') {
      if (!local) return send(res, 403, { error: 'artifacts are uploaded from the broker host only' });
      if (Number(req.headers['content-length'] ?? 0) > MAX_ARTIFACT) return send(res, 413, { error: 'artifact too large' });
      if (existsSync(file)) { req.resume(); utimesSync(file, new Date(), new Date()); return send(res, 200, { ok: true, sha256: sha, known: true }); }
      mkdirSync(artifactDir, { recursive: true });
      const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
      const hash = createHash('sha256');
      let size = 0;
      try {
        await pipeline(req, async function* (source) {
          for await (const chunk of source) {
            size += chunk.length;
            if (size > MAX_ARTIFACT) throw Object.assign(new Error('artifact too large'), { status: 413 });
            hash.update(chunk);
            yield chunk;
          }
        }, createWriteStream(temp));
        const got = hash.digest('hex');
        if (got !== sha) { rmSync(temp, { force: true }); return send(res, 400, { error: `content is ${got}, not ${sha}` }); }
        renameSync(temp, file);
      } catch (error) { rmSync(temp, { force: true }); throw error; }
      pruneArtifacts();
      return send(res, 200, { ok: true, sha256: sha, bytes: size });
    }
    return send(res, 405, { error: 'GET, HEAD or PUT' });
  }

  if (parts[0] !== 'jobs') return send(res, 404, { error: 'not found' });

  // Client (loopback): submit a job, or record a run it did locally.
  if (req.method === 'POST' && parts.length === 1) {
    if (!local) return send(res, 403, { error: 'submit from the broker host only' });
    const spec = await readJson(req);
    // An out-of-date client (no launcherVersion, or an old one) is refused, local records included: such a checkout may
    // run Chrome or a player on the user's desktop. 409: the client must not retry (gpu-run's submit stops on a 4xx).
    const stale = clientProblem(spec.launcherVersion);
    if (stale) {
      console.log(`${new Date().toISOString()} gpu-farm broker: refused ${spec.status === 'local' ? 'local record' : 'job'} ${String(spec.id ?? '').slice(0, 40)} from lane ${String(spec.lane ?? '?').slice(0, 40)}: launcher v${Number(spec.launcherVersion ?? 0) || '<3'}`);
      return send(res, 409, { error: stale });
    }
    try {
      if (spec.status !== 'local') spec.steps = validateSteps(spec.steps, {}, spec.repo ?? 'opencity');
      if (spec.artifact && !(isSha256(spec.artifact.sha256) && existsSync(artifactFile(spec.artifact.sha256)))) {
        return send(res, 400, { error: 'upload the artifact first (PUT /artifacts/<sha256>)' });
      }
      const job = queue.add(spec);
      if (job.artifact) { const file = artifactFile(job.artifact.sha256); utimesSync(file, new Date(), new Date()); }
      mkdirSync(jobDir(job.id), { recursive: true });
      writeFileSync(join(jobDir(job.id), 'log.txt'), '');
      return send(res, 200, queue.view(job));
    } catch (error) { return send(res, 400, { error: error.message }); }
  }

  const id = parts[1];
  const job = queue.jobs.get(id);
  if (!job) return send(res, 404, { error: `no job ${id}` });

  if (req.method === 'GET' && local && (parts.length === 2 || parts[2] === 'log')) queue.touch(id); // the client is alive
  if (req.method === 'GET' && parts.length === 2) return send(res, 200, queue.view(job));
  if (req.method === 'POST' && parts[2] === 'cancel') {
    if (!local) return send(res, 403, { error: 'loopback only' });
    // Plain cancel only takes a job nobody claimed (the "this PC came free first" race); ?running=1 also stops a claimed
    // one (a client that is being killed).
    const running = url.searchParams.get('running') === '1';
    // A gate is cancelled only by its own lane's client (gpu-run sends ?lane=).
    const refusal = queue.cancelRefusal(job, url.searchParams.get('lane'));
    if (refusal) return send(res, 403, { error: refusal, cancelled: false, job: queue.view(job) });
    const wasClaimed = job.status === 'claimed';
    const cancelled = queue.cancel(id, { running });
    if (cancelled && wasClaimed) appendFileSync(join(jobDir(id), 'log.txt'), `[farm] ${id} cancelled by its client; ${job.ranOn} stops it\n`);
    return send(res, 200, { cancelled, job: queue.view(job) });
  }
  if (req.method === 'POST' && parts[2] === 'finish-local') {
    if (!local || job.status !== 'local') return send(res, 403, { error: 'loopback, local jobs only' });
    const body = await readJson(req);
    queue.finishLocal(id, { exitCode: body.exitCode, durationMs: body.durationMs });
    return send(res, 200, queue.view(job));
  }
  if (req.method === 'GET' && parts[2] === 'log') {
    const file = join(jobDir(id), 'log.txt');
    const size = existsSync(file) ? statSync(file).size : 0;
    const from = Math.max(0, Math.min(Number(url.searchParams.get('from') ?? 0), size));
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-log-size': String(size) });
    if (from >= size) return res.end();
    return createReadStream(file, { start: from, end: size - 1 }).pipe(res);
  }
  if (req.method === 'GET' && parts[2] === 'file') {
    if (!local) return send(res, 403, { error: 'loopback only' });
    const rel = safeResultPath(url.searchParams.get('path'), job.repo);
    const file = rel && join(jobDir(id), 'files', rel);
    if (!file || !existsSync(file)) return send(res, 404, { error: 'no such result file' });
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    return createReadStream(file).pipe(res);
  }
  if (req.method === 'DELETE' && parts.length === 2) {
    if (!local || !['done', 'failed', 'cancelled', 'local'].includes(job.status)) return send(res, 403, { error: 'loopback, finished jobs only' });
    rmSync(join(jobDir(id), 'files'), { recursive: true, force: true });
    return send(res, 200, { ok: true });
  }

  // Runner writes, fenced by the claim token.
  if (!queue.owned(id, token)) return send(res, 409, { error: 'not your claim (stale token or job no longer claimed)' });
  if (req.method === 'POST' && parts[2] === 'log') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 4 << 20) break; chunks.push(chunk); }
    appendFileSync(join(jobDir(id), 'log.txt'), Buffer.concat(chunks));
    queue.beat(id, token);
    return send(res, 200, { ok: true });
  }
  if (req.method === 'PUT' && parts[2] === 'file') {
    const rel = safeResultPath(url.searchParams.get('path'), job.repo);
    if (!rel) return send(res, 400, { error: `result paths must be under ${repoInfo(job.repo).results.join('/ or ')}/` });
    if (Number(req.headers['content-length'] ?? 0) > MAX_FILE) return send(res, 413, { error: 'file too large' });
    const file = join(jobDir(id), 'files', rel);
    mkdirSync(dirname(file), { recursive: true });
    await pipeline(req, createWriteStream(file));
    queue.beat(id, token);
    return send(res, 200, { ok: true });
  }
  // The runner gives the job back (a reservation window began on its machine): pending again, no attempt counted.
  if (req.method === 'POST' && parts[2] === 'release') {
    const body = await readJson(req);
    const machine = job.claimedBy;
    queue.release(id, token, typeof body.reason === 'string' ? body.reason : null);
    appendFileSync(join(jobDir(id), 'log.txt'), `[farm] ${id} released by ${machine}${body.reason ? ` (${String(body.reason).slice(0, 200)})` : ''}; back in the queue\n`);
    return send(res, 200, queue.view(job));
  }
  if (req.method === 'POST' && parts[2] === 'done') {
    const result = await readJson(req);
    const files = (result.files ?? []).map(rel => safeResultPath(rel, job.repo)).filter(Boolean);
    queue.finish(id, token, { exitCode: Number.isInteger(result.exitCode) ? result.exitCode : 1, files, error: result.error, durationMs: result.durationMs,
      vendor: result.vendor });
    appendFileSync(join(jobDir(id), 'log.txt'), `[farm] ${id} finished on ${job.ranOn}: exit ${job.exitCode}\n`);
    return send(res, 200, queue.view(job));
  }
  return send(res, 404, { error: 'not found' });
}

// Runner watch: a runner silent for 2 min (no claim poll, no job heartbeat) is reported once, in the broker log and
// through the logger skill's client (pi-api central log store) when it is installed; again when it comes back.
// The logger is `alertLogger` in the config, OPENCITY_GPU_FARM_LOGGER, or ~/.claude/skills/logger/log.js. Its own
// env (PIAPI_URL, PIAPI_TOKEN) holds the endpoint and token. It runs with fixed arguments, never a shell.
const loggerScript = [config.alertLogger, process.env.OPENCITY_GPU_FARM_LOGGER, join(homedir(), '.claude', 'skills', 'logger', 'log.js')]
  .find(path => path && existsSync(path));
const lost = new Set();
function alert(level, event, message, meta) {
  console.log(`${new Date().toISOString()} gpu-farm broker: ${message}`);
  if (!loggerScript) return;
  execFile(process.execPath, [loggerScript, level, '--source', 'gpu-farm:broker', '--event', event, '--project', 'opencity',
    '--host', hostname(), '--message', message, '--meta', JSON.stringify(meta)], { timeout: 20_000, windowsHide: true }, () => {});
}
function watchRunners() {
  const stale = queue.staleRunners();
  for (const runner of stale) {
    if (lost.has(runner.machine)) continue;
    lost.add(runner.machine);
    alert('warn', 'gpu-farm.runner.lost', `runner ${runner.machine} (${runner.gpu ?? '?'}) not heard from for ${runner.silentS} s`, runner);
  }
  for (const machine of lost) {
    if (stale.some(runner => runner.machine === machine)) continue;
    lost.delete(machine);
    if (queue.runners.has(machine)) alert('info', 'gpu-farm.runner.back', `runner ${machine} is back`, { machine });
  }
}
setInterval(watchRunners, 30_000).unref();

// A reap that finds the broker did not run for a minute (this PC paging hard, or asleep) has already given every queued
// job and claim a fresh grace period (JobQueue.reap); say so, since lanes see it as "the broker stopped answering".
let stallsReported = 0;
function reap() {
  queue.reap();
  if ((queue.stallCount ?? 0) === stallsReported) return;
  stallsReported = queue.stallCount;
  const { ms } = queue.lastStall;
  alert('warn', 'gpu-farm.broker.stall', `the broker did not run for ${Math.round(ms / 1000)} s (this PC stalled or slept); queued jobs and claims keep a fresh grace period`, queue.lastStall);
}

const server = createServer((req, res) => {
  handle(req, res).catch(error => { if (!res.headersSent) send(res, error.status ?? 500, { error: error.message }); else res.destroy(); });
});
server.requestTimeout = 0; // uploads and long polls
// Idle keep-alive sockets stay open for a minute. A client whose event loop was blocked (snapshot() runs git push
// synchronously) longer than the old 5 s default reused a socket the broker had just closed: ECONNRESET, "fetch failed".
// Clients retry such failures too; this just makes them rare.
server.keepAliveTimeout = 60_000;
server.headersTimeout = 65_000;
server.on('error', error => {
  if (error.code === 'EADDRINUSE') { console.error(`gpu-farm broker: port ${config.listen.port} already in use (another broker?)`); process.exit(0); }
  throw error;
});
server.listen(config.listen.port, config.listen.host, () => {
  mkdirSync(config.spool, { recursive: true });
  writeFileSync(join(config.spool, 'broker.pid'), String(process.pid));
  console.log(`gpu-farm broker: listening on ${config.listen.host}:${config.listen.port}, spool ${config.spool}`);
});
setInterval(reap, 15_000).unref();
const refusedRunners = new Set();
// The shared main checkout follows origin/master (fast-forward only, clean tree only): lanes that still call its
// scripts/gpu-run.mjs never run a stale launcher (scripts/gpu-farm/main-ff.mjs; OPENCITY_MAIN_FF=0 turns it off).
if (process.env.OPENCITY_MAIN_FF !== '0' && config.mainFastForward !== false) {
  keepMainFresh({ here: fileURLToPath(new URL('../../', import.meta.url)) });
  // The OpenCityUnity main checkout too (on main): a lane that runs its tools/unity-run.mjs gets the current editor launcher.
  if (config.unityMainFastForward !== false) {
    const here = fileURLToPath(new URL('../../', import.meta.url));
    keepMainFresh({ here, branch: 'main', resolveRoot: () => unityMainCheckout(here, { configured: config.unityMain ?? null }) });
  }
}
