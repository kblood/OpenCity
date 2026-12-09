# CAR-LUX look stage: Linden luxury saloon, two directions

Lane CAR-LUX builds an original luxury car for OpenCity: a long four-door saloon for the rich districts. It resembles
no real car or brand. **This is the look gate.** Nothing is built beyond the body, glass, lamps, grille, trim and wheels
until a direction is chosen.

- **Code:** GameSystems branch `car/lux`, vehicle `vehicles/linden_saloon/seed.py`.
- **Platform:** `p2_luxury`.
- **Rendered at:** GameSystems commit `10ac60d`.
- **Render settings:** Cycles, 64 samples, 1600x1000, carkit studio. Farm job `jmxffkrzub1b6` on the RTX 5090.
- **Command:** `scripts/carkit_build.py --vehicle linden_saloon --variant A|B --reseed --stage cut --views front34,side,rear34`.

**Platform, shared by both directions:**
- 3.20 m wheelbase, 1.66 m track.
- 255/45 R20 tyres.
- Body 5.40 m long, 1.99 m wide over the arch flares and 1.49 m high. It is 2.27 m wide over the mirrors, which is
  too wide and will be trimmed to about 2.15 m.
- 60 cm from the front axle to the foot of the windscreen.
- A long, near-level bonnet.

**Common to both:**
- One crisp shoulder line from lamp to lamp.
- A high belt.
- A polished DLO surround, a polished rocker strip and polished handles.
- 20-inch wheels close in their arches.

The paint is a studio slate from the seed's `look` props, for the renders only. M1-E owns the runtime finishes, and the
material slots are the carkit standard ones.

## Direction A: formal

- **Glasshouse:** a six-light glasshouse, with a small upright quarter window in a thick C pillar.
- **Rear:** a notchback with an upright backlight and a long, level boot deck.
- **Front:** a tall bell-shaped grille in a polished frame, filled with fine vertical polished bars.
- **Tail:** wrap-round tail lamps joined by a polished bar across the boot lid.

| View | File |
|---|---|
| 3/4 front | [`linden_A_front34.jpg`](linden_A_front34.jpg) |
| Side | [`linden_A_side.jpg`](linden_A_side.jpg) |
| 3/4 rear | [`linden_A_rear34.jpg`](linden_A_rear34.jpg) |

## Direction B: contemporary

- **Glasshouse:** a four-light glasshouse.
- **Rear:** a longer, softer C pillar sweeps into a shorter deck.
- **Front:** a lower, wider grille with horizontal polished blades.
- **Tail:** slim full-width tail lamps.

| View | File |
|---|---|
| 3/4 front | [`linden_B_front34.jpg`](linden_B_front34.jpg) |
| Side | [`linden_B_side.jpg`](linden_B_side.jpg) |
| 3/4 rear | [`linden_B_rear34.jpg`](linden_B_rear34.jpg) |

## Self-critique against the A8 failure list

| A8 failure | A | B |
|---|---|---|
| **Boxy** | No: crowned panels, a shoulder crease and a 10 cm plan bow in the face. The face corners are square in plan on purpose (an upright face), and read as intended. | Same body. The lower grille makes the face read a little wider and lower. |
| **Pillowy / soap bar** | Mostly no. The front corners are tight. The lower tail still rolls under softly below the plate (rear 3/4). | Same. |
| **Cab-on-body** | No. The glasshouse grows out of the body. The C pillar lands on the deck; the bump at its foot that zebra previews showed was fixed in `5aa2645` before this render. | No. The C pillar flows into the deck in one sweep. |
| **Graphics in the first render** | Yes: DLO and surround, shut lines with real gaps, head and tail lamp units, grille, intake, corner inlets, mirrors, wipers, handles, fuel flap, plate and reflectors. | Yes, the same set. |
| **Proportions** | Long bonnet, long wheelbase, formal long deck. It reads stately: the "chauffeur" car. | Same stance. It reads more modern, but less distinctive. |

### Defects visible in these renders

1. **Rear reflectors** low on the bumper corners render as broken red dashes. The 1.8 cm strip had no mesh row
   through it. **Fixed** after the render in `fe34201`, checked in a CPU preview.
2. **The glass reads milky.** The cut stage has no cabin, so the glass shows the empty studio. The full build adds the
   interior.
3. **Front corners:** the corner between the headlamp and the front arch is a large plain painted area. The lamps are
   small against the face. Options: wrap the lamp further round, or add a lower corner detail.
4. **Bonnet:** an uneven highlight near the cowl, where the bonnet creases end by the wipers.
5. **A's polished bar** across the boot lid is too thin to read at this distance.
6. **Wheels:** a generic five-twin-spoke design. A finer, more formal multi-spoke would suit the class.
7. **Zebra leftovers** (CPU previews): mild S-waves remain in the front bumper corners, though `10ac60d` reduced them. The
   tail's lower corner roll is soft.

### Trade-dress check

- There are no badges, mascots, logos or real-brand names.
- A's grille is a bell (wider at the foot, rounded shoulders), not a flat-topped temple. But tall polished vertical bars
  in a polished frame are still the signature of well-known luxury marques. A is the riskier face. CAR-SCOUT
  ([`CAR_SCOUT_2026-12.md`](../../../research/CAR_SCOUT_2026-12.md) §2.4) rejected the only original open-source
  luxury saloon it found for the same reason.
- B's horizontal blades are generic.

## Recommendation

**A's body with a different grille fill.** That means A's six-light glasshouse, notchback deck and wrap-round tail
lamps. The fill would be horizontal blades or a fine polished egg-crate inside A's bell outline, instead of vertical
bars.

This keeps the formal, stately read the brief asks for, the car of the rich districts and of crime bosses, while
avoiding the vertical-bar trade dress. B is the fallback if a more modern car is wanted.
