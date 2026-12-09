# Car scout: open-source sports and luxury cars

Lane CAR-SCOUT, 2026-12-09. Research only: nothing was imported into the game and no third-party asset is committed.
This lane answers one question before the two carkit lanes start: can we ship ready-made, realistic, original sports
and luxury cars under a commercial-safe licence?

> **Status, 2026-12-09: the V12 Goblin option is PARKED.** The owner chose not to create a Sketchfab API token for
> now, so the model has not been downloaded, inspected or rendered. With the move to a Unity desktop client, the
> owner's own Unity assets and the carkit cars come first. See §2.3 for what it would take to pick it up again.

![Khronos Car Concept, 3/4 front, studio render](../evidence/car-scout/khronos-carconcept_34front.jpg)

*"Car Concept" by Eric Chadwick / Darmstadt Graphics Group (CC BY 4.0), rendered here in Blender 5.2 Cycles. It is
the only candidate we could download without a Sketchfab account. It is the best-built candidate, but it reads as a
second-generation Tesla Roadster.*

| Rear 3/4 (the Khronos-branded plate is visible) | Doors swung on their object origins (they separate cleanly) |
|---|---|
| ![rear](../evidence/car-scout/khronos-carconcept_rear34.jpg) | ![doors](../evidence/car-scout/khronos-carconcept_doors_open.jpg) |

## 0. Recommendation

**Build the sports and the luxury cars with carkit. Open-source models are not enough.**

1. **No luxury saloon or luxury SUV passes.** Every realistic CC0 or CC-BY luxury car we found is a real make:
   Rolls-Royce, Maybach, Cadillac, Range Rover, Lexus, Volvo and others. The two original designs both fail. The
   Gourami saloon has a Rolls-Royce-style grille, a hood mascot and a UK plate. The "Asian Aesthet" SUV is a student
   clay study, not a road car.
2. **The sports-car pool is concept show-cars.** The original designs are 2012–2023 hobby and student concepts:
   V12 Goblin, the Unity Fan CC0 series and Selva. None looks like a believable production car, and none is near
   hyper-real.
3. **The best-built candidate fails on trade dress.** Khronos Car Concept has clean part pivots, an interior and
   paint variants. But its nose, headlight slits, black targa roof and proportions read as a Tesla Roadster (2020).
   Its licence plate and steering emblem also carry Khronos and 3D Commerce trademarks.
4. **Adapting any candidate costs about as much as a carkit build.** Each one needs some of the following:
   - decimation from 0.2–1.3 M triangles down to our LOD0 of 100 k;
   - a part split;
   - a material rebuild into our livery, wear and AO bake;
   - grille, badge and plate work;
   - a licence-ledger entry with attribution.

   Carkit gives us consistent LODs, rig slots and livery out of the box.
5. **Optional: one exotic extra.** If the team later wants a single showpiece supercar quickly, the best adapt
   candidate is **V12 Goblin** (CC BY, original, 87 k faces). It would enter at SURFACE (see
   `VEHICLE_SYSTEM_DIRECTION_2026-12.md` §10 and §14). It needs:
   - a Sketchfab account token to download it;
   - a check that its doors, hood and wheels are separable;
   - a simple interior.

   This is a nice-to-have, not a substitute for the carkit lanes. **Parked on 2026-12-09** (see §2.3).

## 1. Requirements used

| Requirement | Rule applied |
|---|---|
| Licence | CC0 preferred. CC BY only with an attribution entry. No NC, ND, editorial, "Free Standard"-only or unclear licences. Each texture must be covered too. |
| Design | Original only. No real make, badge, grille, plate format or recognisable silhouette, even under CC0. |
| Quality | Realistic, near hyper-real. LOD0 ≈ 100 k triangles, LOD1 45 k, LOD2 8 k (we can decimate). |
| Rig | Doors, hood, trunk and wheels separate, or separable at a stated cost. |
| Project rules | No AI-generated bodies. No royalty-free marketplace models: their source cannot be redistributed in a public repo. |

## 2. Shortlist

Sketchfab face counts are the site's own triangle counts. Only Car Concept was measured in Blender, because the
Sketchfab download API needs a logged-in account token (HTTP 401 without one). This lane had no Sketchfab token.

### 2.1 Khronos "Car Concept" (downloaded, inspected, rendered)

| Field | Value |
|---|---|
| Source | [KhronosGroup/glTF-Sample-Assets › Models/CarConcept](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept) |
| Licence | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Covers "model and textures" (`metadata.json`). Credit: Eric Chadwick, Darmstadt Graphics Group GmbH, 2024. It is derived from the CC0 Unity Fan "Concept Car 004" (§2.2). The Khronos and 3D Commerce logos are trademarks and are excluded from the licence. |
| Triangles | **213,347** (Blender, evaluated). The heaviest parts are the windshield wipers (24.3 k), the hood (13.3 k), the body panels (13.4 k + 13.0 k) and the four rims (12.2 k each). |
| Materials and textures | 29 materials, including three paint variants (Carmine, Graphite, Pearl) through `KHR_materials_variants`. 14 embedded textures: one 2048², two 1024², one 1024×256 and the rest 512² or smaller. The flake normal map is per-pixel noise. |
| Parts | 97 meshes under `BodyUnderside`, linked into a hierarchy: <br>• `BodyDoorL/RColor1` doors, carrying their glass, mirrors, handles and door cards;<br>• `BodyHood` hood, carrying the headlights and grille;<br>• `WheelFrontL/R` and `WheelRearL/R` empties, each with rim, tyre, disc and caliper;<br>• the steering wheel.<br>Full interior: seats, dash and pedals. The trunk is not separate; it is merged into `BodyRearPanelsColor1`. The door origins are not at the hinge (see the doors render), so our rig would need new pivots. |
| Scale | Metres. 4.36 m long, 1.31 m tall, body 2.24 m wide (2.73 m over the mirrors). That is about 10 % too wide for its length. Some geometry hangs 11 cm below the tyre contact patch, so the floor had to be set from the wheels. |
| Trade dress | **High risk.** The front fascia, slit headlights, lower corner intakes, black targa roof and silhouette read as a 2nd-gen Tesla Roadster; the renders confirm it. The rear licence plate, the tyre sidewalls and the steering emblem carry Khronos and 3D Commerce marks. |
| Renders | `docs/evidence/car-scout/khronos-carconcept_34front.jpg`, `…_rear34.jpg`, `…_doors_open.jpg` |
| Call | **Reject** as a shipped design. Keep it as a reference for part hierarchy and pivots, paint variants and the flake-normal technique. Adapting it would mean a new nose and tail, which is a carkit job anyway. |

### 2.2 Unity Fan "FREE Concept Car" series (CC0 by author statement)

| Field | Value |
|---|---|
| Source | Sketchfab, 14 cars. Most relevant: [004](https://sketchfab.com/models/4cba124633eb494eadc3bb0c4660ad7e) (sports coupé), [025](https://sketchfab.com/models/e3a65443d3e44c33b594cec591c01c05) (supercar), [039](https://sketchfab.com/models/f17b9d37e0e34f15b4c2e417a98f5ed6) (hypercar), [040](https://sketchfab.com/models/9363e93183274ea1bad403ea6fe3ee79) (GT coupé), [006](https://sketchfab.com/models/a4e19bb6e6394c4a95d4319ef7d265ba) (rugged SUV) |
| Licence | **CC0 by the author's written dedication** in every description: "This is public domain (CC0), I'm as the author give it away to the World. This model and design can be used by anybody for anything." The Sketchfab licence field says **"Free Standard"**, which is Sketchfab's own licence and not open. The conflict must be recorded in the ledger, with the archived dedication text. Khronos/DGG relied on the same dedication for Car Concept. |
| Triangles | 108 k – 1.04 M faces (004: 406 k; 025: 484 k; 039: 301 k; 040: 292 k; 006: 544 k). |
| Parts | Not verified (not downloadable without a token). The 004 source had skinned meshes, bones and negative transforms (Khronos README). |
| Trade dress | 004 reads as a Tesla Roadster (see §2.1). 025, 039 and 040 look original but are show-car concepts. 040 has small grille lettering to remove. 006 is an untextured clay SUV. |
| Renders | Not rendered (not downloaded). Judged from the Sketchfab viewer thumbnails. |
| Call | **Adapt, at most,** for 040 or 025 as an "exotic concept" extra. **Reject** 004. Not production-realistic. |

### 2.3 "Fictional supercar – V12 Goblin"

| Field | Value |
|---|---|
| Source | [sketchfab.com/models/0a20e49ad5774d778567cb5c3f345786](https://sketchfab.com/models/0a20e49ad5774d778567cb5c3f345786), author Olli Teittinen, 2012 design |
| Licence | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (Sketchfab "CC Attribution", which covers the uploaded package and its textures) |
| Triangles | 86.6 k faces, 46.8 k vertices |
| Parts | Unknown (3ds Max source). "No interior" per the author. |
| Trade dress | **Low.** The author's own design, published as such on seriouswheels.com. |
| Renders | Not rendered (Sketchfab token needed). |
| Call | **Adapt.** It is the best open supercar candidate. It needs an interior or a blacked-out glass, a part split check, materials rebuilt to our PBR and livery, and a 2012-era detail pass. |
| Status | **PARKED 2026-12-09.** The owner chose not to fetch a Sketchfab API token for now. With the Unity move, the owner's own Unity assets and the carkit cars come first. |

**What it would take to use V12 Goblin later:**

1. **Token.** The owner creates an API token on their own Sketchfab account (account settings, "API token"). The
   token is a secret: keep it out of the repo, logs and agent briefs, and pass it through the environment.
2. **Download.** `GET https://api.sketchfab.com/v3/models/0a20e49ad5774d778567cb5c3f345786/download` with the header
   `Authorization: Token <token>`. The reply holds short-lived archive URLs (glTF and others). Download into a fresh,
   empty folder outside the repo and execute nothing from it.
3. **Inspect and render.** Run the same step as for Car Concept (§4): headless Blender import, evaluated triangles,
   objects and parents, materials, texture sizes, bounding box and scale, then studio renders (3/4 front, rear 3/4,
   doors). Check that the doors, hood and wheels separate, and look at the renders for trade dress before any
   adaptation starts.
4. **Credit.** CC BY 4.0 requires attribution wherever the car ships: the credit line in §5 goes into the licence
   ledger and the in-game or store credits, with a link to the licence and a note of our changes.
5. **Commercial use is allowed.** CC BY 4.0 permits selling a game that contains the adapted model, as long as the
   credit is kept and no extra restrictions are added.

### 2.4 "Gourami – Luxury Saloon"

| Field | Value |
|---|---|
| Source | [sketchfab.com/models/bf29aca039c447ab913608e3f6818875](https://sketchfab.com/models/bf29aca039c447ab913608e3f6818875), 2020 |
| Licence | CC BY 4.0 |
| Triangles | 107.8 k faces |
| Parts | Unknown |
| Trade dress | **Medium–high.** The tall chrome vertical-slat grille and hood mascot read as Rolls-Royce/Maybach. The plate is in UK format ("GV20 GMI"); real plate formats are banned by §14. The body side is generic. |
| Renders | Not rendered (Sketchfab token needed) |
| Call | **Reject** for shipping as-is. Adapting it means a new grille, mascot and plate. It is a 2020 practice model, below our realism target. |

### 2.5 "Selva Hypercar concept by Max Hordin 2019"

| Field | Value |
|---|---|
| Source | [sketchfab.com/models/e426a6e57b364b3fa6c29775c72cac05](https://sketchfab.com/models/e426a6e57b364b3fa6c29775c72cac05) |
| Licence | CC BY 4.0 |
| Triangles | 1.26 M faces |
| Parts | Unknown |
| Trade dress | Low (the author's own design project) |
| Call | **Adapt, at most.** It is an extreme hypercar shape that would need 12× decimation. It is a poor fit for a city's sports-car slot. |

### 2.6 "Asian Aesthet Luxury SUV"

| Field | Value |
|---|---|
| Source | [sketchfab.com/models/a1fedd42da054a4aa858885e6dbcce3a](https://sketchfab.com/models/a1fedd42da054a4aa858885e6dbcce3a) (2020 design-school transportation study) |
| Licence | CC BY 4.0 |
| Triangles | 532 k faces |
| Trade dress | Low |
| Call | **Reject.** It is a low wedge with covered wheels, not a believable luxury SUV. Use it as a mood reference at most. |

## 3. Sources tried

| Source | What we found | Verdict |
|---|---|---|
| **Poly Haven** (API, all models) | One vehicle: "Covered Car" (CC0, 12.6 k triangles, a car under a tarp). | Prop only |
| **ambientCG** | Materials and HDRIs only, no models. | Useful for paint, rubber and glass textures, not bodies |
| **Kenney Car Kit / Quaternius** | CC0, but stylised low-poly. | Note only |
| **Sketchfab, CC0 filter** (`license=cc0`, `cars-vehicles`) | **No cars at all.** Real CC0 cars exist only as author statements under another licence field (the Unity Fan series, §2.2). | — |
| **Sketchfab, CC BY filter** | Hundreds of realistic cars, almost all real makes: Porsche, Ferrari, BMW, Mercedes/Maybach, Rolls-Royce, Lamborghini, Cadillac, Range Rover, Volvo and Lexus. | Reject: trade dress |
| Sketchfab "fictional" and "generic" hits | "Rayback Mohawk", "Italia Velocita" and "Patriot P10-XR" are fan recreations of Split/Second and MotorStorm cars (third-party game IP). "Tokii Abyss GT.7" is "inspired by the McLaren Sabre". "Generic Coupe Azura" is tagged Mitsubishi Eclipse. "Modern Luxury Sports Sedan" (2025) looks AI-generated. "SHC MC Free Promotion Car" is a brandless 42 k wagon, below our realism target. "Future Car" is a sci-fi design by a third-party concept artist. | Reject |
| **BlenderKit** (API, `license:cc_zero`) | 72 CC0 "car" hits, all real makes (BMW M4/M8, Ferrari Daytona SP3, Bugatti Chiron, Mercedes AMG GT3 and others) or toys. Downloads need an API key. The royalty-free BlenderKit licence bans redistribution of source in a public repo. | Reject |
| **OpenGameArt** | Low-poly CC0 and CC BY cars. Some are GPL or CC BY-SA, and some are real makes (Ford Focus). | Reject: quality |
| **Stunt Rally / VDrift data** | Its own docs say car licences and texture origins are not fully cleared, and many cars are real-car replicas. | Reject |
| **Khronos glTF Sample Assets** | Car Concept (§2.1) and ToyCar (a toy). | §2.1 |
| **three.js examples** | `ferrari.glb` (CC BY) is a Ferrari 458 replica. | Reject |
| **Blender demo files** | The BMW benchmark (real make). The demo page refused automated fetches this session. | Reject |
| **Smithsonian / NASA CC0** | Historic real vehicles and rovers, with no sports or luxury cars. | Reject |
| CGTrader / TurboSquid / Fab free tiers | Royalty-free or standard licences that do not allow redistribution in a public repo. | Reject: licence |

## 4. How it was checked

- Searches went through the public Sketchfab v3 search API (licence and category filters), the Poly Haven and
  BlenderKit asset APIs, and web search. Model metadata comes from `api.sketchfab.com/v3/models/<uid>`: licence,
  face count and description.
- Downloads went into a fresh folder per model under the scout temp area. Nothing from a download was executed.
- The inspection was a headless Blender 5.2 import. It counted evaluated triangles, objects with their parents,
  materials, images with their sizes, and the bounding box.
- The renders used Cycles with a grey studio (floor, three area lights) at 1280×720, 48 samples, denoised.
  **They did not go through `gpu-run`:**
  - The local build-lock queue was 25–28 jobs deep and the farm queue 16 deep. One `gpu-run` attempt waited an hour
    and timed out.
  - Blender jobs on the farm must come from a GameSystems checkout. We queued one that fetched the GLB from the
    Khronos URL on the runner (no asset in the snapshot), then cancelled it after it sat 15th in line.
  - Instead, the final renders ran on the CPU, capped at 4 threads, with the GPU untouched: three views in about
    2 minutes.
- **To finish the Sketchfab checks later,** download with a Sketchfab account token (`Authorization: Token …` on
  `/v3/models/<uid>/download`). Then run the same inspect-and-render step on V12 Goblin and Unity Fan 040/025.
  This is parked as of 2026-12-09: the owner has not created a token (see §2.3).

## 5. Attribution, if any candidate is ever adapted

- Car Concept: "Car Concept" by Eric Chadwick, © 2024 Darmstadt Graphics Group GmbH, CC BY 4.0, from the Khronos glTF
  Sample Assets. Based on "FREE Concept Car 004" by Unity Fan (CC0). Khronos and 3D Commerce logos removed.
- V12 Goblin: "Fictional supercar – V12 Goblin" by Olli Teittinen, CC BY 4.0, Sketchfab.
