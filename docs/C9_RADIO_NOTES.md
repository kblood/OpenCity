# C9 car radio

The radio is a streaming system with pluggable content. **All shipped audio is placeholder.** Real music, DJ and ad clips come later through a separate content pipeline and drop into `public/audio/radio/` with no code change.

## Playing it

| Input | Action |
| --- | --- |
| `.` (period) while driving | Next station |
| `,` (comma) while driving | Previous station |
| Enter a car | The car's own station fades in. A car you have not driven picks a station at random. |
| Exit the car | The music dulls and fades out over 0.8 s and the streams are released. |
| Sound panel (entry screen) | **Radio** slider. It joins the existing buses (default 0.6) and is scaled by Master. **M** mutes it. Gunfire ducks it like the vehicle bus. |

The station ring is every station and then **Radio off**. Each press shows a HUD toast at the top of the screen: frequency, name, genre and mood in the station colour. A car remembers its station, including "off", for the rest of the session (the last 64 cars). Both keys are free in a car: `.` and `,` mean melee target and sidestep on foot. The rebind list in the pause menu names both uses.

## How it works

| Piece | File |
| --- | --- |
| Manifest checks, the shared schedule and the live clock | `src/game/sound/radio-schedule.js` |
| Streaming, fades, muffle, toast, per-car memory | `src/game/sound/radio.js` |
| Radio bus, volume, mute and ducking | `src/game/sound/mixer.js` (`radioBus()`) |
| Wiring (`update` every frame, quality tier, stats) | `src/game/sound/city.js` |
| Keys | `src/game/input.js`, `src/game/combat/index.js` |
| Toast style | `src/game/sound/settings.css` |

**Streaming.** Two `HTMLAudioElement`s are created once, routed through `createMediaElementSource` into a gain, a lowpass and a fader, then into a radio bus that feeds the same destination (or test analyser) as the voice pool. Tracks are never decoded into memory. Nothing is fetched until the first car is entered: the manifest first, then only the tuned station's current clip. The next clip preloads on the idle element a few seconds before the switch, and one element crossfades into the other (0.5 s on HIGH, 0.35 s on MEDIUM, a straight cut on LOW and MINIMAL).

**The live clock.** Every station is an endless programme. One cycle plays each track once in a seeded shuffle that changes every cycle, with a break after every `tracksPerBreak` tracks. Break slots are fixed (a DJ clip, or an ad on every `adEvery`-th break) and do not depend on the shuffle, so every cycle has the same length. The schedule jumps straight to any wall-clock moment (`Date.now()` plus a per-station phase), so tuning a station lands mid-song, switching away and back finds the programme where it would have got to, and a reload does too. A short static burst covers the load.

**Camera muffle.** Radio is clear while the camera is within 13 m of the car, which covers the chase boom (about 10 m at speed). Beyond that the lowpass slides from 20 kHz to 650 Hz at 20 m. This is the free camera, replays and photo mode. Exiting sweeps the same filter to 650 Hz as the fade runs. A frame that does not call the radio for 1.2 s (the pause menu) holds it quiet and muffled.

**Quality tiers.**

| Tier | Crossfade | Preload lead | Camera muffle |
| --- | ---: | ---: | --- |
| HIGH | 0.5 s | 14 s | yes |
| MEDIUM | 0.35 s | 12 s | yes |
| LOW | none | 8 s | no |
| MINIMAL | none | 6 s | no |

## Dropping in content

Everything lives under `public/audio/radio/`. Edit `stations.json` and add files. Paths in `src` are relative to the manifest. The game reads the manifest the first time you enter a car.

```jsonc
{
  "version": 1,
  "stations": [
    {
      "id": "neon-static",            // required, unique
      "name": "Neon Static",          // toast title
      "frequency": "88.1",            // toast dial label
      "genre": "Synthwave",
      "mood": "Night drive",
      "color": "#ff4fd8",             // toast accent
      "gain": 1,                      // 0-2 trim for loudness matching (default 1)
      "placeholder": false,           // true adds "placeholder" to the toast
      "tracks": [                     // at least one
        { "title": "Chrome Horizon", "artist": "Someone",
          "src": ["tracks/chrome-horizon.opus", "tracks/chrome-horizon.mp3"],   // first the browser can play wins
          "duration": 214.37 }        // seconds, REQUIRED: the live clock needs it without loading the file
      ],
      "dj":  [ { "title": "ID 1", "src": ["dj/id1.opus"], "duration": 6.1 } ],  // optional stingers and DJ links
      "ads": [ { "title": "Ad 1", "src": ["ads/ad1.opus"], "duration": 28.5 } ],// optional
      "rotation": { "tracksPerBreak": 2, "adEvery": 3 }                         // optional, these are the defaults
    }
  ]
}
```

- Use `.opus` or `.ogg` with an `.mp3` fallback. `.m4a` and `.wav` also play. A clip with no `src` or a missing or tiny `duration` is dropped with a console warning, and a station with no playable track is dropped. `console.warn('[radio] ...')` lists what was skipped, and `stats().radio.problems` has the same list.
- A station with several tracks plays each once per cycle in a reshuffled order. Break clips repeat in order (`dj` and `ads` separately). A station with no `dj` or `ads` plays tracks back to back.
- Loudness: normalise the files to about -16 LUFS and use `gain` for the rest.
- A CDN host must send CORS headers, because the audio is routed through WebAudio (`crossOrigin = 'anonymous'`).
- Durations: run `node tools/radio-durations.mjs` to check every Ogg Vorbis and Opus clip against its file, and `node tools/radio-durations.mjs --write` to fix the manifest. MP3 durations come from `ffprobe` or the encoder.
- `node --test tests/radio.test.js` loads the shipped manifest and fails if a duration drifts from its file.

### The placeholders

`python tools/radio-placeholders.py` regenerates the placeholder content (mono Ogg Vorbis, 377 KB): three stations (Placeholder Pulse 88.1, Placeholder Pad 94.7, Placeholder Blips 101.3) with two procedural test loops each (17 to 25 s), a station-ID chime as the DJ clip and a fake ad spot. These are test signals. Delete them with the stations.

## Real music (test batch, 2026-12-05)

Five stations carry original ACE-Step v1 music (2 tracks each, about 110 s, Ogg Vorbis about 110 kbps stereo, normalised to -16 LUFS integrated, true peak under -1.5 dBTP). They sit first in the manifest, ahead of the three `placeholder-*` test stations, which stay until the voice lane's DJ and ad clips replace them.

| Station | Genre | Tracks |
| --- | --- | --- |
| Chrome Hours 107.3 | Synthwave | Night Lane (vocal), Afterglow District |
| Low Tide 93.9 | Lo-fi hip hop, instrumental | Red Light Rain, Corner Store Sunrise |
| Rustline 89.5 | Rock | Last Bus Home, Highway Nine (both vocal) |
| Sol y Asfalto 97.7 | Latin urban, instrumental | Calle Verano, Malecon Nocturno |
| Quiet Hours 105.9 | Ambient / chill, instrumental | Empty Overpass, Harbour Haze |

**Licence.** Model: ACE-Step v1 3.5B, weights and code Apache-2.0 (no use or output restriction beyond the licence's own terms; the card asks users to disclose AI involvement and not to generate copyrighted content). Prompts are genre and mood tags only and the lyrics are original. The authors do not itemise the training data (the paper only says about 1.8 million pieces, 100,000 hours), so originality cannot be guaranteed by the model's licence alone; the tracks are labelled "AI-generated (ACE-Step)" in the toast. Per track model, HF commit, seed, prompt, lyrics and parameters are in `public/audio/radio/provenance.json`; the generator, prompt sheets and QA script are in `tools/radio-music/`.

**Not heard yet.** The batch passed mechanical QA only (no clipping, no long gaps, no hard-cut endings, loudness on target). Whether the vocals are intelligible and the music is any good needs a listener. The unused second take of every track is kept outside the repo.

## Test hooks

`window.__opencity.combat.audioStats().radio` returns the manifest state, the tuned station, the item on air and the schedule's expected position, the fader level, the lowpass cutoff, the per-car memory and both media elements. `?radio=off` keeps the radio out of a build for A/B runs.

## Verification

`OPENCITY_SMOKE_GPU=1 node scripts/c9-radio-smoke.mjs` plays the game with real keys on the hardware GPU. `--bench` repeats an uncapped drive with and without the radio.

### Results (2026-12-05, RTX 3080 Ti, Chrome, MEDIUM unless noted)

The player-style smoke passes all ten checks with real keys on the hardware GPU (`OPENCITY_SMOKE_GPU=1 node scripts/with-build-lock.mjs -- node scripts/c9-radio-smoke.mjs`). Screenshots go to `test-results/c9/smoke/`: the toast for each station (`03-toast-*`), Radio off (`04`), after exit (`05`), re-entered (`06`).

| Check | Result |
| --- | --- |
| On foot | 0 media elements, no radio request. |
| Enter a car | `stations.json` then one clip are fetched. The mix RMS is audible (analyser 0.08 with the radio on, 0.04 with it off). CDP lists 2 `MediaElementAudioSource` nodes and a `BiquadFilter` in the graph. Audio render capacity is about 4 %. |
| Period / Comma | The toast shows frequency, name, genre, mood and the "placeholder" flag in the station colour. It sits under the logo so it does not cover the interaction prompts. Past the last station the radio goes off, and the next press wraps to the first. |
| Live clock | The element's `currentTime` is within 0.01 s of the schedule's expected offset after tuning, so the station lands mid-song. |
| Exit | Level 0.95 to 0 in about 0.75 s while the lowpass sweeps from 19 kHz to 650 Hz. The level never rises. Both media elements are paused and released afterwards. |
| Same car again | It returns to the station it was left on. A second car picks its own. |
| Tiers | HIGH, MEDIUM, LOW and MINIMAL all play. |
| Mute (M) | The radio RMS drops with it. |

**Cost.** The radio's main-thread work is `radio.update` once a frame. The in-page mix timer (`mixMs`, mean per update, includes it) reads 0.02 ms off and 0.02 to 0.03 ms on. The decode and mixing run on the browser's media threads, not ours. Uncapped drive A/B, 15 to 20 s each, interleaved, fresh page per sample (mean / p95 frame ms):

| Tier | Radio off | Radio on |
| --- | --- | --- |
| MEDIUM | 7.66 / 13.2, 8.32 / 13.1 | 7.98 / 14.1, 6.63 / 10.3 |
| MINIMAL | 4.61 / 8.2, 5.11 / 9.3 | 4.87 / 8.4, 3.99 / 6.4 |

The differences are smaller than the run-to-run spread (other lanes share this machine), so the radio has no measurable frame cost. Decision: **the radio stays on at every tier, including MINIMAL.** MINIMAL still drops the crossfade and the camera muffle.

**Not covered by a real-key run.** The camera-outside muffle: the chase camera never gets more than about 10 m from the car, so only the free camera, replays and photo mode reach the 13 m threshold. It is covered by the `muffleCutoff` unit tests and by the exit sweep above, which uses the same filter.

## Open

- The gamepad has no station control. The D-pad is taken by menu focus, so it needs a binding decision.
- Police radio chatter (the other half of C9) is not started. The scanner of B7 already has its own voices.
- Tiers: the radio is on at every tier (MINIMAL measured no cost). Revisit if the real content moves to a CDN or a heavier codec.
- The camera-outside muffle is unit-tested, not exercised with real keys.
- Station ordering follows the manifest. A saved last station across sessions is not stored.
