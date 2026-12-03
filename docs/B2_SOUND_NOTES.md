# B2 sound pass

Use **Sound** on the entry panel to adjust the seven levels. Press **M** to mute and **H** for the horn while seated. Settings are stored per browser origin.

OpenCity runs every cue through one GameSystems voice pool after the first input gesture. The mixer retains the weapon envelopes as procedurally generated buffers. Vehicle, pedestrian and traffic events carry presentation data to the mixer. The city bed uses separate traffic and wind layers and fades as activity drops. Gunfire and explosions briefly lower the vehicles and ambience buses.

| OpenCity tier | Voice cap | Nearby traffic engines |
| --- | ---: | ---: |
| HIGH | 48 | 4 |
| MEDIUM | 32 | 2 |
| LOW | 16 | 1 |
| MINIMAL | 8 | 0 |

All tiers retain player sounds. The capped pool lends slots across buses and steals lower-priority slots under load. A positioned loop caches its obstruction ray for 220 ms. A blocked source loses 20 dB and receives low-pass filtering. The active loop expiry timer stops when its last loop expires. Before unlock, OpenCity creates no Web Audio context.

The full mixer, lower-tier filters and 8-voice MINIMAL cap depend on GameSystems branch `feature/sound-pass`. From this workspace, run `$env:GAMESYSTEMS_DIR='../temp/gs-sound'; npm run sync` before building until the coordinator merges the extension. The parent revision of the imported procedural OGGs and their hashes are recorded in [the asset manifest](../public/audio/manifest.json).

## Play checks

Run the build and browser checks with the shared build lock. The B2 browser smoke records pool state, mixer levels and RMS from an analyser on the hardware destination, along with screenshots. It uses real input events for the sidewalk-to-road walk, car entry, horn, driving and armed discharge.

| Scenario | Expected audio |
| --- | --- |
| Start, rev and shift | A low combustion pulse at idle. Pitch tracks RPM, volume follows load, and upshifts briefly cut the engine level. The truck has a lower fundamental. Engine damage adds intermittent interruptions. |
| Handbrake turn | Rubber squeal rises with grounded wheel slip and fades when the wheels regain grip. |
| Car and wall impacts | Metal rings on car contact. Concrete hits have a duller attack. High-energy contact can add a glass cue. A moving, sustained side contact feeds the scrape loop. |
| Panels and horn | A hinge starts as the panel opens, with a thump at closure and a short click on unlocking. The horn is a short two-tone call. |
| Foot travel | Concrete produces a sharp footfall and asphalt uses a quieter low thud. NPC footfalls are spatial and gated by distance. |
| Police pursuit | The responding vehicle cycles a slow wail, fast yelp and an alternating two-tone pattern. The output follows the responding car and shifts pitch with approach or retreat. |
| Gunfire and crowd | Shots use the shared mixer. Impacts pick glass, metal, wood or concrete cues, with a sparse ricochet for grazing hard surfaces. Panicking pedestrians can scream. |

Voiced barks, police radio and car radio are follow-up work.
