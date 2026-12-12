# M0 surfacing evidence: P1 sedan

Lane notes: [`docs/M0_SURFACING_NOTES.md`](../../M0_SURFACING_NOTES.md). Code: GameSystems `main` (branch `m0/surfacing`
merged in 630e0a5, LOD0 markers in cefdfd6).

**Human look check: approved by the owner on 2026-12-09** (iter16 below, as exported at e30defa). See the end of this page.

## iter16 (GameSystems 21c3994)

The face that blind review 15 asked for, and the close-up items the reviews keep naming:
- Nose seam: 12.5 cm lower, so the whole face above it can rake. It rakes gently through the bumper and more steeply
  above 70 cm.
- Grille: a framed lower grille that carries the plate. It is a wide rounded hexagon with a straight top edge, 96 cm
  across and 29 cm tall. It has a 30-degree diamond lattice, and the plate stands on a 4 cm bracket instead of
  floating. The shape is kept generic for the class. The old slim bar between the lamps, the corner crease and the
  plate pocket are gone.
- Lower face: a small intake under the grille, 72 x 8 cm, and slim corner vents with a 1 cm painted return.
- Headlamp internals:
  - The lens is a crowned cover, standing 6 mm proud over a 4.5 cm rise from its edge, with a fine 8 x 6 mm vertex
    grid that carries exact normals.
  - Behind it: two projector modules in stepped tunnels, a reflector bowl in the wrap and a chrome brow under the DRL.
    The unit is 10 cm deep.
- Tail lamps: an 8 mm crowned lens and a 7.2 cm deep housing (it was 5.5). The full-width bar sits in a 2 cm chrome
  channel behind a flush lens.
- Lens shading for the renders: a thin moulded cover with a Fresnel gloss over a tinted see-through and no refraction.
  As solid glass, the internals came through torn. The runtime export keeps M1-E's alpha cover.
- Cowl and hood: the hood's rear shut line now curves forward at its outer ends. The cowl panel follows it, and the
  wipers sit lower on it.
- Corners: the backlight's corner radii are 10-12 cm (they were 3 cm). The boot lid's front corners are 8 cm.
- Greenhouse: grown in along the car ahead of the roof as well. This removed a highlight loop in the windscreen's lower
  corners.
- Rear: the bumper is tucked in 1-2 cm at its lower edge and the diffuser is 5 cm lower.
- Shoulder: re-tuned.
- Mirrors: a short, flat, body-colour arm with an 18.5 x 13 cm housing. The car is 2.11 m across the mirrors; with the
  old stalk it was 2.20.

Rendered and sized as iter15, plus a tail-lamp zebra.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter16/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter16/p1_sedan_front34.jpg), [`rear34`](iter16/p1_sedan_rear34.jpg), [`low34`](iter16/p1_sedan_low34.jpg) |
| Side, front, rear, top | [`side`](iter16/p1_sedan_side.jpg), [`front`](iter16/p1_sedan_front.jpg), [`rear`](iter16/p1_sedan_rear.jpg), [`top`](iter16/p1_sedan_top.jpg) |
| Close-ups | [`nose`](iter16/p1_sedan_nose.jpg), [`headlamp`](iter16/p1_sedan_headlamp.jpg), [`apillar`](iter16/p1_sedan_apillar.jpg), [`tail`](iter16/p1_sedan_tail.jpg), [`cpillar`](iter16/p1_sedan_cpillar.jpg), [`taillamp`](iter16/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter16/p1_sedan_open34_open.jpg), [`openrear_open`](iter16/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter16/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter16/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter16/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter16/p1_sedan_zebra_tail.jpg), [`zebra_cpillar`](iter16/p1_sedan_zebra_cpillar.jpg), [`zebra_taillamp`](iter16/p1_sedan_zebra_taillamp.jpg) |

Runtime export: UV1 against M1-E's contract (overlap under 2%, coverage at least 0.30). The lens grid made the lamps
heavier. The hidden lamp sheets are now thinned to 2 cm triangles, and each LOD caps the lamps' share of its triangle
budget (22% for LOD1, 25% for LOD2), so the painted body keeps its detail.

| LOD | Triangles | UV1 overlap | UV1 coverage |
|---|---|---|---|
| 0 | 240,640 | 0.07% | 0.370 |
| 1 | 58,192 | 0.06% | 0.342 |
| 2 | 8,887 | 0.01% | 0.522 |

LOD0 at 240k was too heavy for traffic. Re-exported under the triangle budget in the
[M0 notes](../../M0_SURFACING_NOTES.md) (GameSystems e30defa), the same body comes to:

| LOD | Triangles | UV1 overlap | UV1 coverage |
|---|---|---|---|
| 0 | 99,074 | 0.08% | 0.370 |
| 1 | 44,550 | 0.08% | 0.357 |
| 2 | 7,977 | 0.01% | 0.515 |

Still open, for the next round:
- White strokes in the headlamp's top band: reflections of the studio lights in the crowned lens.
- Waves in the zebra at the front corners, and lumps at the rear bumper corners.
- A wave in the backlight's reflection.
- The rear face's tilt.

Blind review 16 scored iter16 6 / 4. The close-up score rose from 3 to 4, and the chase score held. Failure C
(cab-on-body) is still absent; A (boxy) and B (pillowy) are partly present. The reviewer read the car as a mid-2000s
sedan with a tall, blunt nose. Their top problems:
1. The front fascia is still tall and near-vertical. Fix: the hood's leading edge 7 cm lower, an 18-22 degree rake,
   and the bumper corners 10 cm further back in plan.
2. The grille and the lamps are disconnected: a body-colour band between them, and an oversized diamond mesh that
   reads aftermarket. Fix: join them (the grille's top up to the lamps, or a bar across), 15% narrower, horizontal
   blades or a fine mesh.
3. The rear is a tall flat slab, and it is what the chase view shows most. Fix: a kick at the deck lid's trailing
   edge, a crease under the light bar, a higher bumper split with a shelf, and a recessed plate.
4. Stance: the wheels look small (64 cm), sit inset, and have 8 cm arch gaps. Fix: 67 cm wheels, the body 4 cm lower,
   the track 2.5 cm wider.
5. No feature lines on the sides. Fix: a crisp shoulder from the headlamp to the tail lamp, and a lower crease.
6. A pinch at the deck-to-quarter junction above the tail lamp (the worst bullseye in the zebra).

Lamps: the headlamp's slim plan, its bezel and the separate projectors read as real. The lens shows scribbled
highlights, the inside is too dark, and the projectors read as flat rings. The tail lamp's L-cluster and full-width
bar read as contemporary. Its lens is wavy, it wraps the corner by only 3-4 cm, and the bar has no housing depth. The
reviewer named no copy. The side profile evokes the 2001-05 Audi A4, the diamond mesh Bentley and Genesis, and the
lamp graphic the Polestar 2 and Hyundai Elantra.

## iter15 (GameSystems 82688ba)

The proportion lessons from the MMC Generic Sedan comparison and the front-end points from blind review 14, together
in one round:
- Cab forward: the windscreen base and A-pillar root moved 12 cm forward, the header 3 cm forward, and the roof is 3 cm
  higher. The hood is 12 cm shorter.
- Nose plan: rounder at the corners. The face is set back 10 / 19 / 31 cm at 55 / 71 / 82 cm out.
- Fascia: rakes 31 degrees above the nose seam (it was 27), and the lip sits 1.5 cm further forward.
- Headlamps: on the corners. Each starts 50 cm out, wraps 11 cm onto the wing, and is 7.5-9.5 cm tall (it was 9-13 cm,
  set in the face). Inside: three slim LED modules (4 x 2.2 cm) replace the round projector and reflector bowl, with a
  DRL light guide as an eyebrow under the top edge and an amber blade in the wrap.
- Face graphics: a slim grille bar runs between the lamps. The lower intake is 1 m across and sweeps up into 7 x 23 cm
  vertical corner vents, with the bar crate stopping before them. The corner crease is 3.5 cm further out.
- Hood: two straight creases, 68 cm apart.
- Sides: a crisper shoulder (a 6 mm step, blended over 8 cm). The lower crease now rises 7 cm; at 17 cm the reviewer read
  it as a diagonal dent.
- Rear plate pocket: 1.5 cm deep.

Rendered and sized as iter14, plus an A-pillar close-up and a top view.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter15/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter15/p1_sedan_front34.jpg), [`rear34`](iter15/p1_sedan_rear34.jpg), [`low34`](iter15/p1_sedan_low34.jpg) |
| Side, front, rear, top | [`side`](iter15/p1_sedan_side.jpg), [`front`](iter15/p1_sedan_front.jpg), [`rear`](iter15/p1_sedan_rear.jpg), [`top`](iter15/p1_sedan_top.jpg) |
| Close-ups | [`nose`](iter15/p1_sedan_nose.jpg), [`headlamp`](iter15/p1_sedan_headlamp.jpg), [`apillar`](iter15/p1_sedan_apillar.jpg), [`tail`](iter15/p1_sedan_tail.jpg), [`cpillar`](iter15/p1_sedan_cpillar.jpg), [`taillamp`](iter15/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter15/p1_sedan_open34_open.jpg), [`openrear_open`](iter15/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter15/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter15/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter15/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter15/p1_sedan_zebra_tail.jpg), [`zebra_cpillar`](iter15/p1_sedan_zebra_cpillar.jpg) |

Runtime export: UV1 against M1-E's contract (overlap under 2%, coverage at least 0.30).

| LOD | Triangles | UV1 overlap | UV1 coverage |
|---|---|---|---|
| 0 | 205,264 | 0.14% | 0.366 |
| 1 | 58,191 | 0.11% | 0.383 |
| 2 | 8,891 | 0.01% | 0.507 |

Still open, for the next round:
- The rear bumper and trunk face (review 14): a 30-degree tuck under the lower 10 cm, a crease 52 cm up, and a stepped
  frame round the black valance.
- The lumps in the zebra over the wheels and at the bumper corners.
- The lower bumper below the nose seam stands vertical. The face can only rake above the seam, and a full 18-degree
  rake means moving the seam down.
- The intake is see-through in profile: on the rounded nose, its bars show as a comb under the bumper corner.
- The hood leading edge is 3 cm too high.
- The mirror shape, the A-pillar base pinch, and the faceted greenhouse.

Blind review 15 scored iter15 6 / 3, the same as iter14. The new proportions did not move the chase score. Failure C
(cab-on-body) is still absent; A (boxy) and B (pillowy) are partly present. The reviewer's top problems:
1. The front fascia reads as a 44 cm vertical slab from the lamps to the intake, with the plate stuck on and a hard
   corner crease. The reviewer asked for a framed grille, about 95 x 28 cm, carrying the plate.
2. Dents and wobbles at the bumper corners, the plate pocket, the deck-to-quarter corner and the fender shut line.
3. A boxy rear face on a tall tub bumper.
4. Flat sides: the shoulder step does not read.
5. Dated stalk mirrors.
6. The cowl gap and the square backlight corners.

The headlamp's wrap and its DRL read as real, but the LED modules read as square bins with no lens or reflector.

## iter14 (GameSystems 56c39b8)

The body-side and rear points from blind review 13. The front end and the headlamps come next, in iter15.
- C pillar: the roof fillet now fades evenly down the pillar. It used to end within 25 cm at the pillar top, a
  saddle that showed as a highlight loop at the upper corner of the backlight.
- Deck corners: the deck edge rolls over 4 mm, like the hood, where it used to roll over 2 cm. The bullseyes over the
  tail lamps are down to a few faint rings at the corner.
- Shoulder: a crisp 2.5 mm step, blended over 9 cm, on the shoulder line from behind the headlamp to ahead of the
  tail lamp.
- Lower crease: it rises 17 cm along the doors, from 34.5 to 51.5 cm, with a 1.6 cm step.
- Side glass: the quarter glass is a long dart. Its lower edge runs in one straight line to a point under the roof
  rail, 20 cm further back. The rounded quarter glass under the arched roof echoed the 2001-05 Audi A4 sedan.
- Rear face: 9.5 cm of plan crown (it was 7.5 cm). The bumper's lower break runs level across the face (it was a V
  crease), and the lower bumper tucks in 4-5 cm under it.

Rendered and sized as iter10, plus a C-pillar close-up and its zebra.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter14/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter14/p1_sedan_front34.jpg), [`rear34`](iter14/p1_sedan_rear34.jpg), [`low34`](iter14/p1_sedan_low34.jpg) |
| Side, front, rear | [`side`](iter14/p1_sedan_side.jpg), [`front`](iter14/p1_sedan_front.jpg), [`rear`](iter14/p1_sedan_rear.jpg) |
| Close-ups | [`nose`](iter14/p1_sedan_nose.jpg), [`tail`](iter14/p1_sedan_tail.jpg), [`cpillar`](iter14/p1_sedan_cpillar.jpg), [`headlamp`](iter14/p1_sedan_headlamp.jpg), [`taillamp`](iter14/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter14/p1_sedan_open34_open.jpg), [`openrear_open`](iter14/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter14/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter14/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter14/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter14/p1_sedan_zebra_tail.jpg), [`zebra_cpillar`](iter14/p1_sedan_zebra_cpillar.jpg) |

Runtime export: second UV set (UV1) against M1-E's contract (overlap under 2%, coverage at least 0.30).

| LOD | Triangles | UV1 overlap | UV1 coverage |
|---|---|---|---|
| 0 | 207,336 | 0.09% | 0.375 |
| 1 | 58,193 | 0.06% | 0.38 |
| 2 | 8,881 | 0.01% | 0.515 |

Still open, for the next round:
- the front end (iter15): a new face, a leaning fascia with swept corners, and the headlamp build;
- a few faint rings at the deck corners, and diagonal creases running down to the rear bumper's lower corners;
- the pinch at the A-pillar base;
- the small kink where the tail lamp bars meet at the lid shut line;
- the faceted greenhouse.

## iter13 (GameSystems 6763429)

Four of the five points left open after iter12:
- The bumper ends now run down as a near-flat face to a set lower corner, 3.5 cm inside the widest point and 6 cm
  above the floor, and turn under there. Before, they were one soft curve (a soap-bar cheek) with a black blob
  under it.
- The rear valance leans back 10 degrees and turns under in 3 cm. The black diffuser insert stays, about 13 cm tall.
- The headlamp has a chrome high-beam reflector bowl with a bulb shield inboard of the projector, where there was
  13 cm of flat black bezel. The amber indicator no longer hooks down into the hood corner.
- The tail lamp's clear section is now a band along its foot. Amber is outboard and reverse inboard, side by side
  over a dished chrome reflector. It replaces a clear box stacked into the red.

Rendered and sized as iter10.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter13/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter13/p1_sedan_front34.jpg), [`rear34`](iter13/p1_sedan_rear34.jpg), [`low34`](iter13/p1_sedan_low34.jpg) |
| Side, front, rear | [`side`](iter13/p1_sedan_side.jpg), [`front`](iter13/p1_sedan_front.jpg), [`rear`](iter13/p1_sedan_rear.jpg) |
| Close-ups | [`nose`](iter13/p1_sedan_nose.jpg), [`tail`](iter13/p1_sedan_tail.jpg), [`headlamp`](iter13/p1_sedan_headlamp.jpg), [`taillamp`](iter13/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter13/p1_sedan_open34_open.jpg), [`openrear_open`](iter13/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter13/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter13/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter13/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter13/p1_sedan_zebra_tail.jpg) |

Still open, for the next round:
- the faceted greenhouse, and a highlight loop at the top corner of the backlight;
- a pinch at the A-pillar base;
- the tail lamp light bars meet at the lid shut line with a small kink.

## iter12 (GameSystems 42f17d7)

The coordinator's four iter11 points:
- 225/40 R19 wheels on the same rolling radius, with the body 1.5 cm lower and the arches 1.8 cm over the tyres.
- The hood is crowned out to its shut lines, about 3.4 cm, with two shallow creases from the cowl to the lamps.
- The lower door stands near vertical down to a rocker that turns under in a 6 cm band.
- 1 cm plate pockets front and rear.

A groove at the hood corner was bending the headlamp lens and indicator; that is fixed. The grille bars now stop
clear of the lamp's inner end. Rendered and sized as iter10.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter12/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter12/p1_sedan_front34.jpg), [`rear34`](iter12/p1_sedan_rear34.jpg), [`low34`](iter12/p1_sedan_low34.jpg) |
| Side, front, rear | [`side`](iter12/p1_sedan_side.jpg), [`front`](iter12/p1_sedan_front.jpg), [`rear`](iter12/p1_sedan_rear.jpg) |
| Close-ups | [`nose`](iter12/p1_sedan_nose.jpg), [`tail`](iter12/p1_sedan_tail.jpg), [`headlamp`](iter12/p1_sedan_headlamp.jpg), [`taillamp`](iter12/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter12/p1_sedan_open34_open.jpg), [`openrear_open`](iter12/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter12/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter12/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter12/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter12/p1_sedan_zebra_tail.jpg) |

Still open, for the next round:
- the soft front bumper corners, with black blobs under them;
- the big black lower panel on the rear bumper;
- the headlamp interiors;
- the tail lamp block;
- the faceted greenhouse.

## iter11 (GameSystems f190cc6)

The front rebuild: a tapered nose on 35-45 cm plan corners, a new face (a slim gloss bar from lamp to lamp, the plate
on the painted bumper, a wide low intake), deeper headlamps with a 6 mm lens edge, and a shoulder break plus a lower
body line on the sides. Rendered and sized as iter10.

| View | File |
|---|---|
| In-game chase framing | [`p1_sedan_chase.jpg`](iter11/p1_sedan_chase.jpg) |
| 3/4 front, 3/4 rear, low 3/4 | [`front34`](iter11/p1_sedan_front34.jpg), [`rear34`](iter11/p1_sedan_rear34.jpg), [`low34`](iter11/p1_sedan_low34.jpg) |
| Side, front, rear | [`side`](iter11/p1_sedan_side.jpg), [`front`](iter11/p1_sedan_front.jpg), [`rear`](iter11/p1_sedan_rear.jpg) |
| Close-ups | [`nose`](iter11/p1_sedan_nose.jpg), [`tail`](iter11/p1_sedan_tail.jpg), [`headlamp`](iter11/p1_sedan_headlamp.jpg), [`taillamp`](iter11/p1_sedan_taillamp.jpg) |
| Closures open | [`open34_open`](iter11/p1_sedan_open34_open.jpg), [`openrear_open`](iter11/p1_sedan_openrear_open.jpg) |
| Zebra | [`zebra_side`](iter11/p1_sedan_zebra_side.jpg), [`zebra_front34`](iter11/p1_sedan_zebra_front34.jpg), [`zebra_rear34`](iter11/p1_sedan_zebra_rear34.jpg), [`zebra_tail`](iter11/p1_sedan_zebra_tail.jpg) |

The coordinator's read of iter11: a clear step up, a plausible mid-2000s sedan rather than a blob, with a good
brand-neutral face. Still to fix: the wheels look small for the body, the bonnet reads flat and wide over a long
front overhang, the lower door and sill are one soft dark band, and the plate sits proud on a flat field.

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
| 11 (iter11) | 6 / 4 | a believable 2000s sedan at chase distance; blunt vertical nose, slab doors, faceted greenhouse, toy lamps |
| 13 (iter13) | 6 / 4 | a clean silhouette with an early-2000s face and soft flanks without feature lines |
| 14 (iter14) | 6 / 3 | the rear 3/4 passes at chase distance; a mid-2000s aftermarket front end, lumpy panels in the zebra |
| 15 (iter15) | 6 / 3 | passes as a generic sedan at chase distance; lumpy surfaces and a slab front and rear up close |
| 16 (iter16) | 6 / 4 | a car rather than a toy, but a mid-2000s sedan with a tall, blunt, add-on nose and unresolved surfaces |

iter12 had no blind review; round 13 reviewed iter13. The scores have held at 5-6 / 3-4 since round 1, while the named
problems moved from the whole car to the ends. In round 13 the reviewer found no cab-on-body (failure C: no; the
C-pillar sail flows into the quarter and the deck), the length, wheelbase, overhangs and greenhouse-to-body ratio in
class, and the boxy and pillowy failures partly present. No part copied a specific car, but the side glass, roof and
deck echoed the 2001-05 Audi A4 sedan. The open problems, most damaging first:

1. The front end: a flat vertical fascia with pill-shaped lamps under the hood lip, and a slatted rectangular intake.
2. The headlamps: no outer lens with thickness, an unstepped black bezel, and DRL and indicator strips like stickers.
3. No feature lines on the sides: no shoulder line and no real lower crease.
4. Surface quality: bullseyes at the deck corners, visible even in the paint, and an S-curl in the C-pillar sail.
5. The cab sits far back behind a long hood, with a beak-like nose.
6. The rear face: flat in plan, with a V crease across the bumper and a flat black valance.

iter14 answers 3, 4 and 6; iter15 takes on 1 and 2.

## Human look check

**Approved by the owner on 2026-12-09.** The approved state is iter16 (GameSystems 21c3994) with the triangle-budget
export (e30defa: LOD0 99,074, LOD1 44,550, LOD2 7,977 triangles). The re-export at cefdfd6 adds only the LOD0 seat
and cargo marker nodes (LOD0 99,086 triangles); the body is unchanged. The approval settles the body method (carkit).
Next: M1, car hero H1 on P1 (see the notes' "Next step").

OpenCity is moving to a Unity desktop client (2026-12-09), so the carkit GLB exports stay engine-neutral glTF with
JSON sidecars.
