# T6A-B: Pedestrians, regression, and leaks

HEAD at start: `39082a4`. The repository was clean. Existing `dist/` was present. No game code was changed.

## Results

| Check | Status | Evidence |
|---|---|---|
| MEDIUM pedestrian 5-minute soak, camera turns | NOT RUN | No run artifact; required 5-minute live browser soak was not executed in this lane. |
| LOW pedestrian 5-minute soak, camera turns | NOT RUN | No run artifact. |
| Pedestrian stalls, recycles, crossings, planted-foot slide | NOT RUN | Requires live test API sampling across soak. |
| Pedestrian hit reaction and gore from car collision | NOT RUN | Requires controlled live collision. |
| Runtime tier switch preserves 8/6/4/2 caps | NOT RUN | Requires live browser tier switching. |
| Carjacking regression | NOT RUN | No regression pass artifact. |
| Traffic flow regression | NOT RUN | No regression pass artifact. |
| Wanted escalation regression | NOT RUN | No regression pass artifact. |
| Firearms regression | NOT RUN | No regression pass artifact. |
| Explosion chain regression | NOT RUN | No regression pass artifact. |
| Checkpoint save/load regression | NOT RUN | No regression pass artifact. |
| 10-minute mixed-play leak sample | NOT RUN | No renderer/heap time series collected. |

## Defects

None confirmed. Since the dynamic checks were not run, this report makes no claim that these behaviors pass or that the build is leak-free.

## Evidence files

No screenshots or numeric run artifacts were generated. Existing `docs/P6A_PEDESTRIAN_NOTES.md` records prior baseline work, but those observations do not verify this requested run at HEAD `39082a4`.
