# M0 surfacing evidence: P1 sedan

Lane notes: [`docs/M0_SURFACING_NOTES.md`](../../M0_SURFACING_NOTES.md). Code: GameSystems branch `m0/surfacing`.

## iter10 (GameSystems 3797f90)

Blender Cycles, 64 samples, rendered on the GPU farm, resized to 1280 × 800. The build is the one the LOD0 export comes
from, with every panel, lamp, grille and closure. The paint and glass are placeholder shaders; M1-E owns the shading.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter10/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter10/p1_sedan_front34.jpg), [`rear34`](iter10/p1_sedan_rear34.jpg), [`low34`](iter10/p1_sedan_low34.jpg) |
| Side, front, rear | [`side`](iter10/p1_sedan_side.jpg), [`front`](iter10/p1_sedan_front.jpg), [`rear`](iter10/p1_sedan_rear.jpg) |
| Close-ups | [`nose`](iter10/p1_sedan_nose.jpg), [`tail`](iter10/p1_sedan_tail.jpg), [`headlamp`](iter10/p1_sedan_headlamp.jpg), [`taillamp`](iter10/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter10/p1_sedan_open34_open.jpg), [`openrear_open`](iter10/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter10/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter10/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter10/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter10/p1_sedan_zebra_tail.jpg) |

## Blind reviews

Each round a fresh agent saw only the renders, its own knowledge of the class (Corolla, Civic, Elantra, Mazda3, Jetta)
and the three failure references (boxy, pillowy, cab-on-body). Scores are chase distance / close up, out of 10.

| Round | Chase / close | Verdict line (abridged) |
|---|---|---|
| 1 | 5 / 3 | a generic sedan from about 2005; falls apart close up |
| 2 | 5 / 4 | no longer a toy; over-inflated nose, flat slab tail, painted-on lamps |
| 3 | 6 / 4 | profile and doors in class; dated face, retrofit headlamps, crumpled rear corner |
| 4 | 5 / 3 | a 2005 midsize sedan with a square tail and a tacked-on shield grille |
| 5 | 5 / 3.5 | plausible at chase distance; retro bolted-on front, soft surfaces |
| 6 | 5 / 3 | upright 2000s grille face, soap-bar bumpers, slab doors, toy lamp internals |
| 7 | 6 / 4 | believable silhouette; dated puffy face, boxy framed greenhouse |
| 8 | 5 / 3 | plausible at chase distance; fish-face nose, tall slab rear, toy mirrors |
| 9 | 6 / 4 | believable modern sedan at distance; blunt nose, outlined headlamps, flat rear face |
| 10 (iter10) | 5 / 3 | greenhouse and rear lamps work; bulbous nose, decal headlamps, slab door sides |

The scores have held at 5-6 / 3-4 since round 1, while the named problems moved from the whole car to the ends. In
round 10 the reviewer found the greenhouse integrated (failure C: no), the tail lamps the best part of the car, and the
boxy and pillowy failures partly present: the nose and front cheeks (inflated, no crisp edges), the slab door sides and
the tall rectangular tail face. The open problems, most damaging first:

1. The nose: the fascia and cheeks bulge past the fender plan and the bonnet edge forms brows over the lamps; the plan
   corner is tight (about 15 cm radius) where the class runs 35-45 cm.
2. The headlamps read as decals: no visible lens thickness, flat interior, a proud projector ring.
3. The door sides read as a slab: the 1 cm lower feature line and the shoulder do not register.
4. The grille: a large trapezoid echoing a 2013-2020 Lexus spindle.
5. The tail face: tall and upright; the black lower panel about 35 cm tall.
6. Local zebra defects: ball-corner bullseyes at the deck corners, faceting on the tail panel and C-pillar sail.

## Human look check

Waiting for the user.
