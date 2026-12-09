# Vehicle node split (bumpers, Aster glass and lamps)

The GameSystems export fuses bumpers into the body mesh and groups Aster's glass and lamps by material.
GameSystems is read-only here, so `tools/sync.mjs` post-processes the four models (and their LODs) while copying
them into `public/vehicle-assets/`. `node tools/sync.mjs --check` compares against the split output.

- `tools/vehicle-rig/split.mjs` – GLB splitter (classifies triangles or welded islands, clips triangles that straddle a
  cut plane, rebases each new node on its pivot, one primitive per material, drops nodes it empties).
- `tools/vehicle-rig/models.mjs` – per-model rules (cut planes measured from each generator's profile).
- `tools/vehicle-rig/analyze.mjs`, `cli.mjs` – dev aids (`node tools/vehicle-rig/cli.mjs <id> <in.glb> [out.glb]`).

New nodes carry `extras.opencity_split`. Pivots sit at the mount centre (x = 0, bumper bbox centre in y/z) for bumpers
and at the lamp / pane bbox centre for Aster's lamps and panes.

| Model | New nodes |
| --- | --- |
| Aster | `Bumper_Front`, `Bumper_Rear`, `Glass_Windshield`, `Glass_Rear`, `Lamp_Head_L/R`, `Lamp_Tail_L/R` |
| Vireo, Mote, Halden | `Bumper_Front`, `Bumper_Rear` (glass and lamps were already separate nodes) |

`src/game/vehicles/damage-rigs.js` uses them: bumpers sag at 0.32 and detach at 0.62 of zone damage, lamps respond to
their own flank as well as front/rear, and the legacy Aster node names stay listed so an unsplit GLB still degrades
gracefully (missing nodes are skipped).

Known gaps: Mote's tail-lamp lens covers and Halden's fused headlamp lens stay in the body mesh; Aster has no
quarter glass (its door glass is already per door); with a bumper removed the underbody plate behind it stays visible.
