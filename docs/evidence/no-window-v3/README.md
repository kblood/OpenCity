# No test window, no focus change: launcher v3 proof (2026-12-11)

`scripts/desktop-watch.mjs` sampled the Default desktop of the lane PC every 200 ms. On each sample it recorded the
foreground window and every new or newly shown top-level window, with the process chain of each. It never reads
window titles. Each event is attributed:

- **test**: a Unity program (editor, player, licensing client, package manager, bee), or a process whose chain passes
  through one of the roots.
- **roots**: the gpu-run client of the run, the broker (`node` pid and its hidden `cmd`), and the milestone-deploy
  watcher.
- **other**: everything else. This is the user's apps and other agents' shells.

Files in this folder:

| file | contents |
|---|---|
| `runs.tsv` | per run: start and end time, exit code, client pid |
| `proof-summary.json` | the summarizer output for each run and for the whole window |
| `baseline-summary.json` | the same for the 30 min before the fix |

## After: launcher v3 (OpenCity 3fd635ec, OpenCityUnity 293147f)

Conditions during the proof:

- Broker v3 was redeployed hidden.
- All three runners were on v3; the 5090 reports `privateDesktop: true`.
- The milestone watcher had been restarted from `temp/oc-coord-ms`, fast-forwarded to 3fd635ec.
- Other lanes kept working on this PC throughout (CPU at 100 %).

The sampler ran for 1656 s and took 6960 samples, averaging 238 ms per sample under that load.

| run | what | exit | s | samples | test windows | test fg changes | verdict |
|---|---|---|---|---|---|---|---|
| playmode-try1 | gpu-run → unity-run PlayMode, private desktop (slot s2) | 1 ¹ | 258 | 1064 | 0 | 0 | PASS |
| editmode | gpu-run → unity-run EditMode, private desktop (slot s2) | 0 | 532 | 2173 | 0 | 0 | PASS |
| player | gpu-run --local Unity player smoke, route player-city LOW, private desktop | 5 ² | 643 | 2607 | 0 | 0 | PASS |
| chrome | gpu-run --remote Chrome gate smoke (vite build + milestone-gate-smoke MEDIUM) on the 5090 runner | 0 | 94 | 491 | 0 | 0 | PASS |
| playmode | gpu-run → unity-run PlayMode, private desktop (slot s1) | 0 | 92 | 500 | 0 | 0 | PASS |
| player2 | gpu-run --local Unity player smoke, LOW, 300 frames, private desktop | 0 | 7 | ~28 | 0 | 0 | PASS |
| **whole window** | all of the above, plus the broker and watcher in between | | 1656 | 6960 | **0** | **0** | **PASS** |

Totals for the whole window:

- The foreground never changed. It stayed on the user's terminal, which was the foreground when the sampler started.
- No window of a test, the broker or the watcher appeared on the Default desktop, hidden or visible.
- The only visible new windows were Steam's (`steamwebhelper.exe`, started by the user's Steam).
- Every other new window was hidden. These were mostly scheduled `wscript`/`powershell`, and agent shells (`bash`,
  `pwsh`, `node`, `conhost`).

Notes:

- ¹ The first PlayMode try never reached the tests. Unity's package manager did not answer within its 30 s IPC timeout
  while CPU was at 100 %. The retry passed.
- ² The player rendered on its private desktop (screenshots were written), then hit the smoke's own 600 s timeout
  under load. player2 is a short smoke that passed.

## Before: v2 code, 30 min baseline

The baseline ran 05:56–06:26 on the same PC, with the old broker console and the old milestone watcher.

| source | windows on the user desktop | of them visible | foreground taken |
|---|---|---|---|
| milestone-deploy `--watch` (old code, pid 16196): `git` consoles | 117 | 34 | 16 |
| broker started through WMI without `ShowWindow=0`: its `cmd` console | (already open) | 1 | 15, and it was the foreground at the start |
| other lanes' unity-run (old code, started directly): Unity, package manager, bee | 9 | 1 (`bee_backend`) | 0 |

That is 31 foreground changes in 30 minutes, every one caused by a farm or deploy process.

## What changed

- **unity-run** (OpenCityUnity `tools/unity-run.mjs` + `tools/private-desktop.ps1`) starts every editor run on a desktop
  of its own, `OpenCityUnityRun-<pid>`. That covers EditMode, PlayMode, builds and `-executeMethod`.
  - The run is in a kill-on-close job with silent breakaway, so the shared licensing client survives.
  - The Unity pid goes into the run record (`desktop`, `unityPid`, `launcherPid`).
  - gpu-run refuses an OpenCityUnity checkout whose unity-run has no private desktop.
- **Broker and runners enforce launcher v3.**
  - Submits and local records from older gpu-run get HTTP 409, and older runners get no job.
  - The broker fast-forwards the shared main checkout every 5 min (ff-only, clean tree, on master).
- **Headed or windowed farm jobs** go only to a Windows runner with a private desktop.
- **`opencity-gpu-bench --headed`** refuses the user desktop.
- **The broker is started hidden** (`ShowWindow=0`).
- **The milestone watcher was restarted** on current code, which hides every child console (10ff9349).
- **private-desktop.ps1 sets `SetErrorMode`** (no fault dialogs) for the program and its children. In the baseline, a
  crashed `dotnet` child of a private-desktop editor got a (hidden) `WerFault` window on the user desktop.

Lanes still running unity-run from an OpenCityUnity checkout older than 293147f, started directly rather than
through gpu-run, put their editor on the user desktop until they pull.
