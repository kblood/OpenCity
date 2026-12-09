# V1 evidence — people you can talk to

A player smoke with real keys, `scripts/v1-talk-smoke.mjs`, run as farm job `jmxfohhug7352` on an RTX 3080 Ti (D3D11).

**Result:** 96 of 96 checks passed in both worlds (legacy and `?world=real`), on all four tiers, at day (13:00) and night (22:00), with no page errors.

Each run does the following:

1. Places a person to the right in front of the player and a bystander further off, then faces straight ahead.
2. Presses `7`. The person answers by mood, and the panel shows their temperament and mood.
3. Presses the number keys for small talk, asking the way and "any news?".
4. Presses `7` to say goodbye.

The checks cover:

- the talk opened;
- the answer depended on the situation: `talk_open` by day, `talk_open_night` / `talk_open_wary` at night, `talk_chat_night` after dark;
- every choice got an answer;
- each NPC line came from the voice pack (audio) and was captioned;
- a waypoint was set by "ask the way" and by the rumour;
- the panel closed at the end.

## Shots

| World | Tier | Time | File |
|---|---|---|---|
| legacy | HIGH | night | `legacy-high-night-rumour.jpg`: a rumour, its tip marked on the map, the note on the panel |
| legacy | MEDIUM | day | `legacy-medium-day-chat.jpg`: small talk |
| legacy | MINIMAL | night | `legacy-minimal-night-open.jpg`: a wary opener at night (no temperament on MINIMAL) |
| real | HIGH | day | `real-high-day-open.jpg`: the opener |
| real | MEDIUM | night | `real-medium-night-open.jpg`: "It's late. What do you want?" |
| real | LOW | night | `real-low-night-rumour.jpg`: a rumour and its route on the minimap |
| real | MINIMAL | day | `real-minimal-day-chat.jpg`: small talk |

## Frame rate

The smoke counts the game's frames for 2 s before the talk and 2 s during it. The talk adds no visible cost on any tier; the readings vary by ±10 fps from run to run.

| Run | Before the talk | During it |
|---|---|---|
| Real, LOW, day | 58.5 | 58.4 |
| Legacy, LOW, night | 54.4 | 54.6 |
| MINIMAL, both worlds | — | 58–60 |

When nobody is talking, the social job idles at 0 Hz.

## Gate

`npm run gate` (farm job `jmxfsgpwu076e`, RTX 3080 Ti) passed 16 of 16 in both worlds: boot, walk, drive, shop buy, bus, wanted and chase, swim, no page errors.

## Unit tests

- **GameSystems.** `webxr-demo/tests/social-dialogue.test.js`: 10 tests, the dialogue rules.
- **Full suite.** OpenCity `node --test --test-concurrency=3`: 631 of 631 pass.
- **OpenCity.** `tests/social-talk.test.js` (7 tests: the talk flow, effects, refusal, walking off, the D-pad, the controls, the tiers, voice-pack coverage) and `tests/voice-pack.test.js`.

See `docs/V1_TALK_NOTES.md` for the design and the voice pack.
