# M0 specs lane notes (class-generic vehicle specs, asset sources)

Lane: M0 SPECS (Sonnet). Plan: `docs/VEHICLE_SYSTEM_DIRECTION_2026-12.md`. Work lives in GameSystems (`extensions/vehicle-spec`, `platforms/`,
`docs/vehicle_class_spec.md`, `docs/vehicle_requirements_traceability.md`, `docs/ASSET_SOURCES.md`, `tools/asset-sources`). This file is the coordination
note for the other lanes (A8 surfacing spike, B9 garages, M1-C schema 3 loader, T1 transit).

## What exists (GameSystems main)

- `extensions/vehicle-spec`: JSON Schemas (platform, vehicle schema 3, seats, components, modifiers, build, dynamics), validators, the parameter evaluator
  (damage, upgrades, environment through one table), the versioned build record with its migration chain, the garage API, the per-class dynamics interface,
  and a rail spline-follower stub. Eight classes: car, motorcycle, bicycle, boat, helicopter, plane, bus, rail. Example platforms in `platforms/`, example
  vehicle, seats and build for every class in `extensions/vehicle-spec/examples/`.
- Gate met: every requirement of plan section 2 maps to a field for every class (or a reasoned n/a): `docs/vehicle_requirements_traceability.md` (generated,
  test-resolved). Examples validate; the v1 and v2 files in `export/vehicles` still validate under schema 3.
- Asset sources: private git remote for design files, fetch script, `ASSET.json` manifest, backup proposal (not set up): `docs/ASSET_SOURCES.md` in GameSystems.
  OpenCity is unchanged by it; nothing in OpenCity needs the remote to build or run.

## For A8 (surfacing spike)

- Nothing blocks you. The class spec does not constrain mesh authoring beyond names the platform already requires (hard points such as `front_axle`, `cowl`,
  `bumper_front`; nodes `Body`, `Steer_<label>`, `Wheel_<label>`, `Tire_<label>`) and the part `kind` list in schema 3. If your spike needs a hard point or part
  kind that is missing, add it to `extensions/vehicle-spec/data/classes.json` (`requiredHardPoints`) or the vehicle schema and run
  `node extensions/vehicle-spec/tools/build-modules.mjs`; the tests will tell you what else to update.
- The Vireo coupe is the designated public example car: its `.blend` stays in GameSystems `src/vehicles/`; other design files do not need to be added to the public repo.
  New `.blend` files go to the asset remote (`docs/ASSET_SOURCES.md`). `lodTriangles` for boat, helicopter and plane are `null` until K2/K3 set budgets.

## For B9 (garages), mismatches with `extensions/garages` and plan section 7

The build record is compatible (opaque storage, `class` and `model` read, `gamesystems.vehicle-build.v1`). Slot kinds match. Three differences, written up in
GameSystems `docs/vehicle_class_spec.md` (section "Mismatches with B9's garages registry"):

1. The default `resetCondition` removes the top-level `condition`, which the build schema requires. Inject `resetCondition: build => builds.resetCondition(build)`.
2. `VEHICLE_CLASSES` has six classes; bus and rail are not in it. Bus is ownable with slot kind `depot` (not in `GARAGE_KINDS`/`SLOT_FITS` yet); rail is not ownable.
3. garages emits `garages:build { id }` without the build; the runtime emits `vehicle:build-changed { id, build, reason }`. The host maps one to the other with
   `byWorld` and `garages.updateBuild`. No renames needed.

## For M1-C (schema 3 loader)

`validateVehicleDefinition(raw, seats, { platform })` from `extensions/vehicle-spec/index.js` returns `{ ok, errors: [{ path, message }] }`. First draft
published as GameSystems c660578. M1-C's follow-up (1845c92) made the loader accept every example.

## For T1 (transit)

Bus and rail contracts are in `docs/vehicle_class_spec.md` section 8: `interfaceFor('rail')`, the `TrackProvider` shape, controls (`traction`, `brake`,
`emergencyBrake`, `reverser`), state, events (`rail:derailed`, `rail:road-collision`, `rail:coupler-broken`, `rail:doors`, `rail:emergency-brake`), door sets
and `createRailDynamicsStub`. T1 can replace its placeholders with the stub now and swap the full module later behind the same interface.

## Open items for the user

- Real remote URL: set `OPENCITY_ASSET_REMOTE` (or `~/.opencity/asset-remote`) on each machine; it is not stored in any repository.
- No off-site backup is configured for the asset remote (proposal in `docs/ASSET_SOURCES.md`); it needs a decision and, for a cloud target, credentials.
- exFAT on the remote disk: no `chmod`, no hard links; pushes use `receive.unpackLimit=1`. Avoid `git gc --aggressive` there.
- Existing public design files other than the Vireo coupe (`aster_sedan`, `halden_suv`, `mote_hatch`, `tolvan_box`) were left in GameSystems; moving them to the remote is a decision.
