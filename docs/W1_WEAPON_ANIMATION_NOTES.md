# W1: weapon poses and animation

Lane W1 (Opus) makes poses and animation around weapons read as real: firearms and melee, player and NPCs. W2 builds the
shared weapons catalog, attachments and the gun store. Section 3 is the contract between the two lanes: **every weapon
asset W2 ships follows it**, and W1's pose layer reads only what it defines.

Status: review written (section 1), look target and rubric set (sections 2 and 4), conventions published (section 3),
implementation, evidence and scores in section 5.

---

## 1. Review of the current systems (before any change)

Baseline: OpenCity `29d38bf`, GameSystems `main` `722102a` (R1 has merged `feature/opencity-melee`: anim-graph, joint
limits, B1 car entry and melee are on `main`).

### OpenCity

| Area | What it does today | Realism problem |
|---|---|---|
| `combat/weapon-view.js` | Two box-built guns (Kestrel pistol, Tern carbine). `place(grip, aim)` puts the gun's origin at the **right wrist joint** and turns it to face the aim point. | The gun floats at the wrist, not in the palm. Its roll and the hand's orientation are unrelated, so the hand can be under, beside or inside the gun. No support hand, no stock, no sights, no magazine part, no holster. |
| `combat/index.js` `render()` | Not aiming: the gun points from the wrist along `(sin yaw, -0.46, cos yaw)`. Aiming: at the point 20 m down the camera ray. | Not aiming, the walk/run clip swings the arm while the gun keeps a fixed world direction, so it swivels around the wrist. Weapon switch is instant (no holster or draw). "Holstered" hides the gun. |
| `player.js` aim path | While aiming, the whole body switches from the clip animator to the avatar extension's procedural `createNPCAnimator` (`state: 'attack'`). Release switches back with no blend. | The NPC animator's aim pose is one pistol pose for both guns: right hand at `aimQ·[-0.12, 0, 0.29]`, left hand 4 cm beside it. The carbine is held like a pistol, with no stock at the shoulder and no hand on the handguard. Arms are IK'd to hand targets, then the gun is placed from the wrist anyway. Spine twist is spread (0.1/0.2/0.35 of yaw, neck 0.75, head 1.0), which is good, but the aim yaw is clamped at ±1.15 rad with the body snapping to the camera yaw. Entering and leaving aim pops between two animators. |
| Recoil | `recoil` only widens shot spread. The NPC animator has a `recoil` input but OpenCity never sets it. | No visible recoil: the gun, hands and shoulders do not move when firing. |
| Reload | `state: 'reload'` in the NPC animator lerps both hands to the belly over 0.33 s. | No magazine handling at all; the pose is the same for pistol and carbine. |
| `camera.js` aim camera | Over-the-right-shoulder: pivot 1.49 m, shoulder offset 0.82 m, boom 2.45 m, FOV −13°. | Fine for third person. There is no first-person view. |
| `combat/resolve.js` | The camera ray picks the aim point; a second ray from the muzzle owns damage, plus a chest-to-muzzle cover check. | Correct design. It needs the muzzle to be on a gun that really points at the aim point, which the layer below now guarantees. |
| `combat/melee.js` | Fists only (jab, cross, hook, kick, pistol-whip, takedown, dodge, guard) through GameSystems `melee`. | No melee weapons: no knife, bat or sword stances, swings or weight. |
| NPCs (`combat/pedestrians.js`) | Police on foot run the GameSystems `ai` guard brain, which emits `fire` actions; the game deals 8 damage per shot. | **Officers shoot with no gun in their hands**, no aim pose (the animator gets no `state` or `aimPoint`), no muzzle flash. Fight-back civilians use the fist melee layer. |
| Drive-by | Does not exist. | Out of scope until a drive-by system exists (C4). |
| Crouch and cover | Do not exist. | Crouch aim is supported by the pose layer as an input; cover is out of scope. |

### GameSystems

| Extension | Useful for W1 | Gap |
|---|---|---|
| `anim-graph` | `solveLimb` (two-bone IK with pole, end rotation and joint limits), `handFrames`/`handRotation`, `lookAt`, `gripTable`/`applyGrip`, `MASKS.upperBody`, `blendPose`, `bakeKeyed` (IK-baked keyed clips), `createAdditives` (spring recoil). Allocation-free, engine-agnostic. | No weapon-aware layer. Its `recoil` additive is a single pitch spring on the spine. |
| `avatar` `npc-animation.js` | Procedural legs that step along the velocity, so strafing and backpedalling plant the feet; foot contacts; procedural spine aim. | Its arm and gun placement is the one-pistol pose described above. |
| `melee` | Keyed fist moves baked per rig (`createMeleePose`), contact windows, guard, stagger, reaction. | No weapon classes, so no grip, blade or bat direction. |
| `hitreact` | Flinch offsets, ragdoll, down and recover. | Fine as it is; reused. |
| `grasp` | VR hand closure and two-hand solve for physical grasps. | Built for tracked hands; too heavy for a third-person layer. Its finger closure idea is matched by `applyGrip`. |
| `humanoid` | Canonical joint names, joint limits. | — |

### Sibling projects mined

- **NightfallContractsGodot** `assets/weapons` (MIT, the user's own): Morrow pistol, Tern carbine, Rook rifle, Shear knife as GLBs with
  authored `attach_*` sockets (grip primary and support, muzzle, front and rear sight, magazine well and insert, mechanism,
  holster) and `part_*` moving parts. Section 3 adopts these names so the GLBs can be used directly. `firearm_runtime.md`:
  the two-hand aim solver keeps the primary grip fixed and swings the gun toward the support hand; reload is
  drop → fetch → insert along the authored insertion axis → rack along the mechanism axis.
- **NightfallContracts** `src/weapons`: the pure pistol state that OpenCity's `state.js` came from.
- **NightfallContractsWebXR-interaction**: the avatar extension's source (NPC animator, hand frames, finger curls).
- **BladeArena** `src/sim/animator.js`: melee keys as wrist position + **blade direction** + torso twist + lean + crouch +
  lunge, with the hips leading the torso by 0.07 s at 55 % of its turn, and the elbow swivel searched so the blade points
  where the key says. Guard: hand at chest height, point at the opponent's face. Cuts have a wind-up with the weight back,
  a linear acceleration through contact, and a follow-through past the target. W1 ports this keying to GameSystems.
- **ZombieGame**: a pistol scene on the same avatar extension; nothing beyond Nightfall.

### Verdict

The two biggest visible faults are the floating gun (placed at the wrist, unrelated to the hand) and the carbine held like
a pistol. Officers firing with empty hands is the biggest NPC fault. Everything else (no recoil, no reload handling, no
draw, popping into aim) follows from the gun not being part of the pose.

---

## 2. Look target (visual gate step 1)

The target is real-world handling, described in words. No game's animation is copied.

**Pistol, aimed (isosceles).** Feet about shoulder width, knees soft, weight on the balls of the feet, nose over the toes.
Shoulders square to the target. Both arms almost straight, forming a triangle with the chest; elbows unlocked. The gun
comes up to the eye, not the eye down to the gun: the head stays upright and the sights sit on the line from the dominant
(right) eye to the target, about 0.55–0.65 m in front of the eye. The support hand wraps over the firing hand's fingers,
both thumbs forward along the left side of the frame, wrists locked.

**Pistol, weaver (option).** Bladed 30–45° with the support foot forward. Firing arm nearly straight, support elbow bent
and pointing down, push-pull tension.

**Pistol, hip and ready.** Hip aim: the gun at chest height, arms bent, still both hands, muzzle on the target. Compressed
low ready (idle and walk): both hands on the gun at the sternum to belly, muzzle down-forward toward the ground 1.5–2 m
ahead, trigger finger straight. Running: one hand, gun at the side, muzzle down, the arm pumping less than unarmed.

**Rifle, aimed.** Bladed about 30°, support foot forward, knees soft, torso leaning slightly forward into the gun. The
butt sits in the shoulder pocket between the collarbone and the deltoid. Cheek weld: the head tilts toward the stock so the
right eye is 7–10 cm behind the rear sight, on the sight line. Firing elbow out about 45°. Support hand well forward on the
handguard, palm under it, support elbow down.

**Rifle, hip and ready.** Hip aim: stock still in the shoulder, head up off the stock, gun lower, muzzle on the target.
Low ready: stock in the shoulder, muzzle depressed about 35–45° toward the ground 2–3 m ahead. Running: the rifle tucked
across the chest, muzzle down and to the left, both hands on it.

**Recoil.** The gun pushes back and the muzzle rises. Wrists and elbows absorb a pistol; the shoulder and upper chest rock
back a little for a rifle. The sights return to the target in 0.15–0.35 s with no snap.

**Reload.** Pistol: the gun comes into the workspace in front of the chest, below the eye line, magwell tilted toward the
support hand; the magazine drops; the support hand goes to the left-front belt; the new magazine is indexed, inserted along
the grip and seated with a push; when empty, an overhand rack of the slide. Rifle: the rifle stays in the shoulder or comes
into the workspace, canted 20–30°; the support hand strips the magazine downward, fetches a new one from the belt or chest,
inserts it upward and tugs; when empty, it pulls the charging handle back.

**Draw and holster.** Pistol from the right hip: full firing grip in the holster, pull straight up, rotate the muzzle
forward at the hip, the support hand meets the gun in front of the chest, push out. Holstering reverses it, slower. Rifle
from the back: the right hand reaches behind the right hip to the grip, swings the rifle around under the right arm and
mounts it.

**Knife.** Low athletic stance, knife hand forward at waist to chest height, edge forward, free hand up guarding the face
and neck. Slashes are short wrist-and-elbow arcs; thrusts extend the arm with a step forward.

**Bat (two hands).** Bottom hand at the knob, top hand above it, bat cocked over the rear shoulder. The swing loads onto the
back foot (shoulders turned, hands back at shoulder height), the hips fire first, the shoulders follow, the arms extend at
contact in front of the lead hip, and the follow-through wraps around the lead shoulder with the weight on the front foot.
Slow, heavy, a long recovery.

**Sword (one hand).** Guard with the point toward the opponent's face, hand at chest height. Diagonal cut: the wind-up
raises the hand over the right shoulder with the torso coiled and the weight back; the hips lead, the blade passes through
the target line in front of the body, and the follow-through runs down to the left hip. Thrust with a lunge.

**NPCs.** Officers use the same rig, layer and parameters as the player: draw from the holster, isosceles when firing,
compressed ready otherwise.

---

## 3. Weapon asset conventions (contract for W2)

These are the same names as the Nightfall GLBs (`NightfallContractsGodot/assets/weapons`), so those assets fit as they
are; W1 adds `attach_stock`, `attach_grip_support` for pistols, and the melee sockets.

### 3.1 Weapon local frame

- Metres. **+Y up, −Z forward (toward the muzzle or the striking tip), +X to the right** of a right-handed shooter.
- The bore axis is parallel to −Z. The weapon is modelled upright (no cant). Sights are on the Y–Z plane (x = 0).
- The origin can be anywhere; the runtime reads only the sockets. Uniform scale only.
- Blades: the **edge faces −Y**, the spine +Y (as in `shear.glb`). Bats and clubs: the barrel or striking end toward −Z.

### 3.2 Sockets (named empty nodes, direct children of the weapon root)

Position is required. Rotation is optional: identity means "use the class default hand frame" (section 3.4). A non-identity
rotation is read as a hand frame: the socket's −Z is the finger direction (wrist to middle knuckle) and its +Y is the back
of the hand.

| Socket | Classes | Definition |
|---|---|---|
| `attach_grip_primary` | all | Firing (or main) hand. The **centre of the grip cross-section at middle-finger height**: for a pistol grip about one third of the way down from the top of the grip, for a bat or sword handle the centre of the main hand's span. The runtime puts the rig's palm centre here. |
| `attach_grip_support` | all two-handed; pistols too | Support hand. Rifle, SMG, shotgun: the centre of the handguard (or vertical grip) where the support palm sits, typically 0.20–0.35 m ahead of the primary grip. Pistol: the point on the **left** side of the grip, over the firing hand's fingers (x ≈ −0.025, see the note below). Bat: the **bottom (left) hand at the knob**, just below the primary socket, which is the top (right) hand. Sword: the pommel side (two-handed use only). |
| `attach_sight_rear` | firearms | The rear sight aperture or notch centre, or an optic's eyepiece. |
| `attach_sight_front` | firearms | The front sight post tip or the optic's objective centre. The line rear → front is the line of sight. |
| `attach_muzzle` | firearms | The centre of the bore exit. Flash, tracers and the shot start here. |
| `attach_stock` | long guns | **New.** The centre of the butt plate, the part that sits in the shoulder pocket. Omit for pistols or stockless guns. |
| `attach_magazine_well` | magazine-fed | The point where the seated magazine meets the magwell. |
| `attach_magazine_insert` | magazine-fed | Start of the insertion stroke (the magazine's top when it first enters the well). |
| `attach_mechanism` | firearms | Where the support hand grabs to chamber a round: slide serrations or the charging handle. |
| `attach_holster` | all | The point on the weapon that sits at the body mount (hip holster, back sling, belt sheath). |
| `attach_contact_base`, `attach_contact_edge`, `attach_contact_tip` | blades | As Shear: the contact landmarks along the blade. |
| `attach_contact_tip` (and `_base`) | bats, clubs | The end and the start of the striking zone ("sweet spot"). |
| `attach_grip_reverse` | knives | Optional reverse (icepick) grip frame; it has a rotation. |

Note on the pistol support socket: with +X to the right, the left side of the grip is **−X**. Nightfall's Morrow puts its
`attach_grip_support` at x = +0.025; W1 reads `abs(x)` and always puts the support palm on the left side, so either sign
works. New assets should use x = −0.025.

### 3.3 Moving parts and metadata

- `part_magazine`: a separate node and mesh for the magazine, origin at the seated position (`attach_magazine_well`).
  The reload layer moves it with the support hand. If it is missing the reload still plays, without a visible magazine.
- `part_mechanism` (slide or charging handle) and `part_trigger`: optional; moved along `mechanism_axis_local`.
- Catalog entry fields W1 reads (others are W2's):

```json
{
  "id": "tern",
  "animClass": "rifle",
  "hands": 2,
  "massKg": 3.1,
  "recoil": 0.01,
  "recovery": 0.36,
  "reload": 1.55,
  "mechanism_axis_local": [0, 0, 1],
  "magazine_insertion_axis_local": [0, 1, 0],
  "holster": "back"
}
```

- `animClass`: `pistol`, `rifle` (also carbines and SMGs with a stock), `smg` (stockless, held like a rifle without the
  shoulder), `shotgun` (rifle stance, pump in place of a magazine), `knife`, `bat` (bats, clubs, pipes, two hands),
  `sword` (one hand; machetes too). Unknown classes fall back to `pistol` for firearms and `knife` for melee.
- `massKg` scales carry sag, swing speed and recovery. `recoil` (radians of muzzle rise per shot) and `recovery`
  (radians per second) are the existing Nightfall shot-profile fields.
- `holster`: `hip-right`, `back`, `belt-left`, `thigh-right`.

### 3.4 Class default hand frames (used when a socket has no rotation)

Weapon frame, F = finger direction (wrist to middle knuckle), D = back of the hand.

| Class / socket | F | D |
|---|---|---|
| pistol grip, firing hand | forward and down, ~55° below the bore | right, slightly up |
| pistol support hand | forward and down, ~40° below the bore | left, slightly down |
| rifle handguard, support hand | forward, slightly right and up | down and left (palm under the handguard) |
| bat bottom and top hand | across the handle, toward the batter's left | forward / back |
| knife, sword (hammer grip) | across the handle | right |

Fingers curl around the socket; the trigger finger lies along the frame unless firing.

### 3.5 Body mounts (character frame, runtime-owned)

`hip-right` (holster: right hip, muzzle down), `back` (sling: diagonal across the back, muzzle down to the left),
`belt-left` (knife sheath), `thigh-right`. The weapon's `attach_holster` socket goes to the mount. W2 does not need to model
holsters or slings; a visible holster mesh is optional.

### 3.6 Checklist for every new weapon GLB

1. Faces −Z, +Y up, metres, no cant, sights on x = 0.
2. `attach_grip_primary` present; `attach_grip_support` present for every two-handed weapon and for pistols.
3. Firearms: `attach_muzzle`, `attach_sight_rear`, `attach_sight_front`; long guns: `attach_stock`.
   Long guns: the sight line 8–10 cm above `attach_stock` (the butt-pad centre) and the rear sight (or the optic's rear
   lens) 25–32 cm ahead of it. Iron-sight eye relief is 7–16 cm; a sight line lower than that, or further forward, cannot
   be reached with a real neck and the layer then lifts the butt off the shoulder (the box Tern did, 8.8 cm, see 5.3).
4. Magazine-fed: `part_magazine` as its own node, `attach_magazine_well`.
5. Blades and bats: the contact sockets.
6. Catalog entry has `animClass`, `massKg` and `holster`.

---

## 4. Rubric (visual gate step 3)

Each item scores 1–5. Pass is 4 or more on every item; anything below 3 blocks. Measured numbers come from the capture
script's probes; the score is for what the picture shows.

| # | Criterion | Measured check |
|---|---|---|
| R1 | Hands on the weapon: no floating, no clipping | palm centre to its socket ≤ 1.5 cm, both hands |
| R2 | Correct grip for the class | pistol: support hand wraps the firing hand; rifle: grip + handguard + stock |
| R3 | Sights on the eye line in ADS | eye to the rear→front sight line ≤ 1.5 cm |
| R4 | Muzzle on target | muzzle axis within 1.5° of the line from the muzzle to the aim point |
| R5 | Stock shouldered when aiming a long gun | butt to the shoulder pocket ≤ 4 cm |
| R6 | Carry is safe and natural | muzzle below the horizon, not at own feet, finger straight |
| R7 | Recoil reads physically, with recovery | gun rises and returns within the weapon's recovery time, no snap |
| R8 | Reload follows the mechanism | support hand on the magazine through insertion |
| R9 | No foot sliding while aim-walking or strafing | planted foot drift ≤ 2 cm per contact |
| R10 | Melee weight per class | wind-up loads the body, contact in front, follow-through continues the arc; bat reads heavier than knife |
| R11 | NPCs match the player | the same checks on an officer |

Evidence sets (fixed cameras: side, front three-quarter, over the shoulder, first person) for each class: idle carry, hip
aim, ADS, firing at the recoil peak, reload mid-way, running, and for melee wind-up, contact and follow-through. Small
PNGs go under `docs/evidence/w1/`.

---

## 5. Implementation log

### 5.1 What landed

**GameSystems `extensions/weapon-pose`** (engine-agnostic, on `main`: d8b4a2f, 1b09bf3, merge 8a9088f; melee 96f280e,
merge 5cbb024). A procedural layer over any base pose (anim-graph canonical frame), docs in GameSystems
`docs/weapon_pose.md`, tests in `tests/weapon-pose.test.js` (24 tests) next to `tests/melee.test.js`.

- `createWeaponPose(rig, {tier, seed, weapon, stance, tune})`, then `update(base, {mode, aim, running, trigger, look,
  block}, dt)` each frame; `select`/`equip`, `fire`, `reload`, `swing(kind)`, `setTier`, `setStance`.
- Firearms: torso-frame stance specs per class (pistol, isosceles and weaver; rifle, which SMG, shotgun, carbine, sniper and
  the rest alias onto); the stock is solved into
  the shoulder pocket, the sight line onto the eye, the muzzle onto the shot line; spine twist and head look-at split the
  aim yaw over the locomotion pose; the support hand is placed by two-bone IK on its socket (pistol: wraps the firing hand).
  Low ready / carry / run carry; recoil as a damped spring on the weapon and the chest with recovery per class; reload as
  a keyed path per mechanism (pistol: magazine, then the slide rack on an empty gun; rifle: magazine, then the charging
  handle) with the support hand on the magazine; holster, draw and swap. Tube and cylinder reloads come with the first
  shotgun or revolver asset (aliases fall back to the magazine path).
- Melee: knife (slash, thrust), sword (cut, thrust), bat (swing) as Hermite-keyed paths in the torso frame with wind-up,
  contact window and follow-through events, durations scaled by mass; the hips lead the swing (feet re-solved so they stay
  planted); a guard and a held block per class (`input.block`), cancelled by a swing.
- Quality tiers (switchable live): HIGH limit-aware arm IK + fingers + cheek weld + look-at + body recoil + hips lead;
  MEDIUM drops limit IK; LOW drops fingers and body recoil; MINIMAL is a rigid stance (no look-at, no hips lead).
- Cost, Node 24, rifle ADS over 40 NPCs: HIGH ~110–125 µs, MEDIUM ~100 µs, LOW ~55–70 µs, MINIMAL ~40–60 µs per update.

**OpenCity** (6fcc023 vendors the extension; 754ca10 wires it in).

- `src/game/combat/weapon-pose.js`: the two view weapons (Kestrel pistol, Tern carbine) as pose descriptors with their own
  sockets; `createPlayerWeaponPose` turns the layer's output into a world weapon / muzzle transform. `?w1=off` disables the
  layer (A/B timing).
- `player.js`: while a firearm is out the layer owns the upper body over locomotion: ADS at the camera's aim point, low
  ready otherwise; frames keep coming while drawing, recoiling or reloading.
- `combat/index.js` + `weapon-view.js`: draw on select, the trigger is gated by the draw (a click during the draw fires
  once up), recoil on every shot, reload per mechanism; the view mesh is placed from the layer's transform.
- `combat/officer-weapons.js` + `pedestrians.js`: police officers draw, aim, fire and reload a visible pistol through the
  same layer and the same descriptor (one tier below the player), holster when calm, hide the pistol under hit reactions.
- `scripts/w1-weapon-captures.mjs`: fixed-camera captures (side, front 3/4, over the shoulder, first person) with probes,
  officer captures and probes, and an uncapped frame-time bench with the layer on and off.
- `tests/weapon-pose-glue.test.js`: descriptors, the world muzzle on the aim point, draw gating, officers.

Not done here: melee weapons are not in OpenCity's inventory yet (W2 owns the catalog); the swing and block API is ready
for them. There is no drive-by system, so no drive-by aiming.

### 5.2 Melee evidence and probes

Strips from the GameSystems layer over the real OpenCity rig (top, side and front rows; the guard, wind-up, contact and
follow-through left to right): `docs/evidence/w1/melee-knife-slash.png`, `melee-knife-thrust.png`, `melee-sword-cut.png`,
`melee-sword-thrust.png`, `melee-bat-swing.png`, blocks in `melee-knife-block.png`, `melee-sword-block.png`,
`melee-bat-block.png`.

Probes on every tier and kind: planted feet drift ≤ 3 mm through the swing, both palms ≤ 2 cm from their sockets, the hips
turn 0.16–0.36 rad into the swing (none on MINIMAL), contact tips in front of the chest toward the target, no per-frame pops
(peak elbow speed ~10 m/s mid-swing). Durations: knife 0.42 s, sword 0.78 s, bat 1.05 s; a 1.5 kg bat swings > 15 % slower
than the reference.

### 5.3 In-game captures, rubric and frame times

`scripts/w1-weapon-captures.mjs` drives the built game as the player with real keys and mouse. It runs under the shared
build lock (`OPENCITY_SMOKE_GPU=1`, through `scripts/gpu-run.mjs`). It draws the Kestrel (1) and the Tern (2), holds the
right mouse for ADS, strafes with A/D, clicks to fire, reloads with R and holsters. Each state is shot from four fixed
cameras (side, front three-quarter, over the shoulder, first person) with the layer's probes read in the same frame. Then
it starts a fight with the police and shoots the officers who draw and aim at the player. The renderer was the RTX 3080
Ti on this PC (ANGLE, D3D11) for every tier.

**Evidence** (`docs/evidence/w1/`; each sheet is the four cameras of one state on MEDIUM):
`medium-pistol-{draw,carry,run,ads,strafe,fire,reload}.png`,
`medium-rifle-{draw,carry,run,ads,strafe,fire,reload,holster}.png`, `medium-officer-aim.png` (side, front three-quarter,
behind, over the shoulder). `tiers-compare.png` puts the same five shots side by side on HIGH, MEDIUM, LOW and MINIMAL:
pistol ADS front three-quarter, rifle ADS side and first person, pistol reload side and officer aim. The full-size frames
and `report.json` stay in `test-results/w1/`.

**Probes per tier** (the final run, all four tiers passing; worst value over the states). The columns are the game's
quality. The player's layer runs one step up (HIGH and MEDIUM use the layer's HIGH, LOW uses MEDIUM, MINIMAL uses LOW),
and officers one step down from that (MEDIUM, MEDIUM, LOW, MINIMAL).

| Probe (rubric) | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| Palms on their sockets, held states (R1, mm) | 0.01 | 0.02 | 0.14 | 1.33 |
| Eye to the sight line in ADS, pistol / rifle (R3, mm) | 0.03 / 0.37 | 0.03 / 0.37 | 0.03 / 0.31 | 0.03 / 0.32 |
| Muzzle off the aim point in ADS, pistol / rifle (R4, °) | 0.000 / 0.004 | 0.000 / 0.004 | 0.000 / 0.003 | 0.000 / 0.003 |
| Butt to shoulder pocket: ADS / strafe / recoil peak (R5, cm) | 3.48 / 3.46 / 4.17 | 3.47 / 3.47 / 4.08 | 2.89 / 2.89 / 3.10 | 2.89 / 2.88 / 3.25 |
| Carry: muzzle below the aim line, pistol / rifle (R6, °) | 33 / 30 | 33 / 30 | 31 / 31 | 31 / 31 |
| Pistol recoil: peak, time to peak, back to 10 % (R7) | 7.3°, 32 ms, 0.18 s | 7.2°, 44 ms, 0.18 s | 7.3°, 44 ms, 0.18 s | 7.5°, 35 ms, 0.17 s |
| Rifle recoil: peak, time to peak, back to 10 % (R7) | 3.3°, 49 ms, 0.21 s | 3.3°, 46 ms, 0.22 s | 3.3°, 46 ms, 0.21 s | 3.4°, 50 ms, 0.21 s |
| Mid-reload: magazine in the support hand, palms (R8) | yes, 0 mm | yes, 0 mm | yes, 0 mm | yes, 0 mm |
| Planted-foot drift strafing in ADS, pistol / rifle (R9, cm) | 0.78 / 0.53 | 0.72 / 0.89 | 0.79 / 0.88 | 0.93 / 1.01 |
| Officers holding / aiming (R11) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 |
| Officer palms, settled, worst over 2 s (R11, mm) | 0.02 | 0.02 | 0.02 | 0.02 |
| Officer muzzle: settled / at the recoil peak (R11, °) | 0.0001 / 8.5 | 0.0001 / 8.3 | 0.0001 / 8.3 | 0.0001 / 8.4 |

**Rubric** (scores read from the sheets, with the probes as the check):

| # | Score | Why |
|---|---|---|
| R1 hands on the weapon | 5 | palms within 1.4 mm of their sockets in every held state on every tier (0.02 mm on HIGH and MEDIUM); the support hand only leaves the gun mid-draw, mid-holster or when the pistol goes one-handed to run |
| R2 grip per class | 4 | the pistol's support hand wraps the firing hand (isosceles); the rifle hand sits on the grip, the support hand on the handguard, the stock in the shoulder. LOW and MINIMAL drop the finger curl, so the hands read as mitts up close |
| R3 sights on the eye | 5 | eye to sight line 0.03 mm (pistol) and 0.4 mm (rifle) in ADS, standing and strafing; first person looks through the Tern's reflex tube and over the Kestrel's sights |
| R4 muzzle on target | 5 | 0.004° or less settled in ADS for the player and 0.0001° for aiming officers |
| R5 stock shouldered | 4 | 3.5 cm from butt to shoulder pocket in ADS and strafe on HIGH and MEDIUM, 2.9 cm on LOW and MINIMAL (limit 4 cm). At the recoil peak it opens to 4.1–4.2 cm for a frame on HIGH and MEDIUM: the body recoil moves the shoulder back faster than the rifle's spring follows. The cheek weld shows on HIGH and MEDIUM. Before the fix below it was 8.8 cm |
| R6 safe carry | 4 | low ready with the muzzle 30–33° below the aim line and finger off the trigger; running, the pistol goes one-handed and points at the ground beside the thigh; the rifle hangs diagonally on its sling when holstered |
| R7 recoil and recovery | 4 | in game on every tier: the pistol rises 7.2–7.5° in 32–44 ms and is back to 10 % in 0.17–0.18 s; the rifle 3.3–3.4° in 46–50 ms, back in 0.21–0.22 s (budgets 0.30 / 0.36 s). It reads as a kick and a settle, with no snap |
| R8 reload per mechanism | 4 | the magazine leaves the gun into the support hand (probe `magazine: hand` mid-reload) and the head dips to the magwell. The slide or charging handle is pulled only on an empty gun. The rifle reload is quick for its mass |
| R9 no foot sliding | 4 | planted-foot drift ≤ 1.01 cm per contact while strafing in ADS on every tier (limit 2 cm) |
| R10 melee weight | 4 | from the strips in §5.2 (the GameSystems layer on the OpenCity rig). Melee items are not in the game yet (W2 owns the catalog), so this has no in-game capture |
| R11 NPCs match | 4 | on every tier 4 of 4 officers draw, aim and fire the Kestrel in isosceles with muzzle flash, palms within 0.02 mm, settled aim 0.0001°. They run without limit-aware IK, and without finger curl on LOW and MINIMAL |

Every item scores 4 or more; nothing blocks.

**Officer aim, settled versus firing.** Officer aim was first reported at 7–8°. That error was recoil: aim error is the
muzzle against the line from the muzzle to the target, so it peaks with every shot. The officer probe now reports
settled aim (`aimErrorDeg`, no recoil running) and firing error (`firingErrorDeg`, the peak while recoil runs)
separately. Settled aim is 0.0001–0.013°, and the firing peak is 3–8°, the pistol's kick. Officer hits are tested from
the aim and target distance, not from the posed muzzle, so the kick does not change hit rates.

Officer palm gaps are split the same way. The first LOW runs showed 3–4 cm on an officer while the pictures showed both
hands on the pistol. The pistol is one-handed when an officer moves and two-handed when it stops to aim, so the support
hand lets go and takes hold many times in a fight. The probe had caught it mid-blend. `palmGap` now covers hands meant
to be on the gun (drawn, support weight settled), and `palmGapBlending` covers a grip change or draw under way. The glue
test runs an officer from aiming to running and back, and requires the settled gap ≤ 1.5 cm throughout.

**Stock gap: root cause and fix.** The first box Tern put its sight line 3 cm above the stock socket and 45 cm ahead
of the butt (`attach_sight_rear` at y 0.11, z −0.135; `attach_stock` at y 0.08, z 0.315). No real neck reaches a cheek
weld there, so the solve brought the sights to the eye by lifting the butt 8.8 cm off the shoulder pocket. The Tern now
has a raised reflex sight, as real carbines do: the sight sockets sit on its tube (`attach_sight_rear` / `_front` at
y 0.15, z 0.01 / −0.09), 9.5 cm above the butt-pad centre and 30.5 cm ahead of it, and `attach_stock` sits on the bore
line (`[0, 0.055, 0.315]`). The player's rifle ADS also rides 1.5 cm higher in the shoulder (`drop` −0.045 against the
class's −0.03). In Node (rifle ADS, HIGH) the stock gap goes from 8.8 to 4.0 cm with the sockets alone and to 3.5 cm with
the tune, and the eye gap from 1.9 to 0.5 mm. In game it is 3.5 cm with an eye gap of 0.4 mm. §3.6 now has the long-gun
sight-line check.

**Draw stuck on LOW and MINIMAL: root cause and fix.** An idle player is not animated on LOW and MINIMAL (idle animation
runs at 0 Hz), so the layer runs only while `busy`. `out.busy` was set only by `update()`. After `select()` started a draw
on an idle player, nothing asked for the first frame and the draw stayed at u = 0. GameSystems ffd2a2e marks `out.busy`
(and clears `out.ready`) at once in `select`, `reload` and `swing`. The OpenCity glue `busy` also reads the draw, holster
and reload state, so the vendored layer works without a re-sync. The glue test asserts `busy` right after `select`
(draw and holster).

**Support hand frozen off the gun on LOW and MINIMAL: root cause and fix.** With the draw fixed, the first LOW and
MINIMAL run showed the idle carry with the support palm 13.5 cm off the Tern's handguard and 9.7 cm off the Kestrel. The
probes caught it; the R1 check had passed on HIGH and MEDIUM, where the idle player animates at 12 Hz. `out.busy` went
false the frame the draw ended. The support-hand and stance weights are critically damped followers and were still
blending in, so the host stopped animating and froze the pose mid-blend (Node reproduces it: 13.8–18.8 cm). GameSystems
f4c0f0a keeps `out.busy` true until the aim, ADS, run, trigger, block and support followers settle. `ready` keeps its
meaning as the trigger gate. The glue's `busy` also reads the follower velocities, for the vendored layer. Tests on both
sides drive a host that stops at the first not-busy frame and require both palms within 1.5 cm.

**Frame time.** Uncapped Chrome (`--disable-gpu-vsync --disable-frame-rate-limit`) on MEDIUM, on the RTX 5090 farm
runner, in two ABBA sets of `?w1=off` and on (run order off, on, on, off). In each run the player draws the Kestrel and
waits 6 s for the load-in hitches to pass. Then the 4 reserved officers spawn 9 m ahead, draw and aim. After 1.5 s the
player goes to ADS, and 3 s of frames are timed while the officers aim and fire. The player loses 64 health in the
window and stays alive. The time is measured between frames the game actually rendered.

| ms per frame (4 runs per arm) | W1 off | W1 on |
|---|---|---|
| mean | 2.72 | 2.77 |
| p50 | 2.50 | 2.65 |
| p95 | 3.63 | 3.52 |
| p99 | 7.18 | 4.60 |

Mean per run: off 2.91, 2.45, 3.02, 2.49; on 2.87, 2.68, 2.90, 2.64. With W1 on, every officer runs the layer every
frame (4.0 officer updates per frame), and the player's layer takes 35 µs per update in Chrome. Five updates at about
35 µs is about 0.18 ms a frame, which matches the 0.15 ms difference in the median. The mean is 0.05 ms higher, and p95
and p99 are lower, so the layer adds no spikes. Both differences are smaller than the spread between two W1-off runs in
the same set (0.5 ms), so the frame time with four armed officers firing is no worse within the noise of the bench. The
first run of each set is the slowest (a fresh browser), and the ABBA order pairs it out. Reports:
`test-results/w1/bench5090d/` and `bench5090e/` (farm jobs jmxaycl8b2d67 and jmxazblc4df3a).

Layer cost per update (Node 24, rifle ADS, averaged over 40 rigs): HIGH 110–125 µs, MEDIUM ~100 µs, LOW 55–70 µs,
MINIMAL 40–60 µs. The game runs at most 5 armed rigs (the player and the 4 reserved officer slots), and officers run the
layer only inside the near band, so the layer costs at most about 0.5 ms a frame on MEDIUM.

**Notes for whoever picks this up.**
- Benches on this PC are unreliable while other lanes run: CPU at 92–100 %. The script records `cpuBusy` per run, and
  the ABBA order pairs the noise.
- On the farm runner the first two bench jobs passed, but the runner step never closed after the script exited, so the
  results never came back: `killTree` skipped a step whose own process had exited, and something it started still held
  the step's pipes. R3 fixed this in 94240b9 (a step now ends when its own process exits). On this PC the same command
  under a runner-like pipe harness closed 0.0 s after exit, so the leftover is specific to the runner.
- The first bench design spawned the officers and then waited 7 s before timing. In that time the four officers killed
  the player, and death disables input. That pauses the crowd, so every run on both machines timed an idle, paused game
  (0 layer updates, pointer lock lost, health 0 at the start of the window). The bench now warms up before the officers
  come, and it fails any run that lost pointer lock or in which the layer did not run (it records the lock, steps, layer
  updates and health lost, and who released the lock).
- The game renders on demand, so a bench must count frames where `getFrameCount()` advanced, not rAF ticks.
- `fetch-vendor` (a partial clone) can hang on lazy blob fetches. Workaround: a GameSystems worktree at the locked commit,
  then `GAMESYSTEMS_DIR=<it> node tools/sync.mjs --locked` and `--check`.
- Pre-existing failures, not W1: in GameSystems, 2 of 52 `webxr-demo` boundary tests. (`tests/districts.test.js`
  "expanded district plans repeat…" failed earlier and passes on 3f3d43c.)
