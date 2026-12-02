# Ambient crime

The city commits crimes on its own. Some NPCs are criminals who carjack or mug other NPCs, witnesses call it in,
and the police respond. This is separate from the player's wanted level: **NPC incidents never add heat or stars**,
and the player's wanted state has priority over the shared police pool.

Code: `src/systems/crime/` (pure, no three.js, unit-tested) and `src/game/city/crime-world.js` (the game adapter,
wired in `city/life.js`). Tests: `tests/crime.test.js` with a kinematic fake world in `tests/helpers/crime-world.js`.

## Incident model

```
{ id, type, state, phase, outcome, seed,
  suspectId, suspectActorId, suspectVehicleId, victimId, victimVehicleId,
  unitIds, position: [x, y, z], times: { created, committed, reported, dispatched, pursuit, resolved }, reportedBy }
```

- `type`: `carjack` or `mugging`.
- `state`: `planned → committed → reported → dispatched → pursuit → resolved`. `planned` is the approach before the
  crime happens and never appears on the bus. Any open state can jump to `resolved`.
- `outcome` (set when resolved): `arrested`, `escaped`, `suspect-killed`, `abandoned`.
- `suspectId` is the criminal's pedestrian id at the start and never changes. `suspectActorId` is whoever currently
  embodies the suspect (changes if a carjacker bails out of the car and runs). `suspectVehicleId` is set once a
  carjacker drives off. `victimId` is the pedestrian who was pulled out or mugged; `victimVehicleId` the stolen car.
- `unitIds` is cumulative: every police unit (traffic car id) ever assigned to the incident.
- `phase` is internal detail: `approach, jack, confront, drive, foot, stopped, cancelled`.

## Events (host bus)

Five core events. Their payload is stable; new fields may be added but none are removed or renamed.

| Event | When |
|---|---|
| `crime:committed` | The act happened: the driver was pulled out, or the first blow landed |
| `incident:reported` | A witness (victim, bystander or officer) called it in. Adds `witnessId` |
| `incident:dispatched` | The first unit was assigned from the police pool |
| `incident:pursuit` | A unit has the suspect in range and sight (≤ 26 m, or ≤ 12 m without sight) |
| `incident:resolved` | The incident closed. `outcome` is set |

Payload of every one of them:

```
{ incidentId, type, state, time, suspectId, victimId, unitIds: [], position: [x, y, z], outcome,
  suspectVehicleId, victimVehicleId }
```

`position` is the crime location. `outcome` is `null` until `incident:resolved`. `time` is game seconds.

Extra events (not part of the core contract): `incident:cancelled` (the criminal died or lost the target before the
crime, `reason` field; no `crime:committed` was sent), `incident:unit-arrived` (`unitId`, `distance`),
`incident:unit-released` (`unitId`, `reason: 'player-priority'`).

Invariants a watchdog can check: every `crime:committed` is followed by exactly one `incident:resolved`; core events
arrive in the order above (some may be skipped, e.g. no `incident:reported` when nobody saw it → `abandoned`);
`resolved − committed` is under about 135 s (the watchdog `incident-timeout` is 150 s; a reported incident is abandoned 125 s after the report, an unreported one after 45 s); an incident with `incident:dispatched` has `unitIds.length ≥ 1`
and its units should produce `incident:unit-arrived` unless the outcome is `escaped` or `abandoned`.

## Behaviours

- **Carjack.** Picks a stopped civilian car (speed ≤ `CARJACK_SPEED`, stopped at a light or in a queue, not the
  player's), holds it, and spawns a criminal on foot 6–9 m away (out of view when possible). The criminal walks to the
  driver's door and runs `traffic/carjack.js`: door opens, the driver is pulled out through the existing pedestrian
  `carjack` occupant flow (they are knocked down, flee, and become the main witness; a passenger flees too), the
  criminal takes the seat and drives off at pace 1.16 with `reckless` set (runs signals) through normal traffic routing.
  The car is marked `criminal`, so it is never density-culled.
- **Mugging.** Picks an ambient pedestrian, spawns a criminal 7–11 m away that approaches, holds the victim, strikes
  twice with `hitreact` (cause `melee`, which the wanted logic ignores), then flees on foot along the sidewalks.

Both reuse the life.js witness logic (`witnesses()` plus officers within 33 m with line of sight). The first valid
witness reports after their delay; with nobody left to report for 45 s the incident is `abandoned`.

## Police response

1. `reported`: dispatch from the shared pool via `traffic.dispatch`, preferring spawn lanes outside the view.
2. Units retarget the suspect's last known position every 1.2 s. The dispatcher tracks the suspect exactly for 18 s
   after the report; afterwards only while a unit has sight (≤ 55 m with line of sight).
3. Vehicle suspect: two units box it (≥ 2.8 unit-seconds within 15 m). The suspect car is halted, an officer gets out
   (a reserved pedestrian rig) and walks up. At 2 m the suspect surrenders (62 %) → `arrested`, or bails out and runs
   (then the foot chase below applies).
4. Foot suspect: officers deploy from units within 34 m and run at 4.3 m/s. A suspect runs for 14–22 s then gives up
   and cowers; a police car within 3 m also ends the chase → `arrested`.
5. `escaped`: no sight for 34 s and no unit within 60 m, or the suspect is more than 175 m from the player.
   `suspect-killed`: the suspect actor is dead or the car is destroyed. `abandoned`: unreported, the suspect car
   vanished (despawned, abandoned after tire damage, stolen by the player), or the incident is older than 125 s since the report.
6. Cleanup (`endIncident`): arrested suspects and officers walk to the unit and vanish, or vanish at once when unseen;
   the stolen car is parked or removed; units stand down by driving off, removed once unseen.

### Shared police pool

`allocateUnits` gives the player priority: the pool capacity is `WANTED_QUALITY[tier].units`; the player reserves
`max(units the player holds, units the current stars demand)`; incidents split the rest by severity (carjack 2 units,
mugging 1). When the player's wanted level rises, incident units beyond the new grant are released: they are handed
straight to the player's pursuit when stars > 0 (`life.js` adopts them) and `incident:unit-released` is emitted.
Starting a wanted pursuit also borrows an idle incident unit (`crimeWorld.lend`) before spawning a new car.

## Tiers, frequency, determinism

| Tier | Concurrent incidents | Crime job Hz (active) |
|---|---|---|
| HIGH | 2 | 5 |
| MEDIUM | 1 | 4 |
| LOW | 1 | 3 |
| MINIMAL | 0 | 2 |

Idle cost is one scheduler job at 1 Hz doing a timer compare (0 Hz at MINIMAL, when paused, or rate 0). The mean time
between incidents is 80 s ÷ rate with ±45 % jitter; `setRate(x)` scales it (0 = off). All randomness is a seeded
generator (`createCrimeRng`): the system seed is `city.seed + 7001`, and each incident has its own seed, so a given
seed replays the same incident in the unit tests. Criminals spawn only in the 38–95 m (HIGH) annulus around the
player and prefer spots outside the camera view; a forced incident with `near` skips the annulus.

## World contract

`createCrimeSystem({ world, emit, seed, rate, quality })` takes an injected world. Methods (all positions `{ x, z }`):

`now, observer, visible?, policePool() → { capacity, playerDemand, playerHeld }, sees(a, b),
findCarjackTarget({ near, rng }) → { carId, position, door, doorName, exit } | null, findMuggingTarget({ near, rng }) →
{ victimId, position } | null, spawnCriminal({ near, distance, goal, speed, rng }) → id | null,
person(id) → { position, alive, stuck, speed } | null, walkTo, flee, holdPerson, surrender, scuffle,
ejectDriver(carId, from) → { id } | null, car(id) → { position, speed, alive } | null, holdCar, openDoor, takeCar,
haltCar, routeCar(id, { awayFrom, rng }), bailOut(carId, { from }) → id | null,
dispatchUnit(target, { avoid }) → id | null, unit(id), retargetUnit, deployOfficer(unitId, goal, speed) → id | null,
releaseUnit(id, { reason }), witnesses(position, exclude), reportWitness(id, until), validWitness(id),
endIncident(snapshot, info)`.

The game adapter uses only existing spawn and control APIs plus small additive hooks: `traffic.halt`,
`traffic.setCriminal`, `traffic.dispatch(…, { avoid })`, `vehicles.setTrafficPart`, and `pedestrians.crime.*`
(scripted criminal and officer actors from the existing reserved/recyclable rig pool; no new rigs are created).

## Known gaps

- Parked (driverless) cars are not carjacked; only stopped traffic with a driver.
- Rig-limited: with every rig busy, a criminal cannot spawn (the start retries after 7 s), an officer falls back to
  the unit-alongside arrest, and a victim may be missing (`victimId: null`).
- If the player shoots the tires of a fleeing suspect car, the car is abandoned and the incident closes `abandoned`
  rather than turning into a foot chase.
- Pedestrian scripted walking is straight-line with a wall raycast; a criminal stuck for > 3 s cancels the approach.
- Money, wallet loss and mugging loot are not modelled yet (P11).
