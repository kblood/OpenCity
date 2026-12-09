# OpenCity P3 combat

## Gameplay and integration

Hold the right mouse button to aim with the 46° shoulder camera. The crosshair ray selects a point and a second ray from the muzzle resolves the actual shot. The line between the player and muzzle also checks for cover. These queries run on a shot only.

| Weapon | Magazine | Fire modes | Shot interval | Range | Reload |
|---|---:|---|---:|---:|---:|
| Kestrel Service | 15 | Semi | 120 ms | 70 m | 1.15 s |
| Tern Compact Carbine | 30 | Semi, auto | 100 ms | 110 m | 1.55 s |

Both weapons start with two reserve magazines. Ammo pickups add one magazine's worth of reserve to each weapon up to five. Reloads top up the magazine and preserve the rounds already in it. The catalog sets recoil and recovery, and OpenCity scales spread from the recoil angle. The synthesized gunshot, reload, impact and explosion sounds unlock on a user gesture.

Eight CharacterCreator pedestrians patrol the sidewalks around the plaza and adjacent blocks. GameSystems perception checks hearing and cover. Steering drives their waypoint movement. Gunshots trigger flight and hit reactions. Moving cars activate nearby collision proxies and use the same `vehicle:pedestrian-hit` event as the player. A dead pedestrian remains for seven seconds. The gore extension supplies blood particles and decals.

Hits use the Aster's local damage zones. A hit on the rear tank volume starts a leak of up to 1.8 L at 300 mL/s following an initial 80 mL spill. The GameSystems fuel port withdraws fuel from the real vehicle tank and passes its petrol provenance through flow to pools. Engine fire starts at 72% engine damage and starts a 3.2 s thermal fuse. The explosion disables the car, darkens its bodywork, and applies damage and impulse with quadratic falloff over 8 m. A city-geometry ray can shield nearby targets.

The player starts with 100 health and 40 armor. Armor absorbs up to 65% of incoming damage while it has capacity. Both refill after the hospital fade. The respawn picks the nearest of five sidewalk hospital spawns by horizontal distance.

## Runtime budgets

| Tier | Pedestrians | CharacterCreator / max distance | Ambient updates | Physical ragdolls | Blood / blood decals | Smoke cap |
|---|---:|---:|---:|---:|---:|---:|
| HIGH | 8 | 24 / 58 m | 24 Hz | 3 | 96 / 24 | 160 |
| MEDIUM | 6 | 18 / 44 m | 16 Hz | 2 | 48 / 12 | 80 |
| LOW | 4 | 13 / 34 m | 12 Hz | 1 | 16 / 5 | 32 |
| MINIMAL | 2 | 9 / 24 m | 8 Hz | 0 | 0 / 0 | 12 |

Pedestrians beyond the CharacterCreator band use a single proxy mesh. Ambient activity pauses while the mouse is released. Collision proxies are placed near moving vehicles, and IK handles knockdowns when physical ragdoll slots are full. Fire FX uses a shared pool of up to 1,000 particles, 24 flames, two lights and 36 scorch decals. LOW and MINIMAL use 400 particles, one light and 16 scorch decals, and MINIMAL omits bullet scorches and tracers. Fuel display and fire positions update at 10 Hz during a leak or burn.

## Verification

`npm run sync -- --check` found zero differences across 17 extensions. All 21 unit tests passed, including muzzle obstruction, magazine timing, vehicle zone routing and blast falloff. The production build passed with the existing default avatar asset URL, unused cloth worker and chunk-size warnings. The main entry is 1.29 MB minified.

The first combat smoke reached the explosion and respawn but timed out while polling the short death state. The revised test listens for the death event and verifies the fade, wreck and restored health separately. The final complete smoke passed 25 checks with zero console, page or asset errors. It measured 673 mL of pooled petrol and recorded engine fire at 74.8% engine damage after five Tern rounds, including the tank hit. The explosion left a stopped wreck and sent the player to `hospital-1`. A separate rolling Aster impact put a pedestrian into a physical ragdoll.

Chrome 158 used ANGLE SwiftShader at 1280 × 800 and DPR 1. The aim samples run from the plaza spawn with a drawn Tern. Each tier warms up for two renders before collecting frame intervals for about 2.5 seconds. The browser writes the raw results and screenshots to `test-results/opencity/`.

| Tier | Aim renders | Median frame | P95 frame | Aim draw calls | Aim triangles | Pedestrians in range / detailed | Idle renders / 750 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| HIGH | 7 | 384.1 ms | 388.8 ms | 150 | 328,655 | 8 / 4 | 2 |
| MEDIUM | 7 | 220.5 ms | 350.7 ms | 90 | 185,319 | 4 / 1 | 4 |
| LOW | 11 | 174.9 ms | 224.8 ms | 87 | 184,823 | 4 / 0 | 0 |
| MINIMAL | 23 | 112.7 ms | 118.9 ms | 53 | 111,269 | 2 / 0 | 0 |

With the mouse released, all four tiers recorded zero idle physics ticks, camera sweeps, and suspension rays. The spawn held 13 Cannon bodies with the player on foot, including 11 static city bodies, the player, and one near parked Aster.

## Known gaps

- Combat is on foot. Glass hits make sound and sparks. Persistent window damage and drive-by shooting are future work.
- Pedestrians use a local sidewalk loop and simple hit volumes. They flee and can be knocked down. The gore pass uses blood and decals, and the game leaves severing disabled.
- Vehicle-dynamics has a staged restore API for damage state. The adapter reuses its impact damage rule and commits the resulting snapshot on a vehicle hit. A direct damage API would avoid rebuilding active chassis in the fallback path.
- The existing driving save retains vehicle damage and fuel levels. Loading clears spilled pools and starts a fresh fuse for cars saved with a burning engine. Player combat state, pickups, and pedestrians are session-only.
- Browser timings are from software rendering. Physical GPU, XR and headset performance await hardware measurements.
