# R7-6b evidence

Player pass on HIGH and MINIMAL, day 14:00 and night 21:30, real input, chase camera. 104 shots in the main pass (0 errors) plus 8 high-street shots after the final fix. Every shot was viewed.

- `sheets/s00..s25.jpg`: contact sheets of the 104-shot pass (4 shots each, names in the corner).
- `high-street/*.jpg`: oblique left and right views along the high street, real business names on every fascia.
- Full-size PNGs stay out of the repo (kept at temp/r76-renders/r7-6b).

## Boot time (same machine, DESKTOP-4CE4B1R, real world)

| Tier | R7-5 | R7-6 | R7-6b final tree |
|---|---|---|---|
| MEDIUM | about 32 s | +0.65 s | 36.5 s |
| LOW | about 32 s | +1.9 s | 36.1 s |

The original 45 s / 49 s readings came from loaded runs on other machines. A/B on one machine put R7-6 within 2 s of R7-5. The final-tree bench ran while other lanes used the box (its legacy world took 83 s MEDIUM vs 56 s LOW, a sign of load), so treat 36 s as an upper bound with about 4 s of noise; no slot-resolution cost shows in profiling.

## What changed

- Signs: the B9 sign atlas is 4096x1024 for large cities (2048 left 75 faces black). 529 sign entries, 257 unique faces, no overflow, about 41 px/m. Real unit names are used instead of the facades kit shader atlas, which picks a name from 64 by hash and cannot show a per-unit name.
- burger-1 is a high-street unit.
- Wren Flat shell (`Wren Flat Garage`) and the Cinder warehouse garage are placed; the home bay, desk and carport moved to the Wren Flat unit.
- Respray (Slant Motor Works) and the police station (Wren Police Station) are service-row units; their plaza fixtures are skipped via the `replaced` tokens.

## Gaps

- Respray and police interiors use the generic counter-shop dressing (no auto-service or police dressings in the kit).
- burger-1 is a walk-in unit; it has no drive-thru lane or vehicle service points.
- The home desk and bay stripes are still legacy fixtures.
- Respray and station prompts need a vehicle by design.
- Sign atlas at 41 px/m is below the 96 px/m target; readable but soft up close.
