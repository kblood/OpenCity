# LOOK-1: sky dome, sky environment map, light balance

- `before/`: master 021fd93a (car spot reshot with the fixed framing), all tiers, 14:00 and 22:00, clear. `RUBRIC.md` is the LOOK-0 rubric.
- `after/`: lane at GameSystems 7d26d94, all tiers: the set the blind review scored.
- `after-final/`: HIGH and LOW after the review fixes (GameSystems 1443124: LOW clouds with three octaves, night clouds without the brown city glow). Cars differ from `after/` because master's new vehicle models merged in between.

Blind review (a fresh reviewer, sides randomised per row, unblinded afterwards): the after image won all 32 decided pairs (four street spots x eight tier/time sheets); the two car rows had no clear winner. Winner scores are mostly 3 (2 on LOW/MINIMAL); sky reaches 4 on HIGH and MEDIUM. Gaps it named that are outside the sky and light code: flat plaza paving, near-white sidewalks, matte car paint and glass (white windscreens, black bodies at night on MINIMAL), no cast shadows on LOW/MINIMAL, lime night foliage.

Perf (ABBA x2, uncapped, RTX 5090, `scripts/look-perf-ab.mjs`): HIGH GPU p50 +0.03-0.06 ms, frame p95 street 7.5 -> 7.5 ms, drive 8.55 -> 8.8 ms; LOW GPU p50 +0.08 ms, frame p95 street 6.45 -> 6.5 ms, drive 4.95 -> 6.05 ms (at ~400 fps). MEDIUM and MINIMAL showed no difference on the 3080 Ti run.

Gate: both worlds 18/18 on the 5090 at 1cbde3ba.
