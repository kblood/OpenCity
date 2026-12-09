# C14 animals: cats and dogs from creature-kit

> Briefed as C14; the GOALS row is **C17** because the C14 and C16 rows were already taken.

Real-world cats and dogs walk the city's yards, sidewalks, park and alleys. Each one reads how the player approaches. A
slow, pausing approach lets you feed it and then pet it. A fast or direct approach makes it back off, warn you, or bolt.
Shots, explosions and cars scare them, and they react to being hit.

This is the first verified increment from the brief: one convincing cat and one convincing dog in the game. Pigeons,
rats, squirrels, farm animals and wild animals have simulation rules already, but no models yet. See
[What's left](#whats-left).

## Architecture

| Layer | Where | What it does |
|---|---|---|
| Anatomy, coats, rig, clips, LODs | creature-kit `src/fauna-real-species.ts` (cc4c311; pinned at 5e4612f; code MIT, exports CC0-1.0) | Real-species individuals on the additive composer anatomy, with breed and coat recipes and reference proportions |
| Bake | `tools/animals-bake.mjs`, run by `npm run sync` | Bakes the pinned kit commit to skinned GLBs and `manifest.json` in `public/animal-assets/` (gitignored). See [Build and provenance](#build-and-provenance) |
| Behaviour | GameSystems `extensions/fauna` (0209a3c, vendored at 2f8584b) | Species table, temperament (fear, trust, curiosity), zones, population planning, the agent state machine, interact, hit, memory. No three.js |
| Game glue | `src/game/animals/` | `zones.js` (city plan to fauna zones), `logic.js` (pure decisions: clips, LOD, kneel, noise, hits), `models.js` (GLB loading, prewarm, variants), `index.js` (`createAnimals`: streaming, drawing, HUD, input) |
| Hooks | `src/game/main.js` | Creation (`?animals=off` turns it off), tick, render, tier, the E key, the test API (`__opencityTest.animals`, `__opencity.animals()`) |

The frame loop is demand-driven. `animals.tick()` returns true while an animal is alive, and `visualActivity` is true
while one is on screen. Together they keep frames coming only while something animates in view.

## Individuals and reference proportions

These 15 individuals come from the kit's real-species recipes. Breed and coat proportions follow the cited references.
Each spawned animal also gets ±4 % size jitter, stable per spawn key (`sizeJitter`). Its walk and run clip speeds scale
with that jitter, so the feet stay planted.

| Individual | Breed / coat | Sex | Withers (m) | Mass (kg) | Walk / run clip (m/s) | Reference |
|---|---|---|---|---|---|---|
| cat-brown-tabby-1 | brown tabby | male | 0.248 | 4 | 0.32 / 0.71 | Sunquist & Sunquist 2002 (*Wild Cats of the World*); domestic cat 0.23–0.25 m at the shoulder |
| cat-grey-tabby-2 | grey tabby | female | 0.197 | 4 | 0.28 / 0.64 | same |
| cat-ginger-3 | ginger | male | 0.267 | 4 | 0.39 / 0.87 | same |
| cat-black-4 | black | male | 0.259 | 4 | 0.38 / 0.86 | same |
| cat-tuxedo-5 | tuxedo | male | 0.269 | 4 | 0.39 / 0.87 | same |
| cat-white-6 | white | female | 0.237 | 4 | 0.36 / 0.82 | same |
| dog-jack-russell-1 | Jack Russell Terrier | female | 0.276 | 6 | 0.40 / 0.89 | FCI standard 345 (0.25–0.30 m) |
| dog-beagle-2 | Beagle | female | 0.304 | 11 | 0.40 / 0.91 | FCI 161 (0.33–0.40 m; this bitch is small) |
| dog-border-collie-3 | Border Collie | male | 0.528 | 18 | 0.53 / 1.20 | FCI 297 (dogs about 0.53 m) |
| dog-labrador-yellow-4 | Labrador Retriever, yellow | female | 0.528 | 30 | 0.46 / 1.03 | FCI 122 (bitches 0.54–0.56 m) |
| dog-labrador-black-5 | Labrador Retriever, black | male | 0.524 | 30 | 0.46 / 1.03 | FCI 122 (dogs 0.56–0.57 m) |
| dog-labrador-chocolate-6 | Labrador Retriever, chocolate | male | 0.618 | 30 | 0.50 / 1.12 | FCI 122 |
| dog-german-shepherd-7 | German Shepherd | female | 0.589 | 35 | 0.48 / 1.08 | FCI 166 (bitches 0.55–0.60 m) |
| dog-husky-8 | Siberian Husky | male | 0.581 | 23 | 0.56 / 1.27 | FCI 270 (dogs 0.535–0.60 m) |
| dog-dachshund-9 | Dachshund (standard) | female | 0.236 | 10 | 0.31 / 0.69 | FCI 148 |

The withers and clip speeds above are read from the baked `manifest.json`. `tests/animals.test.js` checks every
individual: withers 0.15–0.75 m, 11 clips, 3 LODs, and under 1.6 MB.

Each GLB is skinned with vertex colours. It has 32 bones and 3 LODs (about 8000, 3000 and 1000 triangles) through
`MSFT_lod`, and weighs 1.05–1.39 MB. The clips are idle, idle-happy, idle-alert, idle-fear, walk, walk-happy,
walk-fear, run, sit, lie and eat.

Variety per tier comes from `MODEL_VARIETY`: MINIMAL 1, LOW 2, MEDIUM 4 and HIGH 9 individuals per species. Each tier
loads that many GLBs, and an animal's spawn key always picks the same one (`pickVariant`).

## Behaviour (GameSystems fauna)

### Temperament

Every animal rolls a **boldness** and a **curiosity** from its species range. It carries **fear** (0–1) and **trust**
(0–1).

- **Fear rises** with the player's threat. Threat counts the player's speed (smoothstep 0.7–4 m/s), their closing
  speed (0.4–3 m/s, weighted by how directly they come at the animal), noise, and being inside the comfort radius.
  Crouching (kneeling) multiplies threat by 0.4, and trust removes up to 75 % of it. Vehicles count by speed and closing
  inside the species' car radius. Gunshots (1.3), explosions (1.6), horns (0.7) and crashes (0.5) add an instant
  startle that falls off with distance.
- **Fear decays** while unthreatened, faster for bold animals and calmer scenes: someone moving about, still, or
  crouched.
- **The comfort radius** shrinks from the species' far value to its near value as trust grows. Bold animals allow you
  1.15–0.85× as close. Cat: 3 m to 0.6 m. Dog: 3.5 m to 0.8 m.
- **Trust** creeps up to 0.5 while a calm player stays near an unafraid animal. Feeding and petting earn the rest.
- **Memory:** cats and dogs you fed or petted are remembered by spawn key in `localStorage`
  (`opencity.fauna.memory`). The same stray comes back with the trust it had, so it lets you closer next time.
- **Following:** a dog fed while its trust is 0.3 or more follows you for up to 4 minutes.

| Fear threshold | Value | Effect |
|---|---|---|
| alert | 0.25 | ears up, watches |
| wary | 0.40 | crouches, ears back |
| backoff | 0.50 | walks away, warns (cat hiss, dog bark) |
| bolt | 0.75 | runs to `fleeDistance` (cat 12 m, dog 16 m) |
| calm | 0.30 | below this it settles again |
| feed allowed | < 0.55 | `INTERACT_FEAR.feed` |
| pet allowed | < 0.35 | `INTERACT_FEAR.pet` |

Farm and wild species are fear-only. They have no feed or pet, a large comfort radius, and they keep no memory.

### Body language

Each cue maps to a baked idle or walk clip (`clipFor`):

| Cue | Idle clip | Walk clip |
|---|---|---|
| relaxed | idle | walk |
| friendly | idle-happy (tail up; dogs wag) | walk-happy |
| curious | idle-alert | walk-happy |
| alert | idle-alert (ears up) | walk |
| wary | idle-fear (crouched, ears back, tail low) | walk-fear |
| afraid | idle-fear | walk-fear |

Clips cross-fade over 0.28 s. Walk and run play at the agent's speed divided by the clip's own speed, capped at 2.5×.

The expressions are baked per kind (`KIND_EXPRESSION` in `tools/animals-bake.mjs`):
- **Cats** greet tail-up without wagging, and flee low to the ground (the run clip is crouched, ears back).
- **Dogs** lift the head and neck in every mood but fear. The composer's neutral dog neck is near level, so without
  the lift the relaxed close-ups showed the head hanging below the back. A fleeing dog runs stretched out, with its
  head forward, ears back and tail low. Fear keeps the head down.

### The player's side (`src/game/animals/`)

- **Kneeling (`stepKneel`).** Stand still on foot, not aiming, for 0.6 s with a tameable animal within 6 m, and the
  player counts as crouched: threat ×0.4, and fear decays faster. Any move over 0.35 m/s stands them up. Kneeling is
  kept out to 8 m.
- **Footstep noise (`footNoise`).** Silent at a walk (1.95 m/s). It rises through a jog (smoothstep 2.4–4.6 m/s) to
  0.35 at a sprint (4.55 m/s).
- **E key** (rebindable; the settings label reads "Vehicle panel / feed or pet an animal"). It works on foot, not
  seated and not aiming. The key is taken only when a tameable animal is close: within reach + 1.6 m for a treat, or
  reach + 0.7 m for a pet. The fauna system accepts a treat within reach + 0.9 m and a pet within reach + 0.3 m (cat
  reach 0.9 m, dog 1.1 m). Otherwise E stays the vehicle-panel key.
- **Treat, then pet.** They alternate (`offersFood`): a treat is offered while the animal has eaten no more often than
  it has been petted. The fauna system on its own would offer food until an animal had eaten three times.
- **Pressing E too early costs you.** If the animal is too nervous, it warns you (a cat hisses, a dog barks), its fear
  jumps by 0.35, and the caption reads "The cat is too nervous".
- **HUD.** When an animal is near, a prompt above the vehicle-panel prompt shows the key, the action and the cue (for
  example "E Feed · ginger cat · curious"). When it is not ready, the hint says what to do: "Slow down, you are scaring it",
  "Crouch and wait", "Back off a little", "Come closer slowly" or "Too scared, give it time". `?animalHints=off` hides
  the prompt; captions still show. Vocal cues within 14 m appear as captions ("The cat hisses") when subtitles are on.
- **Gunfire and hits.** A shot ray that passes within 0.42 × withers of an animal's body centre is a hit. Explosions
  hit inside 0.7 × the blast radius. A car at 2.5 m/s or more whose footprint covers the animal is a strike.
- **Hit reaction.** The animal yelps or yowls and is knocked down: it lies, rolled up to 1.3 rad, for 1.2–2.7 s
  depending on the blow. Then it flees with a limp wobble for 20 s. Its trust halves and its fear goes to 1. There is
  no blood or gore, and animals are never killed or removed by a hit.

### Where they live (zones)

`cityFaunaZones(city)` turns the city plan into fauna rect zones, each tagged with a habitat `kind`:

| Habitat | From the city plan | Species (`HABITAT_FAUNA`, weight) |
|---|---|---|
| `yard` | the open lawn in front of each Alderbank house | cat 3, dog 0.6 |
| `sidewalk` | the 2.45 m band round every island | pigeon 3, cat 1, dog 1.2 |
| `plaza` | the downtown plaza | pigeon 4, sparrow 2, dog 0.5 |
| `park` | Mallowmere Park islands, round the pond | squirrel 3, pigeon 2, dog 2.5, sparrow 2, cat 0.6 |
| `alley` | gaps between downtown buildings that are wide enough | rat 3, cat 2 |

A zone only keeps species the game has models for, which today means cats and dogs. Spawn points avoid building, solid
prop and tree footprints, and they sit on the ground height. The tests check this on every tier.

**Habitats are data.** The world layout only has to tag polygons with a `kind`, and `HABITAT_FAUNA` decides who lives
there. This is the plan for the W0 habitats ([W0_WORLD_DESIGN.md §7.2](W0_WORLD_DESIGN.md)). These rows are not added
until the species have models:

| W0 habitat | Where (W0) | Species (weight) | Classes |
|---|---|---|---|
| `beach` | the Strand ocean side, Southshore, the keys | gull 4, sandpiper 2, crab 2, pelican 1 | urban, wild |
| `wetland` | Drowned Pines, Tern Flats marsh, lake edges | heron 2, egret 2, duck 3, turtle 1, alligator 0.3 (fear-only, keeps its distance) | wild |
| `mangrove` | Lantern Sound shore, keys, islets | ibis 3, heron 1, crab 2, raccoon 1 | wild |
| `pasture` (+ `pen`) | Copperhead ranch, Bramble horse farm | cow 4, horse 2, sheep 2 | farm |
| `farmyard` | Tallow Ridge farms | chicken 4, goat 2, pig 2, farm dog 1 (tameable), cat 1 | farm, pet |
| `harbour` | Brindle Quay, Bayfront, Gannet quays | gull 4, pigeon 2, cat 2, rat 2 | urban, pet |
| `field` / `woods` (GameSystems `ZONE_FAUNA`) | Tallow Ridge | rabbit, fox, deer, squirrel, armadillo | wild |

### Farm pens: proposed placement

Until the W0 map is approved, the legacy city has no farmland. There are two options:

1. **Now:** a small city-farm pen inside one Mallowmere Park block. Use a `pen` zone (bounded, so animals stay inside)
   with a fence prop line, holding chickens, a goat or two and a pig. This is a petting-farm feel, still fear-only.
2. **With W0:** `pasture` and `pen` polygons at Copperhead ranch and Bramble horse farm, and `farmyard` at the Tallow
   Ridge farms. These are the authored habitat polygons from `world-macro.v0.json`.

Option 2 is the real home. Option 1 is a cheap stand-in only if farm animals land before W0.

## Quality tiers and density

| Tier | Live cats and dogs (fauna `pet`) | Sim / cull radius (m) | Drawn to (m) | LOD switches (m, × body size) | Shadows | Far mixers advance | Individuals loaded per species |
|---|---|---|---|---|---|---|---|
| MINIMAL | 2 | 40 / 90 | 38 | 5, 12 | no | every 3rd frame | 1 |
| LOW | 4 | 50 / 120 | 50 | 6, 16 | no | every 2nd frame | 2 |
| MEDIUM | 8 | 60 / 150 | 65 | 8, 22 | LOD 0–1 within 26 m | every 2nd frame | 4 |
| HIGH | 14 | 80 / 200 | 85 | 10, 28 | LOD 0–1 within 26 m | every frame | 9 |

Population is re-planned every 1.5 s once the player has moved 6 m, and at least every 12 s. Animals spawn out of
view, or beyond 22 m, so they never pop in. They despawn out of view or past the draw distance. The total is capped at
pet + urban + 2.

### Graphics rules ([A7_GRAPHICS_NOTES.md](A7_GRAPHICS_NOTES.md))

- **Prewarm.** Every animal shares one vertex-colour material (`animal-coat`), so the whole population links one
  skinned program plus its shadow-depth variant. Each individual is staged through `prepareRoot` with all three LODs
  visible before its first animal is shown, so programs link and buffers upload in slices outside the frame. The smoke
  checks that the program count does not rise during play.
- **LOD.** Three baked LODs. Culling is per animal against the camera frustum and the tier's draw distance. Far
  mixers update less often.
- **Instancing and impostors.** Not needed at these counts (14 at most on HIGH). Skinned instancing is the next step
  if flocks of pigeons arrive (see What's left).
- **Uploads.** Only the individuals the tier uses are fetched (`MODEL_VARIETY`), and only when a planned animal needs
  one. Each is cached after its first load.

## Performance

Uncapped frame time, measured with animals off and then on. The view is fixed on the plaza, followed by a 10 s walk
with W (`node scripts/c14-animals-smoke.mjs --bench`), seed 1704, 14:00. All eight runs went to one machine through
the GPU farm (`scripts/gpu-run.mjs --machine=DESKTOP-N09QOSU`, RTX 5090, Windows, job `jmxajf4cv5355`), so off and on
are a fair pair.

| Tier | Animals | View mean / p95 / p99 (ms) | Walk mean / p95 / p99 (ms) | Draw calls (view) | Animals live / visible (view) |
|---|---|---|---|---|---|
| MINIMAL | off | 1.40 / 1.8 / 2.1 | 0.91 / 1.3 / 1.6 | 127 | — |
| MINIMAL | on | 1.39 / 1.7 / 1.9 | 0.94 / 1.3 / 1.5 | 128 | 2 / 1 |
| LOW | off | 1.40 / 2.1 / 8.1 | 1.15 / 1.7 / 5.1 | 103 | — |
| LOW | on | 1.41 / 2.0 / 6.8 | 1.26 / 1.8 / 4.8 | 114 | 4 / 2 |
| MEDIUM | off | 3.30 / 5.0 / 11.3 | 2.75 / 3.8 / 13.9 | 211 | — |
| MEDIUM | on | 3.38 / 4.6 / 7.4 | 3.06 / 4.3 / 15.5 | 214 | 9 / 3 |
| HIGH | off | 3.90 / 4.5 / 5.3 | 3.72 / 4.2 / 7.7 | 244 | — |
| HIGH | on | 4.44 / 5.2 / 6.4 | 3.88 / 4.6 / 6.3 | 270 | 18 / 9 |

- **Cost.** MINIMAL and LOW are within noise (±0.1 ms). MEDIUM adds about 0.1 ms in view and 0.3 ms walking. HIGH
  adds about 0.5 ms in view for nine visible, shadow-casting animals (about 0.06 ms each, +26 draw calls) and 0.16 ms
  walking.
- **Hitches.** The frames over 33 ms (MEDIUM: 15 off, 10–19 on; HIGH: 6 off, 3–7 on) and the 95–190 ms maxima show up
  with animals off too. They are city streaming, not animal loads. No program links during play (see Verification).

## Verification

`OPENCITY_SMOKE_GPU=1 node scripts/c14-animals-smoke.mjs --player` runs on all four tiers, with real key presses
through puppeteer:

1. **A slow approach earns a pet.** The player starts 9 m from a ginger cat and walks toward it in short W pulses
   (about 0.45 s each, with pauses of 2 s or more), steering only by yaw. Then they stand still, so they kneel. The
   test presses a real **E** once the prompt shows "Feed" and the cat is within reach, and then **E** again to pet.
   It expects both interactions to succeed.
2. **A sprint makes a dog flee.** The player sprints (Shift+W) at a yellow Labrador from 14 m. The test expects the dog
   to bolt and keep more than 3 m away, in the run gait.
3. **Body language.** Two screenshots are taken at every new cue and clip during the approach and the sprint:
   - the chase camera, which is the player's view, for example `medium-cat-wary-idle-fear.png`;
   - a three-quarter close-up of the animal from the test camera (`…-close.png`), so ears, tail and crouch read. The
     chase camera alone shows a distant dot or hides the animal behind the player.
   Feeds and pets add a chase shot and a side view of the player with the cat (`-cat-feed`, `-cat-feed-side`,
   `-cat-pet`, `-cat-pet-side`). The bolting dog adds `-dog-bolting` and `-dog-bolting-close`.
4. **Distance shots.** A tuxedo cat and a Border Collie are shot at 2.6, 10 and 28 m (`close`, `mid`, `far`). The test
   expects:
   - LOD 0 at close range, with one exception: on MINIMAL the cat may be at LOD 1, because MINIMAL keeps full detail
     only to 5 m × body size (about 3 m for a cat), and the close cat is 3.2 m away. The two levels look the same at
     that range.
   - LOD levels never getting finer with distance, and LOD 2 for the far cat.
5. **Program count.** It must not rise during play.

Screenshots and `report.json` go to `test-results/c14/player/`, named `<tier>-…`.

<!-- C14-RESULTS -->

`node --test tests/animals.test.js` holds 13 tests. They cover habitats and blocked cells, tier monotonicity, clips,
LOD, kneeling, noise, shot and car hits, variants and captions, and an integration run on the real fauna system. In
that run a slow approach at 1.2 m/s earns a treat, then a pet, then a second treat, and a 5.5 m/s sprint ends in a
flee. Another test feeds the bake's GLB canonicaliser the exact Node 22 and Node 24 neighbours and expects identical
bytes. When an asset bake is present, they also check the manifest.

## Build and provenance

- `public/animal-assets/` is **generated** and gitignored. `npm run sync` bakes it from creature-kit at the commit
  pinned in `vendor.lock.json` (`sources.CreatureKit`). The kit is found at `CREATURE_KIT_DIR`, default
  `../creature-kit`. The bake runs `tools/animals-bake.mjs` in a child Node process that maps `three` to OpenCity's
  r170.
- The bake is cached in `.vendor-cache/animals/<hash>`, keyed by the kit commit, the bake script's own hash and the
  three version.
- Output is deterministic across machines and Node releases, and the sync lock records the file hashes. Node 22 and
  Node 24 first disagreed in the last bit of a few coat colours and seam angles in the GLBs' composer `extras`, so the
  farm's Linux runner (Node 22) failed the locked restore. The bake now rounds every number under `extras` to 7
  significant digits and writes noise below 1e-9 as 0 (`canonicalGlb`). The mesh, skin and clip buffers were already
  bit-identical. With that, four setups bake the same bytes:
  - Node 22 and Node 24 on this PC (Windows);
  - GitHub CI (Node 24, ubuntu; probe branch `c14-animals`);
  - the farm's Mint runner (Node 22, Linux; job `jmxajvrhcd4ce`, "public/animal-assets match vendor.lock.json").
- To move the pin, run `CREATURE_KIT_COMMIT=main npm run sync`. The lock is only rewritten from a kit commit that is
  on a pushed `main`.
- **CI** (`tools/fetch-vendor.mjs`) checks out the pinned kit commit from GitHub (`kblood/creature-kit`, public) and
  bakes the same files.
- **Licence.** creature-kit's code is MIT (a4ec714). The generated animals are **CC0-1.0**, the kit's export licence
  (`CREATURE_EXPORT_LICENSE`, 5e4612f), so the game can ship and sell them. The animals are procedural: no scanned
  meshes, photos or third-party textures. `manifest.json` records the generator, the kit commit, the licence and each
  individual's reference sources. `LICENSE-NOTES.md` has the entry. There are no NC or ND assets.

## What's left

- **More species.** The kit has cats and dogs. The GameSystems fauna rules already cover pigeon, sparrow, rat,
  squirrel, cow, sheep, pig, chicken, deer, fox and rabbit. Each needs kit recipes; coordinate them through
  creature-kit `docs/ATLAS_UPSTREAM_2026-12.md`. Pigeon flocks should then get skinned instancing (one mixer per
  flock pose bank).
- **Run clip speed.** The kit's run clips are slow: 0.64–0.87 m/s for cats and up to 1.27 m/s for dogs, against fauna
  run speeds of 3.2 and 4 m/s. Bolting animals play the clip at the 2.5× cap and skate a little. This needs a faster
  gallop clip in the kit.
- **Audio.** There are no animal sounds yet. Vocal cues show as captions only. Commercial-safe CC0 recordings are
  needed (for example freesound CC0 only).
- **Leashed dogs.** The fauna system supports following. Pedestrians do not walk dogs yet: this needs a pedestrian
  slot plus a leash line renderer.
- **A visual kneel.** Kneeling changes the animal's response, but the player rig does not crouch yet. This needs a
  pose from the character lane.
- **Bake identity, residual risk.** The float32 buffers come from double-precision maths. A future V8 change could in
  rare cases flip a last float32 bit (not seen so far). The lock check in CI and on the farm would flag it. The cure
  would be to commit the baked GLBs to creature-kit and copy them by hash, as GameSystems does for vehicles.
