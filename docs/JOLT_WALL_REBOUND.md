# Jolt wall rebound

The 120 km/h rigid-wall fixture on GameSystems `16f4d2b` measures peak reverse world-Z velocity over 1.5 seconds. The fixtures use the production Aster and Halden chassis and wheel solver. The wall is one metre thick. These are isolated solver measurements at 120 Hz.

| Setting | Aster reverse speed (m/s) | Halden reverse speed (m/s) |
| --- | ---: | ---: |
| Jolt adapter defaults | 0.480 | 0.407 |
| Baumgarte 0 instead of 0.12 | 0.750 | 0.407 |
| No penetration slop instead of 0.02 m | 0.447 | 0.409 |
| Maximum penetration 0.001 m instead of 0.08 m | 0.780 | 0.407 |
| Speculative contact distance 0 | 0.478 | 0.459 |
| HIGH solver with 16 m/s CCD threshold | 0.374 | 0.280 |
| OpenCity HIGH settings including 0.65 friction | 0.424 | 0.291 |
| OpenCity HIGH with restitution forced to zero in both callbacks | 0.424 | 0.291 |
| 100 velocity iterations instead of 10 | 0.154 | 0.158 |
| Ground and suspension contact removed | 0 | 0 |

All bodies in this fixture start with zero restitution. Jolt's maximum-of-two restitution combine therefore yields zero. The adapter's contact-added and contact-persisted callbacks read the combined settings to estimate collision impulses and leave restitution untouched. The instrumented HIGH run saw zero combined restitution in all 112 callbacks. Forcing it to zero produced identical speeds. The first reversal with default settings comes several ticks after the initial wall contact while the body is pitching down and the wheel solver is taking load. Removing the ground and increasing solver iterations isolate the interaction between chassis pitch, wall contact and tire forces. The HIGH residual is 0.84–1.12% of the 33.3 m/s approach speed.

The tests support retaining the current settings. The changes to penetration recovery and speculative distance either leave a residual or make it worse. A 100-iteration solver still leaves measurable reversal and increases the contact solver's iteration budget tenfold over the adapter's default. Disabling ground contact removes road handling from the fixture.
