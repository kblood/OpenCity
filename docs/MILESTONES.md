# Milestones: how OpenCity ships

Lane R5. The user approved this model on 2026-12-05. Two scripts do the work: [`scripts/milestone.mjs`](../scripts/milestone.mjs)
(branches, forward merges, tags) and [`scripts/milestone-deploy.mjs`](../scripts/milestone-deploy.mjs) (preview builds).

## The model

- **A milestone is a planned feature set** with a version, `0.2`, `0.3`, `0.4`. Its player-facing list is
  [`docs/milestones/<ver>.md`](milestones/), a short Danish list of lanes.
- **Milestone branches** are `milestone/<ver>` on origin. At most 2 to 3 are open at once.
- **`master` is the integration branch of the newest milestone.** Which one is written in `docs/milestones/master.txt`
  (one line, `0.3` today). The chain is: open milestone branches by version, then master last.
- **Features** land on the branch of the milestone they are assigned to (the Milestone column in [GOALS.md](GOALS.md)).
- **Fixes** land on the **oldest open milestone that has the bug**, then flow **forward** by merge commits:

  ```
  milestone/0.2  ->  milestone/0.3  ->  ...  ->  master
  ```

  Never cherry-pick backwards, never rebase a shared branch. A later milestone always contains every earlier fix.
- **GameSystems has no milestone branches.** Each milestone pins its own GameSystems commit in `vendor.lock.json`, and
  `node tools/fetch-vendor.mjs` restores it. A lane that needs new GameSystems code pushes it to GameSystems `main`, runs
  `npm run sync` and commits `vendor.lock.json` on **its own milestone branch** (see R1 in [GOALS.md](GOALS.md)).
- **Finishing.** When the user approves a milestone it is tagged `vX.Y` (annotated), becomes the stable `/play/` build, and
  its branch is closed: one last forward merge, then no more commits.

### Which branch does my lane use?

1. Look up your lane id in the **Milestone** column of [GOALS.md](GOALS.md), or in `docs/milestones/<ver>.md` (the lists are the
   source; GOALS mirrors them). `0.3` means master while master is 0.3 (`docs/milestones/master.txt`), otherwise `milestone/0.3`.
2. Branch from `origin/<that branch>` and land there. Push as you go, as before.
3. A bug fix goes to the oldest open milestone that has the bug. Do not also commit it to the later ones: the coordinator runs
   `forward`, and a later milestone gets it by merge.
4. Nothing assigned? Ask the coordinator. A dash in the column means the lane predates the model or is not planned yet.

Some lane ids collide with older GOALS rows: `B9` (buildings, rows `B9-n`) with the done Wave B row B9 (crash replay), `C13`
(weather) with Wave C C13 (accessibility), and `C14` (animals, branch `c14-animals`) with Wave C C14 (late LHD fleet backlog); its GOALS rows are C14-1 (cats and dogs) and
C14-2 (city birds, walked dogs and perched cats, briefed as `C16`, which collides with the wardrobe row C16).
The Milestone column is filled only for the rows the milestone lists mean.

## Commands

All of them work on origin's refs and never touch the checkout they run from.

| Command | What it does |
|---|---|
| `node scripts/milestone.mjs status` | Open milestones, commits in each row that each column lacks, pending forward merges, warnings. |
| `node scripts/milestone.mjs cut <ver> [--from <ref>]` | Creates `milestone/<ver>` (default from `origin/master`) and pushes it. Refuses a duplicate, a released version, a 4th open milestone, or a version newer than master's. When `<ver>` is master's own milestone, master is handed to the next one (`master.txt` becomes `<ver>+1`, one commit). |
| `node scripts/milestone.mjs forward [--dry-run]` | Merges each open milestone into the next, then into master, in order. See below. |
| `node scripts/milestone.mjs tag <ver> [--promote]` | Annotated tag `v<ver>` on the milestone tip, pushed. Refuses while an earlier milestone has fixes this one lacks (run `forward`). |
| `node scripts/milestone.mjs promote <ver>` | Builds the tag, runs the gate and **replaces the stable `/play/` build**. Only after the user approves. |
| `node scripts/milestone.mjs close <ver>` | Needs the tag and a tip equal to it. Does the final forward merge, then pushes tag `milestone-closed/<ver>`. `status` warns about commits after that. Protect the branch on GitHub if you want it enforced. |

### Forward merges

`forward` fetches origin, makes a temporary worktree (never your checkout), and for each pair merges the earlier milestone into
the later one with a merge commit (a plain fast-forward when the later branch has nothing of its own). Completed steps are
pushed together with `git push --atomic`, never forced; if origin moved meanwhile nothing is pushed and you run it again.
`--dry-run` does everything except the push, so it also shows conflicts.

**On a conflict** it stops at that step. The merge is aborted in the temporary worktree, so nothing half-merged exists anywhere;
steps before it are pushed, the conflicting step is not. It prints the conflicting files and, per file, who changed it on each side
since the merge base (author names and the lane ids from commit subjects such as `P1: ...`). The coordinator sends the conflict to
those lanes, who merge the later branch into theirs, or fix it on the later branch, and `forward` runs again.

**`vendor.lock.json`.** A conflict only in that file is resolved by the GameSystems commits it pins, checked with
`git merge-base --is-ancestor` in a GameSystems checkout (`--gs <dir>`, `OPENCITY_GS_DIR`, or `temp/gs-main`; a missing commit is
fetched):

- same commit, or the later milestone's commit already includes the earlier one's: **keep the later milestone's lock**;
- the earlier milestone pins a newer commit that includes the later one's, and has every extension the later lock vendors:
  **take the earlier lock**;
- anything else (diverged commits, no GameSystems checkout, unreadable lock): reported as a conflict.

The deploy gate (`fetch-vendor` verifies every hash) catches a wrong lock before anything goes live.

## Preview builds

`node scripts/milestone-deploy.mjs <ver>` deploys the tip of one milestone to `webxr/OpenCity/m/<ver>/` (relative to the web
root of the user's site; the stable build stays at `webxr/OpenCity/play/`). Steps, each written to the record:

1. **export**: a clean worktree of the tip under `temp/oc-milestones/<ver>` (no junctions; `node_modules` comes from `npm ci`);
2. **npm ci** (skipped when `package-lock.json` is unchanged since the last install in that folder), then **vendor**:
   `node tools/fetch-vendor.mjs` restores the vendor from that branch's `vendor.lock.json`;
3. **build** (`npx vite build`, so the build never live-syncs a sibling GameSystems);
4. **gate**: ONE smoke on the GPU farm, `node scripts/gpu-run.mjs --tier=MEDIUM -- npx vite build '&&' node scripts/milestone-gate-smoke.mjs`.
   The smoke boots at MEDIUM on the hardware GPU, checks the version label, walks, enters and drives a car, gets out, fires the
   pistol and reads the pause menu footer, with real input and no console errors. Screenshots and `report.json` are kept. The farm
   picks the machine; do not pin to Mint2026 (it is down);
5. **deploy**, only if the gate passed: the `deploy-static` skill uploads `dist/` to a temp folder and
   swaps it into `OpenCity/m/<ver>` in one `mv`, keeping one backup (`.<ver>.bak`), and the script reads `build.json` back from the server.

A failed step prints its name and log path and **leaves the previous deploy alone**; the gate runs before anything is uploaded.
The record is `test-results/milestones/<ver>/<sha>.json` in the main checkout (steps, timings, gate machine and GPU, target path),
with `<sha>.log` and a `<sha>/` folder of gate screenshots beside it. `--no-deploy` stops after the gate.

The connection comes from the deploy-static skill's environment variables, `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_KEY`,
`DEPLOY_REMOTE_BASE` and optionally `DEPLOY_SSH_PORT`. Nothing about the server is in the repo. `OPENCITY_REMOTE_DIR`
(default `OpenCity`) names the folder under the base, `DEPLOY_STATIC_SCRIPT` the skill's script, and `OPENCITY_MILESTONE_HOME` /
`OPENCITY_MILESTONE_WORK` move the records and the export folder. Git Bash rewrites an env var that looks like a path
(`/var/www/...` becomes `C:/Program Files/Git/var/www/...`); the script undoes that for `DEPLOY_REMOTE_BASE`.
`node scripts/milestone-deploy.mjs --layout` lists the server folder, read only.

### The watcher

```sh
node scripts/milestone-deploy.mjs --watch --detach   # start in the background on this PC; log test-results/milestones/watch.log
node scripts/milestone-deploy.mjs --watch            # or in the foreground
node scripts/milestone-deploy.mjs --stop             # stop it (reads test-results/milestones/watch.pid)
```

It polls origin every 3 minutes and deploys each open milestone (and master, under its own version) whose tip changed. A tip must
be seen on two polls in a row first, because lanes push in bursts. A failed tip is retried after 15 minutes, at most 3 times; a new
tip starts fresh. State is in `test-results/milestones/watch-state.json`. Run it from a checkout that has these scripts; it stops on
reboot, so start it again then. One deploy runs at a time (a lock in the records folder).

### Promoting the stable build

After the user approves `<ver>`: `node scripts/milestone.mjs tag <ver>`, then `node scripts/milestone.mjs promote <ver>` (the same
pipeline on tag `v<ver>`, then upload to `OpenCity/play`), then `node scripts/milestone.mjs close <ver>`. Nothing else replaces `/play/`.

## Known red smokes on the web build (waived 2026-12-11)

The web build is maintenance-only (ALL IN on Unity since 2026-12-10): `/play/` (0.2) and `/m/0.3/` stay up and only crashes are
fixed. These smokes are red on 0.2 and are **waived**. They do not block a forward merge, a preview deploy or a promote, and no
lane is started to fix them:

| Smoke | State | Why waived |
|---|---|---|
| `opencity --legacy-only` | tier-switch leak | legacy path only; a leak, not a crash in a normal session |
| `--vehicles-only` | Linden rollover | one model's tuning; vehicles are rebuilt in Unity |
| `c16-wardrobe` | legacy path | legacy path only |
| `t1` | legacy bus | legacy path only |
| `c2`, `v2-social`, `w0`, `c8` | flaky | intermittent, no crash or console error in play |
| `c1`, `c3` | real feature gaps | features, not crashes; covered in Unity |

The waiver ends for any item that becomes a crash, a console error in the milestone gate smoke, or a save that will not load.
Then it is fixed on the oldest live milestone and merged forward. The milestone gate smoke itself (`milestone-gate-smoke.mjs`)
is never waived.

## In the game

The build carries its milestone, short sha and commit date, from Vite's `define` ([`tools/build-info.mjs`](../tools/build-info.mjs),
[`src/game/build-info.js`](../src/game/build-info.js)). It shows small under the OpenCity masthead and at the bottom of the pause menu,
with a **What's new** list built from `docs/milestones/<ver>.md`.

- The milestone is `OPENCITY_MILESTONE`, else the `milestone/<ver>` branch name, else (on master) `docs/milestones/master.txt`,
  else `dev`. Sha and date are `OPENCITY_BUILD_SHA` and `OPENCITY_BUILD_DATE`, else git. A local build of a lane branch reads
  `dev · <sha>-dirty · <date>`. The deploy script sets all three, because a clean export has no git history.
- `docs/milestones/<ver>.md` is a heading plus bullets `- [x] **P1** text` (landed) or `- [ ] **B11** text` (still to come). Keep the
  text short, Danish and player-facing. Tick a box when the lane lands. Pending items show greyed in the game.
