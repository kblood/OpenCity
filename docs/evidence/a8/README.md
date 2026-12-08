# A8 evidence (lane paused 2026-12-05)

Context and recommendations are in [`docs/A8_HANDOFF.md`](../../A8_HANDOFF.md).
**No look target was approved.** Nothing here is a target.

| File | What it is |
|---|---|
| `ref_current_aster_closed.jpg` | The shipped Aster (schema 1, bevelled boxes; 237k tris LOD0 / 80k low, 17 materials, no textures). A boxy 1980s-style sedan, the "toy" look A8 was meant to replace. |
| `ref_current_vireo_coupe_closed.jpg` | The current Vireo (subdivision cage). Proportions are decent; the surfaces are pillowy with soft, undefined feature lines. |
| `aster_concept_v3_rejected_front34.jpg`, `_side.jpg`, `_rear34.jpg` | A8 concept iteration 3: a clay body plus 19" wheels from the `a8/wip` sweep generator, at Cycles `--quick` (48 samples). **Rejected:** it reads as a pickup or cab-on-body. The greenhouse is a separate block on a wide flat shelf, the deck is long and flat, the nose and tail are soap-bar pillows, and there is no glass, lamps, grille or shut lines. Only the wheels and tyres read as real. |

## Findings

1. **Body and greenhouse must be one surface.** Two stacked sweeps cannot give flowing A- and C-pillars.
2. **The schema-1 hinge pivots and seat points lock in the old car's proportions:**
   - cowl at y −0.948
   - backlight base at y 1.274, z 1.045
   - rear header near 0.74

   The new design needs to be allowed to move them.
3. **Graphics carry the realism read.** DLO, lamps, grille and shut lines need to be in the first look render, not added after the body is done.
4. **Explicit-fillet direct evaluation works:**
   - clean, deterministic quads
   - crisp feature lines
   - LOD by re-evaluation instead of decimation

   It belongs in a shared library next to `car_mote_hatch.py`'s SDF cut-and-flange method. It should not become a sixth per-car method.
5. **Tuning about 20 scalars per section, blind, converges badly on aesthetics.** Author key lines as 2D curves and hold a human look gate early.
