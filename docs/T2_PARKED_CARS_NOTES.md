# T2: parked cars (notes and the slot API for B9)

Play-test: "There should also be parked cars, maybe that has not been made? And parking garages."

## Audit (before)
`parkedCars()` placed 14 street-parked cars city-wide at every tier, at least 30 m apart, and cut the model off at 34-68 m. Standing on a street you met 0-3 of them; docks, industrial and park had none. Evidence: `test-results/t2/before/` (street screenshots on all four tiers plus `report.json`).

## What it is now
- **Slots** (`src/game/parking/`): `city-slots.js` builds kerb slots (parallel parking on the kerb side of every through lane, facing that lane's traffic; clear of junctions, hydrants and suburban driveway mouths), suburban driveway slots and industrial apron bays (nose-in). About 1650 slots at the default seed. Ids are `<lane id>#<n>`.
- **Occupants** are a pure hash of (city seed, slot id): model, paint, locked, alarmed, tiny yaw/lateral jitter. Density by district: downtown .72, commercial .6, residential .4, suburbs .34, industrial .26, docks .3, park .12, highway 0. Tier only changes how far out cars are materialised, never who is parked where.
- **Real cars.** A slot car is an ordinary vehicle-system car (`aster-N`, `parkedSlot` set) made on demand near the viewer, so crashes, damage, break-in, theft and NPC carjacks are the existing code paths. Out of view it is retired with its damage snapshot, and comes back dented. A car shoved more than 2.5 m, stolen, wrecked or entered stops being a slot car; its slot refills out of view after a delay (HIGH 40 s, MEDIUM 60, LOW 90, MINIMAL 150, never in view or within 30 m).
- **Stealing.** Unlocked cars just open. Locked cars show "Press F to break in" (window smash, existing carjack path). Some cars are alarmed: breaking in starts a 24 s alarm (honk pulses, lamps flashing); heard by up to two pedestrians within 38 m, which reports `carAlarm` (heat 10) through the normal witness path. With nobody around it raises no heat. NPC thieves' alarms are ambience. No lockpick variant yet.
- **Ownership.** `parking.claim(slotId, carId)` / `claimNear(position, carId)` / `release(carId)` bind a player-owned car to a slot; owned cars are never retired, vacated or refilled (`host.ownedCars()`).
- **Performance.** (Superseded by L1, `docs/L1_LOD_NOTES.md`: no silhouettes any more; slot cars are generated mesh LODs to 120/80/42/26 m and octahedral impostors to the draw distance.) Tier radius and caps (HIGH 74 m / 90 cars, MEDIUM 62/60, LOW 50/38, MINIMAL 40/20), a real model only within 12/9/8/6 m (HIGH/MEDIUM/LOW/MINIMAL); beyond that a ~250-triangle instanced silhouette per model (`far-cars.js`, one draw per model, no per-car scene nodes, no shadows); still cars have no per-frame work; spatial work only runs when the viewer has moved 4 m or something changed.
- **Checkpoint.** Slot cars are not saved: they are a pure function of the seed plus the damage map, and are forgotten on restore.

## Slot API for B9 (garages, lots, driveways)
`vehicles.parking` (also `window.__opencityTest.parking()` / `parkingSlots(x, z, r)` in test builds):

```js
parking.registerSlots(owner, [{ id, kind, position: [x, y, z], yaw, size: [w, l], lane?, district?, tags?, public? }]);
parking.unregisterSlots(owner);              // owner = any string, e.g. 'b9:garage-12'
parking.registerExclusions(owner, [{ x, z, r, fit? } | { min: [x, z], max: [x, z] }]);   // bus stops (T1), new driveways
parking.unregisterExclusions(owner);
parking.claim(slotId, carId); parking.claimNear([x, y, z], carId); parking.release(carId);
```
- `kind`: `curb | angled | perpendicular | lot | driveway | garage`. Slot ids become `<owner>:<id>`. `public: false` slots (driveways) are filled but never offered to refills.
- Tags `reserved` (never filled) and `always` (always filled) override density.
- Registering or removing exclusions re-bakes the kerb slots; garages that sit on a kerb should register an exclusion for the door/ramp mouth.
- `?parking=off` boots without any slot (A/B measurement).
- Garage interior slots (B9-1) register as `kind: 'garage'`, `public: false`, and cars there are the garage registry's, not this system's.

Pure logic lives in `src/game/parking/kit/` (`slots.js` registry, `curb.js` run/bay geometry, `fill.js` density and occupants).

## Not done
Parking garages (B9-1), lockpick variant, angled bays in front of shops (B9 sites not in this base: register them through `registerSlots`), real LOD2 meshes for the aster (silhouettes stand in).

## Numbers (RTX 3080 Ti on this PC, 1280x720, standing on the downtown street, 6 s of frames after 15 s settle)
| Tier | Parked cars off: median / p95 | First cut (every parked car a full model) | Final (real model only within 12/9/8/6 m + far silhouettes) |
|---|---|---|---|
| HIGH | 16.7 / 16.8 ms, 173k tris | 16.9 / 83.4 ms, 906k tris | 16.7 / 16.8 ms, 78 live cars, 500k tris |
| MEDIUM | 16.7 / 16.8 ms, 149k tris | 16.8 / 33.4 ms, 689k tris | 16.7 / 16.8 ms, 60 live cars, 472k tris (measured with the 14 m threshold; 9 m is lower) |
| LOW | 118k tris | 366k tris | 202k tris; frame times not usable, the PC was shared with other lanes (83 ms median with parking off too) |
| MINIMAL | 74k tris | - | 156k tris; same caveat |

HIGH went from 83.4 to 16.8 ms p95 with the far silhouettes. LOW and MINIMAL frame times need a rerun on a quiet machine; their triangle counts are dominated by the one or two real aster models within a few metres (aster has no LOD2, `_low` is ~80k tris), the same cost an ordinary traffic car has when close.

Evidence: `docs/evidence/t2/` (before and after street shots per tier, HIGH break-in flow: prompt, window, alarm, seated, crash, back). Scripts: `scripts/t2-parked-shots.mjs`, `scripts/t2-parked-smoke.mjs`, `scripts/t2-profile.mjs` (use `--query=+parking=off` for the A/B).
