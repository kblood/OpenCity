# OpenCity

OpenCity is an original open-world action game in development. The seeded city supports on-foot exploration, drivable Aster sedans, four quality tiers, and a local quick-save slot.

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
npm test                    # Run the city, quality and vehicle unit tests
npm run build               # Sync, then build dist/
npm run test:browser        # Test that build and write test-results/opencity/
npm run sync -- --check     # Compare generated copies against their sources without writes
```

`npm run sync` mirrors the listed GameSystems extensions into `src/vendor/extensions/`. Each extension has a generated `SYNCED.json` with its source revision and file hashes. The tool checks the game's relative import graph, including transitive imports, and copies the Aster sedan assets from GameSystems and the MIT CharacterCreator snapshot and player outfit from Contracts. The generated copies and browser results are Git-ignored.

## Controls

| Input | Action |
|---|---|
| Click the button or city view | Capture the mouse |
| Mouse | Orbit and steer |
| W, A, S, D | Move relative to the camera |
| Shift | Sprint |
| Space | Jump |
| F | Enter a nearby Aster, or exit when stopped |
| W/S or ↑/↓ while driving | Accelerate and brake |
| A/D or ←/→ while driving | Steer |
| R while driving | Brake to a stop, then reverse |
| Space while driving | Handbrake |
| C while driving | Look back |
| K / L | Quick-save / quick-load this city seed |
| Esc | Release the mouse |
| Q | Cycle HIGH → MEDIUM → LOW → MINIMAL |

Use `?quality=high|medium|low|minimal` to choose a starting tier. MEDIUM is the default. `?seed=1704` selects the default city seed. The FPS readout counts game renders and drops to zero when LOW or MINIMAL sleeps. `?debug=1` exposes the controller and frame counters used by the smoke.

See the [phase plan](docs/PLAN.md), [P0 implementation notes](docs/P0_NOTES.md), and [P2 driving notes](docs/P2_NOTES.md) for measurements and integration contracts.
