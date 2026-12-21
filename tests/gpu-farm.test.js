import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  JOB_CLAIM_MAX_MS, JobQueue, VENDOR_DIRS, argProblem, chromeWrapper, descendantPids, filterEnv, gpuMatches, normalizeStep, parseComputeApps, rendererMismatch, renderersIn, repoFromUrl, safeResultPath,
  jobTier, memoryGuardReason, needsBrowser, parseMeminfo, shouldYield, siblingUrl, splitSteps, stepArgv, tierAllowed, validateSteps, vendorInfo,
  artifactInfo, playerPlatforms, editorJob, unityEditorCommand, visibleFarmJob,
} from '../scripts/gpu-farm/core.mjs';
import { gpuRun, guardLocalPlayers, hiddenStepsCommand, playerDisplayModes, preparePlayer, resolveTarget, schedulingFacts, submitJob, unityRunProblem, withHeadlessPlayers, withPlayerExe } from '../scripts/gpu-run.mjs';
import { LOCKS_HOME, acquireBuildLock, checkoutLockBase, legacyLockBases, lockBase } from '../scripts/build-lock.mjs';
import { cpuPercentFrom } from '../scripts/gpu-farm/governor.mjs';
import { removeTree, runStep } from '../scripts/gpu-farm/step.mjs';
import { unguarded } from '../scripts/gpu-guard.mjs';
import { PRIVATE_DESKTOP_SCRIPT, STEPS_ENV, headlessPlayerStep, privateDesktopLaunch, runHiddenSteps, stepLaunch, visibleProblem, visibleStep } from '../scripts/lib/hidden-steps.mjs';
import { LAUNCHER_FILE, LAUNCHER_VERSION, MIN_CLIENT_LAUNCHER, checkLauncher, clientProblem, runnerProblem, checkoutVersion, launcherProblems, originMarker, versionIn } from '../scripts/lib/launcher-version.mjs';
import { desktopProblem, headedProblem } from '../scripts/lib/chrome-args.mjs';
import { LOOPBACK_LINES, bootConfigOf, bootProblem, guardPlayer, isDevBoot, loopbackOnly, playerArgsProblem } from '../scripts/lib/player-network.mjs';
import { fastForwardMain, unityMainCheckout } from '../scripts/gpu-farm/main-ff.mjs';

const sha = 'a'.repeat(40);
// A broker started by these tests must never fast-forward the real main checkout (scripts/gpu-farm/main-ff.mjs).
process.env.OPENCITY_MAIN_FF = '0';
// Launcher marker reads of temp repos must not land in this PC's real cache (~/.opencity/launcher-origin.json).
process.env.OPENCITY_LAUNCHER_CACHE = join(tmpdir(), `gpu-farm-test-launcher-cache-${process.pid}.json`);
const job = (extra = {}) => ({ ref: 'gpu/lane/j1', sha, steps: [['node', 'scripts/r1-player-smoke.mjs']], launcherVersion: LAUNCHER_VERSION, ...extra });

test('allow-list: repo scripts, vite build and npm scripts that map to them', () => {
  assert.deepEqual(normalizeStep(['node', 'scripts/r1-player-smoke.mjs', '--out=test-results/r1']),
    { kind: 'node', argv: ['scripts/r1-player-smoke.mjs', '--out=test-results/r1'] });
  assert.deepEqual(normalizeStep(['C:\\Program Files\\nodejs\\node.exe', '.\\scripts\\c9-radio-smoke.mjs']).argv, ['scripts/c9-radio-smoke.mjs']);
  assert.deepEqual(normalizeStep(['npx', 'vite', 'build', '--outDir', 'dist-b']), { kind: 'vite', argv: ['build', '--outDir', 'dist-b'] });
  assert.deepEqual(normalizeStep(['npm', 'run', 'build']), { kind: 'vite', argv: ['build'] });
  assert.deepEqual(normalizeStep(['npm', 'run', 'smoke'], { smoke: 'node scripts/opencity-smoke.mjs --x=1' }).argv,
    ['scripts/opencity-smoke.mjs', '--x=1']);
});

test('allow-list: refuses shells, other programs, wrappers, local scripts and unsafe args', () => {
  const refused = [
    ['bash', '-c', 'rm -rf ~'], ['powershell', 'x'], ['node', '-e', 'process.exit()'], ['node', 'tools/sync.mjs'],
    ['node', 'scripts/../tools/x.mjs'], ['node', 'scripts/a1.local.mjs'], ['node', 'scripts/gpu-farm/runner.mjs'],
    ['node', 'scripts/with-build-lock.mjs', '--', 'x'], ['node', 'scripts/x.mjs', '--out=../../etc'],
    ['node', 'scripts/x.mjs', '--out=/etc/passwd'], ['node', 'scripts/x.mjs', '--out=C:/Windows'], ['node', 'scripts/x.mjs', '$(id)'],
    ['node', 'scripts/x.mjs', 'a;b'], ['npx', 'vite', 'dev'], ['npx', 'cowsay'], ['npm', 'install', 'evil'],
  ];
  for (const argv of refused) assert.throws(() => normalizeStep(argv), undefined, argv.join(' '));
  assert.throws(() => normalizeStep(['npm', 'run', 'x'], { x: 'node scripts/a.mjs && curl evil' }));
  assert.throws(() => normalizeStep(['npm', 'run', 'nope'], {}));
  assert.equal(argProblem('--scenarios=drive,firefight'), null);
  assert.equal(argProblem('--url=http://127.0.0.1:5393/x'), null);
  assert.match(argProblem('--x=a,../b'), /parent/);
  assert.throws(() => validateSteps(Array(5).fill(['npx', 'vite', 'build'])), /at most/);
});

test('GameSystems: Blender scripts only, with a fixed set of Blender options', () => {
  const blender = 'C:\\Tools\\Blender\\blender.exe';
  const step = normalizeStep([blender, '--factory-startup', '-b', '--python', 'scripts/carkit_build.py', '--', '--vehicle', 'p1_sedan',
    '--out', 'renders/farm', '--quick'], {}, 'gamesystems');
  assert.deepEqual(step, { kind: 'blender', argv: ['scripts/carkit_build.py', '--vehicle', 'p1_sedan', '--out', 'renders/farm', '--quick'] });
  assert.deepEqual(normalizeStep(stepArgv(step), {}, 'gamesystems'), step); // what the broker and runner re-check
  assert.deepEqual(normalizeStep(['blender', '-b', 'vehicles/p1_sedan/design.blend', '-P', 'tools/blender/shots.py'], {}, 'gamesystems'),
    { kind: 'blender', argv: ['tools/blender/shots.py'], blend: 'vehicles/p1_sedan/design.blend' });
  assert.deepEqual(normalizeStep(['blender', '--python=scripts/bpy/weapons/build.py'], {}, 'gamesystems').argv, ['scripts/bpy/weapons/build.py']);
  const refused = [
    ['blender', '-b', '--python-expr', 'import os'], ['blender', '-b', '--python', 'demo/x.py'], ['blender', '-b'],
    ['blender', '--python', 'scripts/../x.py'], ['blender', '--python', 'scripts/a.py', '--python', 'scripts/b.py'],
    ['blender', '--addons', 'x', '--python', 'scripts/a.py'], ['blender', '-o', '/tmp/x', '--python', 'scripts/a.py'],
    ['blender', '--python', 'scripts/a.py', '--', '--out', 'C:/Windows'], ['blender', '--python', 'scripts/a.py', '--', '$(id)'],
    ['node', 'scripts/x.mjs'], ['python', 'scripts/a.py'],
  ];
  for (const argv of refused) assert.throws(() => normalizeStep(argv, {}, 'gamesystems'), undefined, argv.join(' '));
  assert.throws(() => normalizeStep(['blender', '--python', 'scripts/a.py'], {}, 'opencity'));
  assert.throws(() => normalizeStep(['node', 'scripts/a.mjs'], {}, 'nope'), /unknown repo/);
  assert.equal(safeResultPath('renders/carkit/front34.png', 'gamesystems'), 'renders/carkit/front34.png');
  assert.equal(safeResultPath('tests/out/gpu-farm/j1/extra/export/a.glb', 'gamesystems'), 'tests/out/gpu-farm/j1/extra/export/a.glb');
  assert.equal(safeResultPath('scripts/carkit_build.py', 'gamesystems'), null);
  assert.equal(safeResultPath('renders/carkit/a.png', 'opencity'), null);
  assert.equal(repoFromUrl('https://github.com/someone/GameSystems.git\n'), 'gamesystems');
  assert.equal(repoFromUrl('git@github.com:someone/OpenCity.git'), 'opencity');
  assert.equal(repoFromUrl('https://example.com/x/Other.git'), null);
  assert.equal(siblingUrl('https://github.com/someone/OpenCity.git', 'gamesystems'), 'https://github.com/someone/GameSystems.git');
  assert.equal(siblingUrl('git@github.com:someone/OpenCity', 'gamesystems'), 'git@github.com:someone/GameSystems.git');
});

test('gpu-run: a Blender script path picks the GameSystems checkout and becomes relative to it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-gs-'));
  try {
    execFileSync('git', ['init', '-q', dir], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://example.invalid/someone/GameSystems.git'], { windowsHide: true });
    mkdirSync(join(dir, 'scripts'));
    writeFileSync(join(dir, 'scripts', 'carkit_build.py'), '');
    const target = resolveTarget([['C:/Tools/Blender/blender.exe', '-b', '--python', join(dir, 'scripts', 'carkit_build.py'), '--',
      '--out', join(dir, 'renders', 'farm'), `--save=${join(dir, 'renders', 'a.blend')}`]], process.cwd());
    assert.equal(target.repo, 'gamesystems');
    assert.equal(target.root.toLowerCase(), execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { windowsHide: true, encoding: 'utf8' }).trim()
      .replace(/\//g, join('a', 'b').slice(1, 2)).toLowerCase());
    assert.deepEqual(target.steps[0].slice(1), ['-b', '--python', 'scripts/carkit_build.py', '--', '--out', 'renders/farm', '--save=renders/a.blend']);
    assert.deepEqual(validateSteps(target.steps, {}, target.repo)[0].argv, ['scripts/carkit_build.py', '--out', 'renders/farm', '--save=renders/a.blend']);
    const same = resolveTarget([['node', 'scripts/r1-player-smoke.mjs']], process.cwd());
    assert.equal(same.repo, 'opencity');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('steps: && splits, lock wrappers unwrap', () => {
  assert.deepEqual(splitSteps(['npx', 'vite', 'build', '&&', 'node', 'scripts/a.mjs']), [['npx', 'vite', 'build'], ['node', 'scripts/a.mjs']]);
  assert.deepEqual(splitSteps(['node', 'scripts/with-build-lock.mjs', '--', 'node', 'scripts/a.mjs', '--x']), [['node', 'scripts/a.mjs', '--x']]);
});

test('env: only lane prefixes, never lock or farm control vars', () => {
  assert.deepEqual(filterEnv({ OPENCITY_SMOKE_GPU: '1', OPENCITY_LOCK_ROOT: 'C:/x', OPENCITY_GPU_FARM: '1', PATH: '/bin', VITE_X: 'a\nb', A7H_MODE: 'b' }),
    { OPENCITY_SMOKE_GPU: '1', A7H_MODE: 'b' });
});

test('result paths stay under test-results/', () => {
  assert.equal(safeResultPath('test-results/r1/01-spawn.png'), 'test-results/r1/01-spawn.png');
  assert.equal(safeResultPath('test-results\\r1\\a.json'), 'test-results/r1/a.json');
  for (const bad of ['src/game/main.js', 'test-results/../src/x.js', '/test-results/a', 'C:/test-results/a', 'test-results', 'test-results//a', 'test-results/a:b']) {
    assert.equal(safeResultPath(bad), null, bad);
  }
});

test('gpu classes and the shared-GPU yield', () => {
  assert.ok(gpuMatches('NVIDIA GeForce RTX 5090', '5090'));
  assert.ok(gpuMatches('NVIDIA GeForce RTX 3080 Ti', '3080ti'));
  assert.ok(!gpuMatches('NVIDIA GeForce RTX 3080 Ti', '5090'));
  assert.ok(gpuMatches('anything', null));
  const apps = parseComputeApps('1234, 6100\n99, [N/A]\n');
  assert.deepEqual(apps, [{ pid: 1234, mb: 6100 }, { pid: 99, mb: 0 }]);
  assert.match(shouldYield({ apps, util: 5 }), /6100 MB/);
  assert.equal(shouldYield({ apps, util: 5, ownPids: new Set([1234]) }), null);
  assert.match(shouldYield({ apps: [], util: 85 }), /busy/);
  assert.equal(shouldYield({ apps: [{ pid: 1, mb: 400 }], util: 3 }), null);
});

test('renderer check: the label must match what Chrome drew on', () => {
  const igpu = 'ANGLE (AMD, AMD Radeon Graphics (radeonsi raphael_mendocino LLVM 20.1.2), OpenGL ES 3.2)';
  const log = `r1: booted {"quality":"MEDIUM","renderer":"${igpu}"}\nx\nr1: booted {"renderer":"${igpu}"}\n`;
  assert.deepEqual(renderersIn(log), [igpu]);
  assert.deepEqual(rendererMismatch('AMD Radeon RX 7900 XTX (radeonsi)', renderersIn(log)), [igpu]);
  assert.equal(rendererMismatch('NVIDIA GeForce RTX 5090', ['ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11)']), null);
  assert.equal(rendererMismatch('AMD Radeon Graphics (Raphael iGPU)', [igpu]), null); // no model number: cannot tell
  assert.equal(rendererMismatch('NVIDIA GeForce RTX 5090', []), null);
  // Three-digit iGPU models count, and a software renderer is always wrong, even when the label has no model number.
  const hd620 = 'ANGLE (Intel, Mesa Intel(R) HD Graphics 620 (KBL GT2), OpenGL ES 3.2)';
  const swiftshader = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';
  assert.equal(rendererMismatch('Intel HD Graphics 620 (KBL GT2, Mesa)', [hd620]), null);
  assert.deepEqual(rendererMismatch('Intel HD Graphics 620 (KBL GT2, Mesa)', [hd620, swiftshader]), [swiftshader]);
  const llvmpipe = 'ANGLE (Mesa, llvmpipe (LLVM 20.1.2, 256 bits), OpenGL ES 3.2)';
  assert.deepEqual(rendererMismatch('AMD Radeon Graphics (Raphael iGPU)', [llvmpipe]), [llvmpipe]);
});

test('queue: atomic claim, pins, same-machine-as, fencing, cancel, reap', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const a = queue.add(job({ id: 'a' }));
  now += 1;
  const b = queue.add(job({ id: 'b', machine: 'mint2026' }));
  now += 1;
  const c = queue.add(job({ id: 'c', gpuClass: '5090' }));
  const big = { machine: 'DESKTOP-N09QOSU', gpu: 'NVIDIA GeForce RTX 5090' };
  const mint = { machine: 'Mint2026', gpu: 'NVIDIA GeForce RTX 3090' };

  assert.equal(queue.claim(big).id, 'a'); // oldest first
  assert.equal(queue.claim(big).id, 'c'); // b is pinned to Mint
  assert.equal(queue.claim(big), null);
  assert.equal(queue.claim({ ...mint, yielding: true }), null); // TTS has the GPU
  assert.equal(queue.claim(mint).id, 'b');
  assert.equal(a.ranOn, 'DESKTOP-N09QOSU');

  assert.equal(queue.finish('a', 'wrong-token', { exitCode: 0 }), null);
  assert.equal(queue.finish('a', a.token, { exitCode: 0, files: ['test-results/x.png'] }).status, 'done');
  assert.equal(queue.finish('a', a.token, { exitCode: 1 }), null); // no longer claimed

  const pair = queue.add(job({ id: 'pair', sameMachineAs: 'a' }));
  assert.equal(pair.machine, 'DESKTOP-N09QOSU');
  assert.equal(queue.claim(mint), null);
  assert.throws(() => queue.add(job({ sameMachineAs: 'nope' })), /has not run/);
  assert.equal(queue.cancel('pair'), true);
  assert.equal(queue.claim(big), null);
  assert.equal(queue.cancel(b.id), false); // claimed: too late to cancel

  // A silent runner's claim goes back to pending, once; the second time the job fails. (Its client keeps polling, and
  // the broker keeps running: it reaps every few seconds, so this is no broker stall.)
  const pass = ms => { for (let t = 0; t < ms; t += 25_000) { now += 25_000; queue.touch('c'); queue.reap(); } };
  pass(100_000);
  assert.equal(c.status, 'pending');
  assert.equal(queue.claim(big).id, 'c');
  pass(100_000);
  assert.equal(c.status, 'failed');

  assert.throws(() => queue.add({ ref: 'master', sha, steps: [['node', 'scripts/a.mjs']] }), /gpu\//);
  assert.throws(() => queue.add(job({ steps: [['bash', '-c', 'x']] })));
  const renders = new JobQueue({ now: () => now });
  const render = renders.add(job({ id: 'render', repo: 'gamesystems', steps: [['blender', '-b', '--python', 'scripts/carkit_build.py']] }));
  assert.equal(renders.claim(mint), null); // Mint has no Blender
  assert.equal(renders.claim(big), null);
  assert.equal(renders.claim({ ...big, blender: 'Blender 5.2.2 LTS' }).id, 'render');
  assert.deepEqual(render.steps, [{ kind: 'blender', argv: ['scripts/carkit_build.py'] }]);
  assert.throws(() => renders.add(job({ repo: 'gamesystems' })), /GameSystems/); // node steps are OpenCity's
  const local = queue.add({ id: 'l', status: 'local', ranOn: 'THISPC', steps: [] });
  assert.equal(queue.add(job({ id: 'after-local', sameMachineAs: local.id })).machine, 'THISPC');
});

test('queue state survives a broker restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-'));
  const file = join(dir, 'state.json');
  const queue = new JobQueue({ file });
  queue.add(job({ id: 'persist' }));
  const claimed = queue.claim({ machine: 'm', gpu: 'g' });
  const again = new JobQueue({ file });
  assert.equal(again.jobs.get('persist').status, 'claimed');
  assert.ok(again.owned('persist', claimed.token));
  rmSync(dir, { recursive: true });
});

test('broker over HTTP: submit, claim, log, upload, done, fenced writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-broker-'));
  const port = 47800 + Math.floor(Math.random() * 150);
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify({ listen: { host: '127.0.0.1', port }, spool: join(dir, 'spool'), broker: `http://127.0.0.1:${port}` }));
  const broker = spawn(process.execPath, ['scripts/gpu-farm/broker.mjs'], { windowsHide: true, env: { ...process.env, OPENCITY_GPU_FARM_CONFIG: configFile }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const json = async (path, options = {}) => {
    const response = await fetch(base + path, { ...options, headers: { 'content-type': 'application/json', ...options.headers } });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try {
    for (let i = 0; i < 40; i += 1) { try { await fetch(base + '/health'); break; } catch { await delay(100); } }
    const bad = await json('/jobs', { method: 'POST', body: JSON.stringify(job({ steps: [['bash', '-c', 'id']] })) });
    assert.equal(bad.status, 400);
    // Launcher v3: a client that sends no launcherVersion (v2 and older, an out-of-date checkout) is refused, a local
    // record included; so is an older runner's claim.
    const { launcherVersion: _v, ...old } = job({ id: 'old1', lane: 'stale' });
    const stale = await json('/jobs', { method: 'POST', body: JSON.stringify(old) });
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /stale launcher/);
    assert.equal((await json('/jobs', { method: 'POST', body: JSON.stringify({ id: 'l1', status: 'local', ranOn: 'X', steps: [], launcherVersion: 2 }) })).status, 409);
    const refusedClaim = await json('/claim', { method: 'POST', body: JSON.stringify({ machine: 'oldrunner', gpu: 'g', waitMs: 0, launcherVersion: 1 }) });
    assert.equal(refusedClaim.body.job, null);
    assert.match(refusedClaim.body.refused, /older than v2/);
    assert.equal((await json('/health')).body.minClientLauncher, MIN_CLIENT_LAUNCHER);
    const submitted = await json('/jobs', { method: 'POST', body: JSON.stringify(job({ lane: 't' })) });
    assert.equal(submitted.status, 200);
    const id = submitted.body.id;
    assert.deepEqual(submitted.body.steps, [{ kind: 'node', argv: ['scripts/r1-player-smoke.mjs'] }]);
    const { body: { job: claimed } } = await json('/claim', { method: 'POST', body: JSON.stringify({ machine: 'm', gpu: 'g', waitMs: 0, launcherVersion: LAUNCHER_VERSION }) });
    assert.equal(claimed.id, id);
    const q = `?token=${claimed.token}`;
    assert.equal((await fetch(`${base}/jobs/${id}/log?token=wrong`, { method: 'POST', body: 'x' })).status, 409);
    assert.equal((await fetch(`${base}/jobs/${id}/log${q}`, { method: 'POST', body: 'hello\n' })).status, 200);
    assert.equal((await fetch(`${base}/jobs/${id}/file${q}&path=${encodeURIComponent('src/evil.js')}`, { method: 'PUT', body: 'x' })).status, 400);
    assert.equal((await fetch(`${base}/jobs/${id}/file${q}&path=${encodeURIComponent('test-results/t/a.txt')}`, { method: 'PUT', body: 'png' })).status, 200);
    const vendor = { lockSha256: 'a'.repeat(64), gameSystems: 'b'.repeat(40), srcVendor: 'lane', restored: true, note: '<script>' };
    const done = await json(`/jobs/${id}/done${q}`, { method: 'POST', body: JSON.stringify({ exitCode: 0, files: ['test-results/t/a.txt', '../x'], vendor }) });
    assert.equal(done.body.status, 'done');
    assert.deepEqual(done.body.vendor, { lockSha256: 'a'.repeat(64), gameSystems: 'b'.repeat(40), creatureKit: null, characterCreator: null,
      srcVendor: 'lane', restored: true }, 'the job record carries the vendor lock it ran on, and nothing else the runner sent');
    assert.deepEqual(done.body.files, ['test-results/t/a.txt']);
    assert.equal(done.body.token, undefined);
    assert.equal(await (await fetch(`${base}/jobs/${id}/file?path=test-results/t/a.txt`)).text(), 'png');
    assert.match(await (await fetch(`${base}/jobs/${id}/log?from=0`)).text(), /hello/);
  } finally {
    broker.kill();
    await new Promise(done => broker.once('exit', done));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('queue: a resubmitted id is the same job, a client can cancel a running job, a silent client is reaped', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const first = queue.add(job({ id: 'r' }));
  assert.equal(queue.add(job({ id: 'r' })), first); // a submit retried after a lost response
  assert.equal(queue.jobs.size, 1);
  assert.throws(() => queue.add(job({ id: 'r', sha: 'b'.repeat(40) })), /already exists/);
  const runner = { machine: 'Mint2026', gpu: 'AMD Radeon RX 7900 XTX' };
  const claimed = queue.claim(runner);
  assert.equal(queue.cancel('r'), false); // the "this PC came free first" cancel never takes a running job
  assert.equal(queue.cancel('r', { running: true }), true);
  assert.equal(first.status, 'cancelled');
  assert.equal(queue.owned('r', claimed.token), null); // the runner's next write gets 409 and it stops

  const orphan = queue.add(job({ id: 'o' }));
  const { token } = queue.claim(runner);
  now += 60_000;
  queue.touch('o'); // the client still polls
  now += 60_000;
  queue.beat('o', token); // and the runner still works on it
  now += 50_000;
  queue.beat('o', token);
  queue.reap();
  assert.equal(orphan.status, 'claimed');
  now += 20_000; // the client has been silent for 130 s: maybe only a stalled PC, so the job stays
  queue.reap();
  assert.equal(orphan.status, 'claimed');
  for (let i = 0; i < 4; i += 1) { now += 45_000; queue.beat('o', token); queue.reap(); }
  assert.equal(orphan.status, 'cancelled'); // silent for 310 s: killed with no chance to cancel
  assert.match(orphan.error, /client stopped polling/);
});

test('queue: a broker that did not run for minutes holds that silence against no client or runner', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const runner = { machine: 'DESKTOP-N09QOSU', gpu: 'NVIDIA GeForce RTX 5090' };
  const running = queue.add(job({ id: 'run' }));
  const { token } = queue.claim(runner);
  const waiting = queue.add(job({ id: 'wait' }));
  queue.reap();
  now += 6 * 60_000; // this PC paged for 6 min: no poll and no heartbeat reached the broker
  queue.reap();
  assert.equal(running.status, 'claimed');
  assert.equal(waiting.status, 'pending');
  assert.equal(queue.stallCount, 1);
  assert.equal(queue.lastStall.ms, 6 * 60_000);
  now += 30_000;
  queue.touch('run');
  queue.touch('wait');
  queue.beat('run', token);
  queue.reap();
  assert.equal(queue.stallCount, 1); // reaps 30 s apart are no stall
  // A client that is really gone is still reaped, 5 min after the stall ended.
  for (let i = 0; i < 7; i += 1) { now += 45_000; queue.beat('run', token); queue.touch('run'); queue.reap(); }
  assert.equal(running.status, 'claimed');
  assert.equal(waiting.status, 'cancelled');
  assert.match(waiting.error, /client stopped polling/);
});

// A throwaway broker config on a free port with its own spool.
function brokerConfig() {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-start-'));
  const port = 47960 + Math.floor(Math.random() * 30);
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ listen: { host: '127.0.0.1', port }, spool: join(dir, 'spool'), broker: `http://127.0.0.1:${port}` }));
  return { dir, file, base: `http://127.0.0.1:${port}` };
}
const runChild = (code, env) => new Promise((done, fail) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, cwd: process.cwd(), env: { ...process.env, ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => { err += data; });
  child.on('exit', status => (status === 0 ? done({ out, err }) : fail(new Error(`child exit ${status}: ${err}`))));
});

test('four parallel clients with the broker down start it once and all submit', async () => {
  const { dir, file, base } = brokerConfig();
  const client = `
    import { reachBroker, submitJob } from './scripts/gpu-run.mjs';
    import { loadConfig } from './scripts/gpu-farm/config.mjs';
    const config = loadConfig();
    const health = await reachBroker(config);
    const job = await submitJob(config, { id: 'j' + process.pid, lane: 't', ref: 'gpu/t/j' + process.pid, sha: '${sha}',
      steps: [['node', 'scripts/r1-player-smoke.mjs']], launcherVersion: ${LAUNCHER_VERSION} });
    console.log(JSON.stringify({ broker: health.pid, job: job.id }));`;
  let brokerPid = null;
  try {
    const results = await Promise.all(Array.from({ length: 4 }, () => runChild(client, { OPENCITY_GPU_FARM_CONFIG: file })));
    const parsed = results.map(({ out }) => JSON.parse(out.trim().split('\n').pop()));
    brokerPid = parsed[0].broker;
    assert.equal(results.filter(({ err }) => /starting it/.test(err)).length, 1, 'exactly one client starts the broker');
    assert.deepEqual(new Set(parsed.map(p => p.broker)).size, 1, 'all four talk to the same broker');
    const jobs = await (await fetch(`${base}/jobs`)).json();
    assert.equal(jobs.length, 4);
    assert.equal(existsSync(join(dir, 'spool', 'start.lock')), false);
  } finally {
    if (brokerPid) { try { process.kill(brokerPid); } catch { /* gone */ } }
    await delay(300);
    rmSync(dir, { recursive: true, force: true });
  }
});

// A lane checkout on this launcher version (else gpu-run refuses it as stale: scripts/lib/launcher-version.mjs).
function withLauncherMarker(root) {
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'lib', 'launcher-version.mjs'), `export const LAUNCHER_VERSION = ${LAUNCHER_VERSION};\n`);
}

// A broker stand-in that drops the first `drops` POST /jobs connections without answering (or all of them).
async function droppingBroker(drops) {
  let posts = 0;
  const server = createServer((req, res) => {
    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, pid: 1, runners: [{ machine: 'FARM', gpu: 'NVIDIA GeForce RTX 5090' }] }));
    if (req.method === 'POST' && req.url === '/jobs') {
      posts += 1;
      if (posts <= drops) return req.socket.destroy();
      let body = '';
      req.on('data', chunk => { body += chunk; });
      return req.on('end', () => res.end(JSON.stringify({ ...JSON.parse(body), status: 'pending' })));
    }
    res.end('{}');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { server, posts: () => posts, config: { broker: `http://127.0.0.1:${server.address().port}`, spool: tmpdir() } };
}

test('submit: a dropped connection is retried with backoff; one that never answers fails loudly', async () => {
  const flaky = await droppingBroker(3);
  try {
    const submitted = await submitJob(flaky.config, job({ id: 'drop' }), { backoffMs: 10 });
    assert.equal(submitted.id, 'drop');
    assert.equal(flaky.posts(), 4);
  } finally { flaky.server.close(); }
  const dead = await droppingBroker(Infinity);
  try {
    await assert.rejects(submitJob(dead.config, job({ id: 'dead' }), { attempts: 3, backoffMs: 10, reach: async () => null }),
      /submit failed after 3 attempts/);
  } finally { dead.server.close(); }
});

test('gpu-run: a farm failure exits 3 instead of queueing on this PC, unless --allow-local-fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-fallback-'));
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'lane');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['init', '--quiet', '--bare', origin], { windowsHide: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  git(root, 'init', '--quiet');
  git(root, 'config', 'user.email', 'farm@example.invalid');
  git(root, 'config', 'user.name', 'farm test');
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'scripts', 'mark-smoke.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('ran.txt', 'yes');\n");
  withLauncherMarker(root);
  git(root, 'add', '.');
  git(root, 'commit', '--quiet', '-m', 'lane');
  git(root, 'remote', 'add', 'origin', origin);
  const saved = Object.fromEntries(['OPENCITY_GPU_FARM_CONFIG', 'OPENCITY_LOCK_ROOT', 'OPENCITY_LOCK_HELD', 'OPENCITY_GPU_FARM_ALLOW_LOCAL',
    'OPENCITY_GPU_FARM_URL', 'OPENCITY_GPU_FARM_MACHINE', 'OPENCITY_GPU_FARM_GPU_CLASS'].map(key => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  process.env.OPENCITY_LOCK_ROOT = dir; // never the shared GPU lock
  const command = ['node', 'scripts/mark-smoke.mjs'];
  const quiet = console.error;
  console.error = () => {};
  const broker = await droppingBroker(Infinity);
  try {
    // 1. The broker cannot be reached (a non-loopback URL, so nothing is started).
    const configFile = join(dir, 'unreachable.json');
    writeFileSync(configFile, JSON.stringify({ broker: 'http://127.0.0.2:9', spool: join(dir, 'spool') }));
    process.env.OPENCITY_GPU_FARM_CONFIG = configFile;
    assert.equal(await gpuRun(command, { root, options: {} }), 3);
    assert.equal(existsSync(join(root, 'ran.txt')), false);
    assert.equal(await gpuRun(command, { root, options: { 'allow-local-fallback': true } }), 0);
    assert.equal(existsSync(join(root, 'ran.txt')), true);
    rmSync(join(root, 'ran.txt'));

    // 2. The broker answers but every submit is dropped, while this PC's lock is busy.
    const liveFile = join(dir, 'live.json');
    writeFileSync(liveFile, JSON.stringify({ broker: broker.config.broker, spool: join(dir, 'spool') }));
    process.env.OPENCITY_GPU_FARM_CONFIG = liveFile;
    const busy = await acquireBuildLock(dir, { pollMs: 20, launcher: LAUNCHER_VERSION });
    const started = Date.now();
    assert.equal(await gpuRun(command, { root, options: { lane: 't' }, submit: { attempts: 2, backoffMs: 10 } }), 3);
    assert.ok(Date.now() - started < 20_000);
    assert.ok(broker.posts() >= 2);
    assert.equal(execFileSync('git', ['-C', origin, 'branch', '--list', 'gpu/*'], { windowsHide: true, encoding: 'utf8' }).trim(), '', 'the snapshot ref is deleted');
    const fallback = gpuRun(command, { root, options: { lane: 't', 'allow-local-fallback': true }, submit: { attempts: 2, backoffMs: 10 } });
    await delay(500);
    busy(); // the lane asked to fall back, so it waits for this PC's lock and runs once it is free
    assert.equal(await fallback, 0);
    assert.equal(existsSync(join(root, 'ran.txt')), true);
  } finally {
    console.error = quiet;
    broker.server.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gpu-run: a job the broker dropped for client silence, while the client was polling, is submitted again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-resubmit-'));
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'lane');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['init', '--quiet', '--bare', origin], { windowsHide: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  git(root, 'init', '--quiet');
  git(root, 'config', 'user.email', 'farm@example.invalid');
  git(root, 'config', 'user.name', 'farm test');
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'scripts', 'mark-smoke.mjs'), '');
  withLauncherMarker(root);
  git(root, 'add', '.');
  git(root, 'commit', '--quiet', '-m', 'lane');
  git(root, 'remote', 'add', 'origin', origin);
  const submitted = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://broker');
    if (url.pathname === '/health') return res.end(JSON.stringify({ ok: true, pid: 1, runners: [{ machine: 'FARM', gpu: 'NVIDIA GeForce RTX 5090' }] }));
    if (req.method === 'POST' && url.pathname === '/jobs') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      return req.on('end', () => { const spec = JSON.parse(body); submitted.push(spec); res.end(JSON.stringify({ ...spec, status: 'pending' })); });
    }
    const [, , id, rest] = url.pathname.split('/');
    if (rest === 'log') return res.end('');
    if (req.method === 'GET' && id && !rest) {
      const first = id === submitted[0]?.id;
      return res.end(JSON.stringify(first ? { id, status: 'cancelled', error: 'its client stopped polling (300 s)', exitCode: 130 }
        : { id, status: 'done', exitCode: 0, files: [], ranOn: 'FARM', gpu: 'NVIDIA GeForce RTX 5090' }));
    }
    res.end('{}');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const saved = Object.fromEntries(['OPENCITY_GPU_FARM_CONFIG', 'OPENCITY_LOCK_ROOT', 'OPENCITY_LOCK_HELD', 'OPENCITY_GPU_FARM_MACHINE',
    'OPENCITY_GPU_FARM_GPU_CLASS'].map(key => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  process.env.OPENCITY_LOCK_ROOT = dir;
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify({ broker: `http://127.0.0.1:${server.address().port}`, spool: join(dir, 'spool') }));
  process.env.OPENCITY_GPU_FARM_CONFIG = configFile;
  const quiet = console.error;
  const lines = [];
  console.error = line => lines.push(String(line));
  try {
    assert.equal(await gpuRun(['node', 'scripts/mark-smoke.mjs'], { root, options: { lane: 't', remote: true } }), 0);
    assert.equal(submitted.length, 2);
    assert.notEqual(submitted[1].id, submitted[0].id);
    assert.equal(submitted[1].ref, submitted[0].ref); // the same snapshot, queued again
    assert.ok(lines.some(line => /resubmitting it as/.test(line)), lines.join(' | '));
  } finally {
    console.error = quiet;
    server.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exit: a client that just used fetch() exits with its own code (Windows: process.exit() there aborted with 127)', async () => {
  const configUrl = new URL('../scripts/gpu-farm/config.mjs', import.meta.url).href;
  const body = `
    import { createServer } from 'node:http';
    import { exitWith } from ${JSON.stringify(configUrl)};
    const server = createServer((req, res) => res.end('ok')).listen(0, '127.0.0.1', async () => {
      const url = 'http://127.0.0.1:' + server.address().port + '/';
      for (let i = 0; i < 3; i += 1) await (await fetch(url)).text();
      server.close();
      exitWith(7);
    });`;
  const codes = await Promise.all(Array.from({ length: 6 }, () => new Promise((done) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', body], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('exit', (code) => done({ code, stderr }));
  })));
  for (const { code, stderr } of codes) {
    assert.equal(code, 7, stderr);
    assert.doesNotMatch(stderr, /Assertion failed/);
  }
});

test('vendor info: only hashes, commits and known values survive', () => {
  assert.equal(vendorInfo(null), null);
  assert.equal(vendorInfo('x'), null);
  assert.deepEqual(vendorInfo({ lockSha256: 'not hex', gameSystems: 'C'.repeat(40), srcVendor: 'elsewhere', restored: 'yes' }),
    { lockSha256: null, gameSystems: null, creatureKit: null, characterCreator: null, srcVendor: null, restored: null });
});

test('tiers: a runner capped at maxTier never gets a heavier job, and gpu-run reads the tier from the command', () => {
  assert.equal(jobTier([['node', 'scripts/w0-world-smoke.mjs', '--tiers=LOW,HIGH']]), 'HIGH');
  assert.equal(jobTier([{ kind: 'node', argv: ['scripts/w0-build-smoke.mjs', '--tier=medium'] }]), 'MEDIUM');
  assert.equal(jobTier([['node', 'scripts/c1-missions-smoke.mjs', '--quality=low']]), 'LOW');
  assert.equal(jobTier([['node', 'scripts/r1-player-smoke.mjs']]), null, 'no tier named: not routed by tier');
  assert.equal(jobTier([['node', 'scripts/r1-player-smoke.mjs']], 'high'), 'HIGH', 'gpu-run --tier= declares it');
  assert.equal(jobTier([['node', 'scripts/x.mjs', '--tiers=HIGH']], 'LOW'), 'HIGH', 'a declaration never makes a job lighter');
  assert.equal(tierAllowed('HIGH', 'MEDIUM'), false);
  assert.equal(tierAllowed('MEDIUM', 'medium'), true);
  assert.equal(tierAllowed('HIGH', null), true);
  assert.equal(tierAllowed(null, 'LOW'), true);

  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const mint = { machine: 'Mint', gpu: 'AMD Radeon RX 7900 XTX', maxTier: 'MEDIUM' };
  const big = { machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090' };
  const high = queue.add(job({ steps: [['node', 'scripts/w0-build-smoke.mjs', '--tier=high']], tier: 'LOW' }));
  assert.equal(high.tier, 'HIGH');
  assert.equal(queue.claim(mint), null, 'Mint (max MEDIUM) leaves the HIGH job alone');
  now += 1;
  const medium = queue.add(job({ ref: 'gpu/lane/j2', steps: [['node', 'scripts/w0-build-smoke.mjs', '--tier=medium']] }));
  assert.equal(queue.claim(mint).id, medium.id, 'and takes the next job it can run');
  assert.equal(queue.claim(big).id, high.id, 'an uncapped runner takes the HIGH job');
});

test('browser: false keeps smokes off a runner unless pinned there; builds still go', () => {
  assert.equal(needsBrowser({ steps: [{ kind: 'vite', argv: ['build'] }] }), false);
  assert.equal(needsBrowser({ steps: [{ kind: 'vite', argv: ['build'] }, { kind: 'node', argv: ['scripts/r1-player-smoke.mjs'] }] }), true);
  assert.equal(needsBrowser({ steps: [{ kind: 'blender', argv: ['scripts/x.py'] }] }), false);
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const mint = { machine: 'Mint', gpu: 'AMD Radeon RX 7900 XTX', browser: false };
  const smoke = queue.add(job());
  assert.equal(queue.claim(mint), null, 'a smoke is not for a browser-less runner');
  now += 1;
  const build = queue.add(job({ ref: 'gpu/lane/j2', steps: [['npx', 'vite', 'build']] }));
  assert.equal(queue.claim(mint).id, build.id, 'a build is');
  now += 1;
  const pinned = queue.add(job({ ref: 'gpu/lane/j3', machine: 'Mint' }));
  assert.equal(queue.claim(mint).id, pinned.id, 'a smoke pinned there runs (re-qualifying the runner)');
  assert.equal(queue.claim({ machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090' }).id, smoke.id);
});

test('meminfo: available RAM and swap in use, in MB', () => {
  assert.deepEqual(parseMeminfo('MemTotal: 15467772 kB\nMemAvailable:    4816368 kB\nSwapTotal:  2002940 kB\nSwapFree:   751336 kB\n'),
    { availableMb: 4703, swapUsedMb: 1222 });
  assert.deepEqual(parseMeminfo(''), { availableMb: null, swapUsedMb: null });
});

test('memory guard: stops a job before RAM or VRAM runs out (Mint, 2026-12-05)', () => {
  // Normal MEDIUM loads on Mint: about 8 GB free and 9.4 of 24 GB VRAM.
  assert.equal(memoryGuardReason({ availableMb: 8200, vramUsedMb: 9400, vramTotalMb: 24560 }), null);
  // The hang: a second game load in the same tab; 30 s later VRAM was past full and 1.2 GB of RAM was left.
  assert.match(memoryGuardReason({ availableMb: 2770, vramUsedMb: 19800, vramTotalMb: 24560 }), /MemAvailable 2770 MB/);
  assert.match(memoryGuardReason({ availableMb: 4600, vramUsedMb: 21800, vramTotalMb: 24560 }), /VRAM 21800 of 24560 MB/);
  assert.equal(memoryGuardReason({ availableMb: 100, vramUsedMb: null, vramTotalMb: null }, { minAvailableMb: 0 }), null, '0 switches it off');
  assert.equal(memoryGuardReason({}), null, 'no readings (Windows, no AMD card): nothing to say');
});

test('governor: CPU cap in percent, 0 = off, 100 = no cap', () => {
  assert.equal(cpuPercentFrom(undefined), 50);
  assert.equal(cpuPercentFrom('30'), 30);
  assert.equal(cpuPercentFrom(0), 0);
  assert.equal(cpuPercentFrom(250), 100);
  assert.equal(cpuPercentFrom('junk'), 50);
});

test('lock base: one per-user lock folder whatever the checkout (launcher v5); the old per-checkout folder is still known', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lockbase-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main');
  const linked = join(main, '.git', 'worktrees', 'lane');
  mkdirSync(linked, { recursive: true });
  writeFileSync(join(linked, 'commondir'), '../..\n');
  const wt = join(dir, 'wt', 'lane');
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, '.git'), `gitdir: ${linked}\n`);
  // Outside node's test runner: always ~/.opencity/locks (a separate clone, a worktree, OPENCITY_LOCK_ROOT alike).
  for (const root of [wt, main, join(dir, 'plain')]) assert.equal(lockBase(root, {}, []), LOCKS_HOME);
  assert.equal(lockBase(wt, { OPENCITY_LOCK_ROOT: join(dir, 'x') }, []), LOCKS_HOME, 'OPENCITY_LOCK_ROOT no longer moves the lock');
  assert.match(LOCKS_HOME.split('\\').join('/'), /\/\.opencity\/locks$/);
  // Under the test runner a test keeps its own folder.
  assert.equal(lockBase(wt, { NODE_TEST_CONTEXT: 'child-v8', OPENCITY_TEST_LOCKS_DIR: join(dir, 'y') }, []), join(dir, 'y'));
  assert.equal(lockBase(wt, { OPENCITY_LOCK_ROOT: join(dir, 'x') }, ['--test']), join(dir, 'x'));
  // The pre-v5 folder (where old code looks, and where the old names are retired): the main checkout of a worktree.
  assert.equal(checkoutLockBase(wt, {}), main);
  assert.equal(checkoutLockBase(main, {}), main, 'the main checkout keeps its own');
  assert.equal(checkoutLockBase(join(dir, 'plain'), {}), join(dir, 'plain'), 'not a checkout: unchanged');
  assert.equal(checkoutLockBase(wt, { OPENCITY_LOCK_ROOT: join(dir, 'x') }), join(dir, 'x'));
  const legacy = legacyLockBases(wt, {}, []);
  assert.ok(legacy.includes(main), 'the job checkout\'s old lock folder is retired too');
  assert.ok(!legacy.map(base => base.toLowerCase()).includes(LOCKS_HOME.toLowerCase()));
  assert.deepEqual(legacyLockBases(wt, { NODE_TEST_CONTEXT: 'child' }, []), [], 'tests name their own');
});

test('gpu guard: Chrome scripts are unguarded only outside the lock and the farm', () => {
  assert.equal(unguarded({}), true);
  assert.equal(unguarded({ OPENCITY_LOCK_HELD: '1' }), false);
  assert.equal(unguarded({ OPENCITY_FARM_JOB: 'j1' }), false);
});

test('chrome wrapper: feature lists merge into the caller\'s last-wins switches, other args go in front', t => {
  const script = chromeWrapper('printf', ['%s\n', '--use-angle=vulkan', '--enable-features=Vulkan,HigherRendererMemoryLimit', "--x=it's"]);
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.doesNotMatch(script, /--disable-features/);
  assert.match(chromeWrapper('/c', ['--a']), /^#!\/bin\/sh\nexec '\/c' '--a' "\$@"\n$/);
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-wrapper-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'w.sh'), script);
  const run = (...args) => spawnSync('sh', [join(dir, 'w.sh'), ...args], { windowsHide: true, encoding: 'utf8' });
  if (run().error) { t.skip('no sh here'); return; }
  assert.deepEqual(run('--headless', '--enable-features=A,B', '--disable-features=C', '--y=a b').stdout.split('\n').slice(0, -1),
    ['--use-angle=vulkan', "--x=it's", '--headless', '--enable-features=A,B,Vulkan,HigherRendererMemoryLimit', '--disable-features=C', '--y=a b']);
  assert.deepEqual(run('--headless').stdout.split('\n').slice(0, -1),
    ['--use-angle=vulkan', "--x=it's", '--headless', '--enable-features=Vulkan,HigherRendererMemoryLimit']);
  // Our --use-angle wins over the smoke's own (Chrome keeps the last one; d3d11 leaves Linux without WebGL).
  assert.deepEqual(run('--use-angle=d3d11', '--headless', '--x=1').stdout.split('\n').slice(0, -1),
    ['--use-angle=vulkan', "--x=it's", '--headless', '--enable-features=Vulkan,HigherRendererMemoryLimit']);
  writeFileSync(join(dir, 'plain.sh'), chromeWrapper('printf', ['%s\n', '--use-angle=vulkan']));
  assert.deepEqual(spawnSync('sh', [join(dir, 'plain.sh'), '--use-angle=d3d11', '--enable-gpu'], { windowsHide: true, encoding: 'utf8' }).stdout.split('\n').slice(0, -1),
    ['--use-angle=vulkan', '--enable-gpu']);
});

test('leftovers: the descendants of a step are found after the step exited, recycled pids are not', () => {
  const procs = [
    { pid: 100, ppid: 1, started: 1000 },     // the runner
    { pid: 300, ppid: 200, started: 5000 },   // Chrome, whose parent (the step, pid 200) has exited
    { pid: 301, ppid: 300, started: 5100 },   // its crashpad
    { pid: 400, ppid: 200, started: 100 },    // an old process that happens to name a recycled pid 200 as parent
    { pid: 500, ppid: 1, started: 6000 },     // unrelated
    { pid: 302, ppid: 301, started: 5200 },
  ];
  assert.deepEqual(descendantPids(procs, 200, 4900).sort(), [300, 301, 302]);
  assert.deepEqual(descendantPids(procs, 999, 0), []);
  assert.deepEqual(descendantPids([{ pid: 7, ppid: 7, started: 0 }, { pid: 8, ppid: 7, started: 0 }], 7), [8]);
});

test('a runner busy with a long job stays live; one silent for 2 min is stale, across a broker restart too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-live-'));
  try {
    let now = 1_000_000;
    const file = join(dir, 'state.json');
    const queue = new JobQueue({ file, now: () => now });
    queue.add(job());
    const big = { machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090' };
    const claimed = queue.claim(big);
    for (let s = 0; s < 600; s += 2) { now += 2000; queue.beat(claimed.id, claimed.token); } // a 10-minute bench
    assert.deepEqual(queue.liveRunners().map(runner => [runner.machine, runner.busy]), [['Big', claimed.id]]);
    assert.deepEqual(queue.staleRunners(), []);
    queue.save();
    now += 121_000; // the runner goes quiet (crash, reboot, cable)
    assert.deepEqual(queue.liveRunners(), []);
    assert.deepEqual(queue.staleRunners().map(runner => [runner.machine, runner.silentS]), [['Big', 121]]);
    const restarted = new JobQueue({ file, now: () => now });
    assert.deepEqual(restarted.staleRunners().map(runner => runner.machine), ['Big'], 'a restarted broker still knows it');
    restarted.claim(big); // it comes back and asks for work
    assert.deepEqual(restarted.staleRunners(), []);
    assert.equal(restarted.liveRunners()[0].busy, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


// R3-fix, 2026-12-07: the farm steps that hung jobs. A fake job writes its report and then misbehaves.
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const waitDead = async pid => { for (let i = 0; i < 50 && alive(pid); i += 1) await delay(100); return !alive(pid); };
function fakeJob(tail) {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-step-'));
  const script = join(dir, 'job.mjs');
  const pidFile = join(dir, 'grandchild.pid');
  const lines = [
    "import { spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(join(dir, 'report.json'))}, '{"ok":true}');`,
    "console.log('wrote report');",
    // a grandchild that inherits stdout and never ends
    "const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'inherit' });",
    `writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid));`,
    tail,
  ];
  writeFileSync(script, lines.join('\n'));
  return { dir, script, pidFile };
}

test('step: a grandchild holding the stdout of a step does not hold the step after it exited, and is stopped', async () => {
  const job = fakeJob('process.exit(0);');
  const notes = [];
  try {
    const started = Date.now();
    const code = await runStep([process.execPath, job.script], { cwd: job.dir, graceMs: 1000, cap: 60_000, dir: job.dir, note: text => notes.push(text) });
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
    assert.ok(existsSync(join(job.dir, 'report.json')));
    assert.equal(await waitDead(Number(readFileSync(job.pidFile, 'utf8'))), true, 'the grandchild is stopped through its recorded parent pid');
  } finally { rmSync(job.dir, { recursive: true, force: true }); }
});

test('step: the step cap stops a step that never exits, with its grandchild, and returns 124', async () => {
  const job = fakeJob('setInterval(() => {}, 1000);'); // the report exists, the process lingers
  const notes = [];
  try {
    const started = Date.now();
    const code = await runStep([process.execPath, job.script], { cwd: job.dir, cap: 2000, graceMs: 1000, dir: job.dir, note: text => notes.push(text) });
    assert.equal(code, 124);
    assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
    assert.ok(existsSync(join(job.dir, 'report.json')));
    assert.ok(notes.some(text => /step cap/.test(text)), notes.join(' | '));
    assert.equal(await waitDead(Number(readFileSync(job.pidFile, 'utf8'))), true);
  } finally { rmSync(job.dir, { recursive: true, force: true }); }
});

test('step: a step that cannot start resolves 127; a stop that throws still ends the step', async () => {
  assert.equal(await runStep(['definitely-not-a-program-r3'], { cwd: tmpdir() }), 127);
  const job = fakeJob('process.exit(3);');
  try {
    const code = await runStep([process.execPath, job.script], { cwd: job.dir, kill: () => { throw new Error('taskkill hung'); } });
    assert.equal(code, 3);
  } finally {
    try { process.kill(Number(readFileSync(job.pidFile, 'utf8'))); } catch { /* gone */ }
    rmSync(job.dir, { recursive: true, force: true });
  }
});

test('step: windows start hidden, except a Unity player (a player started with SW_HIDE draws nothing)', async () => {
  const seen = [];
  const spawnImpl = (command, args, options) => { seen.push(options.windowsHide); return spawn(command, args, options); };
  const job = fakeJob('process.exit(0);');
  try {
    assert.equal(await runStep([process.execPath, job.script], { cwd: job.dir, dir: job.dir, spawnImpl }), 0);
    assert.equal(await runStep([process.execPath, job.script], { cwd: job.dir, dir: job.dir, spawnImpl, hide: false }), 0);
  } finally { rmSync(job.dir, { recursive: true, force: true }); }
  assert.deepEqual(seen, [true, false]);
  // The runner's unity-player step is the one that passes hide: false, unless the player is headless (no window at all);
  // a headless one on Windows goes on a private desktop (hidden-steps.mjs privateDesktopLaunch).
  const runner = readFileSync(fileURLToPath(new URL('../scripts/gpu-farm/runner.mjs', import.meta.url)), 'utf8');
  assert.match(runner, /const headless = playerDisplayMode\(step\.argv\) === 'headless';/);
  assert.match(runner, /const privateDesktop = windows && process\.env\.OPENCITY_PRIVATE_DESKTOP !== '0';/);
  assert.match(runner, /const desktop = privateDesktop;/, 'a windowed player on a Windows runner goes on the private desktop too (launcher v3)');
  assert.match(runner, /desktop \? privateDesktopLaunch\(\[player, \.\.\.args\]\) : \[player, args, \{\}\]/);
  assert.match(runner, /await run\(\[file, \.\.\.fileArgs\], \{ env: \{ \.\.\.env, \.\.\.desktopEnv \}, hide: headless \|\| desktop,/);
});

test('gpu-run: a local player job runs the unpacked executable in every step, not only the first', () => {
  const command = ['OpenCity.exe', '--', '--smoke', '--tier=LOW', '&&', 'OpenCity.exe', '--', '--smoke', '--tier=HIGH'];
  assert.deepEqual(withPlayerExe(command, 'C:/x/OpenCity.exe'),
    ['C:/x/OpenCity.exe', '--', '--smoke', '--tier=LOW', '&&', 'C:/x/OpenCity.exe', '--', '--smoke', '--tier=HIGH']);
});

test('gpu-run: a local player step runs headless (--offscreen, started hidden) unless it says --windowed; old command lines still run', () => {
  const command = ['OpenCity.exe', '-screen-width', '2560', '-logFile', 'test-results/a/player.log', '--', '--smoke', 'city-street', '--tier', 'LOW',
    '&&', 'OpenCity.exe', '--', '--smoke', 'city-rebase', '--windowed',
    '&&', 'OpenCity.exe', '--', '--smoke', '--offscreen'];
  const local = withPlayerExe(withHeadlessPlayers(command), 'C:/x/OpenCity.exe');
  assert.deepEqual(local, ['C:/x/OpenCity.exe', '-screen-width', '2560', '-logFile', 'test-results/a/player.log', '--', '--smoke', 'city-street',
    '--tier', 'LOW', '--offscreen', '&&', 'C:/x/OpenCity.exe', '--', '--smoke', 'city-rebase', '--windowed',
    '&&', 'C:/x/OpenCity.exe', '--', '--smoke', '--offscreen']);
  assert.deepEqual(playerDisplayModes(local), ['headless', 'windowed', 'headless']);
  assert.deepEqual(withHeadlessPlayers(['node', 'scripts/x.mjs', '--', '--smoke']), ['node', 'scripts/x.mjs', '--', '--smoke'], 'only player steps');
  assert.deepEqual(playerDisplayModes(['node', 'scripts/x.mjs']), []);
  // The farm takes --offscreen (runners on this code start such a step hidden); -batchmode, -nographics and -headless give the Null
  // graphics device, so they are refused, and so is a step that asks for both modes.
  const step = normalizeStep(['OpenCity.exe', ...withHeadlessPlayers(['OpenCity.exe', '--', '--smoke']).slice(1)], {}, 'opencityunity');
  assert.deepEqual(step.argv, ['--', '--smoke', '--offscreen']);
  for (const flag of ['-batchmode', '-nographics', '-headless', '--headless', '-BatchMode']) {
    assert.throws(() => normalizeStep(['OpenCity.exe', flag, '--', '--smoke'], {}, 'opencityunity'), /Null graphics device/, flag);
    // Unity reads them after -- as well (a smoke said --headless there once and ran on the Null device).
    assert.throws(() => normalizeStep(['OpenCity.exe', '--', '--smoke', flag], {}, 'opencityunity'), /Null graphics device/, `${flag} after --`);
  }
  assert.throws(() => normalizeStep(['OpenCity.exe', '--', '--smoke', '--offscreen', '--windowed'], {}, 'opencityunity'), /exclude each other/);
});

test('gpu-run: a hidden player job runs its steps through hidden-steps.mjs, each spawned hidden without a shell (cmd.exe drops SW_HIDE)', async () => {
  const command = ['C:/Program Files/x/OpenCity.exe', '--', '--smoke', '--offscreen', '&&', 'C:/Program Files/x/OpenCity.exe', '--', '--smoke', 'a&&b'];
  const [argv, env] = hiddenStepsCommand(command, { A: '1' });
  assert.equal(argv[0], process.execPath);
  assert.match(argv[1].split(/[\\/]/).slice(-3).join('/'), /^scripts\/lib\/hidden-steps\.mjs$/);
  assert.equal(env.A, '1');
  assert.deepEqual(JSON.parse(env[STEPS_ENV]), [['C:/Program Files/x/OpenCity.exe', '--', '--smoke', '--offscreen'],
    ['C:/Program Files/x/OpenCity.exe', '--', '--smoke', 'a&&b']]);
  const calls = [];
  const fake = codes => (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', codes.shift(), null));
    return child;
  };
  assert.equal(await runHiddenSteps([['a.exe', '1'], ['b.exe'], ['c.exe']], { spawnImpl: fake([0, 3, 0]), platform: 'linux', log: () => {} }), 3);
  assert.deepEqual(calls.map(call => call.cmd), ['a.exe', 'b.exe'], 'stops at the first failing step');
  for (const call of calls) { assert.equal(call.options.windowsHide, true); assert.equal(call.options.shell, false); }
});

test('hidden-steps: a headless Windows player step runs on a private desktop (its activation cannot blank the foreground of the user)', async () => {
  const player = ['C:/Program Files/x/OpenCity.exe', '-screen-width', '1920', '--', '--smoke', 'city-street', '--offscreen'];
  assert.equal(headlessPlayerStep(player), true);
  assert.equal(headlessPlayerStep(['C:/x/OpenCity.exe', '--', '--smoke', '--windowed']), false, 'windowed players keep the desktop of the user');
  assert.equal(headlessPlayerStep(['C:/x/OpenCity.exe', '--offscreen', '--', '--smoke']), false, '--offscreen counts after -- only');
  assert.equal(headlessPlayerStep(['node', 'x.mjs', '--', '--offscreen']), false);
  const [file, args, env] = stepLaunch(player, { platform: 'win32', env: {} });
  assert.equal(file, 'powershell.exe');
  assert.deepEqual(args.slice(-2), ['-File', PRIVATE_DESKTOP_SCRIPT]);
  assert.match(PRIVATE_DESKTOP_SCRIPT.split(/[\\/]/).slice(-3).join('/'), /^scripts\/lib\/private-desktop\.ps1$/);
  assert.deepEqual(JSON.parse(env.OPENCITY_DESKTOP_ARGV), player, 'argv travels as JSON: no shell quoting');
  assert.equal(env.OPENCITY_DESKTOP_SHOW, 'normal', 'shown on its own desktop, where the render loop draws to it');
  assert.throws(() => stepLaunch(player, { platform: 'win32', env: { OPENCITY_PRIVATE_DESKTOP: '0' } }), /OPENCITY_ALLOW_VISIBLE=1/, 'no opt-out alone');
  assert.deepEqual(stepLaunch(player, { platform: 'win32', env: { OPENCITY_PRIVATE_DESKTOP: '0', OPENCITY_ALLOW_VISIBLE: '1' } }),
    [player[0], player.slice(1), {}, true], 'opt-out with the visible opt-in');
  assert.deepEqual(stepLaunch(player, { platform: 'linux', env: {} }), [player[0], player.slice(1), {}, false]);
  const windowed = ['C:/x/OpenCity.exe', '--', '--smoke', '--windowed'];
  assert.throws(() => stepLaunch(windowed, { platform: 'win32', env: {} }), /asks for a window/, 'a windowed player needs the opt-in');
  assert.deepEqual(stepLaunch(windowed, { platform: 'win32', env: { OPENCITY_ALLOW_VISIBLE: '1' } }), [windowed[0], windowed.slice(1), {}, true]);
  const calls = [];
  const spawnImpl = (cmd, args2, options) => {
    calls.push({ cmd, args: args2, options });
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', 0, null));
    return child;
  };
  assert.equal(await runHiddenSteps([player, ['b.exe']], { spawnImpl, platform: 'win32', env: { KEEP: '1' }, log: () => {} }), 0);
  assert.deepEqual(calls.map(call => call.cmd), ['powershell.exe', 'powershell.exe'], 'every step on a private desktop, not only players');
  assert.equal(calls[0].options.env.KEEP, '1');
  assert.equal(JSON.parse(calls[0].options.env.OPENCITY_DESKTOP_ARGV)[0], player[0]);
  assert.deepEqual(JSON.parse(calls[1].options.env.OPENCITY_DESKTOP_ARGV), ['b.exe']);
  for (const call of calls) { assert.equal(call.options.windowsHide, true); assert.equal(call.options.shell, false); }
});

test('private-desktop.ps1 runs a program on a desktop of its own and returns its exit code', { skip: process.platform !== 'win32' }, () => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PRIVATE_DESKTOP_SCRIPT], {
    encoding: 'utf8', windowsHide: true, timeout: 60_000,
    env: { ...process.env, OPENCITY_DESKTOP_ARGV: JSON.stringify([process.execPath, '-e', 'process.exit(7)']) } });
  assert.equal(result.status, 7, result.stderr);
  assert.match(result.stderr, /desktop OpenCitySmoke-\d+: pid \d+/);
  const bad = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PRIVATE_DESKTOP_SCRIPT], {
    encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, OPENCITY_DESKTOP_ARGV: '{"no":1}' } });
  assert.equal(bad.status, 2);
});

test('removeTree never throws: a temp dir Chrome still holds (EPERM) must not stop a job from reporting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-rm-'));
  try {
    assert.equal(removeTree(dir, { rm: () => { throw Object.assign(new Error('EPERM: operation not permitted, rmdir'), { code: 'EPERM' }); } }), false);
    assert.equal(removeTree(dir), true);
    assert.equal(existsSync(dir), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('queue: a claim whose runner keeps heartbeating but never finishes is failed, so its client returns', () => {
  let now = 1_000_000;
  const queue = new JobQueue({ now: () => now });
  const added = queue.add(job({ id: 'stuck' }));
  const claimed = queue.claim({ machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090' });
  const tick = ms => { for (let t = 0; t < ms; t += 20_000) { now += 20_000; queue.touch('stuck'); queue.beat('stuck', claimed.token); queue.reap(); } };
  tick(JOB_CLAIM_MAX_MS - 60_000);
  assert.equal(added.status, 'claimed');
  tick(120_000);
  assert.equal(added.status, 'failed');
  assert.match(added.error, /ran over/);
  assert.equal(queue.finish('stuck', claimed.token, { exitCode: 0 }), null);
});

test('gpu-run sends scheduling facts with a job: class (raise-only), world, ports, slotSafe, cost', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const gate = schedulingFacts([['npx', 'vite', 'build'], ['node', 'scripts/gate-smoke.mjs', '--world=both', '--tier=medium']], { root, tier: 'MEDIUM', learned: {}, env: {} });
  assert.equal(gate.class, 'gpu');
  assert.equal(gate.world, 'both');
  assert.deepEqual(gate.ports, [5787]);
  assert.equal(gate.slotSafe, true);
  assert.equal(gate.costKey, 'gate-smoke|both|MEDIUM', 'the cost key sent to the broker names no OS');
  assert.match(gate.localCostKey, /^gate-smoke\|both\|MEDIUM\|(win32|linux|darwin)$/);
  assert.deepEqual([gate.cost.win32.source, gate.cost.linux.source], ['seed', 'seed']);
  assert.deepEqual([gate.cost.win32.commitMb, gate.cost.linux.commitMb], [20_000, 6000], 'one cost per runner OS');
  assert.equal(schedulingFacts([['node', 'scripts/gate-smoke.mjs']], { root, exclusive: true, learned: {}, env: {} }).class, 'exclusive');
  assert.equal(schedulingFacts([['node', 'scripts/r4-5-hitch.mjs']], { root, learned: {}, env: {} }).class, 'exclusive');
  const literal = schedulingFacts([['node', 'scripts/c15-water-smoke.mjs']], { root, learned: {}, env: {} });
  assert.deepEqual([literal.ports, literal.slotSafe], [[5561], false], 'a literal port is known but does not move with the slot');
  const missing = schedulingFacts([['node', 'scripts/no-such-smoke.mjs']], { root, learned: {}, env: {} });
  assert.equal(missing.ports, null, 'unknown ports');
  assert.equal(schedulingFacts([['blender', '--python', 'scripts/x.py']], { root, repo: 'gamesystems', learned: {}, env: {} }).class, 'blender');
});

test('the runner keeps every folder the vendor lock restores out of its git clean', () => {
  const lock = JSON.parse(readFileSync(new URL('../vendor.lock.json', import.meta.url), 'utf8'));
  for (const dest of Object.keys(lock.copies)) {
    assert.ok(VENDOR_DIRS.some(dir => dest === dir || dest.startsWith(`${dir}/`)), `${dest} is restored by fetch-vendor but not in VENDOR_DIRS`);
  }
});

test('OpenCityUnity: a Unity player smoke with display, backend and log options, run from an artifact', () => {
  const player = ['C:\\x\\Builds\\win64\\OpenCity.exe', '-screen-fullscreen', '0', '-screen-width', '2560', '-screen-height', '1440',
    '-force-d3d12', '-logFile', 'test-results/smoke/player.log', '--', '--smoke', '--tier', 'HIGH', '--frames', '1200', '--out', 'test-results/smoke'];
  const step = normalizeStep(player, {}, 'opencityunity');
  assert.deepEqual(step, { kind: 'unity-player', platform: 'win64', argv: ['-screen-fullscreen', '0', '-screen-width', '2560', '-screen-height', '1440',
    '-force-d3d12', '-logFile', 'test-results/smoke/player.log', '--', '--smoke', '--tier=HIGH', '--frames', '1200', '--out', 'test-results/smoke'] });
  assert.deepEqual(normalizeStep(stepArgv(step), {}, 'opencityunity'), step, 'what the broker and runner re-check');
  assert.equal(jobTier([step]), 'HIGH', '--tier X becomes --tier=X, so the broker routes by tier');
  assert.equal(needsBrowser({ steps: [step] }), false);
  assert.deepEqual(playerPlatforms([step]), ['win64']);
  assert.equal(normalizeStep(['OpenCity.x86_64', '--', '--smoke'], {}, 'opencityunity').platform, 'linux64');
  const refused = [
    ['Other.exe', '--', '--smoke'], ['OpenCity.exe', '--smoke'], ['OpenCity.exe', '--', '--frames', '10'],
    ['OpenCity.exe', '-batchmode', '--', '--smoke'], ['OpenCity.exe', '-executeMethod', 'X', '--', '--smoke'],
    ['OpenCity.exe', '-logFile', 'C:/Windows/x.log', '--', '--smoke'], ['OpenCity.exe', '-logFile', 'test-results/../x.log', '--', '--smoke'],
    ['OpenCity.exe', '-logFile', 'src/x.log', '--', '--smoke'], ['OpenCity.exe', '-screen-width', 'big', '--', '--smoke'],
    ['OpenCity.exe', '--', '--smoke', '--out', 'C:/Windows'], ['OpenCity.exe', '--', '--smoke', '$(id)'],
    ['node', 'scripts/a.mjs'], ['blender', '--python', 'scripts/a.py'],
  ];
  for (const argv of refused) assert.throws(() => normalizeStep(argv, {}, 'opencityunity'), undefined, argv.join(' '));
  assert.throws(() => normalizeStep(['OpenCity.exe', '--', '--smoke'], {}, 'opencity'), 'OpenCity jobs never run players');
  assert.equal(safeResultPath('test-results/smoke/shot.png', 'opencityunity'), 'test-results/smoke/shot.png');
  assert.equal(safeResultPath('Builds/x.zip', 'opencityunity'), null);
  assert.equal(repoFromUrl('https://github.com/someone/OpenCityUnity.git'), 'opencityunity');
  // OpenCityBevy: known (its checkout needs no OpenCity launcher marker), but never on a runner.
  assert.equal(repoFromUrl('https://github.com/someone/OpenCityBevy.git'), 'opencitybevy');
  assert.throws(() => normalizeStep(['node', 'scripts/smoke.mjs'], {}, 'opencitybevy'), /this PC only/);
  assert.equal(siblingUrl('https://github.com/someone/OpenCity.git', 'opencityunity'), 'https://github.com/someone/OpenCityUnity.git');
  assert.equal(artifactInfo({ sha256: 'f'.repeat(64), platform: 'win64', name: '../evil.zip', bytes: 5 }).name, `${'f'.repeat(12)}.zip`);
  assert.equal(artifactInfo({ sha256: 'xyz', platform: 'win64' }), null);
  assert.equal(artifactInfo({ sha256: 'f'.repeat(64), platform: 'macos' }), null);
});

test('queue: a player job needs its artifact and goes only to runners that run that platform', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const steps = [['OpenCity.exe', '-screen-width', '2560', '--', '--smoke', '--tier=MEDIUM', '--offscreen']];
  const artifact = { sha256: 'c'.repeat(64), platform: 'win64', name: 'win64.zip', bytes: 100 };
  assert.throws(() => queue.add({ ref: 'gpu/u0/j1', sha, repo: 'opencityunity', steps }), /artifact/);
  assert.throws(() => queue.add({ ref: 'gpu/u0/j1', sha, repo: 'opencityunity', steps, artifact: { ...artifact, platform: 'linux64' } }), /win64/);
  assert.throws(() => queue.add({ ref: 'gpu/u0/j1', sha, repo: 'opencityunity', artifact,
    steps: [['OpenCity.exe', '--', '--smoke'], ['OpenCity.x86_64', '--', '--smoke']] }), /one player build/);
  const added = queue.add({ ref: 'gpu/u0/j1', sha, repo: 'opencityunity', steps, artifact });
  assert.equal(added.tier, 'MEDIUM');
  assert.deepEqual(added.artifact, artifact);
  const smoke = queue.add(job()); // an OpenCity job carries no artifact
  assert.equal(smoke.artifact, null);
  now += 1;
  const old = { machine: 'Old', gpu: 'NVIDIA GeForce RTX 5090' }; // a runner from before unity-player: never claims one
  assert.equal(queue.claim(old).id, smoke.id);
  assert.equal(queue.claim(old), null);
  assert.equal(queue.claim({ machine: 'Mint', gpu: 'AMD Radeon RX 7900 XTX', unityPlayer: 'linux64' }), null);
  assert.equal(queue.claim({ machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090', unityPlayer: 'win64' }).id, added.id);
});

test('broker over HTTP: artifacts are content-addressed, uploaded from loopback, required before a player job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-artifact-'));
  const port = 47800 + Math.floor(Math.random() * 150);
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify({ listen: { host: '127.0.0.1', port }, spool: join(dir, 'spool'), broker: `http://127.0.0.1:${port}` }));
  const broker = spawn(process.execPath, ['scripts/gpu-farm/broker.mjs'], { windowsHide: true, env: { ...process.env, OPENCITY_GPU_FARM_CONFIG: configFile }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i += 1) { try { await fetch(base + '/health'); break; } catch { await delay(100); } }
    const body = Buffer.from('PK fake player zip');
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(body).digest('hex');
    const spec = { ref: 'gpu/u0/j1', sha, repo: 'opencityunity', steps: [['OpenCity.exe', '--', '--smoke', '--offscreen']], launcherVersion: LAUNCHER_VERSION,
      artifact: { sha256: digest, platform: 'win64', name: 'b.zip', bytes: body.length } };
    const submit = () => fetch(`${base}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(spec) });
    assert.equal((await submit()).status, 400, 'no job before its artifact is uploaded');
    assert.equal((await fetch(`${base}/artifacts/${'0'.repeat(64)}`, { method: 'PUT', body })).status, 400, 'content must match the name');
    assert.equal((await fetch(`${base}/artifacts/nothex`, { method: 'PUT', body })).status, 400);
    assert.equal((await fetch(`${base}/artifacts/${digest}`, { method: 'PUT', body })).status, 200);
    assert.equal((await fetch(`${base}/artifacts/${digest}`, { method: 'PUT', body })).status, 200, 'a known artifact again is fine');
    assert.equal((await submit()).status, 200);
    const got = await fetch(`${base}/artifacts/${digest}`);
    assert.equal(Buffer.from(await got.arrayBuffer()).toString(), body.toString());
    assert.equal((await fetch(`${base}/artifacts/${'e'.repeat(64)}`)).status, 404);
  } finally {
    broker.kill();
    await new Promise(done => broker.once('exit', done));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gpu-run: --artifact hashes the zip and unpacks the player for a run on this PC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-player-'));
  try {
    mkdirSync(join(dir, 'build', 'win64', 'OpenCity_Data'), { recursive: true });
    writeFileSync(join(dir, 'build', 'win64', 'OpenCity.exe'), 'MZ');
    const zip = join(dir, 'b.zip');
    execFileSync(process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-a', '-c', '-f', zip, '-C', join(dir, 'build'), 'win64'], { windowsHide: true });
    const remote = await preparePlayer(zip, 'win64', { unpack: false });
    assert.match(remote.artifact.sha256, /^[0-9a-f]{64}$/);
    assert.equal(remote.exe, null);
    if (process.platform === 'win32') {
      const local = await preparePlayer(zip, 'win64');
      assert.match(local.exe.replace(/\\/g, '/'), new RegExp(`artifacts/${remote.artifact.sha256}/win64/OpenCity\\.exe$`));
      rmSync(join(local.exe, '..', '..'), { recursive: true, force: true });
    }
    await assert.rejects(preparePlayer(join(dir, 'missing.zip'), 'win64'), /not a \.zip/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('gpu-run: --artifact with a refused player step names the refusal, not "only for Unity player jobs"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-refused-'));
  try {
    execFileSync('git', ['init', '-q', dir], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://example.invalid/x/OpenCityUnity.git'], { windowsHide: true });
    writeFileSync(join(dir, 'b.zip'), 'PK');
    writeFileSync(join(dir, 'farm.json'), JSON.stringify({ broker: 'http://127.0.0.2:9', spool: join(dir, 'spool') }));
    const env = { ...process.env, OPENCITY_GPU_FARM_CONFIG: join(dir, 'farm.json'), OPENCITY_LOCK_ROOT: dir };
    delete env.OPENCITY_LOCK_HELD;
    const run = step => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/gpu-run.mjs', import.meta.url)), '--local', '--artifact=b.zip', '--', ...step],
      { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    const refused = run(['OpenCity.exe', '--', '--smoke', '--headless']);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /--artifact: .*Null graphics device/);
    assert.doesNotMatch(refused.stderr, /only for Unity player jobs/);
    const notPlayer = run(['node', '-e', '1']);
    assert.equal(notPlayer.status, 2, notPlayer.stderr);
    assert.match(notPlayer.stderr, /only for Unity player jobs|--artifact: /);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('OpenCityUnity: unity-editor steps (builds and tests) with the unity-run allow-list', () => {
  const build = normalizeStep(['C:\\Program Files\\Unity\\Hub\\Editor\\6000.3.27f1\\Editor\\Unity.exe', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows',
    '-buildTarget', 'StandaloneWindows64', '--', '--out', 'Builds/win64'], {}, 'opencityunity');
  assert.deepEqual(build, { kind: 'unity-editor', argv: ['-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows', '-buildTarget', 'StandaloneWindows64',
    '--', '--out', 'Builds/win64'] });
  assert.deepEqual(normalizeStep(stepArgv(build), {}, 'opencityunity'), build, 'what the broker and runner re-check');
  const tests = normalizeStep(['Unity', '-runTests', '-testPlatform', 'EditMode', '-testFilter', 'OpenCity.Tests.SmokeArgsTests'], {}, 'opencityunity');
  assert.deepEqual(tests.argv, ['-runTests', '-testPlatform', 'EditMode', '-testFilter', 'OpenCity.Tests.SmokeArgsTests']);
  const refused = [
    ['Unity.exe'], ['Unity.exe', '-batchmode', '-runTests', '-testPlatform', 'EditMode'], ['Unity.exe', '-runTests'],
    ['Unity.exe', '-runTests', '-testPlatform', 'Android'], ['Unity.exe', '-executeMethod', 'UnityEditor.EditorApplication.Exit'],
    ['Unity.exe', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows', '-projectPath', 'C:/x'], ['Unity.exe', '-quit', '-executeMethod', 'OpenCity.EditorTools.Ci.Info'],
    ['Unity.exe', '-executeMethod', 'OpenCity.EditorTools.Ci.Info', '-logFile', 'x.log'], ['Unity.exe', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows', '--', '--out', '../x'],
    ['Unity.exe', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows', '--', '--out', 'C:/x'], ['Unity.exe', '-runTests', '-testPlatform', 'EditMode', '--', '--x'],
    ['Unity.exe', '-runTests', '-testPlatform', 'EditMode', '-executeMethod', 'OpenCity.EditorTools.Ci.Info'], ['Unity.exe', '-buildTarget', 'Android', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows'],
  ];
  for (const argv of refused) assert.throws(() => normalizeStep(argv, {}, 'opencityunity'), undefined, argv.join(' '));
  assert.throws(() => normalizeStep(['Unity.exe', '-runTests', '-testPlatform', 'EditMode'], {}, 'opencity'), 'OpenCity jobs never run the editor');
  assert.throws(() => validateSteps([['Unity.exe', '-runTests', '-testPlatform', 'EditMode'], ['OpenCity.exe', '--', '--smoke']], {}, 'opencityunity'), /editor steps only/);
  assert.equal(editorJob([build]), true);
  assert.equal(editorJob([{ kind: 'unity-player', platform: 'win64', argv: ['--', '--smoke'] }]), false);
  assert.equal(needsBrowser({ steps: [build] }), false);
  assert.deepEqual(unityEditorCommand(build, { node: 'node', job: 'jabc123', lane: 'u0 close', slots: 2 }),
    ['node', 'tools/unity-run.mjs', '--lane=u0-close', '--job=jabc123', '--slots=2', '--', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows',
      '-buildTarget', 'StandaloneWindows64', '--', '--out', 'Builds/win64']);
  assert.throws(() => unityEditorCommand(build, { job: '../x' }), /bad job id/);
  assert.throws(() => unityEditorCommand({ kind: 'node', argv: [] }, { job: 'jabc123' }), /not a unity-editor step/);
});

test('queue: a Unity editor job needs no artifact and goes only to a runner that advertises unityEditor', () => {
  let now = 1000;
  const queue = new JobQueue({ now: () => now });
  const added = queue.add({ ref: 'gpu/u0/j1', sha, repo: 'opencityunity', steps: [['Unity.exe', '-runTests', '-testPlatform', 'EditMode']] });
  assert.equal(added.artifact, null);
  now += 1;
  assert.equal(queue.claim({ machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090', unityPlayer: 'win64', blender: 'Blender 5.2.2 LTS' }), null);
  assert.equal(queue.claim({ machine: 'Mint', gpu: 'AMD Radeon RX 7900 XTX', unityPlayer: 'linux64', browser: false }), null);
  assert.equal(queue.claim({ machine: 'ThisPC', gpu: 'NVIDIA GeForce RTX 3080 Ti', unityPlayer: 'win64', unityEditor: '6000.3.27f1', unitySlots: 2 }).id, added.id);
});

test('gpu-run: a Unity editor job runs here through unity-run without the GPU lock, and publishes the player it built', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-editor-'));
  const root = join(dir, 'OpenCityUnity');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, stdio: 'ignore' });
  mkdirSync(join(root, 'tools'), { recursive: true });
  git(root, 'init', '--quiet');
  git(root, 'config', 'user.email', 'farm@example.invalid');
  git(root, 'config', 'user.name', 'farm test');
  // A stand-in for OpenCityUnity's unity-run: records its argv and "builds" a zip the way the real one does. It names
  // tools/private-desktop.ps1 (gpu-run refuses an OpenCityUnity checkout whose unity-run starts the editor on the user's desktop).
  writeFileSync(join(root, 'tools', 'private-desktop.ps1'), '# stand-in\n');
  writeFileSync(join(root, 'tools', 'unity-run.mjs'), `// editor on a private desktop: tools/private-desktop.ps1
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const argv = process.argv.slice(2);
const job = argv.find(a => a.startsWith('--job=')).slice(6);
mkdirSync('Builds', { recursive: true });
const zip = resolve('Builds', 'win64-0123456789.zip');
writeFileSync(zip, 'PK player ' + job);
mkdirSync(join('test-results', 'unity-run'), { recursive: true });
writeFileSync(join('test-results', 'unity-run', job + '.json'), JSON.stringify({ job, argv, lockRoot: process.env.OPENCITY_LOCK_ROOT ?? null, slot: 's1',
  warmLibrary: true, editorS: 12.5, readyS: 9.1, requestToReadyS: 9.4, exitCode: 0,
  build: { zip, playerBytes: 1234, report: { result: 'Succeeded', backend: 'IL2CPP' } } }));
`);
  writeFileSync(join(root, '.gitignore'), 'Builds/\ntest-results/\n');
  git(root, 'add', '.');
  git(root, 'commit', '--quiet', '-m', 'lane');
  git(root, 'remote', 'add', 'origin', 'https://example.invalid/someone/OpenCityUnity.git');
  const uploads = [];
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); // gpu-run reads origin/main's editor launcher marker (fails closed without it)
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://broker');
    if (url.pathname === '/health') return res.end(JSON.stringify({ ok: true, pid: 1, runners: [{ machine: 'FARM', gpu: 'NVIDIA GeForce RTX 5090', unityPlayer: 'win64' }] }));
    let body = [];
    req.on('data', chunk => body.push(chunk));
    req.on('end', () => {
      if (req.method === 'PUT' && url.pathname.startsWith('/artifacts/')) uploads.push({ sha: url.pathname.split('/')[2], body: Buffer.concat(body).toString() });
      if (req.method === 'POST' && url.pathname === '/jobs') return res.end(Buffer.concat(body));
      res.end('{}');
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const saved = Object.fromEntries(['OPENCITY_GPU_FARM_CONFIG', 'OPENCITY_LOCK_ROOT', 'OPENCITY_LOCK_HELD', 'OPENCITY_GPU_FARM_MACHINE', 'OPENCITY_GPU_FARM_GPU_CLASS']
    .map(key => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  process.env.OPENCITY_LOCK_ROOT = dir;
  const configFile = join(dir, 'config.json');
  writeFileSync(configFile, JSON.stringify({ broker: `http://127.0.0.1:${server.address().port}`, spool: join(dir, 'spool') }));
  process.env.OPENCITY_GPU_FARM_CONFIG = configFile;
  const quiet = console.error;
  console.error = () => {};
  const busy = await acquireBuildLock(dir, { pollMs: 20, launcher: LAUNCHER_VERSION }); // the GPU lock is busy the whole time: an editor job never waits for it
  try {
    const command = ['Unity.exe', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows', '-buildTarget', 'StandaloneWindows64', '--', '--out', 'Builds/win64'];
    const started = Date.now();
    assert.equal(await gpuRun(command, { root, options: { lane: 'u0' } }), 0);
    assert.ok(Date.now() - started < 20_000);
    const recordDir = join(root, 'test-results', 'gpu-farm');
    const [recordFile] = execFileSync('git', ['-C', root, 'ls-files', '--others', '--ignored', '--exclude-standard', 'test-results/gpu-farm'], { windowsHide: true, encoding: 'utf8' })
      .split('\n').filter(name => name.endsWith('.json'));
    const record = JSON.parse(readFileSync(join(root, recordFile), 'utf8'));
    assert.ok(recordFile.startsWith('test-results/gpu-farm/'), recordDir);
    assert.equal(record.kind, 'unity-editor');
    assert.equal(record.exitCode, 0);
    const [run] = record.unity;
    const ran = JSON.parse(readFileSync(join(root, run.record), 'utf8'));
    assert.deepEqual(ran.argv, ['--lane=u0', `--job=${record.job}`, '--', '-executeMethod', 'OpenCity.EditorTools.Ci.BuildWindows', '-buildTarget', 'StandaloneWindows64',
      '--', '--out', 'Builds/win64']);
    assert.equal(ran.lockRoot, null, 'unity-run gets no per-lane lock root');
    assert.equal(run.build.backend, 'IL2CPP');
    assert.equal(run.build.uploaded, true);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].sha, run.build.sha256);
    assert.equal(uploads[0].body, `PK player ${record.job}`);
    const artifact = JSON.parse(readFileSync(join(root, 'test-results', 'unity-run', `${record.job}.artifact.json`), 'utf8'));
    assert.equal(artifact.platform, 'win64');
    assert.equal(artifact.name, 'win64-0123456789.zip');
  } finally {
    busy();
    console.error = quiet;
    server.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no visible windows: a step asking for a window needs OPENCITY_ALLOW_VISIBLE=1; every other Windows step goes on a private desktop', async () => {
  assert.equal(visibleStep(['C:/x/OpenCity.exe', '--', '--smoke', '--windowed']), true);
  assert.equal(visibleStep(['C:/x/OpenCity.exe', '-screen-width', '2560']), true, 'a raw player (no --offscreen) opens a window');
  assert.equal(visibleStep(['C:/x/OpenCity.exe', '--', '--smoke', '--offscreen']), false);
  assert.equal(visibleStep(['node', 'scripts/opencity-gpu-bench.mjs', '--headed']), true);
  assert.equal(visibleStep(['node', 'scripts/opencity-smoke.mjs']), false);
  const bench = [['node', 'scripts/opencity-gpu-bench.mjs', '--headed']];
  assert.match(visibleProblem(bench, { platform: 'win32', env: {} }), /OPENCITY_ALLOW_VISIBLE=1/);
  assert.equal(visibleProblem(bench, { platform: 'win32', env: { OPENCITY_ALLOW_VISIBLE: '1' } }), null);
  assert.equal(visibleProblem(bench, { platform: 'linux', env: {} }), null, 'Linux runners run steps as given');
  assert.match(visibleProblem([['node', 'scripts/x.mjs']], { platform: 'win32', env: { OPENCITY_PRIVATE_DESKTOP: '0' } }), /OPENCITY_ALLOW_VISIBLE=1/);
  // A refused job starts nothing at all, not even its harmless first step.
  const calls = [];
  const spawnImpl = (cmd, args, options) => { calls.push(cmd); const child = new EventEmitter(); setImmediate(() => child.emit('exit', 0, null)); return child; };
  const logged = [];
  assert.equal(await runHiddenSteps([['node', 'scripts/a.mjs'], bench[0]], { spawnImpl, platform: 'win32', env: {}, log: m => logged.push(m) }), 2);
  assert.deepEqual(calls, []);
  assert.match(logged.join('\n'), /ERROR: refused/);
  // With the opt-in it runs, the visible step shown (not SW_HIDE) after a loud banner.
  const seen = [];
  const spawn2 = (cmd, args, options) => { seen.push([cmd, options.windowsHide]); const child = new EventEmitter(); setImmediate(() => child.emit('exit', 0, null)); return child; };
  const loud = [];
  assert.equal(await runHiddenSteps([['node', 'scripts/a.mjs'], bench[0]], { spawnImpl: spawn2, platform: 'win32', env: { OPENCITY_ALLOW_VISIBLE: '1' }, log: m => loud.push(m) }), 0);
  assert.deepEqual(seen, [['powershell.exe', true], ['node', false]]);
  assert.match(loud.join('\n'), /WINDOWS ON THE USER'S DESKTOP/);
  // npx / npm are .cmd files CreateProcess cannot start: they go through cmd.exe, on the private desktop too.
  assert.deepEqual(JSON.parse(privateDesktopLaunch(['npx', 'vite', 'build'])[2].OPENCITY_DESKTOP_ARGV), ['cmd.exe', '/d', '/c', 'npx', 'vite', 'build']);
  assert.deepEqual(JSON.parse(privateDesktopLaunch(['node', 'scripts/x.mjs'])[2].OPENCITY_DESKTOP_ARGV), ['node', 'scripts/x.mjs']);
  assert.deepEqual(JSON.parse(privateDesktopLaunch(['node', 'x.mjs', '>', 'o.txt'])[2].OPENCITY_DESKTOP_ARGV)[0], 'cmd.exe', 'redirections need a shell');
});

test('no visible windows: Chrome on Windows needs a private desktop, a farm job or the visible opt-in', () => {
  assert.match(desktopProblem({}, 'win32'), /gpu-run/);
  assert.equal(desktopProblem({ OPENCITY_DESKTOP: 'OpenCitySmoke-1' }, 'win32'), null);
  assert.equal(desktopProblem({ OPENCITY_FARM_JOB: 'j1' }, 'win32'), null);
  assert.equal(desktopProblem({ OPENCITY_ALLOW_VISIBLE: '1' }, 'win32'), null);
  assert.equal(desktopProblem({}, 'linux'), null);
  const ps1 = readFileSync(PRIVATE_DESKTOP_SCRIPT, 'utf8');
  assert.match(ps1, /Environment\.SetEnvironmentVariable\("OPENCITY_DESKTOP", name\);/, 'the private desktop names itself to what it starts');
});

test('launcher version: a stale checkout, origin/master, broker or local runner ahead of this code refuses the job', () => {
  assert.equal(versionIn(`// x\nexport const LAUNCHER_VERSION = 7;\n`), 7);
  assert.equal(versionIn('nothing'), 0);
  const dir = mkdtempSync(join(tmpdir(), 'launcher-version-'));
  try {
    assert.equal(checkoutVersion(dir), 0, 'no launcher at all');
    mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true });
    writeFileSync(join(dir, 'scripts', 'lib', 'private-desktop.ps1'), '');
    assert.equal(checkoutVersion(dir), 1, 'the private-desktop launcher before the marker');
    writeFileSync(join(dir, 'scripts', 'lib', 'launcher-version.mjs'), 'export const LAUNCHER_VERSION = 9;\n');
    assert.equal(checkoutVersion(dir), 9);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const mine = LAUNCHER_VERSION;
  assert.deepEqual(launcherProblems({ mine, rootVersion: mine, origin: mine, brokerKnown: true, broker: mine }), { refuse: [], warn: [] });
  assert.match(launcherProblems({ mine, root: 'C:/old', rootVersion: 1 }).refuse[0], /C:\/old.*pull/);
  assert.match(launcherProblems({ mine, rootVersion: mine + 1 }).refuse[0], /newer than/);
  assert.match(launcherProblems({ mine, origin: mine + 1 }).refuse[0], /origin\/master has launcher/);
  assert.match(launcherProblems({ mine, brokerKnown: true, broker: mine + 1 }).refuse[0], /broker runs launcher/);
  assert.equal(launcherProblems({ mine, brokerKnown: true, broker: 0 }).refuse.length, 0, 'an older broker only warns');
  assert.match(launcherProblems({ mine, brokerKnown: true, broker: 0 }).warn[0], /redeploy/);
  assert.match(launcherProblems({ mine, runners: [{ machine: 'ME', launcherVersion: mine + 1 }] }).refuse[0], /runner ME/);
  assert.equal(launcherProblems({ mine, origin: null, rootVersion: null }).refuse.length, 0, 'unknown values are skipped');
  // This checkout against itself and its own origin/master: never refused.
  const here = fileURLToPath(new URL('../', import.meta.url));
  assert.equal(checkLauncher({ here, root: here, log: () => {} }), null);
  assert.match(checkLauncher({ here, health: { launcherVersion: mine + 1, runners: [] }, log: () => {} }), /REFUSED \(stale launcher/);
});

test('broker and runner report their launcher version (gpu-run compares them with its own)', () => {
  const broker = readFileSync(fileURLToPath(new URL('../scripts/gpu-farm/broker.mjs', import.meta.url)), 'utf8');
  assert.match(broker, /launcherVersion: LAUNCHER_VERSION, minClientLauncher: MIN_CLIENT_LAUNCHER, minRunnerLauncher: MIN_RUNNER_LAUNCHER, runners: queue\.liveRunners\(\)/);
  const runner = readFileSync(fileURLToPath(new URL('../scripts/gpu-farm/runner.mjs', import.meta.url)), 'utf8');
  assert.match(runner, /browser: config\.browser !== false, launcherVersion: LAUNCHER_VERSION, privateDesktop,/);
  // Stage 2 watches scripts/gpu-farm, the private-desktop script and the closure of the runner's and supervisor's imports
  // (that covers hidden-steps.mjs, launcher-version.mjs, vendor-dirs.mjs, ...), so a runner updates itself when they change.
  assert.match(runner, /'scripts\/gpu-farm', 'scripts\/lib\/private-desktop\.ps1', \.\.\.moduleClosure\(repo,/, 'a runner updates itself when they change');
});

test('launcher v3: a headed / windowed farm job goes only to a runner with a private desktop; jobs keep the client version', () => {
  const queue = new JobQueue({ now: () => 1000 });
  const headed = queue.add(job({ id: 'headed', steps: [['node', 'scripts/opencity-gpu-bench.mjs', '--headed']] }));
  assert.equal(headed.visible, true);
  assert.equal(headed.launcherVersion, LAUNCHER_VERSION);
  const plain = queue.add(job({ id: 'plain', ref: 'gpu/lane/j2' }));
  assert.equal(plain.visible, false);
  const artifact = { sha256: 'd'.repeat(64), platform: 'win64', name: 'w.zip', bytes: 1 };
  const windowed = queue.add({ ref: 'gpu/u0/w', sha, repo: 'opencityunity', steps: [['OpenCity.exe', '--', '--smoke', '--windowed']], artifact, launcherVersion: LAUNCHER_VERSION });
  assert.equal(windowed.visible, true);
  const mint = { machine: 'Mint', gpu: 'AMD', unityPlayer: 'win64' };
  assert.equal(queue.claim(mint).id, 'plain', 'a runner without a private desktop skips the headed and windowed jobs');
  assert.equal(queue.claim(mint), null);
  const big = { machine: 'Big', gpu: 'NVIDIA GeForce RTX 5090', unityPlayer: 'win64', privateDesktop: true };
  assert.equal(queue.claim(big).id, 'headed');
  assert.equal(queue.claim(big).id, windowed.id);
  assert.equal(visibleFarmJob([{ kind: 'node', argv: ['scripts/x.mjs', '--headed'] }]), true);
  assert.equal(visibleFarmJob([{ kind: 'node', argv: ['scripts/headed.mjs'] }]), false, 'the script name is not a flag');
  assert.equal(visibleFarmJob([{ kind: 'unity-player', argv: ['--', '--smoke', '--offscreen'] }]), false);
  assert.equal(clientProblem(undefined) !== null && clientProblem(LAUNCHER_VERSION) === null, true);
  assert.equal(runnerProblem(1) !== null && runnerProblem(2) === null, true);
  // The runner: version check before anything starts, visible steps on its private desktop, privateDesktop on claims.
  const runner = readFileSync(fileURLToPath(new URL('../scripts/gpu-farm/runner.mjs', import.meta.url)), 'utf8');
  assert.match(runner, /const stale = clientProblem\(job\.launcherVersion\);/);
  assert.match(runner, /visibleFarmStep\(step\) && privateDesktop \? privateDesktopLaunch\(\[node, \.\.\.step\.argv\]\)/);
  // gpu-run sends its version with every job and local record.
  const client = readFileSync(fileURLToPath(new URL('../scripts/gpu-run.mjs', import.meta.url)), 'utf8');
  assert.equal((client.match(/launcherVersion: LAUNCHER_VERSION/g) ?? []).length, 2);
});

test('launcher v3: opencity-gpu-bench --headed refuses the user desktop; farm headed needs the runner private desktop', () => {
  assert.match(headedProblem({}), /OPENCITY_ALLOW_VISIBLE=1/);
  assert.equal(headedProblem({ OPENCITY_ALLOW_VISIBLE: '1' }), null);
  assert.equal(headedProblem({ OPENCITY_DESKTOP: 'OpenCitySmoke-1' }), null);
  assert.match(headedProblem({ OPENCITY_FARM_JOB: 'j1', OPENCITY_ALLOW_VISIBLE: '1' }), /private desktop/, 'the client opt-in does not travel to a runner');
  assert.equal(headedProblem({ OPENCITY_FARM_JOB: 'j1', OPENCITY_DESKTOP: 'OpenCitySmoke-2' }), null);
  const run = spawnSync(process.execPath, ['scripts/opencity-gpu-bench.mjs', '--headed'], { windowsHide: true, encoding: 'utf8',
    env: { ...process.env, OPENCITY_DESKTOP: '', OPENCITY_FARM_JOB: '', OPENCITY_ALLOW_VISIBLE: '' }, timeout: 60_000 });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /REFUSED \(nothing was started\)/);
});

test('launcher v3: gpu-run refuses an OpenCityUnity checkout whose unity-run has no private desktop', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-ocu-'));
  try {
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(join(dir, 'tools', 'unity-run.mjs'), 'spawn(exe, args, { windowsHide: true })\n');
    assert.match(unityRunProblem(dir, { platform: 'win32' }), /rebase it on origin\/main/);
    assert.equal(unityRunProblem(dir, { platform: 'linux' }), null);
    writeFileSync(join(dir, 'tools', 'private-desktop.ps1'), '#\n');
    writeFileSync(join(dir, 'tools', 'unity-run.mjs'), "join(here, 'private-desktop.ps1')\n");
    assert.equal(unityRunProblem(dir, { platform: 'win32', marker: () => ({ version: 1, source: 'git', problem: null }) }), null);
    // Not a git checkout: origin/main's marker cannot be read and nothing is cached, so it fails closed.
    assert.match(unityRunProblem(dir, { platform: 'win32' }), /cannot tell whether origin\/main .* Nothing was started; retry/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('launcher checks fail closed: one git read of the origin marker, a 30 min cache bound, exact reads without git, newest seen across clones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-lv-'));
  const cacheFile = join(dir, 'cache.json');
  const slow = () => { const error = new Error('spawnSync git ETIMEDOUT'); error.code = 'ETIMEDOUT'; throw error; };
  const commit = (sha, seconds) => ({ sha, type: 'commit', text: `tree x\nauthor a <a> ${seconds} +0100\ncommitter c <c> ${seconds} +0100\n\nmsg\n` });
  const blob = n => ({ sha: 'f'.repeat(40), type: 'blob', text: `export const LAUNCHER_VERSION = ${n};\n` });
  const fine = (n, sha = 'a'.repeat(40), seconds = 1000) => (root, specs) => { assert.equal(specs.length, 2, 'one batch: the ref and the file'); return [commit(sha, seconds), blob(n)]; };
  const t0 = Date.now();
  const options = extra => ({ cacheFile, refSha: () => null, repo: null, now: t0, ...extra });
  try {
    const none = originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: slow }));
    assert.equal(none.source, 'unknown', 'nothing cached yet');
    assert.match(none.problem, /took longer than 4 s to read origin\/master.*, and no earlier read/);
    assert.deepEqual(originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: fine(7) })), { version: 7, source: 'git', problem: null, latest: null });
    const cached = originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: slow, now: t0 + 29 * 60_000 }));
    assert.deepEqual([cached.version, cached.source], [7, 'cache']);
    assert.match(cached.problem, /29 min ago, v7/);
    // Bounded: older than 30 min, the cache no longer stands in (a stale cache once passed while origin had moved).
    const old = originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: slow, now: t0 + 31 * 60_000 }));
    assert.deepEqual([old.version, old.source], [null, 'unknown']);
    assert.match(old.problem, /\(v7\) is 31 min old, more than 30 min/);
    assert.equal(originMarker(dir, 'origin/main', LAUNCHER_FILE, options({ read: slow })).source, 'unknown', 'the cache is per ref');
    assert.deepEqual(originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: () => [commit('b'.repeat(40), 1), null] })),
      { version: 0, source: 'absent', problem: null, latest: null });
    assert.match(originMarker(dir, 'origin/x', LAUNCHER_FILE, options({ read: () => [null, null] })).problem, /there is no origin\/x/);
    // The ref still names the commit read last: exact at any age, no git process at all.
    originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: fine(5, 'c'.repeat(40)) }));
    const exact = originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: () => assert.fail('no git expected'), refSha: () => 'c'.repeat(40), now: t0 + 86400_000 }));
    assert.deepEqual([exact.version, exact.source], [5, 'exact']);
    assert.equal(originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: slow, refSha: () => 'd'.repeat(40), now: t0 + 86400_000 })).source, 'unknown', 'moved on, git slow, cache too old');
    // Newest seen: another clone of the same repo read a newer origin/master; this clone's older one does not replace it.
    const other = join(dir, 'other');
    mkdirSync(other);
    const repo = 'kblood/opencity';
    originMarker(other, 'origin/master', LAUNCHER_FILE, options({ read: fine(LAUNCHER_VERSION + 1, 'e'.repeat(40), 5000), repo }));
    const behind = originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: fine(LAUNCHER_VERSION, '1'.repeat(40), 2000), repo }));
    assert.equal(behind.version, LAUNCHER_VERSION);
    assert.equal(behind.latest.version, LAUNCHER_VERSION + 1);
    const here = fileURLToPath(new URL('../', import.meta.url));
    assert.match(checkLauncher({ here, log: () => {}, marker: behind }), /REFUSED .*origin\/master had launcher v\d+ at eeeeeeeeee.*git fetch first/);
    const revert = originMarker(dir, 'origin/master', LAUNCHER_FILE, options({ read: fine(LAUNCHER_VERSION, '2'.repeat(40), 9000), repo }));
    assert.equal(revert.latest.version, LAUNCHER_VERSION, 'a newer commit with a lower marker (a revert) replaces it');
    // checkLauncher: unknown refuses (nothing starts); a cached version is used (newer than this code: refused as stale).
    const mine = LAUNCHER_VERSION;
    const unknown = () => ({ version: null, source: 'unknown', problem: 'git took longer than 4 s, and no earlier read is cached' });
    assert.match(checkLauncher({ here, log: () => {}, marker: unknown }), /REFUSED \(stale launcher, nothing was started\): cannot tell whether origin\/master .* retry in a minute/);
    const warnings = [];
    assert.equal(checkLauncher({ here, log: message => warnings.push(message), marker: () => ({ version: mine, source: 'cache', problem: 'slow; using v' }) }), null);
    assert.match(warnings[0], /warning: slow/);
    assert.match(checkLauncher({ here, log: () => {}, marker: () => ({ version: mine + 1, source: 'cache', problem: 'slow' }) }), /origin\/master has launcher/);
    assert.match(launcherProblems({ mine, originUnknown: 'x' }).refuse[0], /cannot tell/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('launcher marker: a real repo is read with one git process, then from the ref alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-lvr-'));
  const cacheFile = join(dir, 'cache.json');
  const git = args => execFileSync('git', ['-C', dir, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(['init', '--quiet']);
    mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true });
    writeFileSync(join(dir, LAUNCHER_FILE), 'export const LAUNCHER_VERSION = 9;\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'x']);
    git(['update-ref', 'refs/remotes/origin/master', 'HEAD']);
    const first = originMarker(dir, 'origin/master', LAUNCHER_FILE, { cacheFile });
    assert.deepEqual([first.version, first.source], [9, 'git']);
    const second = originMarker(dir, 'origin/master', LAUNCHER_FILE, { cacheFile, read: () => assert.fail('no git expected') });
    assert.deepEqual([second.version, second.source], [9, 'exact']);
    git(['pack-refs', '--all']);
    assert.equal(originMarker(dir, 'origin/master', LAUNCHER_FILE, { cacheFile, read: () => assert.fail('no git expected') }).source, 'exact', 'packed refs too');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('launcher v4: gpu-run refuses an OpenCityUnity checkout whose editor launcher marker is older than its origin/main', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-ocu-'));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore', windowsHide: true });
  try {
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(join(dir, 'tools', 'private-desktop.ps1'), '#\n');
    writeFileSync(join(dir, 'tools', 'unity-run.mjs'), "join(here, 'private-desktop.ps1')\n");
    git('init', '--quiet');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'v1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    assert.equal(unityRunProblem(dir, { platform: 'win32' }), null, 'same marker as origin/main');
    writeFileSync(join(dir, 'tools', 'launcher-version.mjs'), 'export const LAUNCHER_VERSION = 2;\n');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'v2');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '--quiet', 'HEAD~1');
    assert.match(unityRunProblem(dir, { platform: 'win32' }), /rebase it on origin\/main/, 'origin/main has a newer marker');
    git('checkout', '--quiet', '-');
    assert.equal(unityRunProblem(dir, { platform: 'win32' }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('main-ff: the OpenCityUnity main checkout sits next to the OpenCity one unless configured, and must exist', async () => {
  const git = async (root, args) => (args.includes('--git-common-dir') ? 'C:/x/OpenCity/.git' : '.git');
  const configured = await unityMainCheckout('C:/x/OpenCity/test-results/w', { configured: 'D:/u/OpenCityUnity', git, exists: () => true });
  assert.equal(configured.split(String.fromCharCode(92)).join('/'), 'D:/u/OpenCityUnity');
  assert.equal(await unityMainCheckout('C:/x/OpenCity', { configured: 'D:/u/none', git, exists: () => false }), null);
});

test('main-ff: the shared main checkout only fast-forwards, on master, with a clean tree, never with local commits', async () => {
  const calls = [];
  const fake = state => async (root, args) => {
    calls.push(args.join(' '));
    const key = args[0];
    if (key === 'rev-parse' && args[1] === '--git-dir') return '.git';
    if (key === 'branch') return state.branch;
    if (key === 'status') return state.dirty;
    if (key === 'fetch') return '';
    if (key === 'rev-parse') return args[1] === 'HEAD' ? state.head : state.target;
    if (key === 'merge-base') { if (!state.ancestor) throw new Error('not ancestor'); return ''; }
    if (key === 'merge') return '';
    throw new Error(`unexpected git ${args.join(' ')}`);
  };
  const base = { branch: 'master', dirty: '', head: 'a'.repeat(40), target: 'b'.repeat(40), ancestor: true };
  const no = () => false;
  assert.equal((await fastForwardMain('R', { git: fake(base), exists: no })).action, 'fast-forwarded');
  assert.ok(calls.includes('merge --ff-only --quiet origin/master'));
  assert.ok(!calls.some(call => /reset|stash|checkout/.test(call)), 'never resets, stashes or checks out');
  assert.equal((await fastForwardMain('R', { git: fake({ ...base, branch: 'lane/x' }), exists: no })).action, 'skipped');
  assert.match((await fastForwardMain('R', { git: fake({ ...base, dirty: ' M a.js' }), exists: no })).reason, /modified or staged/);
  assert.match((await fastForwardMain('R', { git: fake({ ...base, ancestor: false }), exists: no })).reason, /local commits/);
  assert.equal((await fastForwardMain('R', { git: fake({ ...base, target: base.head }), exists: no })).action, 'up-to-date');
  assert.match((await fastForwardMain('R', { git: fake(base), exists: path => path.endsWith('index.lock') })).reason, /in progress/);
  calls.length = 0;
  assert.equal((await fastForwardMain('R', { git: fake(base), exists: no, dryRun: true })).action, 'skipped');
  assert.ok(!calls.some(call => call.startsWith('merge ')), 'a dry run merges nothing');
});

test('desktop-watch: summarize counts only test windows and focus changes inside the window', async () => {
  const { summarize, owner } = await import('../scripts/desktop-watch.mjs');
  const events = [
    { ev: 'start', desktop: 'Default', input: 'Default', intervalMs: 200, epoch: 1_800_000_000_000 },
    { ev: 'fg', t: 1000, pid: 5, name: 'explorer.exe', chain: ['5:explorer.exe'] },
    { ev: 'win', t: 2000, pid: 7, name: 'git.exe', cls: 'ConsoleWindowClass', visible: true, chain: ['7:git.exe', '42:node.exe'] },
    { ev: 'fg', t: 2100, pid: 7, name: 'git.exe', chain: ['7:git.exe', '42:node.exe'] },
    { ev: 'win', t: 9000, pid: 9, name: 'Unity.exe', cls: 'UnityContainerWndClass', visible: false, chain: ['9:Unity.exe'] },
    { ev: 'tick', t: 10000, samples: 50 },
  ];
  assert.equal(owner(events[4]), 'test', 'a Unity program is a test program without any root');
  assert.equal(owner(events[2]), 'other');
  const all = summarize(events, { roots: new Set([42]) });
  assert.equal(all.testWindows, 2);
  assert.equal(all.testForegroundChanges, 1);
  assert.equal(all.otherForegroundChanges, 0, 'the first fg line is the starting foreground, not a change');
  assert.equal(all.initialForeground.name, 'explorer.exe');
  assert.equal(all.ok, false);
  const early = summarize(events, { roots: new Set([42]), from: 1_800_000_000_000, to: 1_800_000_001_500 });
  assert.equal(early.testWindows, 0);
  assert.equal(early.ok, true, 'Unix-ms bounds are taken relative to the start epoch');
});

test('desktop-watch: hook events count, a hidden test window passes, an agent-started console or focus grab fails', async () => {
  const { summarize, owner, AGENT_ANCESTORS } = await import('../scripts/desktop-watch.mjs');
  const ancestors = AGENT_ANCESTORS;
  const events = [
    { ev: 'start', desktop: 'Default', input: 'Default', intervalMs: 200, hooks: true, epoch: 1_800_000_000_000 },
    { ev: 'fg', t: 10, pid: 5, name: 'explorer.exe', chain: ['5:explorer.exe'] },
    // A hidden player window on the user's desktop: counted, but not a failure.
    { ev: 'hookcreate', t: 100, pid: 9, name: 'OpenCity.exe', cls: 'UnityWndClass', visible: false, gone: false, chain: ['9:OpenCity.exe', '42:node.exe'] },
    // Steam taking the focus is someone else's.
    { ev: 'hookfg', t: 200, pid: 11, name: 'steamwebhelper.exe', cls: 'Chrome_WidgetWin_1', visible: true, chain: ['11:steamwebhelper.exe', '10:steam.exe'], tpid: 5, tname: 'explorer.exe', tchain: ['5:explorer.exe'] },
    { ev: 'tick', t: 1000, samples: 5, hookEvents: 2 },
    // A console a node script (an agent's child) opened, shown and then in front.
    { ev: 'hookshow', t: 2000, pid: 77, name: 'git.exe', cls: 'ConsoleWindowClass', visible: true, gone: false, chain: ['77:git.exe', '76:node.exe', '75:claude.exe'], tpid: 0, tname: '', tchain: [] },
    { ev: 'hookfg', t: 2050, pid: 77, name: 'git.exe', cls: 'ConsoleWindowClass', visible: true, chain: ['77:git.exe', '76:node.exe', '75:claude.exe'], tpid: 11, tname: 'steamwebhelper.exe', tchain: ['11:steamwebhelper.exe'] },
    { ev: 'tick', t: 3000, samples: 15, hookEvents: 4 },
  ];
  assert.equal(owner(events[5], new Set(), { ancestors }), 'test', 'a process whose parent chain holds node.exe is ours');
  assert.equal(owner({ ...events[3], chain: ['42:node.exe'] }, new Set(), { ancestors }), 'other', 'node.exe itself in front is not a child');
  assert.equal(owner(events[3], new Set(), { ancestors }), 'other');
  const early = summarize(events, { roots: new Set([42]), ancestors, from: 1_800_000_000_000, to: 1_800_000_001_500 });
  assert.equal(early.hooks, true);
  assert.equal(early.testWindows, 1);
  assert.equal(early.testWindowsVisible, 0);
  assert.equal(early.testForegroundChanges, 0);
  assert.equal(early.otherForegroundChanges, 1, 'Steam is listed, not ours');
  assert.equal(early.ok, true);
  const all = summarize(events, { roots: new Set([42]), ancestors });
  assert.equal(all.hookEvents, 4, 'the count the watcher reports');
  assert.equal(all.testWindowsVisible, 1);
  assert.equal(all.testForegroundChanges, 1);
  assert.equal(all.ok, false);
  assert.equal(summarize(events, { roots: new Set([42]) }).testForegroundChanges, 0, 'without ancestors only roots and test programs count');
});

test('desktop-watch: an orphaned agent shell loop (no agent host left in its chain) is ours; the user Git Bash is not', async () => {
  const { owner, AGENT_ANCESTORS } = await import('../scripts/desktop-watch.mjs');
  const ancestors = AGENT_ANCESTORS;
  const orphanConsole = { ev: 'hookshow', pid: 31, name: 'bash.exe', cls: 'ConsoleWindowClass', visible: true, chain: ['31:bash.exe', '30:bash.exe'] };
  assert.equal(owner(orphanConsole, new Set(), { ancestors }), 'test');
  assert.equal(owner({ ...orphanConsole, name: 'sleep.exe', chain: ['32:sleep.exe', '30:bash.exe', '29:(exited)'] }, new Set(), { ancestors }), 'test');
  assert.equal(owner({ ...orphanConsole, chain: [] }, new Set(), { ancestors }), 'test', 'a shell whose chain is unknown');
  assert.equal(owner({ ...orphanConsole, chain: ['31:bash.exe', '20:mintty.exe', '5:explorer.exe'] }, new Set(), { ancestors }), 'other', 'the user Git Bash');
  assert.equal(owner(orphanConsole, new Set(), { ancestors: [] }), 'other', '--ancestors=none: roots and test programs only');
});

test('launcher v5: a development player is held to 127.0.0.1 (no Windows Firewall prompt), a release player is left alone', () => {
  const dev = ['gfx-enable-gfx-jobs=1', 'player-connection-mode=Listen', 'player-connection-guid=123', 'player-connection-debug=0',
    'player-connection-ip=192.168.50.10', 'player-connection-ip=100.64.0.3', 'wait-for-managed-debugger=0', ''].join('\n');
  assert.match(bootProblem(dev), /listens on every interface, it multicasts its address/);
  const fixed = loopbackOnly(dev);
  assert.equal(bootProblem(fixed), null);
  assert.equal(loopbackOnly(fixed), fixed, 'idempotent');
  assert.doesNotMatch(fixed, /player-connection-ip/);
  for (const line of LOOPBACK_LINES) assert.ok(fixed.includes(line), line);
  assert.match(fixed, /gfx-enable-gfx-jobs=1\nplayer-connection-mode=Listen\nplayer-connection-guid=123\n/, 'other lines are kept, in order');
  assert.match(bootProblem(`${fixed}player-connection-listen-address=0.0.0.0\n`), /listens on 0\.0\.0\.0/);
  assert.match(bootProblem(`${fixed}player-connection-debug=1\n`), /managed debugger/);
  const release = 'gfx-enable-gfx-jobs=1\nscripting-runtime-version=latest\n';
  assert.equal(bootProblem(release), null);
  assert.equal(loopbackOnly(release), release);
  assert.equal(isDevBoot(release), false);
  assert.equal(bootConfigOf('C:/a/win64/OpenCity.exe').replace(/\\/g, '/'), 'C:/a/win64/OpenCity_Data/boot.config');

  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-boot-'));
  try {
    const exe = join(dir, 'OpenCity.exe');
    assert.match(guardPlayer(exe).problem, /cannot tell whether this player listens/, 'no boot.config: refused, not guessed');
    mkdirSync(join(dir, 'OpenCity_Data'));
    writeFileSync(bootConfigOf(exe), dev);
    assert.deepEqual(guardPlayer(exe, { patch: false }), { dev: true, patched: false, problem: bootProblem(dev) });
    assert.deepEqual(guardPlayer(exe), { dev: true, patched: true, problem: null });
    assert.equal(readFileSync(bootConfigOf(exe), 'utf8'), fixed);
    assert.deepEqual(guardPlayer(exe), { dev: true, patched: false, problem: null }, 'already held: nothing to write');
    writeFileSync(bootConfigOf(exe), dev);
    assert.match(guardPlayer(exe, { write: () => { throw new Error('EPERM'); } }).problem, /rewriting .* failed \(EPERM\)/);
    writeFileSync(bootConfigOf(exe), release);
    assert.deepEqual(guardPlayer(exe), { dev: false, patched: false, problem: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }

  assert.equal(playerArgsProblem(['-logFile', 'x.log', '--', '--smoke']), null);
  for (const bad of ['-player-connection-ip=10.0.0.1', '-wait-for-managed-debugger', '--debugger-agent=transport=dt_socket', '-monoProfiler'])
    assert.match(playerArgsProblem(['-logFile', 'x', bad]), /would open the player connection or a debugger/, bad);
});

test('launcher v5: gpu-run --local refuses a player step that would listen on the network; nothing starts', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-net-'));
  try {
    execFileSync('git', ['init', '-q', dir], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://example.invalid/x/OpenCityUnity.git'], { windowsHide: true });
    const build = join(dir, 'build');
    mkdirSync(join(build, 'win64', 'OpenCity_Data'), { recursive: true });
    writeFileSync(join(build, 'win64', 'OpenCity.exe'), 'MZ');
    writeFileSync(join(build, 'win64', 'OpenCity_Data', 'boot.config'), 'player-connection-mode=Listen\nplayer-connection-ip=192.168.50.10\n');
    execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', join(dir, 'b.zip'), '-C', build, 'win64'], { windowsHide: true });
    writeFileSync(join(dir, 'farm.json'), JSON.stringify({ broker: 'http://127.0.0.2:9', spool: join(dir, 'spool') }));
    const env = { ...process.env, OPENCITY_GPU_FARM_CONFIG: join(dir, 'farm.json'), OPENCITY_LOCK_ROOT: dir };
    delete env.OPENCITY_LOCK_HELD;
    const run = step => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/gpu-run.mjs', import.meta.url)), '--local', '--artifact=b.zip', '--', ...step],
      { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    const refused = run(['OpenCity.exe', '-player-connection-ip=192.168.50.10', '-logFile', 'p.log', '--', '--smoke', '--tier=low']);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /player-connection-ip=192\.168\.50\.10/);
    assert.match(refused.stderr, /REFUSED|not allowed/);
    assert.equal(existsSync(join(dir, 'p.log')), false, 'the player never started');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('focus guard round 6: gpu-run guards every local player by path, with or without --artifact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-guard6-'));
  try {
    const dev = ['player-connection-mode=Listen', 'player-connection-ip=192.168.50.10', ''].join('\n');
    const make = (name, boot) => { mkdirSync(join(dir, name, 'Game_Data'), { recursive: true }); writeFileSync(join(dir, name, 'Game.exe'), 'MZ'); if (boot !== null) writeFileSync(join(dir, name, 'Game_Data', 'boot.config'), boot); return join(dir, name, 'Game.exe'); };
    // A development build of any name next to a Unity data folder: held to 127.0.0.1, then allowed.
    const exe = make('dev', dev);
    assert.equal(guardLocalPlayers(['dev/Game.exe', '--', '--smoke'], [dir]), null);
    assert.equal(bootProblem(readFileSync(bootConfigOf(exe), 'utf8')), null);
    assert.match(readFileSync(bootConfigOf(exe), 'utf8'), /player-connection-listen-address=127\.0\.0\.1/);
    // Named like a player, no boot.config readable: refused (not guessed).
    mkdirSync(join(dir, 'x', 'OpenCity_Data'), { recursive: true });
    writeFileSync(join(dir, 'x', 'OpenCity.exe'), 'MZ');
    assert.match(guardLocalPlayers([join(dir, 'x', 'OpenCity.exe')], []), /cannot tell whether this player listens/);
    assert.match(guardLocalPlayers(['OpenCity.exe'], [dir]), /cannot tell/, 'a bare player name that is not here is refused too');
    // A Unity data folder without boot.config is refused; a plain program is not a player.
    make('noboot', null);
    assert.match(guardLocalPlayers(['noboot/Game.exe'], [dir]), /Game\.exe: no .*boot\.config/);
    writeFileSync(join(dir, 'tool.exe'), 'MZ');
    assert.equal(guardLocalPlayers(['tool.exe', 'a'], [dir]), null);
    assert.equal(guardLocalPlayers(['node', 'x.mjs', '&&', 'dev/Game.exe'], [dir]), null, 'every step is looked at');
    assert.match(guardLocalPlayers(['node', 'x.mjs', '&&', 'noboot/Game.exe'], [dir]), /Game\.exe/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(MIN_CLIENT_LAUNCHER, 5);
  assert.match(clientProblem(4), /stale launcher/);
  assert.equal(clientProblem(5), null);
});

test('desktop-watch (launcher v5): a Windows Firewall prompt about one of our programs is ours; an earlier one and the user\'s are not', async () => {
  const { summarize, ourProgram } = await import('../scripts/desktop-watch.mjs');
  const places = ['C:\\Users\\u\\.opencity', 'C:\\Users\\u\\AppData\\Local\\Temp\\claude', 'C:\\Projects'];
  assert.equal(ourProgram('C:\\users\\u\\.opencity\\gpu-farm\\artifacts\\655b\\opencity.exe', places), true);
  assert.equal(ourProgram('D:\\Games\\OpenCity.exe', places), true, 'a Unity player of ours by name');
  assert.equal(ourProgram('C:\\Projects\\OpenCity\\node_modules\\x\\server.exe', places), true);
  assert.equal(ourProgram('C:\\Program Files\\Steam\\steam.exe', places), false);
  const epoch = 1_800_000_000_000;
  const prompt = (t, pid, fw, created, extra = {}) => ({ ev: 'hookfg', t, pid, name: 'rundll32.exe', cls: '#32770', visible: true,
    chain: [`${pid}:rundll32.exe`, '3548:svchost.exe'], fw, fwCreated: created, ...extra });
  const events = [
    { ev: 'start', hooks: true, epoch },
    // Up before the watcher started (an earlier run's): the user clicks it.
    { ev: 'fwprompt', t: 0, pid: 28008, name: 'rundll32.exe', baseline: true, chain: ['28008:rundll32.exe'], fw: 'C:\\users\\u\\.opencity\\gpu-farm\\artifacts\\655b\\opencity.exe', fwCreated: epoch - 3_600_000 },
    prompt(5000, 28008, 'C:\\users\\u\\.opencity\\gpu-farm\\artifacts\\655b\\opencity.exe', epoch - 3_600_000),
    // The user's own program.
    prompt(9000, 500, 'C:\\Program Files\\Steam\\steam.exe', epoch + 8900),
  ];
  const clean = summarize(events, { places });
  assert.equal(clean.ok, true, JSON.stringify(clean.firewall));
  assert.deepEqual([clean.firewallPrompts, clean.firewallPromptsOurs, clean.earlierFirewallPrompts], [2, 0, 1]);
  assert.equal(clean.testForegroundChanges, 0, 'a click on an earlier prompt is not a change made by us now');
  // A new prompt about a player we unpacked: ours, and the run fails.
  const fresh = summarize([...events, prompt(20_000, 600, 'C:\\users\\u\\.opencity\\gpu-farm\\artifacts\\0f8b\\opencity.exe', epoch + 19_900)], { places });
  assert.equal(fresh.ok, false);
  assert.equal(fresh.firewallPromptsOurs, 1);
  assert.equal(fresh.testForegroundChanges, 1);
  // Found by the process scan alone (no window event): still ours.
  const scanned = summarize([...events, { ev: 'fwprompt', t: 30_000, pid: 700, name: 'rundll32.exe', baseline: false, chain: [], fw: 'C:\\Projects\\x\\a.exe', fwCreated: epoch + 25_000 }], { places });
  assert.equal(scanned.ok, false);
  // A program outside our places that one of our processes ran just before the prompt (node.exe under node): ours.
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  // Round 6: any firewall prompt within 120 s after one of our process starts is ours, whatever it names; 121 s is not.
  const chromeStart = { ev: 'hookcreate', t: 50_000, pid: 810, name: 'chrome.exe', visible: false, chain: ['810:chrome.exe', '10:node.exe'] };
  const anyProgram = summarize([...events, chromeStart, prompt(120_000, 901, 'D:/Other/thing.exe', epoch + 169_000)], { places, ancestors: ['node.exe'] });
  assert.equal(anyProgram.firewallPromptsOurs, 1);
  const tooLate = summarize([...events, chromeStart, prompt(180_000, 902, 'D:/Other/thing.exe', epoch + 171_000)], { places, ancestors: ['node.exe'] });
  assert.equal(tooLate.firewallPromptsOurs, 0);
  const after = summarize([...events, { ev: 'hookcreate', t: 40_000, pid: 800, name: 'node.exe', visible: false, chain: ['800:node.exe', '10:node.exe'] },
    prompt(41_000, 900, node, epoch + 40_500)], { places, ancestors: ['node.exe'] });
  assert.equal(after.firewallPromptsOurs, 1);
  assert.equal(after.ok, false);
});

test('focus guard round 7: a player started any way but by name is still held to loopback (PATHEXT, cmd /c, powershell, node -e, .bat, renamed)', async () => {
  const { guardStepFolders, checkPlayers, playerBootOf, bootsIn, stepBoots, expandVars, pathTokens, resolveToken } = await import('../scripts/lib/player-network.mjs');
  const { runHiddenSteps } = await import('../scripts/lib/hidden-steps.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-guard7-'));
  try {
    const dev = ['player-connection-mode=Listen', 'player-connection-ip=192.168.50.10', ''].join('\n');
    const make = (name, boot = dev, exeName = 'Game') => {
      mkdirSync(join(dir, name, `${exeName}_Data`), { recursive: true });
      writeFileSync(join(dir, name, `${exeName}.exe`), 'MZ');
      writeFileSync(join(dir, name, `${exeName}_Data`, 'boot.config'), boot);
      return join(dir, name, `${exeName}_Data`, 'boot.config');
    };
    const loop = file => bootProblem(readFileSync(file, 'utf8')) === null;
    // 1. extensionless program: cmd appends .exe (PATHEXT)
    const a = make('a', dev, 'OpenCity');
    const logged = [];
    assert.equal(resolveToken('a/OpenCity', [dir], { env: { PATHEXT: '.COM;.EXE' } }).some(path => path.toLowerCase().endsWith('opencity.exe')), true);
    assert.equal(guardLocalPlayers([join(dir, 'a', 'OpenCity'), '--', '--smoke'], [dir], { log: message => logged.push(message) }), null);
    assert.equal(loop(a), true, 'rewritten');
    assert.match(logged.join('\n'), /rewritten to 127\.0\.0\.1/, 'and logged');
    // 2. cmd /c <exe>, cmd /c start, powershell -c "& exe", node -e spawn, a renamed player
    const wrappers = [['cmd', '/c', 'b/Game.exe'], ['cmd', '/c', 'start', '', 'b/Game'], ['powershell', '-c', '& "b/Game.exe" --smoke'],
      ['node', '-e', "require('child_process').spawn('b/Game.exe')"]];
    for (const [index, step] of wrappers.entries()) {
      const file = make('b', dev);
      assert.equal(guardLocalPlayers(step, [dir]), null, `wrapper ${index}`);
      assert.equal(loop(file), true, `wrapper ${index} rewritten`);
    }
    const renamed = make('r', dev, 'Totally Not A Player');
    guardLocalPlayers(['cmd', '/c', 'r/Totally Not A Player.exe'], [dir]);
    assert.equal(loop(renamed), true, 'a renamed player');
    // 3. a .bat that names the player
    const c = make('c');
    writeFileSync(join(dir, 'go.bat'), '@echo off\r\nstart "" c\\Game.exe --smoke\r\n');
    assert.equal(guardLocalPlayers(['cmd', '/c', 'go.bat'], [dir]), null);
    assert.equal(loop(c), true, 'a .bat');
    // a folder that cannot be made safe is refused; a release build is left alone
    const stuck = make('s');
    assert.match(guardLocalPlayers(['cmd', '/c', 's/Game.exe'], [dir], { folders: (steps, dirs, o) => guardStepFolders(steps, dirs, { ...o, guard: file => ({ patched: false, problem: `${file} read-only` }) }) }), /read-only/);
    const release = make('rel', 'gfx-enable-native-jobs=1\n');
    assert.equal(guardLocalPlayers(['cmd', '/c', 'rel/Game.exe'], [dir]), null);
    assert.equal(readFileSync(release, 'utf8'), 'gfx-enable-native-jobs=1\n');
    assert.equal(bootsIn(join(dir, 'a')).length, 1);
    // arguments: a renamed player's -player-connection-* is refused in any step, also inside a -c string
    assert.match(playerArgsProblem(['-c', '& x.exe -player-connection-ip=1.2.3.4']), /player-connection-ip/);
    assert.equal(playerArgsProblem(['--smoke', '--tier=low']), null);
    // hidden-steps: the same guard runs before each step (every local launcher), and refuses what cannot be made safe
    const logs = [];
    let started = 0;
    const spawnImpl = () => { started++; const child = new EventEmitter(); child.pid = 4242; setImmediate(() => child.emit('exit', 0, null)); return child; };
    const bad = make('h');
    assert.equal(await runHiddenSteps([['cmd', '/c', 'h/Game.exe']], { spawnImpl, platform: 'linux', env: {}, log: m => logs.push(m), dirs: [dir], watchEveryMs: 0,
      guardFolders: (steps, dirs, o) => guardStepFolders(steps, dirs, { ...o, guard: file => ({ patched: false, problem: `${file} read-only` }) }) }), 2);
    assert.equal(started, 0, 'refused before it started');
    assert.equal(await runHiddenSteps([['cmd', '/c', 'h/Game.exe']], { spawnImpl, platform: 'linux', env: {}, log: m => logs.push(m), dirs: [dir], watchEveryMs: 0 }), 0);
    assert.equal(loop(bad), true);
    assert.match(logs.join('\n'), /rewritten to 127\.0\.0\.1/);
    // the process watch: a descendant Unity player with a non-loopback boot.config is stopped (and rewritten); neighbours are not
    const w = make('w');
    const exe = join(dir, 'w', 'Game.exe');
    assert.equal(playerBootOf(exe), w);
    const procs = [{ pid: 10, ppid: 1, started: 1000, exe: 'node' }, { pid: 11, ppid: 10, started: 2000, exe: exe }, { pid: 12, ppid: 10, started: 2000, exe: 'C:/x/chrome.exe' },
      { pid: 13, ppid: 1, started: 2000, exe }];
    const stopped = [];
    const offenders = await checkPlayers(10, 1000, { list: () => procs, stop: pid => stopped.push(pid) });
    assert.deepEqual(stopped, [11], 'only the step\'s own descendant, only the player');
    assert.equal(offenders.length, 1);
    assert.equal(loop(w), true);
    assert.deepEqual(await checkPlayers(10, 1000, { list: () => procs, stop: pid => stopped.push(pid) }), [], 'safe now');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('focus guard round 8: the pre-start scan is narrow (no URL, //, roots, repo or test-results scans), expands variables, and a stranger never refuses a step', async () => {
  const { guardStepFolders, stepBoots, bootsIn, expandVars, pathTokens } = await import('../scripts/lib/player-network.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'gpu-farm-guard8-'));
  try {
    const dev = 'player-connection-mode=Listen\nplayer-connection-ip=192.168.50.10\n';
    const make = (name, exeName = 'Game', boot = dev) => {
      mkdirSync(join(dir, name, `${exeName}_Data`), { recursive: true });
      writeFileSync(join(dir, name, `${exeName}.exe`), 'MZ');
      writeFileSync(join(dir, name, `${exeName}_Data`, 'boot.config'), boot);
      return join(dir, name, `${exeName}_Data`, 'boot.config');
    };
    const stranger = make('test-results/other-lane/player');   // another lane's player under a broad folder
    const repoPlayer = make('repo/build');                      // a player below a repository root
    mkdirSync(join(dir, 'repo', '.git'), { recursive: true });
    mkdirSync(join(dir, 'repo', 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'repo', 'scripts', 'x.mjs'), '// node script');
    const reached = steps => stepBoots(steps, [join(dir, 'repo')], { env: { PATHEXT: '.EXE;.BAT' } });
    // an ordinary node / repo-script step, URLs, '//' and a bare slash reach nothing (and so rewrite nothing and refuse nothing)
    assert.deepEqual(reached([['node', 'scripts/x.mjs', '--url=http://localhost:5173//x', '//', '/', '.', '..', 'C:/', dir]]), []);
    assert.deepEqual(reached([['node', '-e', 'require("fs").readdirSync("//")']]), []);
    assert.deepEqual(reached([['cmd', '/c', 'echo', '//', join(dir, 'test-results')]]), []);
    assert.deepEqual(bootsIn(join(dir, 'test-results')), [], 'test-results/ is never a player folder');
    assert.deepEqual(bootsIn(join(dir, 'repo')), [], 'a repo root is never a player folder');
    assert.deepEqual(stepBoots([['cmd', '/c', 'echo']], [dir], { budgetMs: 200 }), []);
    // what a step names is reached: an executable (PATHEXT), a player folder, a quoted path with spaces inside -c / -e, a variable
    const spaced = make('with space/Player One', 'Game');
    assert.deepEqual(reached([['cmd', '/c', 'build/Game']]), [repoPlayer], 'extensionless, PATHEXT');
    assert.deepEqual(reached([['cmd', '/c', 'start', '', 'build']]), [repoPlayer], 'a player folder passed as a path');
    assert.deepEqual(reached([['powershell', '-c', `& "${join(dir, 'with space', 'Player One', 'Game.exe')}" --smoke`]]), [spaced], 'quoted path with spaces');
    assert.deepEqual(reached([['node', '-e', `spawn('${join(dir, 'with space', 'Player One', 'Game.exe').replaceAll(sep, '/')}')`]]), [spaced], 'node -e with a player');
    const env = { PATHEXT: '.EXE', OC_PLAYER: join(dir, 'repo', 'build'), Other: dir };
    assert.deepEqual(stepBoots([['cmd', '/c', '%OC_PLAYER%/Game.exe']], [dir], { env }), [repoPlayer], '%VAR%');
    assert.deepEqual(stepBoots([['powershell', '-c', '& "$env:OC_PLAYER/Game.exe"']], [dir], { env }), [repoPlayer], '$env:VAR');
    assert.equal(expandVars('%oc_player%/x $env:OTHER ${env:Other} %NOPE%', env), [env.OC_PLAYER + '/x', dir, dir, '%NOPE%'].join(' '), 'case-insensitive, unknown stays');
    assert.equal(pathTokens('see http://a.b/c and //x/y and "C:/Program Files/z/OpenCity.exe"').slice(1).some(token => /http:|^\/\//.test(token)), false);
    assert.equal(pathTokens('& "C:/Program Files/z/OpenCity.exe" --smoke').includes('C:/Program Files/z/OpenCity.exe'), true);
    // a failed rewrite refuses only a player the step names; the stranger's boot.config is never touched
    const touched = [];
    const failing = file => { touched.push(file); return { patched: false, problem: 'read-only' }; };
    assert.deepEqual(guardStepFolders([['node', 'scripts/x.mjs']], [join(dir, 'repo')], { guard: failing }), { rewrites: [], problems: [] });
    assert.deepEqual(touched, []);
    assert.equal(guardStepFolders([['cmd', '/c', 'build/Game.exe']], [join(dir, 'repo')], { guard: failing }).problems.length, 1);
    assert.deepEqual(touched, [repoPlayer]);
    assert.equal(readFileSync(stranger, 'utf8'), dev, 'other lanes\' players are not rewritten');
    // a scan that throws is logged, never a refusal
    const logs = [];
    assert.deepEqual(guardStepFolders([['cmd', '/c', 'x']], [dir], { log: m => logs.push(m), stat: () => { throw new Error('boom'); }, guard: failing }).problems, []);
    // the time budget bounds a step's scan
    const started = Date.now();
    stepBoots([['cmd', '/c', ...Array.from({ length: 300 }, (_, i) => `nothing${i}/x.exe`)]], [dir], { budgetMs: 20, stat: () => { const end = Date.now() + 5; while (Date.now() < end); return null; } });
    assert.ok(Date.now() - started < 400, 'budget respected');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
