#!/usr/bin/env node
// R5: deploy one milestone branch as a preview build, after one gate smoke passes on the GPU farm.
//
//   node scripts/milestone-deploy.mjs <ver>                  export the tip of milestone/<ver> (or master, when <ver> is
//                                                            master's own milestone), npm ci, vendor, build, GATE, deploy
//   node scripts/milestone-deploy.mjs <ver> --no-deploy      everything except the upload (gate included)
//   node scripts/milestone-deploy.mjs --watch [--detach]     poll origin every ~3 min and deploy every open milestone whose tip changed
//   node scripts/milestone-deploy.mjs --stop                 stop the watcher
//   node scripts/milestone-deploy.mjs --promote <ver>        build tag v<ver>, gate it, replace the stable /play/ build
//   node scripts/milestone-deploy.mjs --layout               read-only listing of the server directory (no changes)
//
// The upload uses the deploy-static skill (atomic: temp dir, one mv, one backup). Connection details come from the
// DEPLOY_HOST, DEPLOY_USER, DEPLOY_KEY, DEPLOY_REMOTE_BASE (and optional DEPLOY_SSH_PORT) environment variables; nothing
// about the server is in the repo. Previews land in <DEPLOY_REMOTE_BASE>/OpenCity/m/<ver>/, the stable build in
// <DEPLOY_REMOTE_BASE>/OpenCity/play/ (OPENCITY_REMOTE_DIR replaces "OpenCity"). A failed step keeps the previous deploy.
// Records: <main checkout>/test-results/milestones/<ver>/<sha>.json (OPENCITY_MILESTONE_HOME moves them).
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chainOf, fetchRemote, git, makeRepo, parseVersion, run } from './milestone.mjs';

const here = resolve(fileURLToPath(new URL('../', import.meta.url)));
const POLL_MS = 180_000;
export const GATE_SCRIPT = 'scripts/milestone-gate-smoke.mjs';

// ---- pure helpers (tested) ---------------------------------------------------------------------------------------

/** Git Bash rewrites an env var that looks like a POSIX path ("/var/www/html/webxr") into "C:/Program Files/Git/var/...". */
export function normalizeRemoteBase(value) {
  return String(value ?? '').replace(/^[A-Za-z]:[\\/]+Program Files[\\/]+Git(?=[\\/])/i, '').replaceAll('\\', '/').replace(/\/+$/, '');
}

/** Where a deploy goes on the server: the parent folder handed to deploy-static, its -Name, and the public path. */
export function deployTarget({ ver, base, stable = false, dir = process.env.OPENCITY_REMOTE_DIR || 'OpenCity' }) {
  if (!/^[A-Za-z0-9._-]+$/.test(dir)) throw new Error(`bad remote directory "${dir}"`);
  const root = normalizeRemoteBase(base);
  if (!root.startsWith('/')) throw new Error('DEPLOY_REMOTE_BASE must be an absolute path on the server');
  const publicBase = root.split('/').filter(Boolean).at(-1);
  if (stable) return { remoteBase: `${root}/${dir}`, name: 'play', mkdir: null, urlPath: `${publicBase}/${dir}/play/` };
  parseVersion(ver);
  return { remoteBase: `${root}/${dir}/m`, name: ver, mkdir: `${root}/${dir}/m`, urlPath: `${publicBase}/${dir}/m/${ver}/` };
}

/** The farm job's own words: "job jmx.. ran on <machine> (<gpu>): exit 0". */
export function parseGateOutput(text) {
  const match = /job (\S+) ran on (\S+) \(([^)]*)\): exit (-?\d+)/.exec(text);
  return match ? { job: match[1], machine: match[2], gpu: match[3], exit: Number(match[4]) } : null;
}

/**
 * The watcher's decision for one poll. A tip must be seen on two polls in a row before it is built (lanes push in bursts),
 * a failed tip is retried after `retryAfterMs` up to `maxAttempts` times, and a deployed tip is left alone.
 */
export function planWatch({ tips, state, now, maxAttempts = 3, retryAfterMs = 15 * 60_000 }) {
  const next = { deployed: { ...state.deployed }, pending: {}, failed: { ...state.failed } };
  const deploy = [];
  for (const { ver, sha } of tips) {
    if (!ver || state.deployed?.[ver] === sha) continue;
    if (state.pending?.[ver] !== sha) { next.pending[ver] = sha; continue; }
    next.pending[ver] = sha;
    const failed = state.failed?.[ver];
    if (failed?.sha === sha && (failed.count >= maxAttempts || now - failed.at < retryAfterMs)) continue;
    deploy.push({ ver, sha });
  }
  return { deploy, state: next };
}

export function recordPath(home, ver, sha) { return join(home, ver, `${sha}.json`); }

// ---- environment -------------------------------------------------------------------------------------------------

function mainRoot() {
  const common = git(here, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return resolve(common, '..');
}
const home = () => resolve(process.env.OPENCITY_MILESTONE_HOME || join(mainRoot(), 'test-results', 'milestones'));
const workRoot = () => resolve(process.env.OPENCITY_MILESTONE_WORK || join(mainRoot(), '..', 'temp', 'oc-milestones'));
const shortSha = sha => sha.slice(0, 7);

function deployEnv() {
  for (const name of ['DEPLOY_HOST', 'DEPLOY_USER', 'DEPLOY_KEY', 'DEPLOY_REMOTE_BASE']) {
    if (!process.env[name]) throw new Error(`missing env var ${name} (the deploy-static skill's connection settings)`);
  }
  if (!existsSync(process.env.DEPLOY_KEY)) throw new Error('DEPLOY_KEY does not point at a file');
  return { host: process.env.DEPLOY_HOST, user: process.env.DEPLOY_USER, key: process.env.DEPLOY_KEY, port: process.env.DEPLOY_SSH_PORT || '22', base: normalizeRemoteBase(process.env.DEPLOY_REMOTE_BASE) };
}

function ssh(command) {
  const env = deployEnv();
  const result = spawnSync('ssh', ['-i', env.key, '-p', env.port, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', `${env.user}@${env.host}`, command], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`ssh failed (${result.status}): ${result.stderr.trim().slice(0, 300)}`);
  return result.stdout;
}

function deployStaticScript() {
  const script = process.env.DEPLOY_STATIC_SCRIPT || join(homedir(), '.claude', 'skills', 'deploy-static', 'deploy-static.ps1');
  if (!existsSync(script)) throw new Error(`deploy-static skill not found at ${script} (set DEPLOY_STATIC_SCRIPT)`);
  return script;
}

// ---- one deploy --------------------------------------------------------------------------------------------------

// The gate's gpu-run client waits this long. The broker keeps a claim up to JOB_CLAIM_MAX_MS (2.5 h) and a queued job can
// wait behind others, so 40 min cancelled gates before they ever ran: 170 min covers the claim cap plus the run.
export const GATE_CLIENT_TIMEOUT_MS = 170 * 60_000;

function spawnLogged(command, args, { cwd, env, logFile, timeoutMs = 30 * 60_000, shell = false }) {
  const result = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 28, timeout: timeoutMs, shell });
  const text = `$ ${command} ${args.join(' ')}\n${result.stdout ?? ''}${result.stderr ?? ''}\n[exit ${result.status ?? result.signal}]\n`;
  writeFileSync(logFile, text, { flag: 'a' });
  return { status: result.status ?? 1, text };
}

/** Takes the exclusive deploy lock (one deploy at a time on this PC); stale when its owner process is gone. */
function takeLock(dir) {
  const lock = join(dir, '.deploy-lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try { mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(process.pid)); return () => rmSync(lock, { recursive: true, force: true }); }
    catch {
      let owner = 0;
      try { owner = Number(readFileSync(join(lock, 'pid'), 'utf8')); } catch { /* being created */ }
      let alive = false;
      try { process.kill(owner, 0); alive = owner > 0; } catch { alive = false; }
      if (alive) throw new Error(`another milestone deploy is running (pid ${owner})`);
      rmSync(lock, { recursive: true, force: true });
    }
  }
  throw new Error('could not take the deploy lock');
}

/**
 * export -> vendor -> npm ci -> build -> gate -> deploy. Writes the record; returns it. Never throws for a failed step:
 * the failing step is in `record.failedStep` and nothing on the server was touched before the gate passed.
 */
export function deployMilestone({ ver, ref, sha, label, stable = false, noDeploy = false, log = console.log }) {
  const started = new Date();
  const homeDir = home();
  mkdirSync(join(homeDir, ver), { recursive: true });
  const release = takeLock(homeDir);
  const logFile = join(homeDir, ver, `${shortSha(sha)}.log`);
  writeFileSync(logFile, '');
  const record = { schema: 1, milestone: ver, ref, sha, label: label ?? ver, stable, startedAt: started.toISOString(), steps: [], deployed: false, failedStep: null, target: null };
  const date = git(here, 'show', '-s', '--format=%cs', sha);
  const work = join(workRoot(), stable ? `${ver}-tag` : ver);
  const step = (name, fn) => {
    const t0 = Date.now();
    log(`[${ver}] ${name} ...`);
    try {
      const detail = fn() ?? {};
      record.steps.push({ name, ok: true, ms: Date.now() - t0, ...detail });
      return true;
    } catch (error) {
      record.steps.push({ name, ok: false, ms: Date.now() - t0, error: error.message });
      record.failedStep = name;
      log(`[${ver}] FAILED at "${name}": ${error.message}\n    log: ${logFile}\n    The previous deploy is untouched.`);
      return false;
    }
  };
  const must = (result, what) => { if (result.status !== 0) throw new Error(`${what} failed (exit ${result.status}); see ${logFile}\n${result.text.split('\n').slice(-12).join('\n')}`); return result; };
  try {
    const buildEnv = { OPENCITY_MILESTONE: ver, OPENCITY_BUILD_SHA: shortSha(sha), OPENCITY_BUILD_DATE: date, OPENCITY_BRANCH: ref };
    const ok = step('export', () => {
      mkdirSync(workRoot(), { recursive: true });
      if (!existsSync(join(work, '.git'))) git(here, 'worktree', 'add', '--quiet', '--detach', work, sha);
      else git(work, 'checkout', '--quiet', '--detach', '--force', sha);
      git(work, 'clean', '-fdxq', '-e', 'node_modules', '-e', '.vendor-cache');
      return { dir: work };
    })
      && step('npm ci', () => {
        const lockFile = join(work, 'package-lock.json');
        const mark = join(work, 'node_modules', '.milestone-lock');
        const hash = spawnSync(process.execPath, ['-e', "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1])).digest('hex'))", lockFile], { encoding: 'utf8' }).stdout.trim();
        if (existsSync(mark) && readFileSync(mark, 'utf8') === hash) return { skipped: 'package-lock.json unchanged since the last npm ci here' };
        must(spawnLogged('npm', ['ci', '--no-audit', '--no-fund'], { cwd: work, logFile, shell: true }), 'npm ci');
        writeFileSync(mark, hash);
      })
      && step('vendor', () => { must(spawnLogged(process.execPath, ['tools/fetch-vendor.mjs'], { cwd: work, logFile }), 'tools/fetch-vendor.mjs'); })
      && step('build', () => {
        must(spawnLogged('npx', ['vite', 'build'], { cwd: work, logFile, env: buildEnv, shell: true }), 'vite build');
      })
      && step('gate smoke (GPU farm, MEDIUM)', () => {
        if (!existsSync(join(work, GATE_SCRIPT))) copyFileSync(join(here, GATE_SCRIPT), join(work, GATE_SCRIPT));
        const out = 'test-results/milestones/gate';
        rmSync(join(work, out), { recursive: true, force: true });
        const gate = spawnLogged(process.execPath, [join(here, 'scripts', 'gpu-run.mjs'), '--tier=MEDIUM', '--', 'npx', 'vite', 'build', '&&', 'node', GATE_SCRIPT,
          '--tier=medium', `--expect-milestone=${ver}`, `--expect-sha=${shortSha(sha)}`, `--out=${out}`], { cwd: work, env: buildEnv, logFile, timeoutMs: GATE_CLIENT_TIMEOUT_MS });
        const farm = parseGateOutput(gate.text);
        const shots = join(homeDir, ver, shortSha(sha));
        mkdirSync(shots, { recursive: true });
        if (existsSync(join(work, out))) for (const file of readdirSync(join(work, out))) copyFileSync(join(work, out, file), join(shots, file));
        record.gate = { ...(farm ?? { machine: 'this PC (not reported)' }), exit: gate.status, report: join(shots, 'report.json'), screenshots: shots };
        if (gate.status !== 0) throw new Error(`the gate smoke failed (exit ${gate.status}); screenshots and report in ${shots}\n${gate.text.split('\n').slice(-14).join('\n')}`);
        return { machine: farm?.machine, gpu: farm?.gpu, job: farm?.job };
      });
    if (ok && !noDeploy) {
      const env = deployEnv();
      const target = deployTarget({ ver, base: env.base, stable });
      record.target = target.urlPath;
      step('deploy', () => {
        // Written after the gate: a local gate run does its own `vite build`, which empties dist/.
        writeFileSync(join(work, 'dist', 'build.json'), JSON.stringify({ milestone: ver, sha: shortSha(sha), date, ref }, null, 2) + '\n');
        if (target.mkdir) ssh(`mkdir -p '${target.mkdir}'`);
        const result = spawnSync('pwsh', ['-NoProfile', '-File', deployStaticScript(), '-Dir', join(work, 'dist'), '-Name', target.name],
          { encoding: 'utf8', env: { ...process.env, DEPLOY_REMOTE_BASE: target.remoteBase } });
        writeFileSync(logFile, `$ deploy-static -Name ${target.name}\n${result.stdout}${result.stderr}\n`, { flag: 'a' });
        if (result.status !== 0) throw new Error(`deploy-static failed (exit ${result.status}): ${(result.stderr || result.stdout).trim().split('\n').slice(-4).join(' | ')}`);
        const live = ssh(`cat '${target.remoteBase}/${target.name}/build.json'`);
        if (JSON.parse(live).sha !== shortSha(sha)) throw new Error('the server copy does not carry the new build.json');
        record.deployed = true;
      });
    }
  } finally { release(); }
  record.finishedAt = new Date().toISOString();
  record.ok = !record.failedStep;
  writeFileSync(recordPath(homeDir, ver, shortSha(sha)), JSON.stringify(record, null, 2) + '\n');
  log(record.ok
    ? `[${ver}] ${record.deployed ? `deployed ${shortSha(sha)} to ${record.target}` : `built and gated ${shortSha(sha)} (not deployed)`}; record ${recordPath(homeDir, ver, shortSha(sha))}`
    : `[${ver}] NOT deployed: failed step "${record.failedStep}"; record ${recordPath(homeDir, ver, shortSha(sha))}`);
  return record;
}

// ---- refs, watcher, command line ---------------------------------------------------------------------------------

/** { ver, ref, sha } for a milestone's tip on origin. */
export function milestoneTip(repo, ver) {
  parseVersion(ver);
  fetchRemote(repo);
  const node = chainOf(repo).find(entry => entry.branch === `milestone/${ver}` || (entry.branch === 'master' && entry.ver === ver));
  if (!node) throw new Error(`no open milestone ${ver} on ${repo.remote}`);
  return { ver, ref: node.branch, sha: node.sha };
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { deployed: {}, pending: {}, failed: {} }; }
}

export async function watch({ intervalMs = POLL_MS, log = console.log } = {}) {
  const repo = makeRepo({ log });
  const stateFile = join(home(), 'watch-state.json');
  mkdirSync(home(), { recursive: true });
  writeFileSync(join(home(), 'watch.pid'), String(process.pid));
  log(`watching origin every ${Math.round(intervalMs / 1000)} s (pid ${process.pid}); state ${stateFile}`);
  for (;;) {
    try {
      fetchRemote(repo);
      const tips = chainOf(repo).map(node => ({ ver: node.ver, sha: node.sha, ref: node.branch }));
      const plan = planWatch({ tips, state: readState(stateFile), now: Date.now() });
      writeFileSync(stateFile, JSON.stringify(plan.state, null, 2));
      for (const job of plan.deploy) {
        const tip = tips.find(entry => entry.ver === job.ver);
        let record;
        try { record = deployMilestone({ ver: job.ver, ref: tip.ref, sha: job.sha, log }); }
        catch (error) { log(`[${job.ver}] deploy could not start: ${error.message}`); record = { ok: false }; }
        const state = readState(stateFile);
        if (record.ok) { state.deployed[job.ver] = job.sha; delete state.failed[job.ver]; }
        else state.failed[job.ver] = { sha: job.sha, count: (state.failed[job.ver]?.sha === job.sha ? state.failed[job.ver].count : 0) + 1, at: Date.now() };
        writeFileSync(stateFile, JSON.stringify(state, null, 2));
      }
    } catch (error) { log(`poll failed: ${error.message}`); }
    await new Promise(done => setTimeout(done, intervalMs));
  }
}

function stopWatcher() {
  const pidFile = join(home(), 'watch.pid');
  if (!existsSync(pidFile)) { console.log('no watcher pid file; nothing to stop'); return 0; }
  const pid = Number(readFileSync(pidFile, 'utf8'));
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
    else process.kill(pid);
    console.log(`stopped watcher pid ${pid}`);
  } catch (error) { console.log(`watcher pid ${pid} is not running (${error.message})`); }
  rmSync(pidFile, { force: true });
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const flags = new Set(argv.filter(arg => arg.startsWith('--')));
  const positional = argv.filter(arg => !arg.startsWith('--'));
  const repo = makeRepo({});
  if (flags.has('--layout')) {
    const env = deployEnv();
    console.log(ssh(`ls -la '${env.base}/${process.env.OPENCITY_REMOTE_DIR || 'OpenCity'}' '${env.base}/${process.env.OPENCITY_REMOTE_DIR || 'OpenCity'}/m' 2>&1`));
    return 0;
  }
  if (flags.has('--stop')) return stopWatcher();
  if (flags.has('--watch')) {
    if (flags.has('--detach')) {
      mkdirSync(home(), { recursive: true });
      const logFile = join(home(), 'watch.log');
      const logFd = openSync(logFile, 'a');
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--watch'], { detached: true, stdio: ['ignore', logFd, logFd], windowsHide: true, cwd: here });
      child.unref();
      console.log(`watcher started in the background (pid ${child.pid}); log ${logFile}; stop with: node scripts/milestone-deploy.mjs --stop`);
      return 0;
    }
    await watch();
    return 0;
  }
  if (flags.has('--promote')) {
    const ver = positional[0];
    if (!ver) throw new Error('usage: --promote <ver>');
    parseVersion(ver);
    fetchRemote(repo);
    const tagged = run(repo.root, ['rev-parse', '--verify', '--quiet', `refs/tags/v${ver}^{commit}`]);
    if (tagged.status !== 0) throw new Error(`tag v${ver} does not exist; run \`node scripts/milestone.mjs tag ${ver}\` first`);
    const record = deployMilestone({ ver, ref: `v${ver}`, sha: tagged.stdout, stable: true, noDeploy: flags.has('--no-deploy') });
    return record.ok ? 0 : 1;
  }
  const ver = positional[0];
  if (!ver) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).map(line => line.replace(/^\/\/ ?/, '')).join('\n')); return 1; }
  const tip = milestoneTip(repo, ver);
  const record = deployMilestone({ ...tip, noDeploy: flags.has('--no-deploy') });
  return record.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = await main(); } catch (error) { console.error(`milestone-deploy: ${error.message}`); process.exitCode = 1; }
}
