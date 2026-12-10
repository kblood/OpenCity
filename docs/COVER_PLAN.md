# OpenCity cover system: final plan (design only)

Status: **design only, pending owner answers** (section 14). No game code has changed.

Base: OpenCity origin/master `6b7bb73d`, GameSystems origin/main `1757da6`, OpenCityUnity `docs/SLICE_PLAN.md` at `e30e616`.
An adversarial review checked the first draft against that code. Section 15 lists what changed and which review edits were
rejected or modified.

Lane ids are `CV-*`. Lane-days are parallel-agent wall-clock, not human engineer-days.

---

## 1. How the design was chosen

Three drafts were scored (1 to 10 per row, 60 maximum).

| Criterion | D1: player feel first | D2: AI and data first | D3: cheapest shippable |
|---|---|---|---|
| Player feel | **9** | 7 | 7 |
| NPC behaviour | 7 | **9** | 7 |
| Engine-free port to Unity | 8 | **9** | 8 |
| Performance and tiers | 7 | 8 | **9** |
| Delivery risk (10 = lowest) | 5 | 4 | **9** |
| Fit with existing code | 6 | 7 | **9** |
| **Total** | 42 | 44 | **49** |

- **Base is D3.** It keeps D3's lane order, its opt-in upstream changes, the rule that the game plays the same on every tier,
  and its low budgets.
- **From D1:** the player flow, the camera and the feel metrics.
- **From D2:** the posture table, the determinism rules, the reservation model, police and criminal tactics, factions and the
  new box props.

---

## 2. Summary

- **One engine-free kit.** Cover is a new GameSystems kit, `extensions/cover/`. It has no three.js, DOM, clock or
  `Math.random`. It turns the city's deterministic box data into:
  - **rails:** continuous edges the player slides along;
  - **slots:** discrete spots that NPCs reserve.
- **Real-world cover comes from thin panels.** The real city has 125,725 boxes in 50 tiles. Most ground-level walls are
  0.25 m panels. The kit keeps them, merges touching panels into rails and drops interior faces of hollow shells.
- **Cars are cover for everyone.** One car-aware line-of-sight test, `losBlocked(a, b)`, is used by every AI ray: perception,
  cover checks, police damage, near misses, wanted and witness sight, arrest sight and the hero clerk. Today every one of
  these rays ignores cars.
- **One car shape.** Car cover, AI sight and player bullets all use the panel shape that `vehicles/trace.js` already uses
  for bullets. The shape moves into the kit so there is one source.
- **One posture table decides who can see and hit whom.** Its heights drive police sight and damage, guard near misses,
  perception samples, wanted sight, the hero clerk, hitboxes, the player's muzzle, the camera and the animation.
- **A hiding head sits below the lip.** Low-hide head is 0.92 m. A lip counts as low cover only when it is at least 0.10 m
  above the head (1.02 m).
- **The capsule stays 1.76 m.** Crouching is visual and logical only, because the physics adapter cannot resize shapes.
- **Rules and abilities never depend on tier.** A car, wall or crate hides you and stops bullets the same way on every tier.
  Enter, slide, pop-up, lean, blind fire, dash, vault and wrap exist on every tier. Tiers change only:
  - how smooth the animation is;
  - how clever NPCs are: candidate count, validation rays, re-plan rate and which tactics are on.
- **Masks are a broadphase, not the truth.** A per-slot 16-sector bitmask rejects most slots. An exact 2.5D lip test runs
  for close or raised threats. Physics rays only confirm, from a per-tick cover-ray budget.
- **All cover work runs on the 16 Hz AI tick** or in the tile worker, never in the 120 Hz physics step.
- **One brain, two personalities.** Police and criminals run the same guard brain with an opt-in `ctx.cover` provider. They
  differ only in `cover-profiles.data.json`.
- **Ship order.** Fixes first (guards hear the player, nav never targets inside boxes), then car-aware sight, then crouched
  officers. The first full ship is the player plus police cover on all four tiers. Armed criminals, police-against-gang fights
  and the C# core port follow.

---

## 3. Architecture

### 3.1 New GameSystems kit: `extensions/cover/`

The kit holds logic only. Animation stays in the animation kits so the Unity port can replace it.

| File | Responsibility | Key API |
|---|---|---|
| `data/cover.data.json`, `data/cover-profiles.data.json`, `*.schema.json` | All numbers (section 4). | `loadCoverConfig(json, tier)` |
| `data/fixtures/*.json` | Small test worlds: a building corner, a party wall, a 30° OBB, a run of thin panels, a hollow shell, a crate row, a car of each template, a pitched structure, a water edge, the busiest and the median real tile. | |
| `geometry.js` | 2D OBB maths, segment vs OBB, point in OBB, the 2.5D lip test, rounding to mm. | |
| `vehicle-shape.js` | The car panel shape: upper body to 0.64 × height, sills, open wheel arches, and the cabin box (0.70 width, 0.47 length, centred at 0.77 × height). OpenCity `vehicles/trace.js` imports it, so bullets and cover share one shape. | `vehicleShape(definition)` |
| `sources.js` | Normalises inputs to sources `{id, kind, cx, cz, hx, hz, ux, uz, y0, y1, blocksBullets, dynamic}`. | `fromBoxes`, `fromProps`, `fromCars` |
| `generate.js` | Builds one tile's rails and slots. Pure, so it runs in a worker. | `buildCoverTile(tileId, sources, neighbourSources, cfg)` |
| `protect.js` | Sector index, slot masks and the exact lip test. | `sector(dx, dz)` (argmax over literal directions), `slotMasks(...)`, `protects(slot, threat, posture, sources)` |
| `spatial.js` | Box index and rail/slot grid with 8 m cells, integer keys and sorted iteration. Caps per 24 m sub-cell. | `addTile`, `removeTile`, `boxesNear`, `slotsNear`, `railsNear` |
| `dynamic-grid.js` | Uniform 8 m grid of car OBBs, rebuilt once per AI tick. | `rebuild(cars)`, `segmentHits(a, b)` |
| `store.js` | Tiles, dynamic sources (cars), invalidation, events. | `attachDynamic` / `moveDynamic` / `detachDynamic`, `invalidateSource(id, reason)`; emits `cover:compromised` |
| `reserve.js` | One owner per slot, with a time-to-live (TTL). The player reserves too. | `reserve`, `renew`, `release(owner)`, `ownerOf`, `sweep(now)` |
| `query.js` | Cheapest-first pipeline. It pauses when the cover-ray budget runs out and resumes next tick. | `queryCover(store, q, profile, rays)` returns `{slotId, reason, score, terms, raysUsed, cursor?}`; `stillGood(...)` |
| `provider.js` | The `ctx.cover` object handed to the AI world. | `candidates`, `reserve`, `release`, `valid`, `rayBudget`, `stats` |
| `exposure.js` | Posture to world-space exposure points (head, chest, hands, muzzle) and damage multiplier. | `exposure(state, cfg)`, `hiddenFrom(state, threat, store)` |
| `player.js` | Player cover controller as a pure reducer (section 6). | `createPlayerCover(cfg).step(state, intents, dt, world)` returns a `PlayerFrame` |
| `profiles.js` | Merges base, faction, wanted-star and tier settings. | `resolveProfile(json, name, stars, tier)` |
| `tools/` | `gen_golden.mjs`, `golden_runner.mjs`, `parity.mjs`, `vectors.mjs` (the backpack pattern), `bench.mjs` (all real tiles), `debug_svg.mjs` (top-down SVG of rails and slots). | |
| `README.md` | The contract, determinism rules and sync note. | |

### 3.2 Changes to existing GameSystems kits

All of these are generic and opt-in. Existing behaviour is identical while the new options are unset.

- **`ai/box-nav.js` (new):**
  - `createBoxNav({boxesNear, agentRadius, floorY})` implements the navmesh interface `{findPath, closest, walkable, segmentClear, version}`.
  - `walkable` is false inside inflated boxes. `segmentClear` is exact in 2D.
  - `findPath` tries a straight line, then up to 2 detours around inflated box corners.
  - It lives in `ai` with an injected box query, so `ai` never imports `cover`.
  - A point-in-box-only stub ships first (CV-C0F), so cover goals never land inside buildings.
  - `version` is per region. It is never bumped for cars or tile streaming, because `steering.js moveTo` re-paths every agent
    when `m.version !== nav.version`.
- **`ai/world.js`:**
  - Pass `cover` into `ctx`.
  - **Contract note on `raycast`:** the callback must include dynamic blockers (cars).
  - **Per-tick cover-ray budget.** Today `ctx.raycast` counts rays but only perception is budgeted, and `chooseCover` can spend
    `COVER_RAY_BUDGET` = 120 rays in one search. Cover rays get their own per-tick budget, a `stats.coverRays` counter, and a
    search cursor that continues next tick.
  - **Factions.** `createSquad(faction)` per faction, a report filter and a hostility table. Today one squad per world shares
    reports and fire turns. Lands before CV-N2.
  - **Player input split.** `update(dt, {head, floorY, threatHead})`. Perception uses `head` and the real ground `floorY`.
    Cover validation uses `threatHead`, the player's standing or pop-up eye. Today OpenCity passes only `head` at y + 1.55,
    `floorY` falls back to the open nav's 0, and on terrain above y = 0 every player reads as standing.
  - **Exposure samples.** Optional `player.samples` (posture exposure points) replace the fixed head-torso-sides samples in
    `perception.js playerSample`.
  - Later (CV-N3): `setTargets([{id, head, chest, faction, posture}])`. The single-player-target case must stay bit-identical.
- **`ai/guard.js`:**
  - `ctx.cover` hook in `chooseCover`: provider candidates first, then the existing validation loop limited by
    `ctx.cover.rayBudget`, using the slot's peek point instead of the ±0.8/±1.2 side probes. If the provider finds nothing,
    the existing ring sampling runs (MEDIUM and HIGH only), filtered by box-nav.
  - New option `lowCoverEye` (default `null`). When set and the slot is low, the drop is `eyeHeight − lowCoverEye`
    (1.6 − 0.85 = 0.75 instead of `crouchDrop` 0.26).
  - Near misses test the guard's posture chest, not the fixed `position.y + 1.2`.
  - `T.COVER_MIN_HOLD` and `PEEK_MAX` become config overrides (`coverHold`, `peekMax`) with the same defaults.
  - The reservation is released on tactic exit, death and `removeAgent`.
  - Every 0.5 s while holding, `ctx.cover.valid(slotId) === false` emits `cover_compromised`.
  - **Flush a hidden player.** A "player in cover" belief from the last known position. It drives suppression (using the
    existing `SUPPRESSION_RADIUS` 1.3 and `PEEK_MAX` 3.5) and a flank budget, so hiding never makes the player safe forever.
  - Optional `blindFireShare` and `blindSpread` for criminals.
- **`ai/coordinator.js`:** a `mayMove` token, so only one agent per squad bounds at a time, every `boundGap` seconds, and only
  while an ally holds a suppress or peek role. Role tags: contact, cover, flanker, perimeter. `flankersMax` from the profile.
- **`avatar/clips.js` and `npc-animation.js`:**
  - New loop clips: `crouch_idle`, `crouch_walk`, `cover_low_idle`, `cover_high_idle`, `cover_slide_low`, `cover_slide_high`.
  - New NPC STATES next to idle/alert/attack/reload/hurt/dead: `crouch`, `cover_idle_low`, `cover_idle_high`, `peek_left`,
    `peek_right`, `pop_up`, `blind_fire`.
- **`anim-graph/actions/cover.js` (new):** keyed actions for enter/slam, exit, dash slide-in, vault and wrap, using `keyed.js`
  bakes, `action.js` root warp and contact IK.
- **`weapon-pose/layer.js`:** a new mode `'blind'` that takes `{lipY, side}`, and an optional `offset {lateral, roll}` for lean.
- **`police-response`:** `roadblockFormation` and `interceptionSite` also return `coverHints: [{carId, side}]`.
- **`docs/ai_system.md:181`:** rewrite the "cover must be about 1.6 m tall" note.

### 3.3 OpenCity glue (thin)

| File | Change |
|---|---|
| `src/game/combat/cover.js` (new) | `createCityCover({city, physics, parking, vehicles, life, props, scheduler, quality, emit})`. <br>**Builds** tiles in the existing tile worker (`city/tile-worker.js` through `stream-jobs`), never on the main thread. The real city already takes about 1.6 s to generate. <br>**Streams** on `physics.onTileEnter` (new) and `onTileLeave`. <br>**Invalidates** on prop smash, vehicle damage and car movement. <br>**Exposes:** `provider`, `player`, `exposure()`, `hiddenFrom()`, `losBlocked(a, b)`, `framing()`, `action(code)`, `update(dt, now)` (AI tick only), `stats`, `?cover=off`, `?coverDebug=1`, and `window.__coverProbe` (debug builds). |
| `src/game/combat/los.js` (new) | `losBlocked(a, b) = cityRay(a, b) ∨ dynamicGrid.segmentHits(a, b)`. Cars come from analytic data that exists on every tier: traffic poses, parking `carAt` / `farSlots`, police and roadblock cars. Not from spawned physics bodies. Used by perception, cover checks, the guard lane ray (`pedestrians.js:615`), police damage (`:983`), near misses, `life.js lineOfSight` (witnesses, wanted, arrest), and the hero clerk. |
| `src/game/vehicles/trace.js` | Imports `vehicleShape` from the kit. Fix the per-call allocation in `wheelHub` for wheel-less cars. |
| `src/game/physics.js` | `onTileEnter(listener)`. Shop chunks get tile ids when pushed into `layout.chunks`. |
| `src/game/player.js` | `setCover(frame \| null)` beside `setMelee`, with its **own anchor**: a critically damped pull with its own velocity, not `melee.anchor` (which blocks jumping and caps the gain at `min(24, 4/d)`). `beforeStep` projects input on the rail tangent, clamps to the inset ends and springs toward the rail line. The anchor counts toward `active` only while it is pulling (`active` gates physics simulation in `main.js:575`). `renderPose` layers the cover base under aim and weapon layers. `getPose()` gains `posture`. |
| `src/game/camera.js` | A cover framing path on foot (today `framing.boom` only applies when driving). `framing.shoulder` signed (multiplies AIM_SHOULDER 0.82 and the free offset), `framing.lift`, a signed lean by rail side (today the 0.47 lean is unsigned), the shoulder tracked in `changed`, and car OBBs from the dynamic grid added to the sweep. |
| `src/game/main.js` | `framing = rideFraming() ?? cover.framing()` at the `orbit.update` call (line 438). `cover.action(code)` before `combat.action` in `action()` (lines 717 and 760). `cover.update` on the AI tick. |
| `input.js`, `navigation/settings.js`, `navigation/gamepad.js` | Move quality (`KeyQ`, hard-coded at `input.js:108`) into the settings `actions`. New rebindable `Cover` action on a plain key code (`input.js:105` ignores Ctrl, Meta and Alt). Gamepad `[1, 'Cover']` on foot; button 1 stays "back" in menus. |
| `combat/index.js` | `fireShot` takes its origin from the posture muzzle (today `chest = visual + 1.32`), so a hidden player cannot fire over the lip. Blind spread and recoil multipliers. Every player shot calls `guards.shotFired(origin, end, {sound: !profile.suppressed})`, at most once per 150 ms per shooter. Explosions use `losBlocked` from the blast to the exposure chest. A new `combat:impact` event for hits on cover faces. |
| `combat/pedestrians.js` | `createAIWorld({raycast: losBlocked, navmesh: createBoxNav(...), cover: provider})`. `guards.update(dt, {head, floorY, threatHead})`. Police damage targets the exposure points, not `observer.y + 1.2`. Crouch is applied to the base pose **before** `officerWeapons.pose` (today the COWER pose and root drop overwrite the weapon layer). `TARGETS` (line 47) are offset by the posture drop. `animate()` reads `intent.state` and `intent.crouch`. Officers spawn at the cruiser slot away from the player and off the lane side. A guard flee path (today `flee()` returns early for guards) and a `visible` flag on the officer records (line 1479). |
| `combat/officer-weapons.js` | Crouched low-ready carry when `intent.state === 'cover' \|\| intent.crouch`. Blind and lean modes. `ALERT_MODES` is tested against `intent.mode`, and the guard's `'cover'` tactic is in `intent.state`, so the cover check uses `intent.state`; ALERT_MODES itself is unchanged. |
| `city/life.js`, `city/police-response.js` | After `traffic.makeStationary`, call `cover.attachDynamic(car, {owner: unitId, kind: 'cruiser' \| 'roadblock'})`. `lineOfSight` uses `losBlocked`. `visible(unit, pos)` uses the exposure eye and skips the ray when `hiddenFrom` is true. |
| `business/index.js` (`heroStrike`, line 388) | The clerk deals damage only with `!losBlocked(clerkEye, exposureChest)`. Today it is proximity only (`STICKUP.heroRangeM`). A debug flag forces the hero roll (`heroChance` is 0.06) for tests. |
| `props/kit.js`, `props/layout.js`, `city/real-props.js` | New box props (section 5.4). |
| `city/anchors.js`, `combat/scenarios.js` | Anchor `cover-yard` in `?world=legacy` and `?world=real`: a building corner, a crate stack or barrier, a run of thin wall panels and a parked SUV within 12 m. Scenario cases `cover-firefight` and `cover-robbery`. |
| `city-loop.js` | Stuck and roadway exemptions for agents holding a cover reservation (state and mode passed in `telemetryAgents`). New hard rule `cover-slot-inside-geometry`: every reserved slot tested against the collision layout as OBBs, with the structure quaternions from `cityCollisionLayout`. |
| `scripts/cv-cover-smoke.mjs` | Built on `b7-police-smoke.mjs` (`--tiers=`, `--cases=`, `--bench`). Real keyboard and mouse input. Runs only through `node scripts/gpu-run.mjs`. |

---

## 4. Data contracts

### 4.1 `extensions/cover/data/cover.data.json` (abridged; proposed defaults)

```json
{
  "schema": "gamesystems.cover.v1",
  "postures": {
    "stand":     { "eye": 1.60, "head": 1.70, "chest": 1.20, "damageMul": 1.0 },
    "crouch":    { "eye": 1.05, "head": 1.12, "chest": 0.80, "damageMul": 0.8 },
    "low-hide":  { "eye": 0.85, "head": 0.92, "chest": 0.62, "damageMul": 1.0 },
    "high-hide": { "eye": 1.60, "head": 1.70, "chest": 1.20, "damageMul": 1.0 },
    "pop":       { "eye": 1.50, "head": 1.60, "chest": 1.15, "damageMul": 0.6 },
    "lean":      { "eye": 1.55, "head": 1.65, "chest": 1.15, "damageMul": 0.5, "lateral": 0.42 },
    "blind":     { "handsAboveLip": 0.15, "damageMul": 0.15 }
  },
  "heights": { "ignoreBelow": 0.85, "lipClearance": 0.10, "lowMax": 1.35, "maxPitchDeg": 5, "baseMaxAboveFloor": 0.30,
               "poleMax": 0.45, "vaultTop": 1.15, "vaultDepth": 1.2 },
  "generation": { "wallOffset": 0.42, "minRail": 0.8, "panelMergeGap": 0.30, "panelMergeYawDeg": 2, "panelMergeHeight": 0.10,
                  "mergeAngleDeg": 6, "mergeGap": 0.30, "clipInflate": 0.30, "cornerProbe": 0.6, "endInset": 0.30,
                  "slotSpacing": 1.5, "highWallSlotEvery": 4.0, "subCell": 24, "maskRadius": 3.0,
                  "maskLevel": { "range": 4, "eye": 1.6 }, "maskElevated": { "range": 12, "eye": 2.6 },
                  "exactRange": 8, "exactRise": 0.5 },
  "sectors": { "count": 16, "dirs48": [[1, 0], [0.9914448613738104, 0.13052619222005157], "…48 literal unit vectors, 7.5° apart…"] },
  "sources": {
    "building": "auto", "structure": "auto", "shopSolid": "auto", "highwayBarrier": "auto",
    "props": { "crate_stack": "auto", "barrier": "auto", "dumpster": "auto", "planter_tall": "auto", "utility_box": "auto",
               "bin": "conceal", "bench": "none", "fence": "conceal", "hydrant": "none", "lamp": "none", "bollard": "none",
               "signal": "none" },
    "vehicle": { "shape": "vehicleShape", "templates": ["doorL", "doorR", "wheelFL", "wheelRL", "wheelFR", "wheelRR", "nose", "tail"],
                 "fallbackDims": [1.85, 1.45, 4.5], "highFromHeight": 1.9, "restSpeed": 0.3, "restTime": 0.5,
                 "dropSpeed": 0.5, "remaskMove": 0.3, "dropMove": 2.5, "engineBlockBonus": 0.15 }
  },
  "reservation": { "ttl": 8.0, "neighbourRadius": 0.9, "playerRadius": 1.2 },
  "player": {
    "entry": { "radius": 2.0, "coneDeg": 45, "facingDot": -0.3, "bufferS": 0.2 },
    "snap":  { "shortRange": 1.2, "shortS": 0.18, "longSpeed": 6.5, "longMaxS": 0.35, "slamSpeed": 4.5, "slamPoseS": 0.12 },
    "slide": { "low": 1.8, "high": 2.2, "accelS": 0.08, "endStop": 0.25, "edgeZone": 0.35 },
    "exit":  { "pull": 0.6, "pullS": 0.2, "exitS": 0.15, "reentryS": 0.3 },
    "pop":   { "inS": 0.14, "outS": 0.12, "autoRaiseStep": 0.1, "autoRaiseMax": 0.3 },
    "lean":  { "inS": 0.16, "autoSlideToEdge": 1.2 },
    "blind": { "spreadMul": 3.5, "recoilMul": 1.5, "holdS": 0.6 },
    "exposeAfterFireS": 1.5,
    "dash":  { "range": 10, "coneDeg": 15, "speed": 6.5, "slideInLast": 1.2 },
    "vault": { "durationS": 0.55, "sweepSteps": 8 },
    "wrap":  { "holdS": 0.3, "durationS": 0.45 }
  },
  "camera": { "low": { "boom": 3.4, "lift": -0.40, "shoulder": 0.82 },
              "high": { "boom": 3.2, "lift": 0.0, "shoulder": 0.95, "edgeShoulder": 1.15 },
              "lean": { "shoulder": 1.2 }, "shoulderBlendS": 0.25,
              "yawAssist": { "degPerS": 90, "idleS": 0.5 }, "dashFovKickDeg": 4 },
  "npc": { "maxRadius": 14, "retreatRadius": 18, "minThreatDistance": 4, "hysteresis": 0.15, "recheckS": 0.5,
           "validateEveryS": 1.0, "threatMoveReplan": 2.5, "civilianDuckRadius": 6, "lowCoverEye": 0.85,
           "flushAfterS": 6, "shotFiredGapS": 0.15 },
  "tiers": {
    "MINIMAL": { "keepFraction": 0.375, "k": 4,  "validateRays": 0, "peekRays": 0, "coverRaysPerTick": 0,  "ringFallback": false, "replanS": 2.0, "anim": "swap",     "handIK": false, "tactics": ["hold", "peek", "retreat", "flush"], "civiliansDuck": false, "secondaryThreats": false, "dashScanHz": 4 },
    "LOW":     { "keepFraction": 0.5,   "k": 6,  "validateRays": 1, "peekRays": 0, "coverRaysPerTick": 2,  "ringFallback": false, "replanS": 1.5, "anim": "blend",    "handIK": false, "tactics": ["hold", "peek", "retreat", "flush", "bound"], "civiliansDuck": true, "secondaryThreats": false, "dashScanHz": 8 },
    "MEDIUM":  { "keepFraction": 0.75,  "k": 8,  "validateRays": 4, "peekRays": 0, "coverRaysPerTick": 6,  "ringFallback": true,  "replanS": 1.0, "anim": "additive", "handIK": false, "tactics": ["hold", "peek", "retreat", "flush", "bound", "flank", "suppress"], "civiliansDuck": true, "secondaryThreats": false, "dashScanHz": 10 },
    "HIGH":    { "keepFraction": 1.0,   "k": 12, "validateRays": 4, "peekRays": 1, "coverRaysPerTick": 12, "ringFallback": true,  "replanS": 0.7, "anim": "additive", "handIK": true,  "tactics": ["hold", "peek", "retreat", "flush", "bound", "flank", "suppress", "perimeter"], "civiliansDuck": true, "secondaryThreats": true, "dashScanHz": 10 }
  }
}
```

- `lodDetail: 'balanced'` moves `keepFraction` down one tier step.
- The per-sub-cell slot cap is not set here. CV-K1 sets it from the bench on the busiest real tile.

### 4.2 `cover-profiles.data.json`

The police and criminal profiles drive the same brain and differ only in these numbers.

```json
{
  "schema": "gamesystems.cover-profiles.v1",
  "hostility": { "police": { "criminal": true, "player": "wanted" },
                 "criminal": { "police": true, "rival": true, "player": "provoked" } },
  "base": {
    "weights": { "proximity": 0.20, "fire": 0.40, "protect": 0.20, "range": 0.10, "stay": 0.15, "ownCar": 0.0,
                 "civilianCar": 0.0, "roadblock": 0.0, "onRoad": -0.10, "crowd": -0.10, "secondary": 0.20 },
    "preferredRange": [8, 22], "minThreatDistance": 5, "maxPathRatio": 1.8,
    "coverHold": 1.4, "peekMax": 3.5, "holdMax": 12, "blindFireShare": 0.0, "suppressSpread": 2.0,
    "boundStep": 4, "boundGap": 2.5, "flankersMax": 1, "rusherChance": 0.0, "reserveDiscipline": 1.0,
    "confidence": { "base": 0.7, "perAlly": 0.08, "perAllyDown": -0.2, "perHpLost": -0.004, "suppression": -0.2,
                    "perStar": 0.03, "flee": 0.2, "surrender": null, "recover": 0.02 }
  },
  "profiles": {
    "police": { "extends": "base", "weights": { "ownCar": 0.25, "roadblock": 0.2 }, "minThreatDistance": 7,
                "blindFireShare": 0.05, "contactCover": true, "arrestOnQuietS": 6,
                "confidence": { "base": 0.85, "flee": 0.0 },
                "stars": { "1": { "useCover": "whenShotAt", "boundStep": 0, "flank": false, "holdMax": 15 },
                           "3": { "useCover": "always", "flank": true, "flankAfterS": 8 },
                           "4": { "holdMax": 8, "flankersMax": 2 } } },
    "criminal": { "extends": "base", "weights": { "fire": 0.30, "protect": 0.15, "stay": 0.05, "civilianCar": 0.10 },
                  "minThreatDistance": 3, "coverHold": 0.9, "peekMax": 2.0, "holdMax": 20,
                  "blindFireShare": 0.45, "suppressSpread": 3.0, "reserveDiscipline": 0.6, "rusherChance": 0.10,
                  "flankersMax": 2,
                  "confidence": { "base": 0.55, "perAllyDown": -0.25, "suppression": -0.3, "flee": 0.25,
                                  "surrender": 0.12, "recover": 0.01 } },
    "player": { "extends": "base", "noProtectFilter": true, "weights": { "proximity": 0.6, "angle": 0.4 } }
  }
}
```

- Every scoring term is normalised to 0..1. Every weight stays within [−1, 1].
- `reserveDiscipline < 1` gives a seeded chance to ignore the neighbour-radius rule and the ally line-of-fire rule, so
  criminals look sloppy. **Two owners never share a slot.**

### 4.3 Runtime records (these are also the golden format)

- **Rail:**
  `{id:"t3_4:building17:f2", tile, source, sourceIds:[…], a:[x,z], b:[x,z], y, normal:[nx,nz], top,`
  `cls:"low"|"high", vaultable, ends:{a:"convex"|"concave"|"open", b}, dynamic}`
- **Slot:**
  `{id:"<railId>:<hash>", rail, t, pos:[x,y,z], normal, cls, lip, keepRank, protect:{level:u16, elevated:u16}, shoot:u16,`
  `peek:{over:bool, a:[x,z]|null, b:[x,z]|null}, flags:{corner, engineBlock, onRoad, point}, source, sourceId, dynamic}`
  - The id hashes the source id and the arc position, so it never depends on tier.
  - `keepRank` (0..1, from the id hash) decides whether a tier keeps the slot: kept when `keepRank < keepFraction`.
- **Query result:** `{slotId|null, reason:"ok"|"none"|"pending", score, terms, raysUsed, cursor?}`
- **PlayerFrame:**
  `{state, sub, railId, t, anchor:[x,z], tangent, normal, yaw, posture, side, lean, crouch,`
  `camera:{boom, lift, shoulder}, weapon:{mode, offset, spreadMul, recoilMul, muzzle},`
  `exposure:{points, damageMul, visibleUntil}, prompt, events:[…]}`

**Determinism rules:**
- Positions are stored as **integer millimetres** (Int32), exact in both JS and C#.
- Normals are quantised to 1e-4.
- Ids are built from tile, source and face. Every list is sorted by id.
- No Map or Dictionary iteration order is relied on.
- Rounding is `floor(x + 0.5)`, never `Math.round` (JS and C# round halves differently).
- Lengths use `sqrt` of sums, never `hypot`. Cosine thresholds are literal constants in the data.

---

## 5. Cover generation

### 5.1 When and where it runs

- **In the tile worker.** Generation is pure and runs in `city/tile-worker.js` through `stream-jobs`, or is baked offline per
  real tile. Never on the main thread.
- **It reads the full layout, not the loaded bodies.** Clipping and masks read `cityCollisionLayout(city)` for the 3×3 tile
  ring, so the result does not depend on load order. This handles both legacy 96 m tiles and real 192 m tiles.
- **Streaming** follows `physics.onTileEnter` (new) and `onTileLeave`. Shop chunks get tile ids first.
- **Cover exists outside combat**, so a Cover press always works. Only the NPC job is gated: 0 Hz in peace.
- **Tier switch never regenerates.** Slots are generated once at the finest spacing (1.5 m) with stable ids. A tier keeps a
  subset by `keepRank`. When `auto-quality.js` steps the tier down mid-fight, ids do not change and reservations stay valid.

### 5.2 Steps, per tile, pure

1. **Normalise sources.**
   - Building and structure boxes: AABBs, or OBBs that keep the yaw only.
   - Shop solids, highway barriers, street props and the new box props.
   - Signal poles and bollards are blockers only.
   - Drop a source when:
     - its pitch is over 5°;
     - its base is more than 0.30 m above the local floor (awnings, decks, upper-floor panels);
     - it is shorter than 0.85 m (kerbs, low planters, hydrants);
     - it is a **pole**: both horizontal sizes under 0.45 m.
   - **Thin panels are kept.** Real-city walls are about 0.25 m thick. The old `min(w, d) < 0.45` filter dropped 10,126
     ground-level panels (32.6 km of wall) and left the median real tile with 4 sources.
2. **Merge panels.** Collinear, touching panels (gap < 0.3 m, yaw within 2°, height within 0.1 m) become one source face.
3. **Drop interior faces.** A face whose outward normal points into an enclosed footprint (the inside of a hollow shell) is
   dropped. This also stops cover from forming inside buildings.
4. **Stand lines.** Each face becomes a line 0.42 m outward (capsule radius plus skin).
5. **Clip.**
   - Cut the line against every other box (inflated by 0.30 m) in the 3×3 ring, plus water beds and borders. This removes
     party walls and alleys narrower than a capsule.
   - Drop pieces shorter than 0.8 m.
6. **Merge rails.** Collinear pieces (under 6° apart, gaps under 0.3 m, same height class) become one rail, so a row of
   buildings is one slideable wall.
7. **Classify.**
   - Low cover needs `top ≥ low-hide head + 0.10` (1.02 m). Below that the rail is concealment only.
   - Height class: `cls = top < 1.35 ? low : high`.
   - Each end gets a probe 0.6 m past the end and another around the corner:
     - both free: **convex** (lean and wrap allowed);
     - the probe past the end is blocked: **concave** (stop);
     - free past the end but no wall around the corner: **open** (lean, no wrap).
   - `vaultable` when the top is ≤ 1.15 m, the depth is ≤ 1.2 m and the landing strip is free.
8. **Slots (for NPCs).**
   - End slots 0.3 m in from each end.
   - Low rails get a slot every 1.5 m. High rails get end slots plus one every 4 m.
   - Props get a single slot. Cars get the templates in section 5.5.
   - **Cap per 24 m sub-cell**, so slots never cluster in iteration order. Rails count against the memory budget too. When a
     sub-cell is full, keep corners and ends, then props and cars, then low mid-rail, then high mid-rail. Ties go by id.
   - The player uses the continuous rail and loses nothing to the cap.
   - **Live lanes.** A slot inside a drivable lane polygon is rejected unless a roadblock has closed that road.
9. **Masks (all integers).**
   - Directions: 48 literal unit vectors 7.5° apart. Sector s uses direction 3s and the two sub-directions beside it.
   - `protect.level`: a threat at 4 m with a 1.6 m eye, aimed at the posture head, run as the 2.5D test against the slot's own
     source and boxes within 3 m. A farther threat at the same height sees less, so the bit holds for every level threat
     at 4 m or more.
   - `protect.elevated`: the same test from 12 m with a 2.6 m eye.
   - A bit is set only when **all 3 sub-rays agree**.
10. **Output.** Round to mm, sort by id, return.

### 5.3 Runtime protection test: `protects(slot, threat, posture)`

Masks are a broadphase. They never replace the exact test where it matters.

1. Find the sector by argmax of the dot product over the 16 main directions (ties to the lower index). Pick `level` or
   `elevated` by the threat's height above the slot floor. If the bit is 0, the slot is not protected.
2. **Exact 2.5D lip test** when the threat is within 8 m, or stands more than 0.5 m above the slot floor (stairs, ramps,
   terrain, highways): against the slot's own source and boxes within 3 m. The line's height at the box entry must be at or
   below the lip. It can under-claim, never over-claim.
3. On LOW and above: validation rays through `losBlocked`, from the cover-ray budget.

### 5.4 New box props (the owner's "boxes")

Original procedural meshes, CC0, in `props/kit.js`.

| Kind | Size (w×d×h m) | Class | KIND_LEVEL | Smashable |
|---|---|---|---|---|
| `barrier` (concrete road barrier) | 3.0×0.6×1.05 | low, vaultable | 0 | no |
| `dumpster` | 1.9×1.1×1.25 | low | 0 | no |
| `crate_stack` | 1.2×1.0×1.1 | low, vaultable | 0 | yes, which invalidates its slots |
| `planter_tall` | 1.6×1.6×1.05 | low | 0 | no |
| `utility_box` (street cabinet) | 1.0×0.6×1.6 | high, corner lean | 0 | no |

- **KIND_LEVEL 0** for every cover prop, so MINIMAL shows and uses the same cover. Today lamp and bollard are 0, hydrant and
  bin 1, bench and fence 2.
- **Own seed stream.** Cover props use `hash(seed, row, col, <new salt>)`. They never draw from the existing
  `mulberry(hash(seed, row, col, 0x51e7))` stream, which would shift every later prop and break goldens.
- **Both worlds.** Legacy placement in `props/layout.js`; real-city placement through `realStreetProps`. In alleys, loading
  areas, construction sites and plazas; never on narrow sidewalks or lanes.
- **Physics.** Each prop gets a static box in the city group whose bounds match the mesh within 2 cm.
- **Bins and fences are concealment only.** A bin is 0.9 m tall and the fence is two thin rails; both are below the 1.02 m
  low-cover lip. They hide a crouched player from sight checks but never stop bullets.
- **Upstream.** If the world-layout kit gets a prop catalogue later, meshes and box definitions move there; placement stays
  in OpenCity.

### 5.5 Dynamic sources (cars)

**Shape.** Every car uses `vehicleShape` (the `trace.js` panels):

| Part | Height | Cover meaning |
|---|---|---|
| Upper body, full length | sills to 0.64 × height | Solid lip at nose and tail |
| Wheel arches | open between sill and upper body | Gap: low threats see feet |
| Cabin box (0.70 width, 0.47 length) | 0.59 to 0.95 × height | Solid. Today's bullet trace stops every shot on glass. |

Measured lips for the parked fleet (height × 0.64 at nose and tail, × 0.95 at the cabin):

| Model | Height | Nose/tail lip | Cabin top | Low cover at nose/tail? |
|---|---|---|---|---|
| mote_hatch | 1.48 | 0.95 | 1.41 | no (below 1.02) |
| vireo_coupe | 1.32 | 0.84 | 1.25 | no |
| halden_suv | 1.73 | 1.11 | 1.64 | yes |
| tolvan_box | 3.40 | 2.18 | 3.23 | high cover |

- So hatch and coupe cover is the **door side**, along the cabin. Their nose and tail are concealment only.
- A unit test checks, on every car template, that a mask lip never exceeds the traced solid height.

**Where cars come from (every tier).** Car sources come from deterministic data, never from spawned bodies:
- parked cars: parking slots, `carAt` for live cars and `farSlots` for the impostor cars beyond the tier radius
  (122/97/62/38 m), with the live pose (`carAt` / `occupantAt`), not the slot pose;
- police cruisers and roadblock cars after `makeStationary` (their physics bodies exist only within 38 m);
- traffic and `combatCars` after 0.5 s below 0.3 m/s.

**Movement.**
- Masks are rebuilt when a car moves more than 0.3 m.
- A source is dropped when the car moves faster than 0.5 m/s, moves more than `MOVED_LIMIT` 2.5 m from its parking slot, is
  destroyed or burning, or despawns. Dropping emits `cover:compromised {slotIds, owners, reason}`.
- A holder of a dropped car slot releases it and moves away from the car.

**Holding a parked car mid-fight.** A reserved parked car must not despawn when the parking radius shrinks. Add a small
`parking.hold(slotId, until)` (risk 9).

---

## 6. Player flow

### 6.1 Controls

| Action | Keyboard (rebindable) | Gamepad |
|---|---|---|
| Enter / leave cover | **Q** once quality moves to the settings actions (question 1); otherwise CapsLock | B (button 1) |
| Slide | A/D, camera-relative, projected on the rail | Left stick |
| Pop up (low) / lean out (high, at a convex or open end) | RMB | LT (6) |
| Aimed fire, or blind fire when not aiming | LMB | RT (7) |
| Vault (low rail plus forward) / dash to marked rail | Space | A (0) |
| Leave by pulling away | Hold away 0.2 s, or sprint away | Stick away |
| Reload | R (posture kept) | Y (3) |

- Entry happens **only on a press**. The rail search runs only then.
- Cover is not available while swimming, driving, riding, airborne or in melee.
- C (takedown), F (vehicle), a ragdoll or a knockdown each exit cover before acting.

### 6.2 States (pure reducer)

The reducer is pure and steps on fixed 1/120 s ticks. Its rail queries run on the AI tick or on the Cover press, never per
physics step (at 30 fps the physics step runs 4 times a frame).

`FREE → ENTER → ATTACHED{LOW, HIGH, SLIDE, EDGE} ⇄ POP | LEAN | BLIND`, plus
`ATTACHED → DASH → ENTER`, `ATTACHED → VAULT → FREE`, `EDGE → WRAP → ATTACHED`, `ATTACHED → EXIT → FREE`, and
`any → STAGGER → FREE` (cover compromised).

| State | Entry and behaviour |
|---|---|
| **FREE** | One early return, no queries. |
| **ENTER** | **Finding a rail (on the press, 0 rays):** rails within 2.0 m and ±45° of the move direction (or the camera if the stick is idle), facing the player (`dot ≤ −0.3`). Score = distance + 0.6 × angle, with a bonus when the rail protects against the nearest hostile. <br>**If nothing is found:** a press while running toward a rail is buffered 0.2 s; otherwise a short "no cover" tick. <br>**Moving in:** the dedicated cover anchor, critically damped and distance-based, never a teleport. Within 1.2 m a 0.18 s ease-out; beyond that a slide-in up to 6.5 m/s, capped at 0.35 s. An entry at ≥ 4.5 m/s plays the 0.12 s slam pose and a camera nudge that respects shake settings. <br>**Reservation:** the player reserves the nearest slot within 1.2 m. |
| **LOW / HIGH (SLIDE)** | Tangent input moves 1.8 m/s (low) or 2.2 m/s (high) with a 0.08 s ramp. Stops 0.25 m before a concave end. `side` follows the last slide direction. The reservation follows the player. |
| **EDGE** | Within 0.35 m of a convex or open end. The shoulder swaps to that side; lean, wrap and dash become available. |
| **POP** | RMB on a low rail. 0.14 s in, 0.12 s out, posture `pop`, weapon-pose `ads`. If the lip blocks the barrel, the aim origin rises 0.1 m per frame up to 0.3 m; then the reticle shows "blocked". |
| **LEAN** | RMB on a high rail at an end. The anchor moves 0.42 m past the end over 0.16 s, posture `lean`. Within 1.2 m of an end the player slides there first. Further away, aiming is normal and the existing `resolveShot` barrel check shows the blocked reticle. |
| **BLIND** | LMB without RMB. The weapon-pose `blind` mode holds the gun over the lip (low) or around the end (high). Spread ×3.5, recoil ×1.5. Exposure is the hands only, at 0.15 damage multiplier. Held 0.6 s after the last shot. |
| **DASH** | While attached, a scan (4-10 Hz by tier) marks a rail within 10 m and ±15° of the camera. The path must pass box-nav `segmentClear` and miss car OBBs. Space sprints at 6.5 m/s with a 4° FOV kick, slides in over the last 1.2 m, then ENTER. |
| **VAULT** | Vaultable low rail, forward input and Space. A 0.55 s keyed action with root warp. **Collision:** the capsule arc is swept against the city box layout and the dynamic grid in 8 steps, the capsule bottom must clear the lip top by 0.05 m, and the landing point must be free. Any failure cancels the vault before it starts. |
| **WRAP** | At a convex end, holding into the corner 0.3 s plays a 0.45 s wrap onto the adjacent rail of the same source. |
| **EXIT** | Pull away ≥ 0.6 for 0.2 s, press Cover again, or sprint away. 0.15 s, then 0.3 s before the same rail can be re-entered. |
| **STAGGER** | `cover:compromised` (car drove off, crate smashed) gives a 0.3 s stumble, then FREE. |

A hit while in cover plays `hitreact` over the cover base pose and does not exit cover.

### 6.3 Exposure: what NPCs see and hit

| State | Eye for NPC perception | Points police can hit | Damage multiplier |
|---|---|---|---|
| free / HIGH hiding | 1.60 | head, chest | 1.0 (high cover hides them) |
| LOW hiding | 0.85 | head 0.92, chest 0.62 | 1.0 if seen (a flank) |
| POP | 1.50 | head 1.60, chest 1.15 | 0.6 |
| LEAN | 1.55, offset 0.42 sideways | the offset head and chest | 0.5 |
| BLIND | 0.85 | hands at lip + 0.15 | 0.15 |

- **Perception** samples these points, not fixed head-torso offsets.
- **Police damage** hits if any exposure point is not `losBlocked` from the muzzle. Then `8 × damageMul` goes through
  `onDamagePlayer`, which stays the single damage entry.
- **Near misses** test the shot line against the same points.
- **Player muzzle** follows the posture, so a hidden player cannot shoot over the lip.
- **Bullets that hit cover** emit the new `combat:impact` on the cover face (sparks or chips), the main cue that cover works.
- **Firing reveals you** for 1.5 s.

---

## 7. Camera

The camera plugs into `camera.js update(…, framing)` through `rideFraming() ?? cover.framing()` (`src/game/main.js:438`).
It needs a new on-foot framing path, because `framing.boom` is applied only when driving today.

| State | Boom | Lift | Shoulder |
|---|---|---|---|
| LOW hiding | 3.4 | −0.40 (the cover's top in the lower third) | 0.82 toward `side` |
| HIGH hiding | 3.2 | 0 | 0.95; **1.15 at a convex edge**, so the view peeks before the body |
| POP | existing aim framing (2.45, AIM_HEIGHT 1.49) | | toward `side` |
| LEAN | aim framing | | 1.2 on the lean side; the pivot moves with the 0.42 m lean |
| DASH | free | | |

- **Shoulder swap.** The signed shoulder blends over 0.25 s, instantly with reduced motion. `changed` tracks the shoulder,
  so the camera updates while still. The 0.47 lean is signed by rail side.
- **Yaw assist** on ENTER only, after ≥ 0.5 s of idle mouse or stick. Up to 90°/s toward "along the rail, toward the open
  side". Never fights input. Off with reduced motion.
- **Sweep.** Car OBBs from the dynamic grid are added to the sweep, which today checks only building and structure boxes and
  borders, so the camera stops clipping into cars.
- **Aiming** stays camera-ray first, confirmed from the muzzle (`resolveShot`). A shot blocked between grip and muzzle, or
  within 1 m of the muzzle, shows the blocked reticle.
- **HUD.**
  - A rail glyph and key prompt on the nearest valid rail within 2 m, only in combat (wanted > 0 or a firearm drawn).
  - Concealment-only cover (bins, low car ends) shows a dashed glyph.
  - The dash target shows a ground chevron.

---

## 8. Animation (all original, licence-safe)

**Order of layers for NPCs.** Animator, then the crouch or cover base pose and root drop, then melee, then
`officerWeapons.pose`. Today COWER and the root drop are applied after the weapon layer and overwrite it.

**Mirroring.** Clips in the canonical joint format (`pose.joints`, used by the CC-animator clips and `actor.pose`) use
`humanoid/canonical.js mirrorPose`. Keyed actions inside anim-graph use `anim-graph/pose.js mirrorPose` (Float32 format).
No separate left and right clips are authored; the avatar already has `strafe_left/right` and `mirrored()`.

| Clip / layer | Who | How it is built | Tier behaviour | Lane |
|---|---|---|---|---|
| `cover_crouch` NPC base | police, criminals | Joints from the COWER pose (`pedestrians.js:61`) with hands-on-head removed and officer carry arms kept; root drop scaled to `low-hide` | MINIMAL pose swap; others 0.15 s blend | CV-C0 |
| crouched aim / reload | NPC | officer-weapons pose over the crouched base | NPC_TIER | CV-C0 |
| `cover_idle_low`, `cover_idle_high` (L/R) | both | CC-animator clip objects `{name, loop, duration, timing, contacts, sample}`; crouch maths from the jump clip's crouch phase; L/R by mirroring | all | CV-A1 |
| `peek_left`, `peek_right`, `pop_up`, `blind_fire` | both | additive over the cover idle plus weapon-pose `ads` or `blind` | swap / blend | CV-A1 |
| `cover_slide_low`, `cover_slide_high` | player, NPC | `strafe_left/right` plus the pelvis drop, a 1D blend by speed | MINIMAL: strafe plus fixed pelvis offset | CV-A1 |
| `crouch_idle`, `crouch_walk` | NPC without a slot | keyed pelvis −0.55 m, spine forward 25° | LOW+ (MINIMAL static) | CV-A1 |
| enter / slam / exit | player (NPC MEDIUM+) | anim-graph keyed action plus `action.js` root warp | MINIMAL: 0.08 s pose swap | CV-A1 |
| `cover_lean_L/R` | both | additive: pelvis lateral 0.12 m, spine and neck roll 8-10°, plus the weapon-pose offset | MEDIUM+ additive; lower tiers pose swap | CV-A1 |
| hit while in cover | both | existing `createHitReactor` over the crouched base | all | none |
| dash slide-in, vault, wrap | player | `keyed.js bakeKeyed` plus `action.js` root warp and hand contact IK | MINIMAL/LOW: pose swap plus root lerp; MEDIUM+: keyed | CV-P3 |
| hand on wall, foot contact | player, NPCs within 15 m | two-bone IK onto the rail plane | HIGH only | CV-P3 |

**Hitboxes.** NPC `TARGETS` (`pedestrians.js:47`, head 1.61 and chest 1.16) are offset by the posture drop, or taken from
posed bones. A crouched guard is no longer hit at standing height.

**Licence policy**

| Source | Status | Notes |
|---|---|---|
| Original keyed and procedural clips | **Used** | Committed as CC0 data in the upstream GameSystems format. No external clip is on the critical path. |
| Quaternius Universal Animation Library 1/2 | Optional reference | CC0. Only after its crouch clip names are confirmed. |
| CMU mocap | Allowed, not planned | Only from the original site; needs retargeting. |
| Kenney characters | Not useful | CC0, no crouch clips. |
| Mesh2Motion | Check each asset | Per-asset licences. |
| Mixamo | **Excluded** | Raw files may not be redistributed; the repo is public. |
| AMASS, Bandai Namco motion dataset | **Excluded** | Non-commercial. |
| Anything NC or ND | **Excluded** | |

Names are generic genre words. No signature moves, names or HUD from any specific game.

---

## 9. NPC tactics

### 9.1 Choosing cover

`query.js`, cheapest step first, on the AI tick. Rays are spent only in step 5.

1. **Gather:** `slotsNear(origin, 14 m)` (18 m when retreating), tier-kept slots only, ordered by (distance, id), at most 48.
2. **Hard filters:**
   - the slot is valid and not reserved (0.9 m neighbour radius unless the profile is sloppy);
   - the profile allows its height class;
   - the threat is on the cover side (`dot(normal, toThreat) < −0.34`);
   - at least `minThreatDistance` from the threat; when retreating, at least 2 m further away;
   - not past the frontline, not within 1 m of an ally's line of fire;
   - not in a live lane (unless a roadblock closed the road).
3. **Mask filter:** reject a slot whose `level` or `elevated` bit is off for the threat's sector. Use `shoot`/`peek` for the
   "can fire" term. On HIGH, add the fraction of secondary threats it protects from.
4. **Score:** the profile's weighted sum. Hysteresis keeps the current slot unless another beats it by ≥ 0.15. Keep the top K.
5. **Expensive checks on the top K**, stopping at the first pass:
   - the exact lip test when section 5.3 asks for it;
   - box-nav reachability: path ≤ 1.8 × straight + 2 m, never within 3 m of the threat;
   - validation rays through `losBlocked` (0/1/4/4 + 1 peek), from `coverRaysPerTick`.
   - If the budget runs out, the query returns `pending` with a cursor and resumes next tick.
6. **Reserve** with an 8 s TTL, renewed every brain tick. Released on leaving, death, despawn or compromise. The old slot is
   released only after the new one is reserved.

**Holding:** `stillGood` every 0.5 s at 0 rays: re-find the sector, re-read the mask, confirm the source. Full validation every
1 s on MEDIUM and above, or when the threat moves more than 2.5 m.

**Movement:** guards move along box-nav paths. Local OBB avoidance against the dynamic car grid treats any car part taller
than 0.5 m as an obstacle. Today the guard lane ray at 0.65 m ignores cars.

### 9.2 Behaviour in cover (shared brain)

- **Triggers to take cover:**
  - suppression ≥ 0.6, which now happens because player shots call `shotFired`;
  - reload or out of ammo; retreat health; arrival; a role order; `cover_compromised`; the star rule.
- **Moving:** tactical speed 1.6 m/s, crouch-running when suppression is above 0.3, then the enter clip on MEDIUM+.
- **Peek cycle:** hold at least `coverHold`, then peek at most `peekMax` when suppression is under 0.3. Low cover peeks by
  standing in place; high cover steps to the slot's end peek point. A shot needs a clear lane through `losBlocked` and the
  coordinator's `mayFire`. Duck on suppression, reload or `peekMax`. Seeded jitter ±0.4 s.
- **Flushing a hidden player (all tiers):** when the player is hidden for `flushAfterS` (6 s), the squad's belief becomes
  "player in cover" at the last known position. One officer suppresses that point; on MEDIUM+ one flanks. On every tier,
  officers may also close in: an officer within 2.6 m with sight of the player triggers the existing BUSTED flow.
- **Bounding (LOW+):** the coordinator gives `mayMove` to one agent per squad every `boundGap`, while an ally suppresses or
  peeks. The mover asks for a slot `boundStep` closer. Police at 1★ have `boundStep` 0.
- **Flanking (MEDIUM+):** at most `flankersMax`, allowed by the star rule after `flankAfterS`. The slot must be ≥ 60° from
  the squad's mean sector. The rear escape gap stays open.
- **Cascades:** a peeking NPC still counts as at its slot for others' line-of-fire filters.
- **Giving up cover:** `stillGood` fails or the threat angle changes > 60°; the source is invalidated or its car moves;
  an explosion within 5 m; `holdMax`; confidence below `flee`; wanted leaves pursuit (release, then search).
- **Far NPCs**, beyond the COMBAT_QUALITY rig distance (30/22/14/9 m), run "cover-lite" on every tier: a mask pick, 0 rays,
  a pose snap on arrival, the existing timers.

### 9.3 Police

- **Arrival.** `life.js` attaches the stopped cruiser as dynamic cover. Officers spawn at the cruiser slot away from the
  player and off the lane side (today they spawn 1.84 m beside the car, often in the lane). `ownCar` keeps them at the
  cabin and the engine block.
- **Roadblocks:** roadblock cars carry the +0.2 roadblock weight plus police-response `coverHints`.
- **Contact and cover.** With two officers: 'contact' engages or approaches a quiet player; 'cover' overwatches from a slot.
  After `arrestOnQuietS` (6 s) with no player shots and the weapon holstered, the contact officer approaches. Reaching
  2.6 m with sight ends in the existing BUSTED flow (`economy/model.js arrestEligible`). Pending question 9.
- **Escalation by stars:** 1★ cover only when shot at, and hold; 3★ always cover, flank after 8 s, and on HIGH a perimeter
  role; 4★+ shorter holds and 2 flankers.
- **Confidence** starts at 0.85, rises per officer present; police never flee. Low health means a farther slot or their car.
- **Searching:** officers search the last known position in pairs, one moving, one watching from a slot.

### 9.4 Criminals (CV-N2, against the player first)

- **Hook.** `crime.script(point, now, {role:'criminal', armed:true, faction})` attaches a guard brain with the criminal profile
  plus officer-weapons as the NPC weapon pose. One crime event is one squad of the criminal faction.
- **Cover use:** any cover; civilian cars +0.10; blind fire 45% of the time while holding (police 5%); a 10% rusher; up to
  2 flankers; reservation discipline 0.6.
- **Confidence:** `base + perAlly·allies + perAllyDown·down + perHpLost·hp + suppression·s`, recovering at `recover`/s.
  - Below `flee`: the new guard flee path along `escapePath`, releasing the slot.
  - Below `surrender` with an officer within 6 m: `hands-up`, then the crime `RESPONSE.arrestRange` (2.1 m) arrest.
- **Factions (CV-N3).** `setTargets` plus the hostility table. Each NPC keeps its nearest seen hostile for 1.5 s. Perception
  stays at 12 rays per tick. Police engage armed criminals at 0★; the player gains heat only from their own actions.
  `armed-robbery` on all tiers (sized by tier), `gang-clash` on MEDIUM and HIGH.

### 9.5 Civilians (LOW+)

On gunfire, a civilian within 6 m of a low slot whose mask protects from the shooter cowers there instead of in place.
One query, 0 rays, no reservation.

### 9.6 Wanted and other combat

- **Heat is unchanged:** cover never adds or removes heat.
- **Wanted sight** uses the exposure eye through `losBlocked`. Staying hidden breaks contact; the existing pursuit, search and
  cooling timers do the rest. Firing exposes the player for 1.5 s.
- **Cars block police bullets everywhere,** through the traced shape. This changes difficulty; tune police accuracy after
  CV-P2 (question 4).
- **Explosions** use `losBlocked` from the blast to the exposure chest.
- **Melee** forces EXIT. Officers in police-melee release their slot.
- **The hero clerk** needs sight of an exposure point.

---

## 10. Tiers and budgets

### 10.1 What changes per tier

| | MINIMAL | LOW | MEDIUM | HIGH |
|---|---|---|---|---|
| Cover rules, player abilities, props that count | same | same | same | same |
| NPC slots kept (by id hash) | 37.5% | 50% | 75% | 100% |
| Query K / validation rays per search | 4 / 0 | 6 / 1 | 8 / 4 | 12 / 4 + 1 peek |
| Cover rays per AI tick | 0 | 2 | 6 | 12 |
| Ring fallback, filtered by box-nav | off | off | on | on |
| Re-plan interval | 2.0 s | 1.5 s | 1.0 s | 0.7 s |
| Tactics | hold, peek, retreat, flush, reservation | + bounding, civilians duck | + flank, suppress role | + perimeter, secondary threats, 2 flankers at 4★ |
| Player animation | pose swaps plus root lerp | blends | + additive lean, keyed actions | + hand and foot IK |
| NPC animation | pose swap | 0.15 s blend | keyed clips | + additive lean, hand IK within 15 m |
| Dash marker scan | 4 Hz | 8 Hz | 10 Hz | 10 Hz |
| Armed-robbery squad / gang-clash | 2 / no | 3 / no | 4 / yes | 6 / yes |

MINIMAL is "cover-lite" for NPCs: masks, the exact lip test and box-nav, no validation rays. Masks are built in the worker,
so they cost nothing at runtime.

### 10.2 Budgets and how they are measured

Measurement rules:
- **Cost is counted, not timed per call.** The page is not cross-origin isolated (`docs/HOSTING.md`), so `performance.now()`
  is coarse (about 100 µs). Each cover function has a self-time accumulator summed over ≥ 1,000 calls, plus ray and slot
  counters (`stats.coverRays`, `stats.queries`, `stats.slotsLive`).
- **Absolute cost** comes from node benches over all 50 real tiles and the legacy city.
- **Browser comparisons** use the median of ≥ 5 runs per tier through `node scripts/gpu-run.mjs`, cover on and `?cover=off`,
  with `--same-machine-as`. The tolerance is stated per check. Traffic and AI follow rAF timing, so "same seed" runs are not
  identical and single-run deltas are not used.

| Item | MINIMAL | LOW | MEDIUM | HIGH | Measured by |
|---|---|---|---|---|---|
| Out of combat, per frame | ≤ 0.005 ms | ≤ 0.005 | ≤ 0.005 | ≤ 0.005 | accumulator |
| Player reducer, per frame | 0.01 | 0.01 | 0.02 | 0.03 | accumulator |
| Dash scan (while attached) | 0.02 | 0.03 | 0.05 | 0.06 | accumulator |
| NPC queries, amortised | 0.03 | 0.05 | 0.10 | 0.15 | accumulator |
| `losBlocked` dynamic grid (rebuild + queries per tick) | ≤ 0.05 | ≤ 0.05 | ≤ 0.08 | ≤ 0.10 | node bench + accumulator |
| Cover rays per AI tick | 0 | ≤ 2 | ≤ 6 | ≤ 12 | `coverRays` delta |
| `stillGood` and car checks | 0.01 | 0.02 | 0.03 | 0.04 | accumulator |
| Pose, camera and IK extras | 0.01 | 0.02 | 0.04 | 0.08 | accumulator |
| **Cover total, main thread** | **≤ 0.15** | **≤ 0.25** | **≤ 0.45** | **≤ 0.75** | sum of accumulators |
| Tile build (worker, per real tile) | busiest tile ≤ 40 ms, median ≤ 10 ms | | | | node bench, all 50 tiles |
| Memory per real tile (rails + slots) | set by CV-K1 on the busiest tile (10,220 boxes) | | | | node bench |

- Cover rays come from `coverRaysPerTick`, on top of perception's 12. Today's unbudgeted rays (guard lane ray, police damage,
  hearing) stay outside both budgets and are counted separately.
- The coordinator still allows 1 heavy query per squad per tick.

---

## 11. Unity port notes (CV-U1, core only)

The owner chose a Unity desktop client on 2026-12-09 (`OpenCityUnity/docs/SLICE_PLAN.md`). In that plan police, combat and
AI are later waves, and its own `U1` is the city export and importer. So the cover port is core-only until those waves land.

- **Core assembly.** A `Cover.Core` asmdef with `noEngineReferences: true`, one class per kit module (`CoverConfig`,
  `CoverSources`, `VehicleShape`, `CoverGenerator`, `CoverSpatial`, `CoverStore`, `Reservations`, `CoverQuery`,
  `CoverProvider`, `Exposure`, `Profiles`, `PlayerCoverController`), plus `BoxNav` with the AI port.
- **Tests.** `GameSystems/unity/dotnet/Cover.Tests/`, an SDK-style project, netstandard2.1, C# LangVersion 9, run with
  `dotnet test`.
- **JSON.** System.Text.Json is not in netstandard2.1. Use a small hand parser or Newtonsoft
  (`com.unity.nuget.newtonsoft-json`).
- **Coordinates.** The core stays in JS coordinates. The SLICE_PLAN reader negates X and mirrors yaw; conversion happens only
  at the engine boundary, so sector bit order and left/right peeks never flip inside the core.
- **Determinism rules:** doubles; integer-mm positions; literal direction and cosine tables, no sin, cos or atan2 in the
  core; `floor(x + 0.5)` rounding; `sqrt` of sums instead of `hypot`; sorted-id iteration; mulberry32 ported bit for bit;
  `now` and `dt` always inputs; resumable ray budgets.
- **Goldens** (backpack pattern):
  - `cover.golden.json`: `generate`, `protect`, `query`, `reserve`, `exposure`, `boxnav`, `vehicleShape`; at least 40 vectors.
  - `player-cover.golden.json`: per-step intent traces.
  - Tolerances from SLICE_PLAN: positions and masks exact; continuous values 1e-6 relative per step and 1e-4 per run.
  - No 600-tick guard parity: `guard.js` uses `Math.cos/sin/tan/hypot` and `rng.angle`, and libm differs. Guard behaviour is
    checked per decision on recorded inputs instead.
- **Later (after the Unity AI and police waves):** `CityCoverBuilder`, `PlayerCoverDriver` (Input System "Cover", gamepad
  buttonEast), Cinemachine ThirdPersonFollow `CameraSide` for the shoulder, `ICoverRaycaster` on City and Vehicle layers, and a
  playable slice demo through `gpu-run --artifact`. Add a SLICE_PLAN row then.
- **Animation** is not shared code. Keyed clip data can be exported as JSON joint tracks; the format is the slice plan's call.

---

## 12. Lanes

### 12.1 Verification rules for every lane

- Real keyboard and mouse input through `scripts/cv-cover-smoke.mjs`, not state pokes.
- Chase-cam screenshots on MINIMAL, LOW, MEDIUM and HIGH, plus one `?coverDebug=1` shot per tier.
- Only through `node scripts/gpu-run.mjs`, one job at a time. Never on the Desk 09 5090 unless released.
- Move renders out of the worktree after each job.
- Before any GPU shot: `sync.mjs` with `CREATURE_KIT_DIR`, then check the vendor copy.
- CI steps one by one, tests with `node --test --test-concurrency=3`.
- GameSystems code first in a GameSystems worktree, then synced into OpenCity.
- Fixes go to the oldest open milestone that has the bug, then merge forward (`docs/MILESTONES.md`). Features go to the
  milestone the owner names (question 12).
- Commit and push as work lands. When the shared index is dirty, commit from a private detached tree.

**Command shape:**
`node scripts/gpu-run.mjs --tier=HIGH --lane=cv-<lane> -- node scripts/cv-cover-smoke.mjs --tiers=HIGH,MEDIUM,LOW,MINIMAL --cases=<case> --out=test-results/cv-<lane>`

### 12.2 Lane table

| ID | Goal | Depends on | Branch | Suggested model | Lane-days |
|---|---|---|---|---|---|
| **CV-C0F** | Fixes: guards hear player shots (`shotFired`, `sound: !suppressed`, 150 ms throttle); `guards.update` gets `{head, floorY, threatHead}`; point-in-box nav stub so cover goals never land inside boxes | none | milestone/0.2, merge forward | Sonnet code, Haiku test | 0.75 |
| **CV-LOS** | Car-aware `losBlocked`: `vehicleShape` in the kit, 8 m dynamic grid per AI tick, cars from traffic, parking (`carAt`, `farSlots`) and police data on every tier; routed through perception, cover checks, guard lane ray, police damage, near misses, `life.js lineOfSight` and the clerk; local car avoidance; `wheelHub` allocation fix; world.js raycast contract note | none | master (question 12) | Sol/Sonnet + Luna/Haiku | 1.5 |
| **CV-C0** | Crouched officers: crouch base before `officerWeapons.pose`, posture-offset TARGETS, `intent.state`/`intent.crouch` read, crouched carry, opt-in `lowCoverEye`, guard near miss on posture chest | CV-LOS (smoke), CV-C0F | master | Sonnet; Opus high for the pose | 1.0 |
| **CV-K1** | `extensions/cover` core: data, schema, `vehicle-shape`, sources (pole filter, panel merge, interior faces), generate in the worker, stable ids and keep ranks, sub-cell caps, two-level masks, exact lip test, spatial, dynamic grid, store, reserve, query, provider, exposure, profiles, goldens, bench on 50 real tiles, debug SVG | none | GameSystems main | Sol/Sonnet + Luna/Haiku | 2.5 |
| **CV-K2** | Full `ai/box-nav.js` (regional versions), guard `ctx.cover` hook, per-tick cover-ray budget with continuation, `player.samples` in perception, flush belief, coordinator `mayMove` and roles | CV-K1 interface (stub from day 0.5) | GameSystems main | Sol/Sonnet + Luna/Haiku | 1.25 |
| **CV-F1** | Factions upstream: `createSquad(faction)`, report filter, hostility table in `ai/world.js` | none | GameSystems main | Sonnet + Haiku | 1.0 |
| **CV-W1** | Box props: barrier, dumpster, crate stack, tall planter, utility box; own seed stream; legacy and real-city placement; KIND_LEVEL 0 | none | master | Opus high (meshes) + Sonnet (placement) | 1.5 |
| **CV-A1** | Cover clips and NPC states (`cover_idle_low/high`, `peek_left/right`, `pop_up`, `blind_fire`, crouch), weapon-pose `blind` and `offset`, CC0 data in upstream format | none | GameSystems main | Opus xhigh | 2.0 |
| **CV-G1** | OpenCity glue: worker tile build, `onTileEnter` and shop tile ids, cars and smash events, debug overlay, A/B switch, police on the provider and box-nav, city-loop exemptions and `cover-slot-inside-geometry`, `cover-yard` anchor | CV-C0, CV-K1, CV-K2, CV-LOS | master | Sol/Sonnet + Luna/Haiku | 2.0 |
| **CV-P1** | Player static cover: reducer and goldens, `setCover` with its own anchor, input and gamepad, quality key move, camera framing path, HUD prompt, feel probe | CV-K1 (fixtures), CV-G1 (in game), CV-A1 stubs | master | Opus high (feel, camera) + Sonnet; Haiku test | 2.0 |
| **CV-P2** | Fight from cover: pop, lean, blind, posture muzzle, blocked reticle and auto-raise, exposure for damage, near misses, perception and wanted, clerk sight and forced hero flag, `combat:impact`, explosion check | CV-P1, CV-A1 | master | Sonnet/Sol; Opus high for pose and camera; Haiku test | 1.75 |
| **CV-N1** | Police brain: profiles, star rules, `holdMax`, confidence, roles, contact and cover (arrest via BUSTED), flush, cruiser and roadblock cover, far-side off-lane spawn, live-lane rejection, bounding, flanking, cover-lite, civilians duck | CV-G1, CV-A1 | master | Sol/Sonnet + Luna/Haiku | 2.0 |
| ★ | **First ship:** CV-P2 and CV-N1 green on 4 tiers, then `?cover` defaults to on | | | | |
| **CV-P3** | Dash, vault (with sweep), wrap, hand and foot IK | CV-P2, CV-A1 | master | Opus xhigh (actions, IK) + Sonnet | 2.0 |
| **CV-N2** | Armed criminals against the player: profile, confidence, guard flee path, officer `visible` flag, surrender and arrest, blind-fire share, armed-robbery behaviour | CV-N1, CV-F1 | master | Sonnet + Haiku | 1.5 |
| **CV-N3** | Police against criminals: `setTargets`, gang-clash | CV-N2, CV-F1 | master | Sol/Sonnet + Luna/Haiku (ultracode candidate in its own worktree with `OPENCITY_LOCK_ROOT`) | 2.0 |
| **CV-U1** | Unity C# core port and `dotnet test` golden parity (core only) | CV-K1, CV-K2 and CV-P1 goldens frozen | GameSystems main | Sonnet/Sol (C#) + Haiku | 2.0 |
| **CV-V0** | Rolling 4-tier regression on the farm after each lane | every lane | n/a | Luna/Haiku | about 0.25 per lane |

**Waves (4 parallel lanes):**
- Wave 1: CV-C0F, CV-LOS, CV-K1, CV-A1. CV-W1 and CV-F1 take the first free slots.
- Wave 2: CV-C0 and CV-K2, then CV-G1; CV-P1 starts on fixtures.
- Wave 3: CV-P1 in game, then CV-P2 alongside CV-N1.
- First ship: about 8 to 9 wall-clock days, plus farm queue time.
- Wave 4: CV-P3, CV-N2, CV-U1. Wave 5: CV-N3.
- Total: about 12 to 13 days.
- When the weekly Codex window is high, new code lanes go to Sonnet.

### 12.3 Acceptance per lane

**CV-C0F**
- `ai-guard.test.js` bit-identical with the new options unset.
- Smoke `suppress`: 6 real LMB shots within 1.3 m of an officer; every engaged officer reaches `intent.state === 'cover'`
  within 10 s. Today 0.
- A suppressed weapon does not create a gunshot stimulus; an unsuppressed one does.
- Fuzz: 0 of 1,000 cover goals inside a collision box.
- Player standing on terrain 5 m above y = 0 is sampled at the right height (crouch rate unit test).

**CV-LOS**
- Unit: a police fire action with a car between muzzle and chest gives 0 `onDamagePlayer` calls; without the car, more than 0.
  Same for a parked car beyond the tier's parking radius (impostor) on MINIMAL.
- Unit: `losBlocked` agrees with `traceVehicle` on 1,000 random segments per car template.
- Node bench: grid rebuild plus 200 queries with 120 cars within section 10.2.
- Smoke `police-shield`: anchor `garage-ledger`, 2★, 30 s, the player crouches by real keys at the cabin side of a parked
  car. Damage ≤ 25% of the open-ground control, as the median of 5 runs per tier.
- Guards walking toward a parked car route around it (0 car penetrations in 20 runs).

**CV-C0**
- Crouched officer head targets ≤ 1.1 m. The weapon layer survives the crouch (grip error ≤ 2 cm).
- officer-weapons uses the crouched carry when `intent.state === 'cover'`.
- Guard determinism suite unchanged with `lowCoverEye` unset.
- Screenshots: an officer crouched in cover, on each tier.

**CV-K1**
- GameSystems tests green. `golden_runner` passes 100% of at least 40 vectors.
- Determinism: two generations give the same sha1; six permuted 3×3 load orders give identical bytes; a tier change keeps
  every kept slot's id.
- Generation over all 50 real tiles and the legacy city:
  - median real tile has ≥ 60 rails (target; CV-K1 reports the measured figure);
  - 0 slots inside inflated boxes, on water or off ground; 0 rails from interior faces; 0 rails from pitched boxes;
  - no mask lip above the traced solid height on any car template.
- Bench: tile build and memory within section 10.2; `protects` ≤ 2 µs; a K=8 query with stub rays ≤ 0.1 ms.
- Core purity: a grep test finds no three.js, DOM, `Math.random`, `Date`, `atan2`, `sin`, `cos`, `hypot` or `Math.round`.
- Review: the debug SVG of `cover-yard` and of the median real tile.

**CV-K2**
- box-nav: 0 of 1,000 fuzzed ring candidates accepted inside inflated boxes; paths ≤ 3 legs; a car moving never bumps the
  nav version.
- Guard: no-provider determinism suite unchanged; the provider golden (600 ticks, stub rays, police and criminal) passes.
- `coverRays` delta per AI tick ≤ `coverRaysPerTick` on every tier; a search that runs out resumes and finishes.
- A hidden player is flushed or flanked within 15 s by 2 or more officers (sim test).
- Coordinator: never more than one `mayMove` holder per squad.

**CV-F1**
- Two factions in one world never share reports or fire turns (unit test).
- Single-faction worlds are bit-identical to today.

**CV-W1**
- Placement: identical ids and positions per seed in both worlds; existing prop ids and goldens unchanged.
- Over 50 tiles, no prop overlaps road lanes, sidewalks narrower than 1.5 m clear width, doors, bus stops or parking
  exclusions.
- Physics boxes match mesh bounds within 2 cm. A crate stack smashes and emits the smash event.
- Cost: on HIGH, draw calls rise by ≤ 5; frame time within tolerance (median of 5 runs).
- Screenshots: an alley and a plaza, on each tier, MINIMAL included.

**CV-A1**
- Clips are valid CC-animator objects and NPC states.
- `poseFinite` on every frame; mirrored variants match a hand-mirrored reference within 1e-6; foot slide ≤ 2 cm per loop;
  weapon grip error ≤ 2 cm in pop, lean and blind.
- Sampling ≤ 0.02 ms per character (node bench).
- Each data file carries a CC0 header; no external clip files.
- Screenshots: a pose-viewer page on each tier, through gpu-run.

**CV-G1**
- The vendor copy is verified.
- 20 seeded 2★ firefights at `cover-yard`, both worlds: 0 `inside-building` or `cover-slot-inside-geometry` violations;
  0 slots with two owners; 0 stuck or roadway events from agents holding a reservation; ≥ 80% of searches resolved by
  provider slots when a slot exists within 14 m.
- Streaming: after a tile streams away, its cover count returns to 0. A smashed crate's slot is gone within 1 AI tick.
- A tier change mid-fight leaves every reservation valid.
- A/B: `?cover=off` restores today's behaviour (medians of 5 runs, same machine).
- Screenshots: the debug overlay on each tier.

**CV-P1**
- Feel probe: keydown to the first pose change ≤ 1 rendered frame; attached ≤ 0.25 s from ≤ 1.2 m and ≤ 0.40 s from 2.0 m,
  from walk and from run.
- Entering: 20 of 20 presses within 2 m of a rail enter cover; 0 of 10 presses ≥ 2.5 m from any rail.
- Sliding: holding A for 3 s slides ≥ 2 m and stops 0.25 ± 0.05 m before a concave end, 20 of 20.
- Jumping works right after an exit (the cover anchor never blocks jump).
- Leaving: pull-away exit ≤ 0.25 s; capsule-to-rail distance 0.42 ± 0.05 m.
- Camera: the shoulder is on the open side in 10 of 10 edge reaches; never `obstructed` inside the hugged car.
- 0 city-loop stuck, overlap or inside-building events over 20 enter/exit cycles.
- Reducer accumulator within section 10.2; `player-cover.golden.json` passes.
- Screenshots on each tier: approach, low cover behind a barrier, high cover mid-wall, a convex edge with the shoulder
  swapped, the cabin side of a parked car.

**CV-P2**
- Damage: hidden in low or high cover with 2 officers firing for 20 s gives 0 damage on all tiers; popped up for 5 s gives
  damage > 0.
- A hidden player's shot cannot pass the lip (muzzle test).
- Accuracy: pop-up hit rate at 15 m within 10% of normal ADS; blind-fire spread ≥ 3× aimed.
- Lean at a peekable end: ≥ 90% of shots not barrel-blocked. Aiming at a high wall > 1.2 m from an end shows the blocked
  reticle every time.
- Wanted: at 2★, hiding past the search timeout moves wanted from pursuit to search with no new timer code.
- Hero clerk (forced roll): 0 damage through a wall or counter in 10 of 10 stickups.
- `combat:impact` effects on the cover face, in a screenshot.
- Cover accumulators within section 10.2.

**CV-N1**
- Arrivals: in 10 arrivals, ≥ 70% of officers are in a slot at their own cruiser within 4 s; 0 officers in a live lane.
- 10 seeded 3★ firefights:
  - 0 double reservations;
  - officers in valid cover within 4 s of the first shot: ≥ 75% on MEDIUM/HIGH, ≥ 60% on MINIMAL/LOW;
  - every officer peeks within `holdMax`; at most one bounding mover per squad;
  - near misses raise the mean hold time by ≥ 50%;
  - officers re-plan within 1 s when the player flanks out of their protected sector;
  - a player hiding for 20 s is flushed, flanked or BUSTED.
- `coverRays` delta per tick ≤ `coverRaysPerTick`.
- A cruiser driven off or destroyed: its slots are invalid within 1 AI tick and holders leave within 1 s.
- A 3-minute firefight with 0 city-loop violations. Civilian ducking counted on LOW+.
- Screenshots: officers crouched behind the cruiser and one peeking, on each tier.

**CV-P3**
- Dash 10 of 10 to a marked rail within 10 m with 0 wall clips; vault 10 of 10 over a barrier, landing outside every box,
  and 10 of 10 refused where the sweep fails; wrap 10 of 10.
- HIGH: hand IK error ≤ 3 cm to the rail plane.
- The abilities exist on every tier; MINIMAL cost within tolerance.
- Screenshots: mid-dash, mid-vault and mid-wrap, on each tier.

**CV-N2**
- 3-criminal armed robbery: every criminal uses cover at least once; on MEDIUM/HIGH blind fire is ≥ 30% of criminal shots and
  ≤ 10% of police shots; after 2 allies are down the survivor flees within 2 s in ≥ 8 of 10 runs; low confidence with an
  officer within 6 m leads to hands-up and arrest.
- Profile goldens differ only in data.
- Screenshots: a criminal blind-firing over a civilian car, on each tier.

**CV-N3**
- Single-target guard goldens bit-identical.
- 10 seeded armed robberies with a passive player: police and criminals engage each other; the player gets 0 heat.
- Gang-clash: 3 minutes on MEDIUM/HIGH with 0 city-loop violations; perception ≤ 12 rays per tick.

**CV-U1**
- The C# core has no UnityEngine reference.
- `dotnet test` green on the same JSON goldens; `parity.mjs` reports 0 diffs within SLICE_PLAN tolerances.

---

## 13. Risks

1. **Key conflict.** Q is the quality toggle today. CapsLock is a weak fallback: macOS sends its keydown only when caps turns
   on and keyup only when it turns off, so treat either as a press. Ctrl is out (Ctrl+W closes the tab, and input ignores
   Ctrl).
2. **Guard parity.** `guard.js` is a Nightfall port. Every change is opt-in; the determinism suite gates CV-C0F, CV-C0 and
   CV-K2.
3. **Logical crouch with a standing capsule.** Physics props and explosions see a standing capsule. Crouched ragdolls need a
   test in CV-P2.
4. **Difficulty shift.** Cars now block police bullets everywhere. Tune police accuracy and `holdMax` after CV-P2.
5. **Losing wanted gets easier.** Mitigated by exposure after firing, the flush belief, flanking at 3★+, BUSTED at 2.6 m and
   the existing timers.
6. **Raised shooters.** The exact lip test runs within 8 m and for threats 0.5 m higher; the elevated mask covers the rest.
7. **box-nav in dense real-city alleys** may reject reachable slots. That is the safe direction; watch the stuck rule.
8. **Slot count on real tiles.** The busiest real tile has 10,220 boxes. Sub-cell caps and the memory bench bound it.
9. **Parked cars despawning mid-fight.** Needs `parking.hold(slotId, until)` for reserved slots.
10. **Cascades.** A peeking NPC counts as at its slot; one mover per squad; the frontline filter.
11. **Procedural clip quality.** Opus xhigh with screenshot review.
12. **New props disturbing pedestrian or traffic flow.** CV-W1 placement exclusion tests; CV-N1 watches the stuck rule.
13. **JS and C# drift.** Integer mm, literal tables, sorted ids, `floor(x + 0.5)`, no `hypot`.
14. **Farm capacity.** Every lane needs 5-run medians on 4 tiers. Plan queue time and respect the Desk 09 hold.
15. **Originality.** Review names, HUD glyphs and the move set against signature moves from specific games.
16. **Hatch and coupe ends are not cover.** Players may expect a hood to protect them. The dashed glyph and door-side slots
    must make this readable (question 4).
17. **Main-thread generation.** The real city already takes about 1.6 s to generate. Cover generation must stay in the worker.

---

## 14. Owner questions (answered 2026-12-11)

**Decided 2026-12-11** (delegated owner decision): every recommendation below is accepted as written, with these updates for
the ALL IN on Unity decision of 2026-12-10. Q1: Cover on **Q**, gamepad B (in the Unity Input System asset; quality is in the
settings actions). Q12: cover lands in **Unity only**; the web build is maintenance-only, so CV-C0F and CV-LOS go to the web
build only if they fix a crash. Q13: the Unity port starts now. The data defaults in GameSystems
`unity/Packages/com.gamesystems.cover/Runtime/Data/cover.data.json` and `cover-profiles.data.json` already hold these values
(`entryMode: "tap"`, `exit.pull: 0.6`, `autoCrouch: false`, vehicle `blocksBullets` and `glassStopsBullets: true`, the five box
props `auto`, `exposeAfterFireS: 1.5`, `npc.flushAfterS: 6`, blind `damageMul: 0.15` with `handsExposed: true`, dash, vault and
wrap on every tier, police `arrestOnQuietS: 6` and `contactCover: true`, the criminal profile and `hostility` as in §4.2, bins and
fences `conceal`, benches `none`, `hud.promptPolicy: "combat"`, `promptRadius: 2`); `CoverQuestions.cs` lists the keys.


1. **Can Cover take the Q key, with the quality toggle moved?** *Recommended:* yes. Move quality into the settings actions
   (F9 and the settings menu), bind Cover to Q, and use gamepad B. If not, use CapsLock with the macOS quirk handled.
2. **Tap to toggle, or hold to stay in cover?** *Recommended:* tap to enter and leave, plus pull-away to leave. Add a "hold to
   stay in cover" setting later if players ask.
3. **Should the player auto-crouch near low cover in combat without pressing anything?** *Recommended:* no for v1. Entry only
   on a press avoids "sticky" cover.
4. **Should cars stop police bullets everywhere, on every tier, using today's bullet shape?** *Recommended:* yes, with police
   accuracy retuned after CV-P2. New fact: in that shape the cabin glass stops every shot, and the hood and trunk of the
   Mote (0.95 m) and Vireo (0.84 m) are below the 1.02 m low-cover lip. So small cars give cover beside the cabin, not at the
   ends. Keep glass bullet-stopping for v1.
5. **Add the new box props (barrier, dumpster, crate stack, tall planter, utility cabinet)?** *Recommended:* yes. Original
   procedural CC0 meshes at moderate density in alleys, loading areas, construction sites and plazas, kept off main sidewalks,
   in both worlds and on every tier.
6. **Should hiding in cover help lose the wanted level?** *Recommended:* yes, through the existing timers only. Firing exposes
   the player for 1.5 s; officers flush, flank and search the last known position.
7. **Blind fire: almost safe, or fully invulnerable?** *Recommended:* the hands stay exposed at 0.15 damage. Never
   invulnerable.
8. **Should dash, vault and wrap exist on every tier?** *Recommended:* yes. Abilities never depend on tier.
9. **Should police move in to arrest when the player stops firing and holsters (contact and cover)?** *Recommended:* yes.
   New fact: a player arrest flow already exists (`economy/model.js arrestEligible`: any star, an officer within 2.6 m with
   sight, then BUSTED and bail). The contact officer only needs to approach; no new arrest code.
10. **How often should armed criminals appear, and when should police fight gangs?** *Recommended:* armed robberies at the
    existing crime rates on all tiers; gang clashes on MEDIUM and HIGH; police against gangs (CV-N3) after the first ship.
11. **Should bins count as cover?** *Recommended:* no, concealment only. A bin is 0.9 m tall, below the 1.02 m lip that hides
    a crouched head. Benches and fences are not cover either.
12. **Which branch should this land on?** *Recommended:* CV-C0F on milestone/0.2 and merged forward (it fixes bugs 0.2 has).
    Everything else on master (0.3) behind `?cover` (default off), switched on once CV-P2 and CV-N1 pass on all 4 tiers.
    CV-LOS fixes police shooting through cars, which 0.2 also has; say whether it should go to 0.2 too.
13. **When should the Unity port start?** *Recommended:* the core-only CV-U1 as soon as the CV-K1, CV-K2 and CV-P1 goldens are
    frozen, in parallel with CV-P3. The playable Unity cover demo waits for the slice plan's AI and police waves.
14. **When should the HUD show cover prompts?** *Recommended:* only in combat (wanted above 0 or a firearm drawn), within 2 m
    of a valid rail. The overlay stays a developer URL switch.

---

## 15. Review changes

The review's 24 edits were checked against OpenCity `6b7bb73d` and GameSystems `1757da6`. All its code citations matched,
and the real-city counts were re-run. Edits 2, 4, 5, 7 to 15, 17, 20, 21, 23 and 24 were applied as written. These were
changed or partly rejected:

| Edit | Decision | Reason |
|---|---|---|
| 3 (car shape) | Applied, except "the glass band is not cover" | The cabin box in `trace.js` is a hit, and `combat/index.js` ends the shot on glass. So the cabin side is solid up to 0.95 × height. Hood and trunk use 0.64 × height as the review said. |
| 6 (masks at 4 m with eyes 1.6 and 2.6) | Modified | A 2.6 m eye at 4 m sees over every low lip (at the box face the line is about 1.10 m, above a 1.02 m lip), so one 4 m mask with both eyes would leave low cover with no bits. Now: a level mask at 4 m with a 1.6 m eye, an elevated mask at 12 m with a 2.6 m eye, and the exact test within 8 m or for threats more than 0.5 m higher. |
| 16 (car invalidation at 2.5 m) | Modified | 2.5 m (`MOVED_LIMIT`) is when parking stops counting a car as parked, which is too loose for slot positions. Masks are rebuilt after 0.3 m; the source is dropped above 0.5 m/s or past 2.5 m. |
| 18 (cover anchor excluded from `active`) | Partly rejected | `player.active` gates physics simulation (`main.js:575`). The anchor counts toward `active` only while it is pulling. The dedicated anchor and the vault sweep were applied. |
| 19 (MINIMAL: no masks, up to 8 rays) | Partly rejected | Masks are built in the worker and cost nothing at runtime, so MINIMAL keeps them, with the exact lip test and 0 cover rays. The AI-tick-only rule, `onTileEnter` and shop tile ids were applied. |
| 22 ("no player arrest flow") | Fact corrected | A BUSTED and bail flow exists (`economy/model.js arrestEligible`, `economy/index.js`). Contact and cover and the flush use it. The lane split and brain items were applied. |
| 1 (acceptance "median tile ≥ 60 rails") | Kept as a target | It was not measured. CV-K1 reports the measured figure. |
| m-level (fence "with pickets") | Detail corrected | The fence is two 7 cm rails and two posts. It is still concealment only. |
