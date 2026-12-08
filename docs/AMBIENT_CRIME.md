# Ambient crime

The city commits crimes on its own. Some NPCs are criminals who carjack or mug other NPCs, witnesses call it in,
and the police respond. This is separate from the player's wanted level: **NPC incidents never add heat or stars**,
and the player's wanted state has priority over the shared police pool.

Code: `src/systems/crime/` (pure, no three.js, unit-tested) and `src/game/city/crime-world.js` (the game adapter,
wired in `city/life.js`). Tests: `tests/crime.test.js` with a kinematic fake world in `tests/helpers/crime-world.js`.

## Incident model

```
{ id, type, variant, state, phase, outcome, seed,
  suspectId, suspectActorId, suspectVehicleId, victimId, victimVehicleId,
  unitIds, position: [x, y, z], times: { created, committed, reported, dispatched, pursuit, resolved }, reportedBy }
```

- `type`: `carjack` or `mugging`. `variant` (added later, additive): `traffic` or `parked` for a carjack, `null` for a mugging.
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
`incident:unit-released` (`unitId`, `reason: 'player-priority'`), `incident:suspect-stopped` (`method: 'box' | 'pit'`:
the suspect car was stopped) and `incident:foot-chase` (`reason: 'bailed' | 'disabled'`, `actorId`: the suspect left
the car and runs). Every payload also carries `variant`. An `abandoned` `incident:resolved` also carries `reason`:
`unreported` (nobody called it in), `suspect-gone` (the suspect or their car vanished from the world), `expired` (125 s
after the report without a pursuit), `shutdown` (`abandonAll`) or the cancel reason of the behaviour. The host also sends
`city:parked-refilled` (`id`, `slot`, `position`, `parked`) when a fresh parked car replaces a stolen one.

Invariants a watchdog can check: every `crime:committed` is followed by exactly one `incident:resolved`; core events
arrive in the order above (some may be skipped, e.g. no `incident:reported` when nobody saw it → `abandoned`);
`resolved − committed` is under about 135 s (the watchdog `incident-timeout` is 150 s; a reported incident is abandoned 125 s after the report, an unreported one after 45 s); an incident with `incident:dispatched` has `unitIds.length ≥ 1`
and its units should produce `incident:unit-arrived` unless the outcome is `escaped` or `abandoned`.

## Behaviours

- **Carjack.** About 35 % of the time (`CRIMINAL.parkedShare`) the target is a parked, driverless car (see below).
  Otherwise it picks a stopped civilian car (speed ≤ `CARJACK_SPEED`, stopped at a light or in a queue, not the
  player's), holds it, and spawns a criminal on foot 6–9 m away (out of view when possible). The criminal walks to the
  driver's door and runs `traffic/carjack.js`: door opens, the driver is pulled out through the existing pedestrian
  `carjack` occupant flow (they are knocked down, flee, and become the main witness; a passenger flees too), the
  criminal takes the seat and drives off with `reckless` set (runs signals and stop signs) through normal traffic routing.
  The criminal's pace is rolled per incident in 1.04–1.20× the speed limit, so some outrun a unit. The car is marked
  `criminal`, so it is never density-culled.
- **Parked carjack** (`variant: 'parked'`). The target is one of the parked cars (`vehicles.parkedTargets()`: intact,
  stopped, upright, tyres intact, not the player's starting car, not in use). The criminal walks to the driver's door
  and runs the same `traffic/carjack.js` flow with `locked: true, occupied: false`: window smashed (`breakIn`; this
  is the NPC version, it does **not** emit `vehicle:break-in`, which would add heat to the player), door opens, seat
  taken. `crime:committed` fires when the glass breaks, `victimId` is `null`. Nobody is pulled out, so a witness or
  the car alarm (5–9 s later, `witnessId` `alarm-<incident>`) reports it. The parked car is then handed to traffic
  under the same id, model, paint and place (`vehicles.takeParked` + `traffic.spawn`), and drives off like any
  carjacked car.
- **Mugging.** Picks an ambient pedestrian, spawns a criminal 7–11 m away that approaches, holds the victim, strikes
  twice with `hitreact` (cause `melee`, which the wanted logic ignores), then flees on foot along the sidewalks.

Both reuse the life.js witness logic (`witnesses()` plus officers within 33 m with line of sight). The first valid
witness reports after their delay; with nobody left to report for 45 s the incident is `abandoned`.

### Parked cars come back

The city starts with ten parked cars at the first ten kerb spots (`parkedCars`: `slot`, `anchor`, `lane`); `PARKED_SLOT_POOL`
(24) lists those ten plus fourteen more spots at the same spacing for refills. A stolen car stays with traffic under its own
id, often standing near its slot after the arrest, so a refill may use any free spot, not only the one just emptied. `crime-world` refills: after a parked car is taken it waits one refill delay
(`PARKED_REFILL[tier].delay`, jittered 0.7–1.3×), then parks a fresh car (`vehicles.addParked`, id `aster-11`, `aster-12`, …,
never reused; weighted model and paint from the seeded refill generator) at a free slot. A slot qualifies when no car (parked or in traffic) stands
within 6.5 m of it (8.5 m for traffic), it is at least 30 m from the player and it is out of the camera view; otherwise the refill retries every 8 s.
Refilling stops once the tier's `max` carjackable parked cars exist again, so the population never grows past the cap.

| Tier | Population kept (max) | Mean delay |
|---|---|---|
| HIGH | 9 | 45 s |
| MEDIUM | 9 | 75 s |
| LOW | 7 | 120 s |
| MINIMAL | no refill (no ambient crime) | |

Cost: nothing while no parked car has been taken. After a take or a quick-load the crime tick compares a timer, and a refill
check reads the ten slots once per attempt.

**Quick-load.** The driving save now lists its parked set (`driving.parked`: id, slot, lane, paint), so the saved set no
longer has to be the original ten. On load, parked cars missing from the save are removed, saved ones that are gone (stolen,
or not yet refilled) are recreated at their slot with their model and paint, and a stolen car that is still on the road is
taken back from traffic and parked at its slot again. Saves without a parked set still assume the original ten. A refill that
happened after the save disappears with the load, and the refill timer is re-checked three seconds after the load.

## Police response

1. `reported`: dispatch from the shared pool via `traffic.dispatch`, preferring spawn lanes outside the view.
2. Units retarget every 1.2 s. Units are dispatched with lights and siren (`traffic.setPursuit`: pace 1.3× instead
   of 1.12×, and they run signals and stop signs), so they can close on a suspect that drives at 1.04–1.2×. The first
   unit heads for the suspect's *predicted* position 3 s ahead along its route (`traffic.predict`), the second one
   cuts in 8 s ahead; once a unit is engaged it follows the 3 s point. The dispatcher tracks the suspect exactly for
   40 s after the report (radio, cameras, witnesses count as contact); afterwards only while a unit has sight (≤ 55 m
   with line of sight).
3. Vehicle suspect: two units within 24 m box it (≥ 2.4 s, counted double), or a single unit within 12 m performs a PIT, or a single unit within 24 m
   does when the suspect is wedged in traffic (≤ 2.5 m/s)
   (≥ 2.4 s). The suspect car is halted, an officer gets out (a reserved pedestrian rig) and walks up. At 2 m the
   suspect surrenders (62 %) → `arrested`, or bails out and runs (then the foot chase below applies).

   **Physical stops** (HIGH and MEDIUM, `CRIME_QUALITY.physicalStops`): where the suspect and a unit have physics bodies (within
   the traffic physics range of the observer) the stop is a real manoeuvre instead of the timer. One unit PITs: it runs up
   beside the suspect's rear quarter, lines up (nose just past the rear bumper), commits at ~3 m/s over the suspect's speed and
   the nose meets the flank at the rear wheel arch so the tail swings round. Two units box: the front unit passes, cuts in
   ~6 m ahead and brakes, the rear unit follows ~5.6 m behind and closes up. The first `vehicle:impact` between a unit and the
   suspect starts a 0.7 s push, scrapes both cars (`cause: 'pit'`, light and by mass: the lighter car loses more), and the
   stop completes (`suspect-stopped`, `method` `pit`/`box`) when the car has been turned or the cars are boxed in. A manoeuvre that
   has not succeeded after 16 s (`physicalSeconds`), a suspect that is slower than 1.2 m/s, or a lost body, hands the stop back
   to the logical state machine above, which is also the only path on LOW/MINIMAL. A heavy suspect (≥ 3000 kg, the Tolvan box
   truck) is never PIT-ed by a single unit: it needs two units to box it (or the state machine's roadblock path).
   A lone unit waits `boxWaitSeconds` (5 s) for a second one before it commits to a PIT.
4. Foot suspect: officers deploy from units within 34 m and run at 4.3 m/s. A suspect runs for 14–22 s then gives up
   and cowers; a police car within 3 m also ends the chase → `arrested`.
5. `escaped`: no unit has had sight (or the dispatcher's tracking) for 34 s, or the suspect is more than 175 m from the
   player and has been out of sight for 12 s. Distance alone never ends it. A chase still going 125 s after the report
   is called off as `escaped`. `suspect-killed`: the suspect actor is dead (any cause: shot, run over, explosion,
   melee; the world remembers it even after the rig is recycled) or the suspect car was destroyed, in any open state
   including before the report and during the approach after the crime. `abandoned`: unreported, the suspect car
   vanished (despawned, stolen by the player), or the incident is older than 125 s since the report without a pursuit.
   A suspect car that is shot out or on fire is **not** abandoned: see *Disabled suspect car*.
6. Cleanup (`endIncident`): arrested suspects and officers walk to the unit and vanish, or vanish at once when unseen;
   the stolen car is parked or removed; units stand down by driving off, removed once unseen.

### Disabled suspect car

A tyre shot, flat or rim (`vehicle:tire-punctured/-flat/-rim`) or an engine fire on the suspect car goes to
`crimeWorld.disable` before the generic damaged-car handling. The car brakes to a stop in place (`traffic.halt`) and,
once it is below 3.5 m/s or 2.5 s have passed, the suspect bails out (`bailOut`, scripted rig, runs from the nearest
unit), `incident:foot-chase` (`reason: 'disabled'`) is emitted and the normal foot chase applies (officers deploy,
`arrested` or the suspect gives up). The empty car is parked after 3.5 s. No second driver steps out of the abandoned
car (`vehicle:abandoned` ignores cars driven off by a criminal). Without a free rig the stranded car counts as halted
and the arrest goes on as for a boxed car.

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
ejectDriver(carId, from) → { id } | null, car(id) → { position, speed, alive, physical?, heavy? } | null, holdCar, openDoor, takeCar,
haltCar, routeCar(id, { awayFrom, rng }), startManeuver?(kind, suspectId, unitIds) → boolean, maneuverState?(suspectId) →
{ kind, state: 'active' | 'success' | 'failed' } | null, endManeuver?(suspectId), bailOut(carId, { from }) → id | null,
dispatchUnit(target, { avoid }) → id | null, unit(id), retargetUnit, deployOfficer(unitId, goal, speed) → id | null,
releaseUnit(id, { reason }), witnesses(position, exclude), reportWitness(id, until), validWitness(id),
endIncident(snapshot, info)`.

The game adapter uses only existing spawn and control APIs plus small additive hooks: `traffic.halt`,
`traffic.setCriminal`, `traffic.dispatch(…, { avoid })`, `vehicles.setTrafficPart`, and `pedestrians.crime.*`
(scripted criminal and officer actors from the existing reserved/recyclable rig pool; no new rigs are created).

## Known gaps

- Rig-limited: with every rig busy, a criminal cannot spawn (the start retries after 7 s), an officer falls back to
  the unit-alongside arrest, and a victim may be missing (`victimId: null`).
- Parked targets are kerb cars; they are refilled over time (see *Parked cars come back*), but only at
  the 24 pool spots, one car per refill. An incident in flight when a quick-load restores its car loses the car and ends
  `abandoned` (`suspect-gone`).
- Physical PIT and boxing only run where both cars have physics bodies (traffic attaches them within 60 m of the observer, at most
  5/3/2/0 per tier); further away, on LOW/MINIMAL, or after a failed attempt the stop is the logical state machine. Contacts
  are lighter than the physics' own damage knee, so the stop's damage is applied explicitly (`vehicles.damageBodies`).
- Pedestrian scripted walking is straight-line with a wall raycast; a criminal stuck for > 3 s cancels the approach.
- Money, wallet loss and mugging loot are not modelled yet (P11).
