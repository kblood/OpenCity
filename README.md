# OpenCity

OpenCity is an original open-world action game in development. Phase P0 is a playable third-person city block-out with a seeded street grid, on-foot movement, and four quality tiers.

## Run and test

Use Node.js 24 and keep the two source checkouts beside OpenCity. The Contracts checkout must already contain its synced CharacterCreator files.

| Environment variable | Default |
|---|---|
| `GAMESYSTEMS_DIR` | `../GameSystems` |
| `CONTRACTS_DIR` | `../NightfallContractsWebXR-interaction` |
| `CHROME_PATH` | Auto-detected Chrome or Edge for the browser smoke |

```sh
npm install
npm run dev                 # Sync, then start Vite at http://localhost:5173/
npm test                    # Run the city and quality unit tests
npm run build               # Sync, then build dist/
npm run test:browser        # Test that build and write test-results/opencity/
npm run sync -- --check     # Compare generated copies against their sources without writes
```

`npm run sync` mirrors the listed GameSystems extensions into `src/vendor/extensions/`. Each extension has a generated `SYNCED.json` with its source revision and file hashes. The tool checks the game's relative import graph, including transitive imports, and copies the MIT CharacterCreator snapshot and the player outfit's assets from Contracts. The generated copies and browser results are Git-ignored.

## Controls

| Input | Action |
|---|---|
| Click the button or city view | Capture the mouse |
| Mouse | Orbit and steer |
| W, A, S, D | Move relative to the camera |
| Shift | Sprint |
| Space | Jump |
| Esc | Release the mouse |
| Q | Cycle HIGH → MEDIUM → LOW → MINIMAL |

Use `?quality=high|medium|low|minimal` to choose a starting tier. MEDIUM is the default. `?seed=1704` selects the default city seed. The FPS readout counts game renders and drops to zero when LOW or MINIMAL sleeps. `?debug=1` exposes the controller and frame counters used by the smoke.

See [the phase plan](docs/PLAN.md) and [the P0 implementation notes](docs/P0_NOTES.md) for measurements and integration contracts.
