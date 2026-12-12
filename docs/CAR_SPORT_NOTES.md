# CAR-SPORT: the Skarv GT (notes)

An original mid-engine two-seat sports car, built with carkit on GameSystems (`vehicles/skarv_gt/seed.py`, branch `car/sport`).
The owner chose direction B (mid-engine) at the look stage (look evidence: `docs/evidence/car-sport/look/`).

## The car
- **Layout.** Two seats low between the axles, a V8 behind the cabin under a glazed engine cover, a gearbox behind it over
  the rear axle, a small front luggage tub under the front lid and a small boot behind the engine under a deck lid.
- **Size** (`skarv_gt.vehicle.json`, `dimensionsM`). 4.43 m long, 2.08 m wide over the body (mirrors inside that),
  1.19 m high; 2.68 m wheelbase, 1.65 m track; 265/35 R20 on all four corners. Front overhang 0.93 m, rear overhang
  0.83 m (the look draft's was 0.95 m). The physics box is 4.31 x 1.92 x 0.84 m.
- **Closures.** Two doors, the front lid (hinged at the screen, opens front-up), the rear deck lid (hinged at the engine
  cover, opens onto the boot), the fuel flap. The rear plate stays on the bumper when the deck lid opens.
- **Under the lids.** The front lid's sides run inside the front wheelhouses (0.59 m from the centre line over the
  wheels), so with the lid open the front tub sits between two closed arches. Each wheel has a dark arch liner, a shell
  concentric with the arch and a wall on its inboard side, fitted to clear the tyre at full lock (0.46 rad); no wheel,
  wing inside or tyre face shows through the arch or into the bay. The carkit clip check passes: nothing of the cabin,
  bay, tubs or liners crosses the body (`scripts/carkit_clipcheck.py --vehicle skarv_gt --variant B`).
- **Lamps.** Slim wrapped headlamps: two projectors and a bowl reflector under a DRL light guide (the projectors and
  the bowl light with the low beam), with an amber indicator bar where the lamp wraps onto the wing. At the back a
  full-width bar: each quarter lamp has a contour light guide and a brake blade over a smoked backdrop, and a clear
  foot (one two-colour lens, no gap) with the amber rear indicator outboard and the reverse lamp inboard, in chrome
  troughs over a chrome reflector. The light guide across the deck lid opens with the lid. All twelve runtime lamp
  channels are present at every LOD. The carkit export now stops when a LOD0 model lacks one, and OpenCity's
  `tests/vehicle-split.test.js` checks every catalog model at every LOD against the nodes the runtime looks up. An
  earlier export had no rear indicator or reverse nodes, so the game refused its LOD0 and drove it at LOD1.
- **Cargo and fuel.** 105 L boot behind the engine (the cargo volume), 64 L petrol.
- **Driving profile** (`skarv_gt.vehicle.json`, validated by vehicle-dynamics): 1390 kg, centre of mass 0.42 m up and 0.27 m
  behind the middle, rear-wheel drive, 540 Nm peak, 7-speed (8400 rpm cut), grip 1.30, 8.8 kN brakes, light downforce,
  0.46 rad steering lock. Stiffer springs, dampers and anti-roll than the family cars.
- **Traffic.** 3 % of city-wide traffic, 6 % downtown, 5 % on the highway, 3 % at the park, 2 % in the suburbs, none at the
  docks or in industrial streets. Its traffic profile drives 10 % over the pace with shorter gaps, harder acceleration and
  braking and more willing lane changes (`TRAFFIC_PROFILES.skarv_gt`).
- **Parking.** 1 in 100 kerb cars city-wide, 8 in 100 downtown (the wealthy district; in the real world the core and the
  mid-rise blocks both record as downtown). `parkingWeights(district)` in `catalog.js`; the parking manager passes each
  slot to the pick.
- **Damage rig.** Both doors, the front lid, the deck lid (`Trunk`), windscreen, the engine cover glass (`Glass_Rear`), both
  door panes, the modern lamp set. Engine smoke and fire come from behind the cabin (`ENGINES.skarv_gt` in `catalog.js`).
- **Wheels.** Silver-painted alloys (carkit's `painted` finish): a bare machined alloy is a full metal and read
  black wherever the renderer had nothing bright to mirror.
- **Review fixes (blind review round 1).** The game drew the body as matte clay and the intake floors grey: the
  export had carried Blender's render-only inside shader as `Paint` and `Cavity_Black`. carkit now exports each
  material's own Principled (GameSystems 8e4e43f, found by CAR-LUX), and the Skarv was re-exported with it. The
  tail's plan corners hold the width 2-4 cm further round, and the plate sits in a 26 mm recess.
- **Review fixes (blind review round 3).** The lower intake's top edge ran 5 mm off the nose seam, and the cut tore a
  paint tooth into the opening; it now stands 2 cm clear (GameSystems 418abd1). The intake backing is matte cavity
  black (carkit's new `intake_surround.backing_mat`), since the corner ducts have no mesh and the satin plate in them
  caught the sky like a grey card. The lower side character line stands 1.0 cm proud over a 17 cm ramp (it was 1.6 cm
  over 13 cm and drew a wavy band in the door reflections). The head lamp's wing chrome band is 9 mm (with the DRL it
  read as a silver chevron from the far side), and the tail light guides are 11 mm thick (8 mm read as a faint line at
  night).

## Engine-neutral export (Unity)
The GLBs are plain glTF 2.0 at real scale (metres, +Y up), one node per part with the carkit names (Body, Door_FL/FR,
Hood, Trunk, Glass_*, Lamp_*, Wheel_*, Steer_*, Seat_<id> and CargoVolume markers at LOD0) and the standard carkit material
slots (one tintable Paint, Glass_*, Lamp_*, Interior_*, Cavity_Black, Engine_*, Metal_Satin, tyre and rim materials). No
custom extensions or shaders are needed to show it; the runtime's material work stays with M1-E.

| LOD | Triangles | Budget | Materials | Textures | Notes |
|---|---|---|---|---|---|
| 0 | 91,179 | 100,000 | 33 | 0 | paint and glass whole; arch liners whole |
| 1 | 44,529 | 45,000 | 32 | 0 | |
| 2 | 7,913 | 8,000 | 21 | 0 | no cabin, bay or liners; opaque dark glass |

The design file (`vehicles/skarv_gt/design.blend`, CC0-1.0) is kept on the asset-source repo, not in the public repos;
the exports and the seed are public on GameSystems (`export/vehicles/skarv_gt*`, `vehicles/skarv_gt/seed.py`).

## For DOCS-1 (Vehicles page)
- **Skarv GT** — mid-engine two-seat sports car. The fastest and grippiest car in the city: rear-wheel drive, 7-speed,
  8400 rpm. Seen mostly downtown and on the highway; parks at the kerb downtown more than anywhere else. Two seats, a small
  front tub and a small rear boot (cargo goes in the rear boot). Its engine sits behind the seats, so engine smoke and fire
  rise from behind the cabin, not from the front lid.
- Model id `skarv_gt`; files `skarv_gt.glb` / `_lod1` / `_lod2` with `skarv_gt.vehicle.json`, `.seats.json` and
  `.anchors.json` (vendored from GameSystems `export/vehicles/`).
