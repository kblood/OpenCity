# C15 water: look target and rubric

Written before any water rendering landed in OpenCity. The fixed cameras are in `scripts/c15-water-smoke.mjs` (`SITES`); the
baseline is these cameras before the change (`baseline-{tier}.jpg`), the result is the same cameras after (`after-{tier}.jpg`).

## Target

The water should look stylised but grounded. It belongs to the same family as the city's flat-shaded facades and ACES-graded
light, not to a photoreal ocean demo. Water should read as **deep or shallow at a glance**, sit **in** the world (wet edges,
foam where it meets things), and **move with the weather**. It must never look like a flat blue plane on a road.

| Place | What it should look like |
|---|---|
| Open sea (east) | Long swell under a short chop. At midday it is deep blue-green, darker with distance and depth, with a bright Fresnel sky at grazing angles. In a fresh wind there are whitecaps on the crests. Sun glint sits where the sun is. The horizon blends into the fog colour and never shows a hard edge. |
| Beach | Sand darkens and gloss rises in a band just above the waterline. Turquoise shallows run into deeper blue within about 40 m. A thin swash foam line moves with the waves and does not sit fixed on one contour. |
| Harbour | Calmer than the open sea, and visibly so next to it. It is darker and greener (harbour water is murky). Quay walls drop into the water with a foam lip, and highway pillars stand in it with a foam ring. A breakwater separates it from the swell. |
| Canal | Narrow and still enough to read as a channel, with a slow drift that shows in the ripples. The edges are a stone-coloured wall, never a road edge. Bridges carry the road over with clear space under the deck, and the deck has an underside. |
| Pond | A small fresh-water bowl in a park. It is olive and clear at the edge and darker in the middle. The rim is grassy and wet. |
| Lido pool | A tiled pool with bright cyan, very clear water. You can see the floor and the deep end, and high tier shows caustic light on the floor. |
| Fen | Brown-green, murky water a hand deep, with reeds. Almost no waves. The bed shows only at the very edge. |
| Under water | A blue-green tint and fog that hides the far side within 10–25 m (sea) or 3–8 m (fen). The surface seen from below shows the bright sky window and is otherwise dark. Turbid water is cloudier. |
| Rain | Ring ripples break up the reflections (mid and high). The surface turns a little greyer under an overcast sky. |
| Interaction | A wake and foam follow a moving car or swimmer. A car or body hitting the water throws a splash. The swimmer's head and shoulders stay above the water while swimming. |

**Tier ladder.**
- *Minimal* keeps the same waves and shape. It has flat colour by depth, sky Fresnel and glint, and no particles.
- *Low* adds foam and detail normals.
- *Mid* adds refraction, ripples and splashes.
- *High* adds caustics and finer detail.

Each tier must look like the same water with less garnish, never a different body.

## Rubric (score 1–5 per item per site; pass = 4+ everywhere, any 2 or less blocks)

| # | Item | 5 means | 1 means |
|---|---|---|---|
| 1 | Depth read | Shallow vs deep is obvious, and the bed shows through where it is shallow. | A uniform flat colour everywhere. |
| 2 | Shoreline | Wet band, swash foam and a smooth colour run from sand to water. | A hard line where a plane cuts the ground. |
| 3 | Wave scale and calm | Sea swell reads at the right size, the harbour is calmer, small water is still. | Waves are too big or uniform across bodies, or there is z-fighting. |
| 4 | Sky, Fresnel, glint, fog | Reflection brightens at grazing angles, glint is placed by the sun, and the horizon melts into the fog. | Matte, an unlit plane, or a visible far edge. |
| 5 | Integration | Quays, bridges and pillars meet the water cleanly with foam lips. | Water clips through roads or floats over the ground, or there are holes and cracks. |
| 6 | Weather response | Wind makes visible chop and whitecaps, and rain ripples. | No change. |
| 7 | Under water | Tint, fog and Snell's window, and it reads as under water. | Looks like a coloured screen, or the far ground stays sharp. |
| 8 | Interaction | Splash on entry, wakes, and a believable swim pose at the waterline. | Nothing happens, or the character walks on the bed. |
| 9 | Tier ladder | All tiers show the same water with less garnish, and minimal still reads as water. | Minimal is a flat blue plane, or the tiers disagree on the wave shape. |

## Process

1. Baseline shots (all tiers, every site) before the change: `node scripts/c15-water-smoke.mjs --shots`. Saved as `baseline-{tier}.jpg`.
2. After shots at the same cameras: `after-{tier}.jpg`. These are scored here by the author.
3. A blind review by a separate agent with only this file and the pictures (no code). Its scores are recorded in `REVIEW.md`.
4. Frame time is measured uncapped before and after (`--bench`): the static harbour view, a walk along the quay, and the C13 drive route. The results are in `bench.md`.
