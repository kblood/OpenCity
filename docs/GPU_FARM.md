# GPU farm (R3)

Every lane runs its real-GPU smokes and benches through one build lock on one PC. The farm adds GPUs on the user's
other machines behind the same interface. A lane runs a command with `scripts/gpu-run.mjs` (or keeps using
`with-build-lock.mjs` with `OPENCITY_GPU_FARM=1`). The command runs on the first free GPU, this PC included. The
client blocks, streams the log and exits with the command's exit code. Results land in the lane's own checkout under
the same `test-results/...` paths.

## For lanes

**No windows on the user's desktop.** Never start OpenCity.exe, Chrome or Blender yourself: run them through `gpu-run.mjs` from your own up-to-date worktree (it refuses a stale one, exit 2; so do the broker and runners since launcher v3); GUI jobs go to a farm runner first, and run on this PC only on a private desktop (`--local`), never on the user's screen.
A visible window (`--windowed`, `--headed`, `OPENCITY_PRIVATE_DESKTOP=0`) needs `OPENCITY_ALLOW_VISIBLE=1` and prints a loud warning; the Unity editor runs only through `tools/unity-run.mjs` (always `-batchmode -nographics`).

**No long-lived shell loops.** Do not leave a loop or a detached job behind in a Git Bash shell: no
`until ...; do sleep N; done`, no `cmd &`, `nohup`, `setsid` or `disown` that outlives the command you ran. To wait for
something, use your agent's own tracked background task (Claude Code `run_in_background` or Monitor, a Codex background
task) or a node script, and stop it before you finish. A shell loop outlives the agent session that started it, and
once its agent is gone it has no console left: every `sleep`, `grep` or subshell it starts then gets a new console
window, which flashes on the user's desktop and takes the focus (focus-guard round 4: a loop orphaned at 07:49 still
forked `sleep 20` ten hours later). A watchdog ends such loops on this PC (`scripts/orphan-shells.mjs`, below)
15 min after their agent is gone (swept every 5 min since launcher v5).

**Nothing you start may listen on the network (launcher v5).** A process that opens a socket on a non-loopback
interface makes Windows Firewall show an "allow access" prompt on the user's desktop, which takes the focus, once per new
program path (2026-12-11: two prompts, each naming a development OpenCity.exe under
`~/.opencity/gpu-farm/artifacts/<sha256>/`, whose player connection listened on every interface). The firewall is the
user's to change, never ours. So servers bind `127.0.0.1` (tests/loopback-servers.test.js checks every server in
`scripts/` and `tools/`; `npm run dev` binds 127.0.0.1, `npm run dev:lan` is the owner's for a headset), and a
Unity development player is held to loopback (below, "OpenCityUnity player smokes"). The broker is the one exception:
runners on the LAN and the tailnet reach it.

```sh
# Instead of: node scripts/with-build-lock.mjs -- node scripts/r1-player-smoke.mjs --out=test-results/r1
node scripts/gpu-run.mjs -- node scripts/r1-player-smoke.mjs --out=test-results/r1

# Or leave the existing wrappers alone and set the flag:
OPENCITY_GPU_FARM=1 node scripts/with-build-lock.mjs -- node scripts/c9-radio-smoke.mjs
```

**`--timeout` stops a hung job** (`--timeout=1800`, `--timeout 1800`, `30m`, `2h`; counted from when the job starts, not
the wait for the lock). Give it to gpu-run itself, not only to the command after `--`: a frozen player never reads its
own `--timeout`. Before 2026-12-21 gpu-run had no such option and dropped unknown options silently, so `--timeout 1800`
did nothing and a frozen player held the lock for an hour; unknown options now print a WARNING.
- On this PC (`runHygienic` in scripts/lib/job-hygiene.mjs, `stopTree`): the job's own tree is stopped, top-down, from
  the pid gpu-run spawned (hidden-steps.mjs) through private-desktop.ps1 to the player on the private desktop and
  whatever it started. The tree is walked by parent pid with a start-time check (no recycled pid, never by name or
  command line), repeated for children started meanwhile. Then the usual sweep runs, the lock is released, a
  `[timeout] ...` line is printed and gpu-run exits 124.
- On the farm: the client cancels the claimed job (`cancel?running=1`) and exits 124; the runner sees its claim gone and
  stops the step's tree (`killStepTree`). Runner steps are also capped at `STEP_CAP_MS` regardless.
- A unity-editor job is not covered: unity-run caps it with its own `--timeout-min`.

**Run gpu-run from your own up-to-date OpenCity worktree**, never from the shared main checkout
(`C:/Devstuff/GameDev/OpenCity`) or another lane's: rebase on origin/master first (`git fetch && git rebase origin/master`)
and call your worktree's script. It runs in, snapshots and copies results to the checkout of the current directory, so
GameSystems and OpenCityUnity lanes call it the same way from their own checkout:
`cd <your worktree> && node <your OpenCity worktree>/scripts/gpu-run.mjs -- node scripts/x-smoke.mjs`.
- A stale copy refuses to start (launcher version, below), and since launcher v3 the broker also refuses jobs and local
  records from a client that does not send `launcherVersion` 3+ (HTTP 409, "stale launcher"), and runners refuse such
  jobs (exit 2).
- **Launcher v4: the lock itself refuses old code.** This PC's GPU lock is `.build-lock-v4` (queue `.build-lock-v4-queue`).
  The first v4 acquire waits for any holder of the old `.build-lock` to finish, then turns that name into a plain file,
  so code from before v4 (which checks nothing itself, or only v3's checks) fails at once with `ENOTDIR` before it
  starts anything, instead of running its job on the user's desktop next to the real holder (2026-12-11: a v1
  worktree's gpu-run did). `acquireBuildLock` also refuses (`ELAUNCHER`, nothing started) a caller that does not pass
  `launcher: LAUNCHER_VERSION`: only gpu-run, with-build-lock, a7g-locked, m1c-locked and the farm runner do, so a
  smoke started bare (`node scripts/x-smoke.mjs`) is refused; under gpu-run it holds `OPENCITY_LOCK_HELD=1` and runs.
  `OPENCITY_ALLOW_VISIBLE=1` is the owner's opt-in.
- **Launcher v5: one lock folder per user, whatever the checkout.** The lock is `~/.opencity/locks/.build-lock-v5`
  (queue `.build-lock-v5-queue`) for every clone, worktree and `OPENCITY_LOCK_ROOT` alike, so a separate clone
  (`temp/opencity-release`, `OpenCity-docs/opencity`) can no longer hold a lock of its own next to the real one. A v5
  acquire turns the old names (`.build-lock`, `.build-lock-v4`) into plain files in that folder and in every old lock
  folder it knows (`OPENCITY_LOCK_ROOT`, the main checkout of the job's and of the launcher's repo), after any old holder
  there finishes; the orphan-shells watchdog does the same in the separate clones it finds in the projects folder. So
  old code stops with `ENOTDIR` wherever it runs from. Under node's test runner the lock stays where the test puts it
  (`OPENCITY_TEST_LOCKS_DIR`, else the old per-checkout place), never the real one.
- **Launcher v5: fail closed, fast.** The origin marker is read with one git process (`git cat-file --batch`: the ref's
  commit and the marker file together) capped at 4 s, and not at all while the ref still names the commit read last
  (read from `.git/refs` / `packed-refs`, exact at any age). A slow read falls back to the cached version only when it
  is at most 30 min old; older, or none, refuses ("retry in a minute"). The cache also keeps the newest origin commit
  seen by any clone of the repo, so a clone that never fetches is refused once another clone has seen a newer launcher.
- **Launcher v5: a local player job never listens on the network.** gpu-run refuses (exit 2, nothing started) a player
  step whose arguments open the player connection or a debugger (`-player-connection-*`, `-wait-for-managed-debugger`,
  `--debugger-agent`, `-monoProfiler`), and rewrites a development build's unpacked `boot.config` to loopback before
  it runs (scripts/lib/player-network.mjs); what still would listen goes to a farm runner, or is refused with `--local`.
- **A GPU, browser or player job run on this PC without the lock, or with a client that cannot take it (an old copy,
  a hand-rolled `acquireBuildLock`, `OPENCITY_LOCK_HELD=1` set by hand), breaks the rules**, whatever it prints.
- The main checkout is kept on origin/master all the same: the broker fast-forwards it every 5 min
  (`scripts/gpu-farm/main-ff.mjs`: `--ff-only`, only on `master`, only with no modified or staged tracked file and no git
  operation in progress; it never resets or stashes). By hand: `node scripts/gpu-farm/main-ff.mjs [--dry-run]`.
  `OPENCITY_MAIN_FF=0` in the broker's environment, or `"mainFastForward": false` in its config, turns it off.
- The broker keeps the OpenCityUnity main checkout (`<OpenCity main>/../OpenCityUnity`, or `"unityMain"` in its config)
  on origin/main the same way (only on `main`, only clean); `"unityMainFastForward": false` turns that off. By hand:
  `node scripts/gpu-farm/main-ff.mjs --unity [--dry-run]`.

What happens:

1. **This PC first.** If this PC's build lock is free and nobody is queued for it, the command runs here at once,
   exactly as with `with-build-lock`. There is no push.
2. **Otherwise the farm.** The client takes a snapshot of the working tree: tracked changes, untracked files up to
   20 MB, and `src/vendor`, which holds your live GameSystems sync. It leaves out `.env*`, `*secret*`, `*credential*`,
   `*.pem`, `*.key`, `*.local.*` and `*.log`. The snapshot becomes a commit that does not touch your HEAD, index or
   branch, and is pushed as `gpu/<lane>/<job>`. The job is then queued on the broker.
3. **First to start wins.** If this PC's lock comes free before a runner claims the job, the job is cancelled and the
   command runs here. Otherwise the runner's log streams into your terminal.
   - **A farm failure is an error, not a fallback.** If the broker cannot be reached or started, the snapshot push
     fails, or the submit still fails after its retries, `gpu-run` prints `[farm] ERROR: ...` and exits **3**. It does
     not quietly join this PC's lock queue; that once turned W0's eleven submits into eleven extra local waiters.
   - Pass `--allow-local-fallback`, or set `OPENCITY_GPU_FARM_ALLOW_LOCAL=1`, to wait for this PC's lock instead.
   - `--local`, and commands that are not on the allow-list, still run here under the lock as before.
   - **Retries.** Submits retry with backoff (0.5, 1, 2, 4 and 8 s) on anything but a 4xx. A broker that went away is
     started again between attempts. The job id makes a retry safe: the broker returns the job it already has.
   - **Dropped connections.** Every other broker call retries a dropped connection twice. The broker keeps idle
     connections open for 60 s; the old 5 s let a client blocked in its synchronous `git push` reuse a socket the
     broker had just closed (`ECONNRESET`, printed as `fetch failed`).
   - **Killing a client cancels its job.** Ctrl+C, SIGTERM and SIGHUP cancel the job on the broker, and a runner that
     already claimed it stops within about 2 s. A hard kill (`taskkill /F`) runs no handler; the broker then cancels
     the job once its client has stopped polling for 5 minutes.
   - **Stop only your own client, with its tree.** Use Ctrl+C or `taskkill /T /F /PID <your client's pid>`. Never kill
     clients by matching command lines such as `gpu-run`: that kills every lane's clients. On 2026-12-05 one
     `Get-CimInstance ... -match 'gpu-run' | Stop-Process` did that. Bash reports a node process killed by
     `Stop-Process` as exit 127.
     - On Windows, a killed client takes its direct child (`cmd.exe`) with it, through Node's job object. The real job
       below that child kept running, and the next lane started beside it.
     - Now a local client that holds the lock adopts its job (`release.adopt` in `scripts/build-lock.mjs`). The job gets
       a lock entry, and so does a small detached guard (`scripts/lock-guard.mjs`).
     - If the client dies holding the lock, the guard stops the job's whole tree, found by parent pid and start time.
       Then it exits, and only then does the lock come free.
     - A client or `with-build-lock` that ends any other way (a signal or a crash) stops the tree itself before it
       releases the lock.
   - **A broker that stops answering.** The client keeps polling and backs off to every 10 s, and gives up after
     10 minutes. If the broker dropped the job meanwhile for client silence (`its client stopped polling`), the client
     submits the same snapshot again as a new job, up to three times (`resubmitting it as ...`).
4. **Results come home.** When the job ends, everything it wrote under `test-results/` is copied into your checkout at
   the same paths. Files it changed outside `test-results/` go to `test-results/gpu-farm/<job>/extra/<path>`, so they
   can never overwrite your source. The full log goes to `test-results/gpu-farm/<job>.log`, and the run record to
   `test-results/gpu-farm/<job>.json`: machine, GPU, driver, ref, sha, exit code, duration and `vendor` (below). The
   `gpu/...` branch is then deleted.
5. **The exit code is the job's.** `gpu-run` and `with-build-lock` end by setting `process.exitCode` and letting Node
   drain (`exitWith` in `scripts/gpu-farm/config.mjs`), never with `process.exit()` right after a broker call. On
   Windows, Node aborted there with `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING) ... src\win\async.c` and
   exit 127 even when the job exited 0 (12 of 12 runs in the repro). A signal still exits 130.

### The vendor a job runs on

A farm job runs on exactly the vendor its commit's `vendor.lock.json` names, or it fails.
- The runner restores `src/vendor` and `public/{avatar,vehicle,animal}-assets` with `tools/fetch-vendor.mjs` whenever
  the lock's hash differs from the last restore. If that fails, the job fails with `vendor.lock.json of <sha> cannot be
  restored`. It never runs on the vendor an earlier job left behind. W0 did exactly that on Mint: its lock pinned a
  GameSystems commit without the `world-layout` extension its sync config wanted, so the HIGH run used stale assets.
- The fix on the lane side is always the same: push GameSystems, run `npm run sync`, and commit `vendor.lock.json`.
- A snapshot that carries `src/vendor` (your live sync) still wins for `src/vendor`; the public assets come from the
  lock.
- Every record has `vendor`:
  - `lockSha256`: the sha256 of `vendor.lock.json`.
  - `gameSystems`, `creatureKit`, `characterCreator`: the locked commits.
  - `srcVendor`: `lane` (the snapshot's own `src/vendor`), `lock`, or `checkout` (a run on this PC).
  - `restored`: whether the runner restored the vendor for this job.

### The build lock is first come, first served

Every waiter for a machine's `.build-lock` takes a numbered ticket in `<lock root>/.build-lock-queue/`, and only the
lowest live ticket may take the lock. The ticket is dropped once the lock is held, so a lane that releases and asks
again (a chain of benches or smokes) queues behind everyone already waiting.
- **Who queues:** `with-build-lock`, `acquirePatiently` (a7f-lock), `gpu-run`'s "this PC first" try and every farm
  runner all go through `scripts/build-lock.mjs`.
- **Reaping:** a ticket whose process died, or whose waiter stopped refreshing it for 60 s, is reaped.
- **Wake-up:** the waiter whose turn it is checks every 100 ms and also wakes when the lock directory changes.
- **Older code:** since launcher v5 the lock is `~/.opencity/locks/.build-lock-v5` and the old `.build-lock` and
  `.build-lock-v4` names are plain files, so code from before v5 cannot take the lock at all (it stops with
  `ENOTDIR`); see "For lanes".
- **Unchanged:** the owner files, `OPENCITY_LOCK_HELD` and the 15-minute hold rule.
- **One lock per user (launcher v5).** `lockBase()` in `build-lock.mjs` is `~/.opencity/locks` for every checkout.
  Before v5 it followed a worktree's `.git` file to its main checkout (2026-12-05: a worktree had a lock of its own and
  ran Chrome next to the main checkout's), but a separate clone still had its own; `checkoutLockBase()` keeps that old
  rule for job temp folders and for retiring the old names. `OPENCITY_LOCK_ROOT` no longer moves the lock.
- **Chrome outside the lock warns.** Smokes that do not take the lock themselves call `gpuGuard(import.meta.url)`
  (`scripts/gpu-guard.mjs`). Run by hand, with no lock held and no farm job, they print
  `[gpu-guard] WARNING: ... opens Chrome without the GPU lock or the farm`. `OPENCITY_GPU_GUARD=refuse` makes that
  exit 2; `OPENCITY_GPU_GUARD=off` silences it. A preview server a lane starts by hand is not covered; open it from a
  `gpu-run` step instead.

### Desktop machines stay usable: the CPU governor (Windows)

The 5090 runner is also a desktop, and a MEDIUM smoke used to take all 16 cores. On Windows, the farm runner, and
`with-build-lock` and `gpu-run --local` once they hold the lock, put themselves into a Job Object
(`scripts/gpu-farm/governor.mjs`):
- **CPU cap.** The Job Object has a hard CPU rate cap (default 50 % of all logical cores). Everything the job starts
  stays inside it: node, vite, npm, Chrome and its GPU and renderer processes. Chrome's own sandbox jobs nest inside.
- **Priority.** The wrapper drops to BelowNormal, which its children inherit, and a hidden watcher sets every Chrome in
  the job to Idle every 2 s.
- **Log line.** `CPU governor: job tree capped at 50 % of 16 logical cores; node BelowNormal, Chrome Idle`. If the
  governor cannot start, the job still runs and the line says `running uncapped`.
- **Settings.** `cpuPercent` in the runner config, or `OPENCITY_CPU_PERCENT`, sets the cap: 100 means no cap and
  0 turns the governor off. Linux runners use `nice` instead.

Frame-time benchmarks run slower under the cap. Compare them only with runs made under the same cap.

Every run records its job id, machine and GPU, local runs included. **Look at the screenshots** in the copied
`test-results/` as usual.

### Commands that can leave this PC

| Command | Notes |
|---|---|
| `node scripts/<name>.mjs [args]` | Any repo script at the job's commit, except `*.local.mjs`, the lock wrappers and the farm itself. |
| `npx vite build [args]`, `npm run build` | The runner restores vendor first, so the build skips `prebuild`'s live sync. |
| `npm run <script>` | Only when `package.json` maps it to one of the two shapes above. |
| `a && b` (quote the `&&` for your shell) | Up to 4 steps in one job, on one machine, under one lock hold. |

Arguments must match `[\w@%+=:,./-]*`, with no `..` and no absolute paths. Environment variables named `OPENCITY_*`,
`VITE_*`, `A7x_*`, `C9_*` and `B<n>_*` go with the job; the lock and farm variables do not. Anything else, such as
`bash scripts/a7g-bench.sh` or PowerShell, runs here under the lock exactly as before.

If a smoke reads `dist/` and the runner has no build for this commit yet, the runner builds it first. To run a smoke on
the build you just made, put both in one job: `-- npx vite build '&&' node scripts/x-smoke.mjs`.

### GameSystems Blender jobs (renders)

GameSystems lanes (the car work: `scripts/carkit_build.py`, `scripts/car_*.py`, `scripts/bpy/...`) use the same
client from their GameSystems checkout:

```bash
node <your OpenCity worktree>/scripts/gpu-run.mjs --lane=m0 -- C:/Tools/Blender/blender.exe --factory-startup -b \
  --python scripts/carkit_build.py -- --vehicle p1_sedan --stage full --out renders/carkit/m0
```

`OPENCITY_GPU_FARM=1` with OpenCity's `with-build-lock.mjs` works too, including with an absolute `--python` path into
a GameSystems worktree. The checkout that holds the script is the one that gets snapshotted, and absolute paths inside
it become relative. What happens:

- **Snapshot.** The GameSystems working tree is pushed to GameSystems' origin as `gpu/<lane>/<job>`, then deleted
  after the job (GameSystems has no CI to trigger).
- **Where it runs.** A runner that has Blender claims it. Today that is the RTX 5090; Mint has no Blender, and this PC
  runs it locally when its lock is free.
  - The runner keeps a second checkout next to the first (`<checkout>-gamesystems`), with no npm or vendor step.
  - It takes the same build lock and runs `blender --factory-startup -b [file.blend] --python-exit-code 1 --python
    <script> -- <args>`, capped at 15 min per step.
  - carkit picks OptiX itself.
  - Blender resolves a plain relative output path against the drive root, not its working directory. The runner
    therefore passes the script, the `.blend` and every argument under a result root (`--out renders/x`,
    `--out=tests/out/x`) as absolute paths in its checkout. Lanes keep writing relative paths.
- **The lock.** It is still this PC's one GPU lock, `~/.opencity/locks` (launcher v5).
- **Results** come back under `renders/` and `tests/out/` in the lane's checkout. Both are gitignored there.
  - The job record and log go to `tests/out/gpu-farm/<job>.{json,log}`.
  - Other files the script changed (e.g. `export/vehicles/*.glb`) come back under `tests/out/gpu-farm/<job>/extra/`,
    never over the lane's sources.

The allow-list for GameSystems is Blender only:

| Part | Allowed |
|---|---|
| executable | `blender` or `blender.exe`, at any path. The runner uses its own install: `blender` in its config, else `C:\Tools\Blender\blender.exe`, else `blender` on PATH. |
| options before `--` | `--factory-startup`, `-b`/`--background`, `-noaudio`, `--python-exit-code N`, one optional `<path>.blend` in the repo, and exactly one `--python`/`-P` script under `scripts/` or `tools/blender/` (`.py`). |
| refused | `--python-expr`, `--addons`, `-o`/`-f` and every other Blender option; a second script; any other program. |
| after `--` | Script args with the same rules as above (no `..`, no absolute paths, no shell syntax). |

### OpenCityUnity player smokes (`unity-player` jobs)

The Unity desktop client (`kblood/OpenCityUnity`) is built headlessly on this PC by its `tools/unity-run.mjs`, which
leaves the player as a zip under `Builds/`. A smoke of that player runs through the same client from the OpenCityUnity
checkout, with the zip as an **artifact**:

```bash
cd <your OpenCityUnity worktree>
node <your OpenCity worktree>/scripts/gpu-run.mjs --lane=u0 --artifact=Builds/win64-<sha10>.zip -- \
  OpenCity.exe -screen-fullscreen 0 -screen-width 2560 -screen-height 1440 -force-d3d12 \
  -logFile test-results/smoke/high/player.log -- --smoke --tier=HIGH --frames 1200 --out test-results/smoke/high
```

- **The build never goes through git.**
  - The client hashes the zip and uploads it to the broker (`PUT /artifacts/<sha256>`, loopback only). The broker
    checks the hash and keeps an artifact for 7 days after its last use.
  - The job names it as `artifact: { sha256, name, platform, bytes }`. The broker refuses a player job whose artifact
    it does not hold.
- **The snapshot** of the OpenCityUnity checkout is still pushed as `gpu/<lane>/<job>`, as for the other repos. The
  runner checks it out in `<checkout>-opencityunity`, used only as the player's working directory and result root.
- **Where it runs.**
  - A runner that reports `unityPlayer: "win64"` takes it. Every Windows runner on this code does so; Linux runners
    report `"linux64"`; `"unityPlayer": false` in a runner's config turns it off. Older runners never claim one.
  - This PC runs it locally when its lock is free. The zip is unpacked once under
    `~/.opencity/gpu-farm/artifacts/<sha256>/` and that `OpenCity.exe` runs in the checkout.
- **On the runner.**
  - It downloads the artifact, checks the sha256 and unpacks it once under `~/.opencity/gpu-farm/artifacts/<sha256>/`,
    keeping the three most recently used builds.
  - It runs the player under the build lock with the checkout as cwd. `-logFile` and `--out` paths under
    `test-results/` become absolute.
- **Results** come back under `test-results/` (the smoke's `results.json`, the PNG, `player.log`). The record goes to
  `test-results/gpu-farm/<job>.{json,log}`.
- **Tier routing.** `--tier X` is rewritten to `--tier=X`, so `maxTier` caps apply as they do for browser smokes.
- **No network (launcher v5).** A development build's `boot.config` has `player-connection-mode=Listen`: the player
  listens for the editor and the profiler on every interface and multicasts its address, and on this PC that showed a
  Windows Firewall prompt for each new build. So:
  - OpenCityUnity's `PlayerConnectionGuard` (a build postprocessor) writes `player-connection-listen-address=127.0.0.1`,
    `player-connection-multicast=false`, `player-connection-debug=0` and `wait-for-managed-debugger=0` into every
    development build and drops the `player-connection-ip` lines; a release build has no player connection.
  - gpu-run (this PC) and every Windows runner do the same to the unpacked copy before it runs, for builds made before
    that (scripts/lib/player-network.mjs `guardPlayer`), and refuse a player whose boot.config they cannot hold to
    loopback, or whose arguments set the player connection or a debugger.
  - The editor's Attach to player and the profiler still connect from this PC. For a profile without a live
    connection: `-profiler-enable -profiler-log-file test-results/<x>/profile.raw [-profiler-capture-frame-count N]`.
- **Headless by default.** gpu-run adds `--offscreen` after `--` to every player step that does not say `--windowed`
  (on the farm too since launcher v3), and on this PC starts the step on a **private desktop**.
  - A `--windowed` player job, like a `--headed` / `--windowed` node step, goes only to a Windows runner that reports
    `privateDesktop: true` (launcher v3), which starts it on its own private desktop; Linux runners never claim one
    (broker `eligible`, core.mjs `visibleFarmJob`), and a runner without a private desktop refuses it (exit 2).
  - `scripts/lib/hidden-steps.mjs` spawns each step itself (no shell). A headless player step goes through
    `scripts/lib/private-desktop.ps1`: `CreateDesktop("OpenCitySmoke-<pid>")` in the user's window station, then
    `CreateProcess` with `STARTUPINFO.lpDesktop` set to it, in a kill-on-close job object.
  - Why a desktop and not a hidden window: Windows keeps the foreground per desktop. On an idle desktop (the foreground
    lock timeout, 200 s, has expired) any process may take the foreground, and a hidden player did: Unity activates its
    window during start-up, which took the foreground from the user's window before the harness's window guard could
    refuse it, so there was no foreground window at all until the player quit (7 of 7 launches, 2026-12-10). On its own
    desktop the player's shows and activations stay there, from its first instruction.
  - On that desktop the player runs exactly as windowed (shown window, back buffer, present): headless shots are the
    windowed pixels and `ms.gpu` is real. The window is on no screen and on no taskbar. Input System events arrive
    (background behaviour `IgnoreFocus`; the player also has the focus of its own desktop).
  - `results.json` records `display.mode` (`headless` or `windowed`) and `display.desktop` (`OpenCitySmoke-<pid>`, or
    `Default` for the user's desktop).
  - `OPENCITY_PRIVATE_DESKTOP=0` turns the private desktop off (the old hidden start: SW_HIDE, the harness's window
    guard and an off-screen RenderTexture); on this PC only together with `OPENCITY_ALLOW_VISIBLE=1`.
  - `--windowed` keeps the visible window on the user's desktop, for benches that need it seen: here only with
    `OPENCITY_ALLOW_VISIBLE=1` (a loud warning first); without it the job goes to a runner or is refused (exit 2). One
    job runs one mode: mixing them is refused (exit 2).
  - Since launcher v2 every local step on Windows runs on a private desktop, not only players: node scripts and their
    Chrome, Blender, `npx`/`npm` (through cmd.exe there). Chrome's `requireGpu` (scripts/lib/chrome-args.mjs) refuses a
    Windows Chrome outside a private desktop (`OPENCITY_DESKTOP`) or a farm job.
  - Farm runners on Windows start a step that says `--offscreen` on a private desktop too, from their next coordinated
    restart. A runner on older code starts it hidden, and the harness falls back to its window guard and RenderTexture.
  - Never `-batchmode`, `-nographics` or `-headless`/`--headless`: Unity 6 then forces the Null graphics device and
    renders nothing. The player reads these anywhere on its command line, after `--` too, so the flag is `--offscreen`.
- **The player needs a desktop session**, even headless, because it still makes a window and a D3D device (on its
  private desktop). A runner started as a service without a logged-in desktop cannot render it.

The allow-list for OpenCityUnity is the player only:

| Part | Allowed |
|---|---|
| executable | `OpenCity.exe` (win64) or `OpenCity.x86_64` (linux64), at any path. The runner always runs the one from the artifact. |
| options before `--` | `-screen-width N`, `-screen-height N` (3 or 4 digits), `-screen-fullscreen 0` or `1`, `-window-mode exclusive`, `windowed` or `borderless`, `-force-d3d12`, `-force-d3d11`, `-force-vulkan`, and `-logFile test-results/<path>.log` (or `.txt`). |
| refused | `-batchmode`, `-nographics` and `-headless`/`--headless`, before or after `--` (the Null graphics device renders nothing), `-executeMethod` and every other Unity option; any other program. |
| after `--` | The smoke harness args, which must include `--smoke`, and may hold `--offscreen` or `--windowed` (not both). Same rules as above (no `..`, no absolute paths, no shell syntax). |

### OpenCityUnity editor jobs (`unity-editor` jobs)

The Unity **editor** (imports, EditMode and PlayMode tests, player builds) needs this PC's Unity licence and the warm
`Library` folders of its editor slots, so a `unity-editor` job runs only here:

```bash
cd <your OpenCityUnity worktree>
# a Windows player build; the zip is published to the broker's artifact store for unity-player jobs
node <your OpenCity worktree>/scripts/gpu-run.mjs --lane=u0 --   Unity.exe -executeMethod OpenCity.EditorTools.Ci.BuildWindows -buildTarget StandaloneWindows64 -- --out Builds/win64
# EditMode tests
node <your OpenCity worktree>/scripts/gpu-run.mjs --lane=u0 -- Unity.exe -runTests -testPlatform EditMode
```

- **How it runs.** Each step runs OpenCityUnity's own `tools/unity-run.mjs` in the checkout, with the farm job id as its
  job id: unity-run snapshots the checkout, takes one of the editor slots under `C:/UnitySlots` (a machine-wide FIFO
  semaphore, a 50 GB free-space guard), runs the editor with `-batchmode -nographics` **on a private desktop**
  (OpenCityUnity `tools/private-desktop.ps1`, the same launcher as `scripts/lib/private-desktop.ps1`) and copies
  `test-results/` home.
  - Why: even with `-batchmode -nographics`, a PlayMode run creates a hidden `UnityContainerWndClass` window. On the
    user's desktop it took the foreground and kept it, and keystrokes went to an invisible window (2026-12-11). On its
    own desktop the editor cannot touch the user's focus. Only the editor is in the launcher's kill-on-close job object
    (`OPENCITY_DESKTOP_BREAKAWAY=1`): the `Unity.Licensing.Client` it may start is shared by every editor.
  - gpu-run refuses (exit 2) an editor step from an OpenCityUnity checkout whose unity-run has no private desktop yet,
    or whose editor launcher marker (`tools/launcher-version.mjs`) is older than its origin/main: rebase it on
    origin/main. unity-run itself refuses the same (it fetches origin/main at most every 5 min), and every editor slot
    carries a git reference-transaction hook (the slot guard, `C:/UnitySlots/.guard/hooks`) that refuses to check out a
    snapshot without the private-desktop launcher, so an old unity-run fails at the slot checkout before any editor starts.
  - When the editor cannot reach the Package Manager ("Could not connect to IPC stream ... after 30 seconds"), unity-run
    retries the run once (`--upm-retries=N`, `UNITY_RUN_UPM_RETRIES`); the Package Manager log is `upm.log` next to
    `editor.log`. The private desktop is not the cause: of 23 private-desktop runs one failed (an early cold slot), and
    the user-desktop runs before it had none in 185 (2026-12-11). `UNITY_RUN_PRIVATE_DESKTOP=0` needs `OPENCITY_ALLOW_VISIBLE=1`.
  The step holds **no GPU lock**, only the editor slot, so a 10-minute IL2CPP build never blocks a smoke. Its cap is
  90 min per step instead of 15.
- **Where.** gpu-run runs it on this PC directly. A runner takes one only when its config sets `unityEditor` (the editor
  version) and optionally `unitySlots`; no runner does today, and every other runner refuses the step.
- **The build** (`Ci.BuildWindows -- --out Builds/<x>`): unity-run zips the shippable player to `Builds/<x>-<sha10>.zip`
  (the IL2CPP `_BackUpThisFolder_ButDontShipItWithYourGame` folder stays out). The client (or runner) hashes it, puts it in
  the broker's artifact store and writes `test-results/unity-run/<job>.artifact.json` with its sha256, size and the
  build report (result, IL2CPP or Mono). A smoke of that build is then `gpu-run --artifact=Builds/<x>-<sha10>.zip`.
- **The record** `test-results/gpu-farm/<job>.json` says `kind: "unity-editor"` and lists, per step, the slot, warm or cold
  Library, editor and ready times and the build; unity-run's own record is `test-results/unity-run/<job>.json`.
- **Allow-list** (the same as unity-run's, which checks it again): `Unity.exe` or `Unity` at any path, then `-runTests
  -testPlatform EditMode|PlayMode|StandaloneWindows64` with optional `-testFilter`, `-testCategory`, `-assemblyNames`, or
  `-executeMethod OpenCity.EditorTools.Ci.<Name>` with an optional `-buildTarget StandaloneWindows64|StandaloneLinux64`
  and `--` method args (no `..`, no absolute paths). `-batchmode`, `-projectPath`, `-logFile`, `-quit` and every other
  option are refused; unity-run adds them. A job holds editor steps only, never editor and player steps together.

### OpenCityBevy on the farm

One command builds and tests a pushed OpenCityBevy branch or commit on the two Linux machines; this PC only waits:

```sh
node scripts/farm-bevy.mjs port/base                       # a branch on GitHub, or a full commit id
node scripts/farm-bevy.mjs port/base --mint=none           # only Lenovo: format, clippy, tests
node scripts/farm-bevy.mjs port/base --lenovo=none --mint=test,clippy,build,smoke   # everything on Mint
node scripts/farm-bevy.mjs main --lenovo=none --mint=package   # the Linux play folder
node scripts/farm-bevy.mjs port/base --lenovo=none --mint=none --n09=build,smoke   # on N09-Linux in place of Mint
```

- **Who does what.** Lenovo-HD620 has four slow threads but over 400 GB of free disk: `fmt`, `clippy` and `test` for the
  whole workspace. Mint2026 is fast but short of disk: `build` (release) and `smoke` on the RX 7900 XTX. The two run at once.
- **Results** are in `test-results/bevy/<commit>-<machine>/`: `summary.json`, a log per step, and `smoke/` with the pictures.
  The complete job output is the `.log` beside the folder. Every step runs even when an earlier one failed. Exit 0 means all passed.
  `test` first starts the whole game for five seconds with no window, because Bevy reports clashing systems only then; if that
  fails, the tests are not run.
- **How it travels.** It is an ordinary farm job of `scripts/farm-bevy-job.mjs`, so the broker and the runners need nothing new.
  That script takes a commit id, a folder name and step names from a fixed list (`scripts/lib/farm-rust.mjs`), never a command. It
  fetches the commit from `kblood/OpenCityBevy` on GitHub, so push first.
- **Nothing is installed on the machine.** Rust (the version in the repo's `rust-toolchain.toml`; rustup is checked against
  its sha256), the crates, the checkout and the build are in `~/.opencity/gpu-farm/rust`; delete that folder to undo it all.
  libudev and ALSA come without their `-dev` packages: the job writes the two `.pc` files and link names itself.
- **Disk.** A job that would leave less than 10 GB free is refused, and one that gets there is stopped. When a new set of
  dependencies does not fit beside the old build, the farm's own build folder is made anew first.
- **Time.** `prepare` steps compile for at most 13 minutes each, because the farm stops a step after 15. Lenovo's first build
  of a new set of dependencies needs them; after that they take seconds.
- **Memory.** Mint has 15 GB and shares it. The job picks 8, 6, 4 or 2 compilers from the memory that is free when a command starts,
  and waits up to 5 minutes when that is under 5 GB. A compile that gets under 3500 MB stops itself and goes on with half as many;
  cargo keeps the finished crates. The farm's own guard (3000 MB, it ends the whole job) stays as it is. How many games
  the smoke plays side by side is decided every second in the game's `scripts/smoke.mjs`.
- **A stopped job** still brings back `summary.json` with every step that ended, and the pictures made so far.
- **Silent.** `OPENCITY_MUTE=1`, and ALSA's default device is null for the job.

### Test CPU budget

Browser tests must be cheap: this PC is shared by every lane, so a test that pins the CPU slows all of them. R6
(`docs/research/R6_BROWSER_VS_NATIVE.md`) measured the two big costs, and they are now closed off in one place,
`scripts/lib/chrome-args.mjs`.

- **No SwiftShader.** Software GL costs about 45x the CPU per frame and pins several cores. A rendering script gets its
  Chrome flags from `chromeArgs()`, which throws `needs a hardware GPU` unless `OPENCITY_SMOKE_GPU=1`. `gpu-run` sets
  it for local runs and the farm runners set it for remote ones, so run browser scripts through `gpu-run`. There is
  no `--swiftshader` or fallback any more.
- **Vsynced at 60.** The uncapped flags (`--disable-frame-rate-limit --disable-gpu-vsync`) cost about 5x the CPU. Only
  scripts that measure uncapped frame time ask for them (`chromeArgs({ uncapped: true })`, used by the `--bench`
  modes and `a7f-draw-profile`, `a7g-hitch`), and even then only when the run says `--uncapped` or sets
  `OPENCITY_UNCAPPED=1` (`opencity-gpu-bench` has had its own `--uncapped` all along). A bare `--bench` is vsynced.
- **Slow polling.** `scripts/lib/polling-floor.mjs` (imported by every script that launches Puppeteer) raises
  `page.waitForFunction` from per-frame (`raf`, Puppeteer's default) and anything under 100 ms to 100 ms.
  `OPENCITY_POLL_MS=<ms>` overrides it (use `16` to get the old behaviour back when chasing a flaky wait).
- **CPU-only by design.** Scripts that never open a browser (`node --test`, `npm run ci`, `scripts/t6a-c-benchmark-guard.mjs`
  and the other pure logic checks) need no GPU and are the only ones that may run without one.

When you add a browser script, take its args from `chromeArgs()`, import `./lib/polling-floor.mjs` next to
`puppeteer-core`, and check the machine with the Task Manager CPU column while it runs.

### Pinning, and benchmarks that must not mix GPUs

| Option | Effect |
|---|---|
| `--machine=DESKTOP-N09QOSU` | Run on that machine only. This PC's hostname means here. |
| `--gpu-class=5090` | Run on a GPU whose name contains the text (`3080ti`, `5090`, `7900xtx`). |
| `--same-machine-as=<job>` | Run on the machine that ran an earlier job. Use it for before/after and A/B pairs. |
| `--any-machine` | Let a bench go anywhere. |
| `--local` / `--remote` | Never leave this PC / never run here. |
| `OPENCITY_GPU_FARM_MACHINE`, `OPENCITY_GPU_FARM_GPU_CLASS` | The same pins from the environment, for wrapper scripts. |
| `--tier=HIGH` | Declares the heaviest quality tier the command renders, when its arguments do not say it. |

**Quality tiers and runner caps.** A runner whose config sets `maxTier` (`MINIMAL`, `LOW`, `MEDIUM` or `HIGH`) never
gets a job above that tier.
- **Where the tier comes from.** The broker reads it from the job's arguments: `--tier=`, `--tiers=a,b` (the heaviest
  one counts) or `--quality=`. A `--tier=` given to `gpu-run` can raise it, never lower it.
- **No tier named (stage 2).** A browser job that names no tier counts as HIGH: it may render anything, and a capped
  runner would quietly cap it with `OPENCITY_MAX_TIER`. So it goes only to a runner with no `maxTier` or `maxTier: HIGH`.
  Jobs that need no browser (builds, `node --test`, cpu scripts, Blender) have no tier and go to any runner, including
  `browser: false` ones. To let an untiered smoke run on a capped runner, name its tier (`--tiers=low`).
- **Gates test every tier.** `gate`, `farm-gate` and `world-matrix` jobs need HIGH even when they name a lower tier.
- **Pinned jobs** (`--machine=`) are routed by the tier they name only, so a capped runner can still be re-qualified.
- **No runner fits.** `gpu-run` prints which runners are capped below the job. If no live runner can take the job, it
  says `nowhere to run` and exits 2.

**Benches longer than 15 minutes.** Each step is capped at 15 min, and some benches stop themselves at 14.5 min to stay
under the build-lock rule. A full four-tier bench does not fit in one step. Split it by tier into `&&` steps of one job:

```
node scripts/gpu-run.mjs -- npx vite build '&&' node scripts/opencity-gpu-bench.mjs --existing-dist --tiers=minimal,low --results-dir=test-results/b/low '&&' node scripts/opencity-gpu-bench.mjs --existing-dist --tiers=medium --results-dir=test-results/b/medium '&&' node scripts/opencity-gpu-bench.mjs --existing-dist --tiers=high --results-dir=test-results/b/high
```

- A runner holds the GPU lock for the whole job, so every step runs on the same machine, back to back, with nothing
  in between. The numbers stay comparable, and each step has its own 15 minutes.
- On this PC (`--local`), the 15-minute rule applies to each lock hold. Run one `gpu-run` per tier group instead.
- To compare against an earlier job, pin each later one with `--same-machine-as=<job>`.

**Runners without a browser.** A runner whose config sets `"browser": false` takes no job that opens Chrome, that is,
no job with a `node` step (every smoke and bench is one). It still takes builds (`vite` steps) and Blender jobs.
- **Pinned jobs still go.** A job pinned with `--machine=<that runner>` runs there anyway. This is how a runner
  earns its browser jobs back: run the qualifying smokes pinned to it, then drop the flag.
- **Routing.** `gpu-run` leaves such a runner out when it picks where a browser job can go, the same way it leaves out
  a runner capped below the job's tier.

**Benches stay on this PC by default.** A command matching `bench|soak|scratch-ab|-ab-|profile` is pinned to this PC,
so new numbers stay comparable with the 3080 Ti history. Any A/B or before/after pair must run on one machine. Either
put both halves in one job (`build A && bench A && build B && bench B`), or run the second half with
`--same-machine-as=<first job id>`. All three GPUs may bench (`--machine=` or `--gpu-class=` moves a bench off this
PC), but never compare numbers from two GPUs.

Each `test-results/gpu-farm/<job>.json` records where a run happened: `machine`, `gpu` (the runner's label), and
`renderers`, the WebGL renderer strings Chrome logged. A bench measured whatever is in `renderers`. If the label's
model number (5090, 7900, ...) is missing from a renderer, `gpu-run` prints a WARNING and sets
`rendererMismatch: true`. That is how a runner that silently fell back to another GPU shows up.

### Slots, classes, admission (stage 1)

Stage 1 lets the farm *measure* whether several jobs can share one machine. The broker and runners still run one GPU job
per machine. The new code only reports facts. The one exception is `scripts/slot-batch.mjs`, which runs several smokes
side by side inside a single `.build-lock` hold on this PC.

**Job classes.** Every job gets a class: `cpu` < `blender` < `gpu` < `exclusive` (`scripts/lib/job-class.mjs`).
- **How a class is set.** It comes from the scripts the job runs. `--scripts=` lists and wrapper scripts are followed to
  their source.
- **Raise only.** A class can be raised and never lowered. A job whose class cannot be worked out counts as `exclusive`.
- **Always exclusive.** These jobs are `exclusive` and run alone:
  - benches (`bench|soak|scratch-ab|-ab-|profile`), also behind `npm run <name>` (the package.json entry is followed);
  - the hitch, frame-cost, boot-time and scale scripts in `EXCLUSIVE_SCRIPTS` and the `TIMING` name pattern
    (`hitch|perf-probe|boot-time|-scale`);
  - memory probes, on machines with little RAM;
  - anything given `gpu-run --exclusive`.
- **Hybrids.** Scripts that are part CPU and part GPU are marked `hybrid`. Their timings are not trusted when they shared
  the machine.

**What gpu-run sends now.** Each job spec carries:
- `class`, `world` and `ports`;
- `slotSafe`, which is true when every port the job opens moves with `OPENCITY_SLOT`;
- `costKey` (`script|world|tier`, no OS) and `cost`, one entry per runner OS (`{ win32, linux }`), so a broker never
  admits a job on Mint with this PC's Windows numbers.

Today's broker ignores these fields. `gpu-run --local` also records them, with the job's peaks, in
`test-results/gpu-farm/<job>.json`.

**Costs.** The cost key is `script|world|tier|os`. Seed costs, in MB of VRAM / commit:

| Class | Windows | Linux |
|---|---|---|
| gpu | 11500 / 20000 | 11500 / 6000 |
| blender | 4000 / 4000 | 4000 / 4000 |
| cpu | 0 / 2000 | 0 / 2000 |

- **Learning.** Peaks of successful jobs are appended to `~/.opencity/gpu-farm/costs.json`, keeping the last 20 per key.
  Only samples taken while the job ran alone count (`ranAlone`): a shared run under VRAM pressure reads low. From 3 such
  samples on, the cost is `max(p95 x 1.25, p95 + 800)`.
- **Who is measured.** `gpu-run --local` and `with-build-lock` sample a job they hold the lock for, unless it is
  `exclusive` (a bench must not share the CPU with the sampler's queries every 1.5 s) or it is slot-batch (it samples
  itself). Set `OPENCITY_PEAKS=0` to turn measuring and the guard off.

**Admission** (`scripts/lib/admission.mjs`, used by slot-batch only for now). A job starts only when all of these hold:
- **Memory.**
  - Its cost fits in free VRAM and free commit, after the reserve (1500 MB VRAM, 24000 MB commit).
  - Used memory is the larger of: the baseline plus the costs of the running jobs; or the live usage with each running
    job's actual usage swapped for `max(cost, actual)`. So memory another program took after the baseline counts, and a
    job that is still loading holds its whole cost.
  - VRAM is kept below `maxVramPercent` (85).
  - A job alone on an empty machine is admitted even when its seed cost does not fit, unless another program holds
    1500 MB or more of VRAM. That is the old yield rule.
- **Ports.** No overlap with a running job. A job whose ports are unknown starts only on an empty machine.
- **Exclusive and solo jobs** wait for the machine to drain.
- **No starvation.** Smaller jobs may start past a head job that does not fit for 5 minutes (`headWaitMs`); after that
  the machine drains for the head.
- **Same script.** One script never runs twice at once in one checkout.
- **Staggering.** Starts are 45 s apart, unless VRAM has plateaued: it rose less than 200 MB, and at least 10 s have
  passed since the last start.

**Ports per slot.** `slotPort(def)` in `scripts/lib/slot-port.mjs` returns `def + 10000 x OPENCITY_SLOT` (slots 0-3).
`OPENCITY_SMOKE_PORT` still wins in slot 0 only; in slots 1-3 it is ignored, and the slot pool drops it from every job's
env (one fixed port in every slot would collide). With no slot set, every port is the same as before.
- **Migrated.** 27 smokes use `slotPort` now.
- **Scanning.** `scripts/lib/job-ports.mjs` reads a script's ports from its source, following imports two levels deep.
  A smoke that opens a fixed port without `slotPort` is not `slotSafe`, and slot-batch refuses to run it next to
  another job on that port.
- **New smokes.** Write `port: slotPort(5xxx), strictPort: true`.
- **Windows excluded ports.** Before a slot is used, its ports are checked against the Windows excluded port ranges
  (`netsh int ipv4 show excludedportrange`).

**Job hygiene** (`scripts/lib/job-hygiene.mjs`, used by `gpu-run --local` and `with-build-lock`):
- **Own temp folder.** Each job gets `TMP` / `TEMP` / `TMPDIR` set to `.build-tmp/<id>` (gitignored), which is removed
  afterwards. Folders older than 24 h are pruned.
- **Sweep.** After the job exits and *before* the lock is released, leftover descendants of that job are killed by pid
  (Chrome helpers that outlived their parent). It only uses pids recorded under the job, never a command-line pattern.
  When the job was sampled, only pids seen in its tree while it ran (and their descendants) are swept, and never a pid
  another running job owns: Windows may hand the dead job's pid to a new process.

**The guard** (`scripts/lib/peaks.mjs`). It samples about every 1.5 s. On Windows this is one PowerShell child that reads
nvidia-smi, the commit charge, per-process private bytes and GPU process memory. On Linux it reads `/proc` and sysfs.
- **Who is stopped.** The job that causes the breach when that can be told (the owner of a process past 32 GB private;
  the job with the most GPU shared usage for a spill), otherwise the youngest non-exclusive job. A job already being
  stopped is not picked again.
- **Where it runs.** slot-batch, and `gpu-run --local` / `with-build-lock` for every job they measure (see "Who is
  measured"). An exclusive job run locally is not guarded. Stage 2's runner must run it before it admits a job whose
  cost does not fit.
- **Several jobs running.** A job is stopped (exit 137) when any of these happen:
  - free commit falls below 12000 MB (slot-batch uses 16000 MB);
  - the jobs' GPU shared memory goes past 2048 MB;
  - VRAM headroom falls below 300 MB.
- **One job running.** It is stopped when:
  - free commit falls below 6000 MB;
  - one of its processes goes past 32000 MB private (the C16 case);
  - on Linux, MemAvailable falls below 3072 MB.

**slot-batch.** It runs one manifest as serial, concurrent, serial, and measures each phase. The second serial phase
controls for warm-up drift.
- **Inside the lock.** It runs only inside this PC's lock (`OPENCITY_LOCK_HELD=1`), so start it through `gpu-run --local`
  or `with-build-lock`. It refuses to run as a farm job (`OPENCITY_FARM_JOB`), and starts nothing while
  `~/.opencity/gpu-farm/PAUSE` is there.
- **Costs for k.** A job's first serial run sets its concurrent cost only when it exited 0, was sampled, and was neither
  capped nor stopped by the guard. Otherwise its seed or table cost is used. The budgets come from the machine as it is
  when the concurrent phase starts.
- **Phases and k.** It builds one shared dist first. After the first serial phase it works out from the measured peaks
  how many jobs (`k`) fit at once. With `k < 2` it stops and reports `DOES-NOT-FIT`.
- **The hold cap.** `--max-hold-min` (14) covers the whole hold, build included. No job starts with less than a minute
  of it left, a job's cap is cut to what is left, and a phase that cannot finish in time is skipped.
- **Output.** It writes `slot-batch.json`, `samples.ndjson` and per-job logs under `--out`, and it appends the peaks it
  learned to the cost table.

```
node scripts/gpu-run.mjs --local --lane=farm-slots -- node scripts/slot-batch.mjs --manifest=test-results/slot-trial/manifest.json --phases=serial,concurrent,serial --slots=3 --out=test-results/slot-trial --max-hold-min=14
```

A manifest is `{ "env": {...}, "jobs": [{ "id", "argv": [...], "env"?, "class"?, "exclusive"?, "cost"? }] }`.
- **Placeholders.** `{dist}`, `{out}` and `{phase}` in `argv` and `env` are replaced. `{out}` is `<out>/<phase>`.
- **Duplicates refused.** Two jobs with the same id, script or `--out` folder are refused.
- **Trial set.** Three slot-safe smokes that take `--dist` and `--out`: gate-smoke (`--world=legacy --existing-dist`),
  c14-animals-smoke (`--player --tiers=medium,low`) and bus1-shots (`--dist={dist} --existing-dist --tiers=medium`). Do
  not use c1-missions as it is: it reads every argument as a case name, ignores `--dist` and `--out`, and runs its own
  `vite build` into `dist/` unless `OPENCITY_SMOKE_BUILD` is set.

**Verdict.**

| Verdict | When |
|---|---|
| `GO` | All of these hold: concurrent is at least 1.3x faster than the serial mean; exit codes match serial; the guard never tripped; peak VRAM is at most 10700 MB; extra GPU spill is at most 512 MB; free commit stayed at or above 30000 MB. |
| `CPU-BOUND` | The speedup is below 1.15x and the CPU sat at the governor's cap. |
| `NO-GO` | Any other failure. |
| `DOES-NOT-FIT` | `k < 2`. |
| `INCOMPLETE` | A serial or the concurrent phase is missing. |

**First trial (2026-12-09, this PC, RTX 3080 Ti 12 GB).** The set above, one lock hold. It stopped in the first serial
phase, so there is no concurrent number:
- **gate-smoke** (legacy, MEDIUM, boot/walk/drive/shop) passed alone in 102 s on the real GPU (ANGLE D3D11). Its tree
  peaked at 9957 MB dedicated VRAM plus 2340 MB GPU shared (already spilling) and 19.1 GB commit.
- **c14-animals-smoke** passed every MEDIUM check. Then its LOW pass loaded the game a second time in the same browser,
  and the machine's commit rose from 75 GB to 91 GB in about 25 s (the job tree: 28 GB and growing, 10.1 GB VRAM,
  1.5 GB spilled). The trial's own watchdog stopped it at 81 % commit. That is the C16 pattern: a second game load in
  one Chrome.
  Fixed on 2026-12-09: every boot now gets a fresh page (see "A smoke that loads the game more than once" below).
- **Verdict for the 3080 Ti: DOES-NOT-FIT for game loads.** One game load fills the 12 GB card, so k = 1. On this PC
  the only safe parallelism is one gpu job plus cpu work beside it (builds, `node --test`, farm probes). Concurrent
  game loads belong on the 5090 (32 GB). The 5090 trial is still to run.

**Deploy and rollback.**
- **The PR-1 rule.** Stage 1 (PR-1) does not touch the farm itself. This must print nothing:

  ```
  git diff --name-only origin/master...HEAD -- scripts/gpu-farm scripts/build-lock.mjs
  ```

  So merging it needs no broker or runner restart.
- **Rollback.** To undo the scheduling, do not use slot-batch. Ports are unchanged unless `OPENCITY_SLOT` is set. When
  stage 2 brings broker slots, `slots: { gpu: 1 }` in the runner config is the rollback.

### Runner slots, routing, reservations (stage 2)

Stage 2 lets one runner run several jobs at once and lets people book a machine ahead.

**Slots.** A runner config may set `"slots": { "gpu": N, "cpu": M }`. The default `{ gpu: 1, cpu: 0 }` is one job at a
time, the same as before. N + M is at most 4 (slot k shifts ports by 10000 x k). cpu slots give way first.
- **What the runner reports.** Each `/claim` carries its slots, the next free slot, the jobs it runs (class, cost,
  live usage, start time), its free VRAM and commit (from the peaks sampler) and its `admission` overrides.
- **Who decides.** The broker runs `scripts/lib/admission.mjs` for that runner. It hands out a job only when the job's
  cost fits beside the running ones, its ports do not overlap, and starts are staggered (cpu jobs are not staggered).
  - **The stagger counts from the first step**, not from the claim. A job that is not cpu and is still in checkout,
    `npm ci` or the lock wait is reported as just started, so a second job is not admitted before the first has
    loaded anything.
  - **Foreign VRAM.** The runner sends its own `yield.vramMb` as admission's `yieldVramMb` (an `admission` override in
    its config still wins). A runner that tolerates a small model on its GPU (Mint: 4000 MB for Ollama) is then not
    refused GPU jobs by the broker's 1500 MB default while it does not yield itself. Without that, a single-slot
    runner, whose memory the broker cannot know (no sampler), got no gpu, blender or exclusive job while a 1.5-4 GB
    model was loaded.
  - **The runner logs why it waits.** The broker's `waiting` reason (`admission: ...`) goes to the runner log whenever
    it changes, idle or not, as well as to `/health`.
- **Exclusive jobs drain the runner.** While an exclusive job is first in line for a runner, the broker gives that
  runner nothing else, so its running jobs finish and the exclusive job then runs alone. The runner claims nothing
  more while an exclusive job runs.
- **Per-slot isolation.** Slot k (k > 0) gets its own checkout (`<checkout>-s<k>`), `OPENCITY_SLOT=k` (ports and the
  Chrome profile move with it), its own out and temp folders, and `OPENCITY_SMOKE_PORT` dropped. After a step the
  leftover sweep only kills pids seen in that job's tree, never a pid another job or the sampler owns.
- **Prepare and lock.** Git, `npm ci` and the vendor restore of different slots run one at a time (they share the npm
  cache and the GitHub fetch). The jobs share one lock hold, cpu jobs included: a local lane on the machine may hold the
  lock for a benchmark, and a farm `node --test` or vite build beside it would skew its frame times. After 30 min of
  one hold the runner starts no new job, so the hold ends. `"cpuSkipsLock": true` in a runner config lets cpu jobs run
  without the lock, for a machine with no local lanes.
- **When a runner stays at one job.** With an older broker (no `admission: 2` in its `/claim` answer), or when its
  config has `yield` (a desktop that is shared with other work), the runner runs one job at a time as before.
- **cpu jobs while the GPU is busy.** A runner that yields the GPU (another program uses it) still takes cpu jobs into
  its cpu slots (`cpuOk`), never past an exclusive job that is first in line.
- **Guard.** With more than one slot the runner samples the machine about every 1.5 s and stops a job (exit 137) when
  the guard in `scripts/lib/peaks.mjs` trips. Peaks of each job land in its log and in the cost table.
  - A sample older than 10 s is not reported to the broker, so memory counts as unknown and nothing starts beside a
    running job.
  - A sampler silent for 30 s (its PowerShell child died, a WMI hang) is restarted and tracks the running jobs again.
    Before, a dead sampler froze the memory report at its last values and the guard stopped running.
- **Self-update** also watches the `scripts/lib/**` modules that the runner and the supervisor import, not only
  `scripts/gpu-farm/**`.
  - **A failed pull.** When the supervisor's `git pull --ff-only` fails (local edits, no network), the runner skips its
    update check for 30 min (`OPENCITY_GPU_FARM_UPDATE_AFTER`) and runs jobs on the code it has. It used to exit 75
    at once, again and again, and claim nothing.
  - **STOP.** The supervisor also looks for STOP in the runner's own `home` (its config), not only in
    `~/.opencity/gpu-farm/`.
  - The supervisor itself only runs new code once it is restarted. The runner picks up its changes on its own.

**Tier-aware routing.** See "Quality tiers and runner caps": untiered browser jobs and gates go only to uncapped or
HIGH runners, and cpu-class jobs go to any runner. `gpu-run` uses the same check (`runnerTakes`) for its "nowhere to
run" and pin messages.

**Reservations.** `PAUSE` may hold `{ "by", "from", "until" }`.
- **Before `from`** (`upcoming`), the runner starts only jobs whose expected run time ends before `from`. The expected
  time is the p90 of the last 20 run times of the same scripts (1.5 x the longest with fewer than 3 samples, else 10
  min per step). Only runs that exited 0 are learned: a smoke that failed in 4 s would otherwise be offered a minute
  before a window and, fixed, run 10 minutes into it.
- **From `from`** (`active`), it claims nothing. Running jobs are handed back at their next step boundary with `POST
  /jobs/<id>/release`: the job goes back to the queue with no attempt counted, and its client prints "handed job ...
  back to the queue". An older broker (no `/release`) lets them finish instead.
  - If the window is cleared, or ends, before that boundary, the job carries on.
  - A job the broker matched against a claim sent before PAUSE was written is handed back unstarted. If the broker
    cannot take it back (four tries), the runner does not run it either: nothing heartbeats its claim, so the broker
    requeues it after 90 s.
- **At `until`** the window ends and the runner claims again. Without `until` it ends 3 h after `from`.

```
node scripts/gpu-farm/reserve.mjs --from=now --minutes=60 --by=bench-lane   # also --from=14:30 / +30m / ISO, --until=
node scripts/gpu-farm/reserve.mjs                                           # show the window
node scripts/gpu-farm/reserve.mjs --clear
node scripts/gpu-farm/wait-idle.mjs --timeout=20m                           # exit 0 when idle, 124 on timeout
```

`reserve.mjs --machine=<name>` refuses (exit 2) on any other machine, so a script cannot book the wrong one. Both
tools read the local runner's home (`OPENCITY_GPU_FARM_CONFIG` picks another config).

`reserve.mjs` does not replace or clear a window that someone else wrote while it is active or upcoming. That includes
a plain PAUSE written by hand, which has no `by`. It says whose window it is and exits 2. Pass `--by=<its owner>` to
change your own window, or `--force` to override.

**Idle notice.** `status.json` has `idleSince`, and the broker's `/health` lists `idle` and `idleSince` per runner.
`wait-idle.mjs` returns once the local runner runs nothing (also when no runner is running there).

**Gates are protected.** A pending gate job is never reaped when its client goes quiet, and another lane's client
cannot cancel it (`403`). Gates are offered first in claim order. A job is a gate when its lane is `gate`, `farm-gate`
(or either with a suffix), or when a step runs `scripts/gate-smoke.mjs` or `scripts/farm-gate.mjs`. That covers
`npm run gate -- --lane=m1e` and `farm-gate.mjs --lane=bus-2`, which submit under the feature lane's name. A
`world-matrix` job is routed like a gate (it needs HIGH) but not protected.

**Long-poll fix.** Before stage 2 the broker's `/claim` long poll ended at once on Node 24 (`req.destroyed` is true once
the body has been read), so runners polled every few seconds instead of waiting. It now checks the socket.

**Compatibility.** Old runners (no `slots`) are treated as `{ gpu: 1, cpu: 0 }`. Old clients' jobs work as before; jobs
without a class count as exclusive, so they never share a machine.

**Rollback.** `slots: { gpu: 1, cpu: 0 }` (or no `slots`) in a runner config puts it back to one job at a time.

### Stage 2 rollout (decision 2026-12-11)

Stage 2 (`lane/farm-stage2`, runner slots, tier-aware routing, runner self-update) is approved to merge. It closes a real gap:
an untiered gate could land on a capped runner and pass without testing MEDIUM or HIGH. The merge is coordinated with the
owner of the shared desktop runner first, because its runner self-updates onto the new code on the next poll. Order: refresh the
branch with master and run `tests/gpu-farm-stage2.test.js`; the shared machine's own agent confirms it is idle, sets
`"autoUpdate": false` or keeps `slots: { gpu: 1, cpu: 0 }` there if it wants one job at a time; merge; restart the supervisors
(the supervisor only runs new code after a restart); one short smoke per runner. Rollback is `slots: { gpu: 1 }` in that
runner's config, or `"autoUpdate": false` and a restart on the old commit.

**Status (2026-12-12).** `lane/farm-stage2` is merged with master (launcher v5, focus guard rounds 5-8). Desk 09
(DESKTOP-N09QOSU, RTX 5090) has `slots: { gpu: 1, cpu: 0 }` and `"autoUpdate": true`: it still runs one job at a time, it
takes the new code on its next poll, and its own agent restarts its supervisor after the merge lands. The broker on this PC
needs a restart to run stage 2 (admission, reservations, tier routing); runners that send no `slots` are treated as one gpu
slot, so the order of restarts does not matter.

## Machines

| Machine | GPU | Role |
|---|---|---|
| This PC (Windows) | RTX 3080 Ti | Lanes, the broker, local runs. It is not a runner; `gpu-run` uses its lock directly. |
| DESKTOP-N09QOSU (Windows) | RTX 5090 | Runner, the Blender runner too (Blender 5.2.2 LTS at `C:\Tools\Blender`). Checkouts `C:\LLM\gpu-farm\work` and `C:\LLM\gpu-farm\work-gamesystems`, runner code `C:\LLM\gpu-farm\OpenCity`. |
| Mint2026 (Linux Mint) | RX 7900 XTX (ANGLE on Vulkan, RADV) | Runner for builds (it has no Blender) and OpenCityBevy's release build and smoke; off browser smokes and benches (`"browser": false`, below) until it passes 10 MEDIUM smokes in a row, then up to MEDIUM (`maxTier`). Shares the XTX with on-demand local models; backs off while another program holds VRAM or keeps it busy. Steps run at `nice 10`. |
| Lenovo-HD620 (Linux Mint laptop) | Intel HD Graphics 620 iGPU (ANGLE on Vulkan, Mesa ANV) | Runner for smokes up to LOW (`maxTier`), builds and CPU-only checks, OpenCityBevy's tests; the weak reference machine for LOW and MINIMAL (below). No Blender. Steps run at `nice 10`. |

**Mint renders on the 7900 XTX through ANGLE on Vulkan.** Its `chromeArgs` are `--use-angle=vulkan
--enable-features=Vulkan`. `HigherRendererMemoryLimit` was removed after the hang described below. Chrome reports `ANGLE (AMD, Vulkan 1.4.318 (Radeon RX 7900 XTX (RADV NAVI31)), radv)`.
Two things here are not obvious:
- **Headless Chrome on ANGLE GL/EGL ignores `DRI_PRIME` and `--render-node-override`.** It always picks the Ryzen
  iGPU (`raphael_mendocino`).
- **Bonsai, the local llama.cpp model, is stopped (2026-12-05) to free the XTX.** Its supervisor
  (`aicc-llamacpp-supervisor`, a `systemd --user` unit that loads Bonsai onto the XTX on demand) is disabled.
  - Bring it back with `systemctl --user enable --now aicc-llamacpp-supervisor.service`.
  - The runner then yields while Bonsai holds VRAM (`yield.baselineMb` is the idle XTX, about 30 MB; `vramMb` 4000).
  - Ollama still runs and loads its models on demand; the runner yields to it the same way.

The fallback is the iGPU: Mint keeps its old config as `~/.opencity/gpu-farm.json.igpu` (ANGLE GL/EGL), which suits
functional smokes only.

**Lenovo-HD620 is the weak reference machine for LOW and MINIMAL (2026-12-09).** A laptop with no dedicated GPU: Intel
Core i7-7600U (2 cores, 4 threads), 32 GB RAM, Intel HD Graphics 620 (Kaby Lake GT2) on Mesa 25.2.8, Linux Mint 22.3.
It is the floor a LOW build must run on, for the browser now and for the Unity player later.
- **Config.** `"maxTier": "LOW"`, `"browser": false`, `"nice": 10`, `"memoryGuard": { "minAvailableMb": 3072,
  "maxVramPercent": 85 }`, `"chromeArgs": ["--use-angle=vulkan", "--enable-features=Vulkan"]`. Steps keep the farm's
  caps (4 steps per job, 15 min per step). It has no Blender. It also takes CPU-only work: `node --test` and
  `npm run sync -- --check` run there (626 of 627 tests pass in 76 s at `--test-concurrency=3`; the one failure,
  `a holder that ends early ...` in `tests/build-lock.test.js`, fails the same way on GitHub's Linux CI).
- **Node and Chrome live in the user's home.** Node 24 under `~/.local/opt/node24` (the distro's Node 18 is too old),
  and Chrome for Testing from `npx @puppeteer/browsers install chrome@stable`, behind a `current` symlink. The unit's
  `PATH` puts Node 24 first. No root was needed.
- **Only ANGLE on Vulkan (ANV) gives headless Chrome a GPU here.** ANGLE GL/EGL, and the `--use-angle=d3d11` the
  smokes hard-code, both leave the page with no WebGL context (`BindToCurrentSequence failed`). Chrome keeps the last
  of a repeated switch, so the wrapper now drops the caller's own `--use-angle=...` when the config sets one (it drops
  any caller `--key=...` the config also sets). Chrome reports `ANGLE (Intel, Vulkan 1.4.318 (Intel(R) HD Graphics 620
  (KBL GT2) (0x00005916)), Intel open-source Mesa driver)`.
- **The renderer check covers it.** `rendererMismatch` now takes three-digit model numbers (620), and a SwiftShader or
  llvmpipe renderer is always a mismatch.
- **Qualified** with seven pinned single-load `l1-player-car-smoke --world=real` runs in a row, MINIMAL and LOW
  alternating, each 56–71 s, `rendererMismatch: false`, lowest MemAvailable about 15 GB.
- **What it measures** (`opencity-gpu-bench --angles=vulkan --query=world=real`, vsynced, 1280×800, 20 s captures):

  | Tier | Scenario | Renders / s | Frame p50 / p95 ms | GPU p50 / p95 ms |
  |---|---|---:|---:|---:|
  | LOW | idle | 37.8 | 16.7 / 50.0 | 24.0 / 24.9 |
  | LOW | walk | 23.7 | 33.4 / 83.3 | 40.1 / 50.3 |
  | LOW | drive | 31.7 | 33.3 / 66.6 | 28.5 / 30.0 |
  | MINIMAL | walk | 30.1 | 33.3 / 66.6 | 30.7 / 39.7 |
  | MINIMAL | drive | 45.2 | 16.7 / 49.9 | 19.5 / 20.4 |

  The GPU is the limit: render submit is 12–19 ms of CPU p95 per frame. The MINIMAL runs logged a page error
  (`Cannot read properties of undefined (reading 'isReady')`), and MINIMAL idle drew 8 frames in 20 s.
- **Pinned-only (`"browser": false`) for now.** Before stage 2 a job that named no tier was not routed by tier, so an
  untiered merge gate could land here, run capped to LOW by `OPENCITY_MAX_TIER`, and "pass" without testing MEDIUM or
  HIGH. Stage 2's tier-aware routing closes that (untiered browser jobs and gates need HIGH). Once stage 2 is deployed,
  `"browser": false` can go; until then use it with `--machine=Lenovo-HD620`.

**Mint takes MEDIUM at most (`"maxTier": "MEDIUM"`).** W0's HIGH run on Mint (job `jmxaleu4e5eca`) hung with
`Runtime.callFunctionOn timed out`:
- **What crashed.** The third of four back-to-back HIGH page loads in one tab crashed Chrome's renderer process
  (SIGSEGV, core dumped, 15:55 UTC), about a minute into the run.
- **Why it hung.** Puppeteer then waited out its 180 s protocol timeout on the dead page.
- **What it was not.** The GPU process survived, the kernel logged no amdgpu reset or ring timeout, and nothing lost
  its context.
- **The likely cause.** Memory pressure on Mint's 15 GB of RAM: available memory fell from 10.4 to 4.8 GB during the
  run, with 1.2 of 2 GB swap in use.
- **The 5090 is fine.** The same job passed there.

So HIGH runs go to the 5090 and this PC. Smokes that reload one tab many times at HIGH should open a fresh page per
run, and fail fast on the page's `error` event instead of waiting for the protocol timeout.

**Mint is off browser jobs (`"browser": false`, 2026-12-05).** Its renderer crashed at every tier, not just HIGH: six
SIGSEGVs that day, all at the same address in Chrome with the same fault, MINIMAL and LOW jobs among them. The address
is one deliberate crash site, which is how Chrome's renderer kills itself when an allocation fails. Mint's root disk
was 97 % full and swap was in heavy use, which fits. Flaky crashes cost the lanes more than a third GPU saves, so Mint
keeps builds and non-browser jobs only. It gets browser jobs back after 10 back-to-back MEDIUM smokes pass pinned to
it (`--machine=Mint2026`).

**What a runner does about memory and disk.**
- **A temp folder per job.** Each job gets `TMPDIR` (and `TMP`, `TEMP`) set to `<tmpDir>/job-tmp/<job id>`, so
  Puppeteer's Chrome profile, cache and crash dumps land there. The folder is deleted when the job ends, and the whole
  `job-tmp` folder is cleared when the runner starts, which catches what a killed job left. Puppeteer already passes
  `--disable-dev-shm-usage`.
- **A memory log line on Linux.** The runner samples `/proc/meminfo` (and AMD VRAM) every second while a job runs and logs
  `memory: lowest MemAvailable X MB, swap in use up to Y MB, VRAM up to Z of T MB` at the end. The memory guard
  (below) acts on the same samples. A crash next to a low number is memory; a
  crash next to plenty of free RAM is something else.
- **Nothing a step starts outlives it.** A step ends when its own process exits. If processes it started still hold
  its output (a Chrome or crashpad that inherited the pipes), the runner waits 15 s, then stops them and keeps the
  step's exit code. The log says `the step exited, but processes it started still held its output`. Before this, the
  job hung past the step cap and its results never came back. After every step the runner also stops any leftovers.
  On Windows these are the step's descendants, found through their parent pid even when the parent has exited. On
  Linux they are processes still running in the job checkout. The log line is `stopped N process(es) the step left
  running`.
- **A job always ends (2026-12-07).** Seven jobs on the 5090 wrote their reports, then never returned (`jmxcee5poc00d`
  and six more). The runner log had `EPERM ... rmdir ...\job-tmp\<job>` for each: a Chrome still shutting down held the
  job's temp dir, `rmSync` threw from the runner's `finally`, and that skipped the upload and the `done` call. The
  job's log flusher was never stopped, so it went on heartbeating the claim for ever: no requeue, no step cap (the
  step was long over), and the client polled until its lane gave up. Now:
  - the temp dir is removed by `removeTree`, which never throws; a dir that is still held is retried before the next job;
  - any error that escapes `runJob` stops its timers and reports the job failed (`runner error: ...`);
  - result uploads stop after 10 min, `done` is retried, and a job older than 2 h (`JOB_CAP_MS`) is stopped;
  - the broker fails a claim older than 2.5 h (`JOB_CLAIM_MAX_MS`) even if its runner still heartbeats;
  - every blocking call that stops a step's tree (`taskkill`, the process list) has a timeout;
  - the step code is in `scripts/gpu-farm/step.mjs` (`runStep`, `killStepTree`, `removeTree`) and tested in
    `tests/gpu-farm.test.js`. `scripts/r3-farm-probe.mjs` is a read-only smoke that prints a runner's log tail and
    processes, for diagnosing a runner that looks stuck.

The smokes hard-code their Chrome args, so Linux GPU selection works through the config instead. Mint's config sets
`chromeArgs`; the runner writes `~/.opencity/gpu-farm/chrome-gpu.sh` and points `CHROME_PATH` at it. No smoke had to
change. Chrome keeps only the last `--enable-features` and `--disable-features` switch, and Puppeteer always passes
both, after the wrapper's args. So the wrapper merges those two lists into the caller's switches instead of putting
them in front. Before that merge, Mint's `--enable-features=Vulkan` was silently dropped; ANGLE still drew on Vulkan
because of `--use-angle=vulkan`.

**Why Mint's renderer died: the Linux sandbox caps a renderer's data segment at 8 GB.** The crashes were not RAM or
disk. Mint had 4.6 GB free and a 14 GB disk when one happened. A smoke that loads the game several times in one tab
leaves 3 or 4 old documents alive, each holding wasm and ArrayBuffer memory. A probe measured the renderer's VmData
at up to 6.6 GB against an `RLIMIT_DATA` of 8 GB (in `/proc/<pid>/limits`). An allocation over the cap makes the
renderer kill itself on purpose, and the segfault was always at the same spot. Windows has no such limit, which is
why the 5090 never crashed with the same heap pattern. `HigherRendererMemoryLimit` raises the cap to 16 GB.
**Do not use it.** The 8 GB cap is what stopped a runaway renderer before it took the whole machine, as the next
section shows. The runner strips it from `chromeArgs`.

**Mint hard-hung on 2026-12-05 (about 17:42 local time) and needed a power cycle.** The runner was taking 10 MEDIUM
requalification smokes, and the first one did this:
- **The trigger.** It ran `w0-world-smoke` from a snapshot older than `freshPage`, so it loaded the game a second time
  in the same tab.
- **The flag let it grow.** With `HigherRendererMemoryLimit` the renderer grew past the old 8 GB cap to 8.9 GB.
- **VRAM overflowed into RAM.** XTX VRAM use went from 9.4 GB to past its 24 GB, and amdgpu spilled the rest into
  system RAM (GTT, then TTM swap-out into shmem).
- **Memory ran out in about 30 s.** MemAvailable fell from 8.4 GB to 1.2 GB, and the 2 GB swap filled.
- **The OOM killer could not help.** GPU-held memory cannot be reclaimed by killing processes. It killed the desktop
  session and user services instead, and the box hung in amdgpu while it evicted VRAM under memory pressure.
- **The kernel log shows** `Out of memory: Killed process ... (chrome) ... anon-rss:8.9G` and `gpu_active:7.9G` in the
  OOM report, and no amdgpu ring timeout or reset before it.
- **Not involved.** Bonsai (stopped), Ollama (small and idle), and other farm jobs (one job at a time).

Three things changed:
1. **The flag is gone.** The runner removes `HigherRendererMemoryLimit` from `chromeArgs`.
2. **A memory guard.** On Linux the runner samples free RAM and VRAM (AMD, NVIDIA) every second while a step runs. If
   MemAvailable drops under `memoryGuard.minAvailableMb` (3072) or VRAM passes `memoryGuard.maxVramPercent` (85 %), it
   stops the step and everything the step started. The job then fails with `memory guard stopped the job: ...`. At
   17:41:46 on the day of the hang, about 20 s before the box hung, Mint had 2.8 GB free and 20 GB of VRAM in use.
   That reading trips both limits.
3. **The memory log line** also reports the highest VRAM use: `VRAM up to X of Y MB`.

Kernel-side settings would also help, but they need root, so they were not changed here:
- more swap than the current 2 GB;
- `power/control=on` for the XTX (or `amdgpu.runpm=0`), so the card is not runtime-suspended while memory is short.

Mint takes jobs again (seen 2026-12-22), but no browser jobs until it is requalified. Start with one pinned MEDIUM smoke from current master while
watching memory, then go on to the 10.

**A smoke that loads the game more than once should use a new page for each load.** Use `freshPage(browser, page)`
from `scripts/smoke-page.mjs` before each `goto`. It closes the old page, which frees that load's memory, and opens a
new one in the same browser context, so storage and the HTTP cache carry over as before. `w0-world-smoke.mjs` (four
loads per tier) uses it. `t6a-runner.mjs` already closed its page before each `open()`.
- **Listeners.** `freshPage(browser, page, { setup })` runs `setup(page)` on the new page. Put the script's
  `pageerror` / `console` / `response` listeners, `evaluateOnNewDocument` scripts and per-page CDP sessions there, since
  none of them carry over to a new page. Keys held on the old page are gone too.
- **A reload counts.** A save test that reloaded the page now opens a new page in the same context and goes to the same
  URL (`page.url()`). The game keeps its saves and settings in `localStorage`, which the context keeps.
- **Imported smokes.** `opencity-smoke.mjs` passes a `fresh` callback to the smokes it imports (combat, scenarios,
  vehicle models). Each of them requires it (it throws without one, instead of loading twice in one tab) and calls it
  before every load after the page it was handed.
- **The check.** `tests/load-sites.test.js` runs `scripts/lib/load-sites.mjs` over every script under `scripts/`. It
  fails on a `page.goto` or `page.reload` that can run on a page that already holds a game load, and on a new tab per load
  that never closes the old one. It follows each named function to its callers (a `boot(tier)` called in a tier loop)
  and into the smokes a script imports. Run it by hand with `node scripts/lib/load-sites.mjs`. It reads tokens, not a
  syntax tree:
  - Arms of one `if`, `?:` or `switch` (each arm ending in `break`/`return`/`throw`) and an `if` that returns or exits
    count as never running together.
  - A fresh page that may not run (`if (tier === 'HIGH') page = await freshPage(...)`, `if (fresh) ...`) does not
    count, unless every arm of that statement opens one. `if (loads++) page = await freshPage(...)` (every load but the
    first, which runs on a page the script just opened) counts. Only `freshPage(...)`, `fresh(...)`, `.newPage(...)`
    and `.launch(...)` are fresh pages; another `fresh...` name is an ordinary call.
  - A retry loop that leaves with an unconditional `break` or `return` after its `goto` is not a reload.
  - A helper that returns the tab it opened (`return { page, ... }`, as in `ast0-shots.mjs`) leaves the closing to its
    callers: the loop or function that calls it must close the tab.
  - It does not follow dynamic dispatch (`cases[name]()`, a function passed as a value).

  Anything else it gets wrong is accepted with `// fresh-page: ok <why>` on or above the load.
- **Fixed on 2026-12-09** (26 scripts): a7f-closeups, b1, b2, b3b, b4, b5, b7, b8, b9-buildings, c7, c8, c9, c13, c14,
  c16-wardrobe, effective-position, m1c-ab, opencity-smoke (with combat-smoke, scenario-smoke and vehicle-model-smoke),
  r7-7a-player, t1, v2, vehicle-crash and w1-weapon-captures.
- **Measured on 2026-12-09** on the 3080 Ti PC, `gpu-run --local`, one job at a time. The job steps were c14
  `--player --tiers=medium,low`, c13 `--shots --tiers=medium,low --weathers=clear,rain` and b8
  `--tiers=medium,low --kinds=lamp,hydrant`, before (origin/master 051c7bdd) and after the fix. Chrome commit is the
  automation Chrome's private bytes, sampled every 2 s:

  | Step | Before: Chrome peak | After: Chrome peak | Before / after |
  | --- | --- | --- | --- |
  | c14 (2 loads) | 36.8 GB, LOW piled on MEDIUM's 19 GB | 24.3 GB; fell to 2.7 GB when MEDIUM's page closed | passed / passed |
  | c13 (4 loads) | 41.2 GB at the third load, then the job guard stopped it (one process at 32 GB private) | 21.2 GB | stopped / passed |
  | b8 (2 loads) | 37.1 GB | 19.2 GB | passed / passed |

  The job-hygiene peaks record (`test-results/gpu-farm/<job>.json`, the whole job tree) showed the same. The before job
  (c14 + c13, stopped by the guard) peaked at 40.8 GB commit and 10.4 GB VRAM, and the before job for b8 alone at
  37.3 GB. The after job ran all three steps to exit 0 with a 24.4 GB peak and 10.3 GB VRAM. Machine commit peaked at
  84.7 / 89.6 / 84.9 GB before, against 74.2 / 69.1 / 67.3 GB after.

## Pieces

| File | What it does |
|---|---|
| `scripts/gpu-run.mjs` | The client: local-first, then snapshot, push, queue, stream, copy back, record. |
| `scripts/gpu-farm/broker.mjs` | The queue: HTTP on port 47710 on this PC. State in `~/.opencity/gpu-farm/broker/state.json`; logs and result files spool there until the client copies them. |
| `scripts/gpu-farm/runner.mjs` | Claims a job, fetches the ref from GitHub, checks the sha, restores vendor and `node_modules` when their locks change, takes this machine's build lock, runs the steps, uploads `test-results/`. |
| `scripts/gpu-farm/supervise.mjs` | Keeps one runner alive. Fast-forwards the runner clone to `origin/master` before each start; a runner exits 75 when its own code changed upstream. |
| `scripts/gpu-farm/core.mjs` | The repos table, allow-list, queue, pinning, result-path and GPU-yield logic (`tests/gpu-farm.test.js`). |
| `scripts/gpu-farm/config.mjs` | Per-user config, `~/.opencity/gpu-farm.json`. |
| `scripts/farm-bevy.mjs` | OpenCityBevy on both Linux machines (above). `farm-bevy-job.mjs` is the runner's side, `lib/farm-rust.mjs` and `lib/farm-bevy-plan.mjs` the rules (`tests/farm-bevy.test.js`). |
| `scripts/farm-capacity-check.mjs` | A read-only look at a Linux runner: RAM, disk, CPU, tools, libraries, farm folder sizes. Run it with `gpu-run.mjs --machine=X --remote`. |

**The queue.** A job is `pending`, then `claimed` (fenced by a random claim token), then `done` or `failed`. A job
can also be `cancelled` or `local` (a run on this PC, recorded so `--same-machine-as` can point at it).
- A plain cancel only takes a pending job; that is the "this PC came free first" race.
- `POST /jobs/<id>/cancel?running=1` also cancels a claimed job by voiding its claim token. The runner's next log
  flush (every 1.5 s) gets 409, and it kills the step tree and skips the upload.
- The broker also cancels a job whose client has not polled for 5 minutes. Claims are atomic because one broker process owns the table. A claimed job whose runner is silent for 90 s goes
back to pending once; the second time it fails. Finished jobs are forgotten after 24 h.
- **A stalled broker blames nobody.** The broker reaps every 15 s. A gap of over a minute between reaps means the
  broker itself was not running, because this PC was paging hard or asleep. Then no poll or heartbeat could reach it,
  so every queued job and claim first gets a fresh grace period. The broker logs and alerts
  `gpu-farm.broker.stall` ("the broker did not run for N s"), and `/health` shows `lastStall`.
  - This happened on 2026-12-05. A local smoke's Chrome GPU process grew to 41 GB of commit, which pushed this PC to
    its commit limit, and services timed out. Before the grace period, the first reap after such a stall cancelled
    every queued job, because it ran before the clients' delayed polls arrived.

The Pi's agent-db task queue was the first choice for the backbone. Its credentials were rotated and no new tokens may
be made, so the broker runs on the machine where the lanes and their results already are. The transport is plain HTTP
on the LAN; nothing goes through Forgejo or the Pi's storage.

**GPU back-off.** Before claiming, an idle runner checks its GPU. On NVIDIA it uses `nvidia-smi` compute apps and
utilisation. On AMD it reads amdgpu sysfs: `mem_info_vram_used` above `yield.baselineMb`, and `gpu_busy_percent`.
If another program holds at least `yield.vramMb` or the GPU is at least `yield.util` % busy, the runner reports
`yielding` and claims nothing. It claims again only after `yield.quietSeconds` of continuous quiet. The voice lane is
never asked for anything. A job that is already running is not interrupted; it is capped at 15 min per step.

**Room for another program, during a job too (Linux).** `yield.minFreeVramMb` is video memory that must stay free, for
instance what a local model needs to load at any time. The runner reads the card every second, AMD from sysfs and NVIDIA
from one long-lived `nvidia-smi` (`scripts/lib/nvidia-card.mjs`).
- It claims a job only while `minFreeVramMb` + `yield.jobVramMb` (what one job takes) is free. A card that does not
  answer has no room.
- When a running job, or another program beside it, leaves less than `minFreeVramMb` for `yield.asideSeconds` (default
  0), the runner stops the step and gives the job back to the queue. No attempt is counted and it is not a failure.
  In those seconds the game's own `scripts/smoke.mjs` can make room by itself (`OPENCITY_SMOKE_CARD_KEEP` in `env`) and
  play that script again later, which keeps what the job has done so far.
- `yield.beside` lets a job run while the model is loaded: `{ "process": "<name in /proc/<pid>/comm>", "minFreeVramMb": 4000,
  "jobVramMb": 1500, "programs": 1, "env": { "OPENCITY_SMOKE_SIDE": "1" } }`. As long as that program is on the card (NVIDIA), these
  two amounts hold in place of the ones above, its own memory and the card's utilisation no longer make the runner yield, and
  `env` goes to every job that starts then. A job with more than `programs` programs on the card for `asideSeconds` goes back to
  the queue too. When the model was on the card during a job's steps, the job's log ends with a line `MODEL ON THE CARD during this
  job: ... from to`, and its results hold `<records>/<job>/model-on-card.json`: repeat a measured frame time that has it. Anything else that needs the card is made room for as before.
- Set `memoryGuard.maxVramPercent` above what the other program and the jobs take together: that guard fails the job.

## Configuration (`~/.opencity/gpu-farm.json`, per machine, never in the repo)

```jsonc
// this PC: nothing needed (the broker listens on 0.0.0.0:47710, clients use 127.0.0.1)
// a runner:
{
  "broker": "http://<broker-pc-lan-ip>:47710",
  "checkout": "<a folder for the job checkout>",
  "chrome": "<chrome or chromium binary>",
  "chromeArgs": ["--use-angle=vulkan", "--enable-features=Vulkan"],  // Linux only; HigherRendererMemoryLimit is stripped
  "env": { "DRI_PRIME": "pci-0000_03_00_0" },                         // optional, Linux
  "gpu": "AMD Radeon RX 7900 XTX (radeonsi)",                         // optional name override (no nvidia-smi)
  "yield": { "baselineMb": 30, "vramMb": 4000, "util": 50, "quietSeconds": 30,
             "minFreeVramMb": 24000, "jobVramMb": 2500, "asideSeconds": 10 },  // these three optional: room for another program
  "nice": 10,
  "maxTier": "MEDIUM",                                                // optional: heaviest quality tier this runner takes
  "browser": false,                                                   // optional: no Chrome jobs unless pinned here
  "memoryGuard": { "minAvailableMb": 3072, "maxVramPercent": 85 },   // optional, Linux: stop a step before RAM runs out
  "cpuPercent": 50,                                                   // optional, Windows: CPU cap for the job tree (100 = none)
  "tmpDir": "<optional folder with room; jobs get <tmpDir>/job-tmp/<job>; default ~/.opencity/gpu-farm>",
  "blender": "<optional Blender binary; default C:\\Tools\\Blender\\blender.exe, else blender on PATH>",
  "unityPlayer": false,                                               // optional: no Unity player jobs on this runner
  "slots": { "gpu": 1, "cpu": 0 },                                    // optional (stage 2): jobs at once; default one gpu slot
  "admission": { "reserve": { "vramMb": 1500, "commitMb": 24000 }, "maxVramPercent": 85 }, // optional (stage 2): DEFAULT_CAPACITY overrides
  "home": "<optional state folder; default ~/.opencity/gpu-farm (PAUSE, STOP, status.json, runner.log)>",
  "autoUpdate": true,                                                 // optional: false = never restart on new runner code
  "unityEditor": "6000.3.27f1", "unitySlots": 2,                     // optional, the Unity-licensed PC only: unity-editor jobs
  "repos": { "gamesystems": "<optional clone URL; default: OpenCity's origin with the repo name swapped>" },
  "secret": "<optional shared secret; if the broker config has one, every machine needs it>"
}
```

`OPENCITY_GPU_FARM_URL`, `OPENCITY_GPU_FARM_SECRET` and `OPENCITY_GPU_FARM_CONFIG` override the file.

## Start and stop

**Broker (this PC).** `gpu-run` starts it detached if nothing answers on 127.0.0.1:47710.
- Parallel clients agree through `~/.opencity/gpu-farm/broker/start.lock`, created exclusively. One client starts the
  broker, and the others wait up to 30 s for it to answer. The lock is stale once its client has died or after 20 s.
- To start it by hand so it outlives the shell, **hidden** (`ShowWindow = 0`). Without that startup info Win32_Process
  Create opens a visible console: the broker's `cmd.exe` window sat on the user's desktop holding the foreground
  (found 2026-12-11).

```powershell
$hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine = 'cmd.exe /d /c ""C:\Program Files\nodejs\node.exe" scripts\gpu-farm\broker.mjs >> %USERPROFILE%\.opencity\gpu-farm\broker.log 2>&1"'
  CurrentDirectory = 'C:\Devstuff\GameDev\temp\opencity-broker'; ProcessStartupInformation = $hidden }
```

**Updating the farm code on this PC.** The broker runs from its own worktree (`temp/opencity-broker`, detached at a
master commit). The shared main checkout follows origin/master by itself (the broker's fast-forward, above); lanes run
gpu-run from their own worktrees. When a file of a running checkout must be replaced by hand:
- Replace each file atomically: write a copy beside it, then rename it over the original
  (`git show <sha>:<f> > <f>.new && mv -f <f>.new <f>`). Never edit those files in place.
- Node reads every module when a process starts. So a client that is already running keeps its code, and only a client
  starting at that same moment could read a half-written file.
- First check that each file still matches a committed version (`git hash-object`), so you do not overwrite another
  lane's local edits.
- Then restart the broker while no runner is uploading results.

**Launcher version (`scripts/lib/launcher-version.mjs`).** `/health` carries the broker's `launcherVersion` and every
runner reports its own when it asks for work. gpu-run, with-build-lock, a7g-locked and m1c-locked refuse to start
anything (exit 2, "stale launcher ... pull it") when the checkout they run from, the checkout the job runs in,
origin/master (as last fetched), the broker or a runner on this machine has a newer version; an older broker only warns.
The origin/master check (and gpu-run's check of an OpenCityUnity checkout against its origin/main) **fails closed**:
it reads the ref's commit and the marker in one `git cat-file --batch` capped at 4 s, or nothing at all while the ref
(`.git/refs`, `packed-refs`) still names the commit it read last. When git is slower, it uses the last version it read
from that repo if that read is at most 30 min old (`~/.opencity/launcher-origin.json`, warning "using the last version
read"); older, or none, refuses with "cannot tell whether origin/master has a newer launcher ... retry in a minute". The
same file keeps the newest origin commit any clone of the repo has read, and a launcher older than that refuses too
("git fetch first"). A missing marker file on the ref counts as v0; the check is never skipped.
Round 6: gpu-run guards every local player it would start, with or without `--artifact` (`guardLocalPlayers`: a program named
OpenCity.exe/.x86_64, or any .exe/.x86_64 with a Unity data folder or UnityPlayer.dll next to it, has its boot.config held to
127.0.0.1 or the job is refused, exit 2). Farm runners guard every player step through the artifact they unpack.
Round 7 (second line of defence, no command-line parsing): `scripts/lib/hidden-steps.mjs`, which every local launcher runs its steps
through (gpu-run, with-build-lock, a7g-locked, m1c-locked), scans the folders each step names (resolved with PATHEXT like cmd, also
inside `cmd /c`, `powershell -c`, `node -e` strings and .bat/script files, three levels deep) for Unity players (`*_Data/boot.config`)
and rewrites any non-loopback boot.config to 127.0.0.1 (logged: "development player: ... rewritten"); one that cannot be made safe
refuses the step (exit 2). While the step runs a watch (a process query every ~3 s after the last one finished;
`OPENCITY_FOCUS_WATCH_MS`, 0 = off) stops any Unity player in the step's own process tree whose boot.config is not loopback (exit 137,
own descendants only). Arguments `-player-connection-*`, `-wait-for-managed-debugger`, `-debugger-agent` are refused in any step. The
orphan-shells sweep finds clones ten levels deep and under `<clone>/test-results/` (three levels; render folders skipped), about 0.5 s.
Bump `LAUNCHER_VERSION` in any commit that changes how local jobs are hidden or shown, then redeploy the broker
(`git -C <broker worktree> checkout --detach <sha>`, kill its pid from `/health`, start it again hidden from that
worktree, as above). Runners restart by themselves when those files change on origin/master.
- Since v3 the broker enforces it too (`MIN_CLIENT_LAUNCHER`, `MIN_RUNNER_LAUNCHER` in launcher-version.mjs; `/health`
  shows both): a submit or local record without `launcherVersion` >= 5 (round 6; it was 3) gets HTTP 409 "stale launcher", and a runner that
  claims with a version under 2 gets no job (`refused` in the reply, one line in broker.log). A runner on v3 also
  refuses a job whose `launcherVersion` is too old (an older broker may still hold one), with exit 2 before anything starts.
- Since v3 `scripts/opencity-gpu-bench.mjs` refuses to start Chrome on Windows outside a private desktop or farm job, and
  `--headed` anywhere except on a private desktop (this PC through gpu-run, or a Windows runner's), unless
  `OPENCITY_ALLOW_VISIBLE=1` outside the farm (`headedProblem` in scripts/lib/chrome-args.mjs).
- `node scripts/desktop-watch.mjs --out=<file.jsonl>` watches the Default desktop: a SetWinEventHook (foreground changes,
  every top-level window created or shown, as they happen) plus a 200 ms poll, never titles; every event names the
  window's process chain and, for a foreground change, the chain of the process that was in front before.
  `--summarize=<file> --roots=<pids>` says whether a test or daemon took a window or the focus (`ok`: none shown, no
  focus taken); a process counts as ours when a root or a test program is in its chain, or an agent host
  (`--ancestors=node.exe,claude.exe,codex.exe`, the default; `none` turns it off) is a parent. The proof tables are in
  docs/evidence/no-window-v3/ and docs/evidence/focus-guard-v4/.
  Since round 4 a Git Bash shell (bash, sh, sleep, cygwin-console-helper) in the chain counts as ours too unless the
  chain runs through `mintty.exe` (the user's own Git Bash): an orphaned agent loop has no agent host left above it. The
  sampler checks each cached process against the live process's creation time before naming it (Windows reuses pids),
  reads the table again when it finds another process under a known pid (`reusedPids` in the tick lines), and ends a
  chain at `pid:(exited)` where a parent pid now names a process younger than its child.
  Since launcher v5 it also catches Windows Firewall prompts (rundll32 `FirewallControlPanel.dll,ShowNotificationDialog`,
  started by the firewall service, so the chain never names us): it reads their command line, which names the program
  that opened a socket (`fw` on the window events, one `fwprompt` line per prompt at the start and every 10 s). A
  prompt is ours when that program is in `~/.opencity`, an agent scratchpad or the projects folder, is a Unity
  program, or ran in one of our windows' processes in the 120 s before it; `ok` then fails. Prompts already up when
  the watcher started are counted apart (`earlierFirewallPrompts`).
- `node scripts/orphan-shells.mjs [--kill] [--min-age-min=15]` lists agents' Git Bash shells whose Windows parent has
  exited, whose command line points into the Claude scratchpad, `~/.claude`, `~/.codex` or the projects folder, and that
  are older than the limit. `--kill` ends one (taskkill /T) only when its whole tree is Git's MSYS programs (a loop of
  bash, sleep, grep); a tree running node, Unity or Chrome is reported and left alone. `--install [--every-min=5]`
  copies it to `~/.opencity/orphan-shells/` and registers the scheduled task "OpenCity orphan shells" (`wscript //B`
  starting node with a hidden window, no focus change) that runs `--kill` every 5 min; `--uninstall` removes the task.
  Every kill or orphan left alone goes to `~/.opencity/orphan-shells/log.jsonl`. With `--kill` it also retires the
  pre-v5 lock names in the separate OpenCity clones under the projects folder and worktrees under the projects folder (`--projects=<dir>`; any depth, bounded to 40000 folders and 15 s, never
  inside node_modules, Library, .git, .vendor-cache, test-results or a Unity project; worktrees are read from each
  clone's `.git/worktrees/*/gitdir`), when a name is absent or abandoned; a lock a live job holds is left for the next sweep.

To stop it, kill the pid in `~/.opencity/gpu-farm/broker/broker.pid`. Jobs survive a restart. To check it:
`curl http://127.0.0.1:47710/health` lists the live runners, the `stale` ones and job counts, and `/jobs` lists the
last 50 jobs.

**Which runners are live.** A runner is live when the broker heard from it in the last 30 s, either asking for work or
heartbeating the job it runs (then `busy` names that job). Until 2026-12-05 only asking for work counted, so the 5090
dropped off `/runners` during every long bench and `gpu-run` said `no matching runner is live` while it was working.
Known runners are kept in `state.json`, so a restarted broker still knows which ones should come back.

**When a runner goes quiet.** After 2 min of silence:
- **The broker alerts once.** It writes a line to `broker.log` and sends a `warn` with event `gpu-farm.runner.lost` to
  the central log store through the logger skill's client. When the runner returns it sends an `info` with event
  `gpu-farm.runner.back`.
  - The client is `alertLogger` in the broker's config, `OPENCITY_GPU_FARM_LOGGER`, or
    `~/.claude/skills/logger/log.js`.
  - It reads `PIAPI_URL` and `PIAPI_TOKEN` from the environment and runs with fixed arguments, never through a shell.
- **`gpu-run` warns.** It prints `warning: runner <name> ... not heard from for N min` before it routes a job.

**Runners.**

| Machine | Starts at login | Start now | Stop |
|---|---|---|---|
| DESKTOP-N09QOSU | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\opencity-gpu-runner.vbs` (hidden `node supervise.mjs`), and the scheduled task `OpenCity GPU runner watchdog`, which runs the same `.vbs` every 5 min | `Invoke-CimMethod Win32_Process Create` with the same command line, so it is outside any agent's process tree | `New-Item ~\.opencity\gpu-farm\STOP` (graceful: it finishes the current job), or kill the pids in `~\.opencity\gpu-farm\supervisor.pid` and `runner.pid`. Delete `STOP` and start it again to resume. |
| Mint2026 | the `systemd --user` unit `opencity-gpu-runner.service` | `systemctl --user start opencity-gpu-runner` | `touch ~/.opencity/gpu-farm/STOP` (graceful), or `systemctl --user stop opencity-gpu-runner` (and `disable` to keep it off) |
| Lenovo-HD620 | the same `systemd --user` unit, with linger; it runs Node 24 from the home dir | the same | the same |

Logs are in `~/.opencity/gpu-farm/runner.log` on each runner.

**The supervisor is single-instance.** It touches `~/.opencity/gpu-farm/supervisor.alive` every 30 s. A second copy
exits at once while the pid in `supervisor.pid` runs and that file is under 90 s old. So the watchdog task can start
it every few minutes: it brings back a supervisor that died, and does nothing while one runs. `STOP` still wins: a
supervisor that finds it exits, and the watchdog's next start exits too until `STOP` is deleted.

**Pausing a runner for other work** (a benchmark or game test on the same PC). Unlike `STOP`, `PAUSE` keeps the
runner up: it finishes the job it is running, then claims nothing while `~/.opencity/gpu-farm/PAUSE` exists. The file
may hold `{"by": "<who>", "until": "<ISO time>"}`. Without `until` the pause lapses 3 h after the file was last written,
so a forgotten file cannot stall the farm. With `from` it is a reservation window (stage 2, below).
`~/.opencity/gpu-farm/status.json` says what the runner is doing:

```jsonc
{ "state": "idle" | "running" | "yielding: ..." | "reserved by ...",
  "job": "<first running job id or null>", "jobs": ["<ids>"], "running": 2, "slots": { "gpu": 1, "cpu": 0 },
  "since": "<ISO>", "idleSince": "<ISO, or null while a job runs>", "pid": 1234,
  "reservation": { "state": "upcoming" | "active", "by", "from", "until" } | null }
```

To measure without the farm in the way:

1. `node scripts/gpu-farm/reserve.mjs --from=now --minutes=60 --by=<who>` (or write `PAUSE` by hand).
2. `node scripts/gpu-farm/wait-idle.mjs --timeout=20m` returns once the runner runs nothing.
3. Measure, then `node scripts/gpu-farm/reserve.mjs --clear` (or delete `PAUSE`).

To add a machine: clone OpenCity, run `npm ci`, install Chrome, write `~/.opencity/gpu-farm.json`, and start
`scripts/gpu-farm/supervise.mjs` the same way.

## Security model

- **The queue never carries a shell string.** A job is argv, checked against the allow-list by the client, again by
  the broker, and again by the runner before anything runs. Runners spawn without a shell. The only code a runner
  executes is code in the `kblood/OpenCity` or `kblood/GameSystems` repo at the exact commit the job names, or an
  OpenCityUnity player build uploaded to the broker from this PC (loopback only) and checked by its sha256. It
  fetches that commit from GitHub, not from the broker, and refuses to run if the fetched ref is not that sha. Only
  the repo owner can push there. A GameSystems job can run only Blender with one script from that commit; Blender
  always starts with `--factory-startup`, so no local add-ons or startup files run. An OpenCityBevy job is an OpenCity script
  that fetches one named commit of `kblood/OpenCityBevy` and runs fixed cargo and smoke commands on it (the build scripts and
  tests of that commit and of the crates in its `Cargo.lock` run too).
- **Arguments** cannot name parent directories or absolute paths, and cannot contain shell syntax. **Environment
  variables** are limited to the prefixes listed under "Commands that can leave this PC".
- **Broker access.** Submitting, cancelling, uploading artifacts and downloading results are loopback-only, so only processes on this PC
  can queue work. Runner calls are accepted only from private and tailnet addresses. Every runner write (log, file,
  done) needs the claim token of a job that runner currently holds. With `secret` in the config, every call must
  also send `x-farm-secret`.
- **Results** are written only under the repo's result roots in the requesting checkout: `test-results/` for
  OpenCity and OpenCityUnity, `renders/` and `tests/out/` for GameSystems. A path containing `..`, an absolute path, or one outside
  those roots is dropped by both the broker and the client.
- **The repo** holds no IPs, user names or secrets; those live in each machine's `~/.opencity/gpu-farm.json`.
  Snapshot branches are public, like the rest of the repo, and are deleted when their job ends. CI ignores `gpu/**`.
  Files that look like secrets are never snapshotted.
