# Focus guard, launcher v4: hook-sampler proof (2026-12-11)

`scripts/desktop-watch.mjs` watched the Default desktop of the lane PC (the user's desktop) in two ways at once:

- a SetWinEventHook for foreground changes and for every top-level window created or shown, as they happen;
- a 200 ms poll of the foreground window and the top-level windows.

It never reads window titles. Each event carries the window's process chain. A process counts as **ours** when:

- it is a Unity program or a test program;
- one of the roots is in its chain (the gpu-run clients of the runs, the broker, the milestone watcher, the watcher);
- an agent host (`node.exe`, `claude.exe`, `codex.exe`) is a parent.

So ours covers every lane's agent shell, not only this lane's jobs. Everything else counts as **other**.

Conditions during the proof:

- Other lanes kept working throughout: lodkit A/B benches, U7b crowd and other GPU-lock jobs (the v4 lock queue was up to
  six deep). CPU load was at 100 %.
- OpenCity was at b89545f4 and OpenCityUnity at 5b5e553 (then ae4ff9f).
- The broker was still the v3 process. Clients warn about it; its pid was not started by this lane, so it was not restarted.
- The 5090 was not used. Every run below is on this PC.

Files: `window1-summary.json` and `window2-summary.json` hold the summarizer output, with `--roots` = the run clients,
the broker, the milestone watcher and the watcher.

## Window 1: 55 min (13:27:51 to 14:22:51), 16316 polls, 2216 hook events

| run | what | exit | our windows (hidden / shown) | our fg changes |
|---|---|---|---|---|
| EditMode | gpu-run → unity-run EditMode, slot s2, private desktop (45/45 passed) | 0 | 48 / 0 | 0 |
| PlayMode | gpu-run → unity-run PlayMode, slot s3, private desktop (56/56 passed) | 0 | 81 / 0 | 0 |
| player | gpu-run --local --artifact win64-09afa49fb3.zip, MEDIUM 600 frames, private desktop | 0 | 16 / 0 | 0 |
| broker, milestone watcher | daemons | | 80 / 0 | 0 |
| any Unity process of any lane | | | 166 / 0 | 0 |
| **whole window** | all of the above, plus every agent's shells | | **1713 / 0** | **0** |

**Other processes** (not ours, listed as asked):

- Foreground changes, all by the user: Opera, Discord, Brave, explorer (taskbar thumbnail) and the Claude desktop app,
  1 each.
- Windows shown: Opera (30), Brave (6), Steam `steamwebhelper` (4), explorer taskbar (5) and dwm ghost windows (4).
- 16 SHOW events could not be attributed: the window was destroyed, and its thread had exited, before the
  out-of-context hook ran. The 200 ms poll saw none of them. Most had no other event within 400 ms. A few coincided
  with AICC's scheduled `wscript` → `powershell -WindowStyle Hidden`, and two with a lane's `git.exe` under `node.exe`.

## Window 2: 46.5 min (14:23:11 to 15:09:41), 13813 polls, 2417 hook events

| run | what | exit | our windows (hidden / shown) | our fg changes |
|---|---|---|---|---|
| chrome-try1 | gpu-run --local, private desktop; the script failed on an import path before Chrome started | 1 | 3 / 0 | 0 |
| chrome | gpu-run --local, headed Chrome (puppeteer, WebGL2 on the RTX 3080 Ti) on a private desktop | 0 | 1 / 0 | 0 |
| milestone watcher | daemon | | 58 / 0 | 0 |
| **UnityYAMLMerge** | another lane's `git commit` in `temp/ocu-u7b` (git → sh → UnityYAMLMerge, under claude.exe) | | 1 dialog shown | **1** |
| **whole window** | | | 1280 / **1** | **1** |

The one failure did not come from a job. At 14:57:40 a lane's git ran Unity's merge driver, UnityYAMLMerge. It could
not resolve the merge and opened a "UnityYAMLMerge Error" dialog (`#32770`) on the user's desktop. The dialog took the
foreground, and git waited on it until the dialog was closed.

Fixed in OpenCityUnity 1143b5b:

- `tools/unity-yaml-merge.mjs` is now the merge driver. It runs UnityYAMLMerge on a private desktop, with a 60 s limit;
  a merge it cannot resolve stays conflicted.
- The shared clone's `merge.unityyamlmerge.driver` points at that wrapper, so every OpenCityUnity worktree on this PC
  uses it.
- A conflicting `.prefab` merge in a throwaway repo now ends after the limit: the file stays conflicted, no window
  shows on the user's desktop, and no UnityYAMLMerge process is left behind.

**Other processes:**

- Windows shown: Steam `steamwebhelper` (6).
- 13 SHOW events could not be attributed (the window was already gone, as in window 1).
- No foreground change by another program.

## Caveats

- Parent chains come from Toolhelp and can name a reused parent pid. Examples are `Discord.exe <tail.exe` and
  `python.exe <sleep.exe`. With the agent-host rule this can only over-count ours, never hide a window of ours.
- A window that is created and destroyed by a thread that also exits within a few milliseconds cannot be attributed by an
  out-of-context hook. Those events are counted separately above, never as a pass.
