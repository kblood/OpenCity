# C1 missions and saves

Use **P** to open the phone. Call a contact or walk into an amber corona and press **J**. The objective text and subtitle appear above the lower HUD, the minimap distinguishes destinations and enemies, and the GPS uses the existing B5 lane graph. A failed mission lists the reason. Press **J** to restore the current objective checkpoint or open the phone to abandon it.

| Job | Contact | What you do |
| --- | --- | --- |
| Glass Invoice | Iona Vale | Take down the guard, break into the blue Vireo and deliver it above 65% vehicle health. |
| Last Known Address | Neri Moss | Follow Neri to the pickup, take the Halden, survive the alarm, shake the rival car and get clear of the police. |
| Night Manifest | Mara Silt | Break into a Tolvan and get it through both timed legs. |
| Corner Courier | Pax Reed | Pick up an envelope and take it to the drop. The first run pays $115 and the second pays $150. |

Wren Flat is northwest of the plaza. The blue ring opens the three save slots. The violet ring by the cot advances the B6 clock by six hours. Slot cards show the saved date, wallet, story progress and play time. Loading a slot selects it for later phone saves and mission autosaves. The first slot reads the older per-city quick-save until a slot save replaces it. The driving checkpoint already includes the wallet and weapons inventory. The versioned slot wraps that checkpoint with completion counts and play time.

The runner uses the GameSystems single-objective engine and checkpoint coordinator. The upstream mission source is pinned locally at GameSystems commit 9562ed77dd398489ab11289f2652db24a232deb7 with adjusted import paths because OpenCity's current sync list omits the extension. C1 made no GameSystems or vendor changes.

More missions, voiced dialogue and cutscenes are follow-up work.
