# Focus guard round 5 (launcher v5): hook-sampler proof (2026-12-11)

`scripts/desktop-watch.mjs` watched the Default desktop of the lane PC (the user's desktop) for 46 min, from 20:47:58
to 21:34:00 UTC, while other lanes kept working. It used the round 4 hooks and 200 ms poll, plus the round 5 firewall
check: the sampler reads the command line of every Windows Firewall prompt (rundll32
`FirewallControlPanel.dll,ShowNotificationDialog`), which names the program that opened a socket.

What round 5 fixed:

- **The firewall prompts.** Two "allow access" prompts had been on the user's desktop since 19:15 and 19:43 local time.
  Each named a development `opencity.exe` under `~/.opencity/gpu-farm/artifacts/<sha256>/` from the perf lane. A
  development build's `boot.config` says `player-connection-mode=Listen`: the player listens on every interface and
  multicasts its address.
  - OpenCityUnity's `PlayerConnectionGuard` now writes a loopback-only player connection into every development build.
  - gpu-run and the Windows runners do the same to the unpacked copy before it runs. They refuse a player that would
    still listen, or one whose arguments open the player connection or a debugger.
- **Servers bind 127.0.0.1.** `tests/loopback-servers.test.js` checks this. `npm run dev` now binds 127.0.0.1. The broker
  is the one LAN server.
- **One lock per user.** The lock is `~/.opencity/locks/.build-lock-v5`. The old names are retired everywhere:
  - in the main checkout, by the first v5 acquire at 21:49;
  - in the separate clones `temp/opencity-release` and `OpenCity-docs/opencity`, by the watchdog at 21:54.
- **Fail closed, faster.**
  - One `git cat-file --batch` capped at 4 s, or no git at all while the ref still names the commit it read last.
  - A cache that stands in for at most 30 min.
  - The newest origin commit seen across clones.
- **Orphaned agent shells** are ended after 15 min. The watchdog runs every 5 min; the scheduled task was reinstalled.

Code: OpenCity e238815b, OpenCityUnity 7eb3508 and e33b9b4. Roots for the summaries: the broker (pid 38956, still
launcher v4; see below).

Files:

- `summary.json`: the whole 46 min.
- `runs-summary.json`: the window of each run.
- `sockets.log`: every socket of every OpenCity.exe during the player runs, sampled each second, plus every firewall
  prompt process.

## Result: 2762 s, 13678 polls, 2414 hook events

| run | what | exit | our windows (hidden / shown) | our fg changes | our firewall prompts |
|---|---|---|---|---|---|
| dev-build player smoke 1 | `gpu-run --local --artifact=Builds/win64dev-00e231f65f.zip`, a development IL2CPP build made with the guard; LOW, 600 frames, private desktop | 0 | 4 / 0 | 0 | 0 |
| EditMode | `gpu-run -- Unity.exe -runTests -testPlatform EditMode`, twice: 51/52 (a path-separator bug in the new test), then 52/52 after the fix | 2, then 0 | 5 / 0 | 0 | 0 |
| PlayMode | `gpu-run -- Unity.exe -runTests -testPlatform PlayMode`: 64/64 | 0 | 13 / 0 | 0 | 0 |
| chrome smoke | `gpu-run --local -- npx vite build && node scripts/boot-probe.mjs --world=legacy --tier=MINIMAL`: boot ready in 115 s | 0 | 12 / 0 | 0 | 0 |
| dev-build player smoke 2 | the same build, HIGH, 6000 frames | 0 | 5 / 0 | 0 | 0 |
| **whole 46 min** | everything above, plus every agent's shells, other lanes and the daemons | | **268 / 0** | **0** | **0** |

Sockets of the development player, from `sockets.log`: pid 49880 (smoke 1) and pid 16544 (smoke 2). Each had exactly
one socket, a TCP listener on `127.0.0.1:55000`, and no UDP endpoint, so no multicast. No new firewall prompt appeared.

For comparison, the farm's unpacked copy of the earlier build (`655b4dd7…`, the one that caused the 19:15 prompt) still
reads as `development player (Listen player connection): its player connection listens on every interface, it
multicasts its address`. That was a read-only check: `guardPlayer(exe, { patch: false })`. gpu-run would rewrite it to
loopback before running it.

In the whole window:

- The foreground changed 11 times by the hook count. All 11 were the user's:
  - the taskbar, Brave, Opera, Discord and claude.exe;
  - 2 clicks on the two earlier firewall prompts.
- Those 2 prompts were up before the watcher started (`earlierFirewallPrompts: 2`). They are counted apart, and not
  touched. `initialForeground` names one of them, as owner "test" by program, since the per-event owner does not know
  it is an earlier prompt.
- 46 windows of other programs were shown.
- None of our 268 windows was shown. They were hidden console hosts and OLE windows of node, powershell, pwsh and
  netsh under agent hosts, the watchdog's `node` under wscript, and the editor's helpers.

## Not done here

- **The broker still runs launcher v4** (pid 38956, started by another session). Clients on v5 only warn about it. A
  redeploy follows the "Broker" section of docs/GPU_FARM.md and is left to whoever owns that process.
- Lanes still on launcher v4 now stop at the retired `.build-lock-v4` with `ENOTDIR`, until they rebase on
  origin/master.
