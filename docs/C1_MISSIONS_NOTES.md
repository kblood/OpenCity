# C1 missions and saves

Use **O** to open the phone. Call a contact or walk into an amber corona and press **J**. The objective text and subtitle appear above the lower HUD, the minimap distinguishes destinations and enemies, and the GPS uses the existing B5 lane graph. A failed mission lists the reason. Press **J** to restore the current objective checkpoint or open the phone to abandon it.

| Job | Contact | What you do |
| --- | --- | --- |
| Glass Invoice | Iona Vale | Take down the guard, break into the blue Vireo and deliver it above 65% vehicle health. |
| Last Known Address | Neri Moss | Follow Neri to the pickup, take the Halden, survive the alarm, shake the rival car and get clear of the police. |
| Night Manifest | Mara Silt | Break into a Tolvan and get it through both timed legs. |
| Corner Courier | Pax Reed | Pick up an envelope and take it to the drop. The first run pays $115 and the second pays $150. |

Wren Flat is northwest of the plaza. The blue ring opens the three save slots. The violet ring by the cot advances the B6 clock by six hours. Slot cards show the saved date, wallet, story progress and play time. Loading a slot selects it for later phone saves and mission autosaves. The first slot reads the older per-city quick-save until a slot save replaces it. The driving checkpoint already includes the wallet and weapons inventory. The versioned slot wraps that checkpoint with completion counts and play time.

The runner uses the GameSystems single-objective engine and checkpoint coordinator. The upstream mission source is pinned locally at GameSystems commit 9562ed77dd398489ab11289f2652db24a232deb7 with adjusted import paths because OpenCity's current sync list omits the extension. C1 made no GameSystems or vendor changes.

More missions, voiced dialogue and cutscenes are follow-up work.

## Verification

- `npm test` passed 353 tests, including the objective predicates, checkpoint timeout and retry, and migration from the old quick-save.
- The shared hardware GPU smoke passed with the initial C1 implementation in the build. Its four plaza captures show the amber courier ring and its minimap marker at every tier. The objective prompt overlapped the stock movement hint in those captures, so the prompt was moved up. I also reviewed the MINIMAL carjack view from the intersection.
- The shared MEDIUM city loop on seed 1704 passed its 300-second run with zero recorded anomalies. The shared hardware crime smoke stopped at the PIT check after both cars took damage without showing a mesh dent.
- On the RTX 3080 Ti at MEDIUM, the focused story run triggered a wreck failure in each mission, retried it with **J**, played every objective, and observed all three pass banners and autosaves. The payouts were $680, $840, and $1,050. It used keyboard and mouse for combat, entry, and the delivery approaches and stops. It used fixtures for the initial wrecks, placement between legs, and clearing the police at the Last Known Address checkpoint. Full uninterrupted routes and their three-to-six-minute target remain unmeasured.
- I inspected the updated courier corona at all four tiers and the three passing delivery captures. The relocated objective prompt clears the movement hint. Each delivery shows the intended model in the chase view and its payout above the road. The prior attempt overshot the targets when the test used the handbrake. The rerun used the normal brake.
- Ran Corner Courier twice using keyboard input for the entire walking route. Ambient traffic was disabled for the rerun after traffic blocked the first attempt at a crossing. The completed runs paid $115 and $150. The autosave filled slot 1, Wren Flat saved to slots 2 and 3, and loading slot 2 after reloading the browser restored $615 and selected slot 2 on the phone.
- The Wren Flat cot advanced the city clock by six hours. I inspected the cot, the three slot cards, the reloaded phone, and the pause map opened from the phone. The original rest text rounded the time to the hour while the clock retained its minutes. The HUD now confirms the six-hour rest and the city clock displays the time.

Focused logs are in `test-results/c1-deliveries.log` and `test-results/c1-courier.log`. Captures are in `test-results/c1-missions/`.
