# LOOK-0: street-level blind-review rubric

The fixed street-level set from `scripts/look-shots.mjs` (`?world=real`, clear weather, 1600 x 900, HUD hidden): six
cameras on each of the four tiers, by day (14:00) and by night (22:00), 48 images a set. Two sets are compared blind: the
reviewer gets them as A and B, per tier and time, in a random order, and does not know which is the baseline.

| spot | camera |
|---|---|
| downtown | sidewalk eye (1.7 m) along a downtown street |
| suburb | sidewalk eye along a suburban street |
| plaza | across the shop plaza's forecourt |
| waterfront | the quay edge, out along the shore to the far skyline |
| car | the player's car (seated), close 3/4 front |
| parked | a kerbside parked car, close 3/4 rear |

Score each item 1-5 for each set, per tier and time (a contact sheet of the six spots), and note the shot that decided it.

| # | item | 1 | 3 | 5 |
|---|---|---|---|---|
| 1 | **Sun and shade** | sun and shadow sides of buildings, cars and the street look the same | a difference, but the shade is milky | a clear sun side, shade that is visibly darker but not black; cast shadows read |
| 2 | **Sky** | one flat colour | a gradient | a sky that reads as real: gradient to a deeper zenith, a sun or moon where it should be, clouds, stars at night |
| 3 | **Horizon and haze** | a band, a seam or a wall where the city meets the sky | haze, with a visible step | the far city and the sea melt into the sky with no line |
| 4 | **Reflections** | car paint, chrome and glass look matte | some sheen | the car's paint and glass reflect the sky and the street; chrome reads as metal |
| 5 | **Exposure and tonal range** | washed out or crushed | acceptable | a full range: bright highlights, deep but readable shade, no grey veil |
| 6 | **Night** | night looks like a dim day | dark, but flat | dark with moonlight and lights; the sky has a moon or stars; still readable |
| 7 | **Overall realism** | a tidy prototype | believable in parts | could pass for a photo of a real street at a glance |

On MINIMAL item 2 is judged against "gradient only" and item 4 is not scored (no environment map by design).

The acceptance for LOOK-1: every item 4 or more in the after set on every tier where it applies, or a written reason.
