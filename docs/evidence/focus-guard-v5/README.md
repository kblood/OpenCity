# Focus guard round 4: hook-sampler proof (2026-12-11)

`scripts/desktop-watch.mjs` watched the Default desktop of the lane PC (the user's desktop) for 50 min, from 17:17:20
to 18:07:20 UTC. It ran two checks at once:

- a SetWinEventHook that sees foreground changes and every top-level window as it is created or shown;
- a 200 ms poll of the foreground window and of the top-level windows.

The ownership rules are the same as in [focus-guard-v4](../focus-guard-v4/README.md). Round 4 adds two things:

- An agent shell chain (`bash`, `sh`, `sleep`, `cygwin-console-helper`) counts as **ours** unless mintty is in it.
- Parent chains are safe against pid reuse. Each pid has a creation time, and a parent created after its child is
  shown as `pid:(exited)`.

Conditions during the proof:

- Other lanes kept running, among them U7b crowd work in OpenCityUnity and lodkit A/B. CPU load was near 100 %.
- `git show` regularly took longer than 10 s.
- The broker was the v4 process; the summary roots are its pid.
- OpenCity was at b7cf72e0 / c8906df1 and OpenCityUnity at 82bcf2e.

Files:

- `summary.json` covers the whole 50 min.
- `runs-summary.json` covers the window of each run below.
- Both come from `node scripts/desktop-watch.mjs --summarize=<file> --roots=<broker> [--from= --to=]`.

## Result: 3000 s, 14841 polls, 1521 hook events

| run | what | exit | our windows (hidden / shown) | our fg changes |
|---|---|---|---|---|
| chrome try 1 | gpu-run bench. **Refused by the new fail-closed check**: `git show origin/master:…launcher-version.mjs` took longer than 10 s and nothing was cached, so nothing was started | 2 | 2 / 0 | 0 |
| chrome try 2 | gpu-run --local; the worktree had no vendor (fixed with `tools/fetch-vendor.mjs`) | 1 | 8 / 0 | 0 |
| chrome try 3 | gpu-run --local bench. Chrome started on a private desktop, then the bench hit a puppeteer protocolTimeout under full load | 1 | 68 / 0 | 0 |
| orphan demo | deliberately orphaned Git Bash loop (parent gone, own hidden console); watchdog run, then `--kill` | | 39 / 0 | 0 |
| scheduled watchdog | `schtasks /Run` of "OpenCity orphan shells": killed another lane's orphaned loop (pid 38808, 650 min old) | 0 | 15 / 0 | 0 |
| **chrome smoke** | gpu-run --local: `vite build` and `boot-probe --world=legacy --tier=MINIMAL`, headed Chrome on private desktop `OpenCitySmoke-*`. The **cached** origin launcher version was used (git took longer than 10 s): "using the last version read from it, v4". Boot was ready in 218 s | **0** | 21 / 0 | 0 |
| **whole 50 min** | everything above, plus every agent's shells and the daemons | | **470 / 0** | **0** |

In the whole window the foreground changed 0 times by the hook count, 0 times by the poll count, and 0 times by
other programs.

### What the watchdog changed

The orphaned loop (pid 38808, a U7b lane loop waiting since 07:49 for a marker that never came) made **386** console
window events between 17:17:30 and 17:39:56. These were `bash` → `cygwin-console-helper` → `conhost`. This is the
"visible console flash" class: none was visible in this window, but the class has taken the user's focus before.

The scheduled watchdog killed the loop at 17:39:56, and its last event is at that second. In the 28 min after it, all
agent shells together made 9 shell console events.

The demo loop went through these steps:

1. It was started with `Start-Process -WindowStyle Hidden`, because libuv's kill-on-close job kills a non-detached
   child.
2. Its parent exited.
3. `orphan-shells.mjs` reported it and left it alone ("younger than 180 min").
4. `--kill --min-age-min=1 --scope=<test dir>` killed it. `tasklist` then confirmed that it was gone.

### Slot refusal (OpenCityUnity guard v3)

The editor lock was held through unity-run's slot semaphore on slot s3. A checkout of a stale snapshot (126 files
differ, editor launcher v0) was then:

- refused by the reference-transaction hook: "the slot is back at 0e42356c…: the files the refused checkout wrote
  were put back";
- left with HEAD unchanged;
- left with the slot's tracked files at HEAD. The untracked `Assets/StreamingAssets` was not touched.

### Other processes (not ours)

- Windows shown: Steam `steamwebhelper` (10), GOG Galaxy notifications (2), and 12 SHOW events that could not be
  attributed (the window and its thread were gone before the out-of-context hook ran; the poll saw none of them).
- No foreground change by any program.
- A user tray program starts `powershell` every few seconds with hidden windows only.

## Caveats

- The 50 min run used the sampler as committed in b7cf72e0. Its `reusedPids` counter also counted entries that had
  no recorded creation time (368 at the end). The counter now counts only real reuse. With the fix, a 90 s check
  reads `reusedPids 0` and `refreshes 16`. Attribution was not affected: both versions re-read the process table.
- Chrome try 3 failed in the bench script, not in the launcher. Chrome ran on the private desktop and showed no
  window.
