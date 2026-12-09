# B5 map, navigation and settings

Esc opens the pause map and pauses the simulation clock. Click a map location to place one waypoint, drag to pan, and use the wheel or zoom buttons. With the map canvas focused, use the arrows to pan, Enter to set a waypoint at the crosshair, and Delete to clear it. The gamepad can pan and zoom with the sticks and uses A to place the waypoint at the crosshair.

The minimap blits one cached city canvas and paints the current blips at up to 10 Hz on High and Medium, 5 Hz on Low, and 2 Hz on Minimal. Roads come from the lane graph and block footprints from the generated city. The vehicle heading or on-foot camera view sets the rotation, and vehicle speed widens the view. Traffic and wanted state supply police and the search radius. Crime incidents and reported player crimes have their own markers. Other systems can publish or remove stable IDs with the host's map marker event. B4 uses that event for stores, respray and dropped cash.

GPS sends its searches to the traffic scheduler's shared path budget and uses the same directed lane graph, turn geometry and closure rules. It snaps the arrival to the road, checks for deviations at most every 650 ms, and clears the waypoint within 8 m of the route destination. The ground line is enabled on High and Medium.

The Settings tab persists quality, look, camera, HUD and accessibility preferences in localStorage. The Controls tab stores key bindings in the same profile. The B2 sound panel keeps its existing mixer storage. Auto uses Medium until tier adaptation is implemented, and subtitles are reserved for future dialogue. The reduced-motion setting removes police blip flashing and speed-dependent FOV changes and suppresses visual camera recoil.

## Verification

- The unit suite passed 350 checks after the shared city collision changes settled. A direct GPS check also exercised the shared queue, resolved a route, rerouted after a deviation, hid the ground line on Low, and cleared the waypoint at its end.

The four walking captures used Chromium with the NVIDIA GeForce RTX 3080 Ti at 1280 × 800. I inspected each frame. The street grid and plaza remained readable from High through Minimal, and the two nearby shop markers and white player arrow stayed visible. One shop marker sits close to the arrow at spawn. The High driving capture showed the same HUD anchored beside the roadway and the vehicle facing up on the minimap. The one-star and search captures showed the rotated streets and a distinct police square.

| Tier | Redraws | Rendered frames | Minimap CPU ms per rendered frame |
| --- | ---: | ---: | ---: |
| High | 11 | 69 | 0.016 |
| Medium | 2 | 8 | 0.025 |
| Low | 6 | 66 | 0.009 |
| Minimal | 2 | 69 | 0.004 |

These are short walking samples of synchronous JavaScript and Canvas 2D submission time. Compositor and GPU raster work are outside that measurement. Each sample started after 18 walking frames in that tier. Medium still had only eight rendered frames in its 1.2-second sample.

The full hardware GPU smoke passed on the shared build with no page or asset errors. It exercised keyboard walking and driving, pointer-lock loss and Resume, and police pursuit and search. Its screenshots are in the OpenCity smoke results directory. The dedicated B5 test uses Chromium keyboard and mouse events plus a virtual standard-mapped gamepad.

The full crime smoke passed. The staged PIT case recorded contact and damage on both cars. Its report had no cars sampled at mesh detail for a visual dent check, so that run verifies the contact and damage path.

The MEDIUM city loop on seed 1704 passed after 66 simulated seconds. It reported zero anomalies or dropped samples, nine completed trips, and p50/p95 frame intervals of 17.5/17.6 ms. It generated no ambient crime incident during that window.

The focused browser check confirmed that Esc froze physics steps, a click placed the waypoint, Resume displayed the GPS line, keyboard input drove the Aster, and the virtual controller covered 22.4 m on a 26.0 m straight junction route before the waypoint cleared. The controller also drew a weapon, aimed on foot, and opened the pause menu. High quality, inverted vertical look, and a forward-key remap persisted across reload. I inspected the pause-map and driving captures. The pause-map controls frame the city grid without covering it, and the Medium driving view shows a thin cyan ground line alongside the stronger minimap line.

The first browser route reached the marked junction via a detour in the lane graph. The final browser replay and a direct routing check with the city's parked-car lane offsets confirmed that the refined route stays on the driver's approach inside the junction.
