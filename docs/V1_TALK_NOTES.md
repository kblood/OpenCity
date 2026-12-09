# V1 — people you can talk to

Lane V1 for milestone 0.3. You walk up to someone and talk. They answer by temperament, mood and situation, and the outcome feeds systems the game already has. Every NPC line is real speech from an original voice pack.

## Playing it

| Input | Action |
|---|---|
| `7` | Talk to the nearest person in front of you. Press again to say goodbye |
| `1`–`6` | Pick a choice while talking (the panel shows the numbers) |
| D-pad up (not talking) | Start a talk |
| D-pad up / down | Move the choice highlight |
| D-pad right | Confirm the choice |
| D-pad left | Leave |

Every letter key was already taken, and `4`/`5`/`6` are the V2 social verbs, so talk went on `7`. Choice keys `1`–`3` were previously swallowed while driving. They now reach the talk too, which matters on a bus. The keys are listed in the controls sheet (section "People") and in Settings → keys.

Who you talk to:

- **Clerk.** Standing at a shop counter (`businesses.talkTarget()`).
- **Passenger.** Riding a bus or train (`transit.talkPassenger()`).
- **Anyone else.** Otherwise the person in front of you, or an officer.

## Choices and what they do

The rules live upstream in GameSystems `extensions/social/dialogue.js`, which is standalone (see `docs/perception_social_barks.md` there). OpenCity only adapts the effects:

| Choice | Answer depends on | Effect in OpenCity |
|---|---|---|
| Ask the way | stance; injured asks for a clinic | waypoint to a shop, ATM/bank, police station or pharmacy (`navigation.set`) |
| Any news? | chattiness, rapport; police warn instead | a "tip" about a nearby business, marked on the map |
| Small talk | night, rain, role | builds rapport, so the next answers come out warmer |
| Compliment | warmth, how often you asked | a clerk who likes it gives 10% off for 10 minutes (`business.discount` → `b.markup`) |
| Threaten | boldness, armed | they comply, defy or fight. Reports `harassment` or `menacing` to wanted. A clerk gives 20% off; armed, a passer-by hands over cash |
| Ask for help | kindness, wanted, injured | money (`wallet.credit`), cover (they don't report you for 2 minutes), or a clinic |

The situation shapes the opening line:

- a drawn or aimed gun;
- a wanted level;
- a crime they saw in the last 3 minutes;
- night or rain;
- your injuries;
- the role (clerk, passenger, police).

An aimed gun makes people cower or flee and report you. An officer arrests a wanted player. People with a grudge refuse.

There are no new systems: no reputation store and no rumour database. Lasting results go through wanted, shop markup, the wallet and the map.

## Files

- **`src/game/social/talk.js`.** The talk session, the panel (`.social-talk`), keys and the D-pad, and timing:
  - the player's line plays first;
  - the NPC's line is prefetched and spoken 0.55–0.9 s later, so it is decoded in time;
  - captions are always forced on for talk lines.
- **`src/game/social/places.js`.** Clerk and passenger hooks, directions, rumours, discounts and gifts.
- **`src/game/social/index.js`.** Builds the talk:
  - its context (armed, aiming, wanted, night, rain, injured, riding);
  - virtual records for clerks and passengers.
- **`src/game/business/index.js`.** `talkTarget()`, `places()`, and `discount(id, factor, seconds)`, which restores the markup on expiry.
- **`src/game/transit/index.js`.** `talkPassenger()`.
- **Input.** `src/game/input.js` and `src/game/navigation/{gamepad,settings,controls}.js`: the keys and the gamepad D-pad (buttons 12–15).

## Cost and tiers

When nobody is talking, the talk costs nothing. The social job runs at 0 Hz unless barks or a talk are active, and the panel DOM is built on first use.

| Tier | Bystanders who turn to look | Panel detail (temperament · mood pill) |
|---|---|---|
| MINIMAL | 0 | off |
| LOW | 1 | on |
| MEDIUM | 2 | on |
| HIGH | 3 | on |

Captions and the panel show on every tier.

## Voice pack

The pack is in `public/audio/voices/`: 11 voices, 1655 lines, 6.73 MiB, Opus at about 19 kbit/s, 24 kHz mono.

- **Loudness.** Normalised to -19 LUFS (shouts +3 dB), with a -1 dBFS ceiling and silence trimmed.
- **Variants.** Usually 3 per line.

How it was made:

- **Model.** Kokoro-82M (Apache-2.0), run with `kokoro-onnx` (MIT).
- **Voices.** Kokoro's own synthetic voice styles (Apache-2.0), some blended or pitch-shifted into new voices. No real person is cloned.
- **Line text.** Original, written for OpenCity.
- **Licence of the audio.** CC0, listed in `public/audio/voices/LICENSE.txt`.

Voice ids:

- f_young, f_adult, f_adult_b, f_old;
- m_young, m_adult, m_adult_b, m_adult_heavy, m_old;
- police_m, police_f.

To remake the pack on Windows:

```
python -m venv venv && venv\Scripts\pip install kokoro-onnx soundfile pyloudnorm scipy
# download kokoro-v1.0.onnx and voices-v1.0.bin into a models folder outside the repo
venv\Scripts\python tools/voices/generate.py --models <models dir> --jobs 6        # or --only police_m,police_f
```

`tools/voices/lines.json` holds every line pool, per category and per role. Police get a restricted set, and `tests/social-talk.test.js` checks that every talk category has lines for each voice that can say it. A Whisper check of 60 random lines understood 58.

## Tests and evidence

- **GameSystems.** `webxr-demo/tests/social-dialogue.test.js`.
- **OpenCity.** `tests/social-talk.test.js` and `tests/voice-pack.test.js`.
- **Player smoke.** `scripts/v1-talk-smoke.mjs`, through `gpu-run`:
  - walks up to someone and presses `7`;
  - picks small talk, the way and news with the number keys;
  - leaves with `7`;
  - runs per tier, at day 13:00 and night 22:00, in both worlds.
- **Screenshots and reports.** `docs/evidence/v1/`.
