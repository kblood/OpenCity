# B10 notes: businesses and services

The function layer behind every shop, restaurant, pump and bank. The kit is standalone and engine-agnostic: GameSystems
`extensions/business` (API in GameSystems `docs/business_system.md`, commits c01627c, b3162dc on `main`). OpenCity carries a thin adapter,
`src/game/business/`, and the vendored copy in `src/vendor/extensions/business/`.

## Who owns what

| | owner |
|---|---|
| shells, interiors, the slot contract `gamesystems.business-slot.v1` | B9 ([B9_BUILDINGS_PLAN.md](B9_BUILDINGS_PLAN.md) §6) |
| inventory, prices, transactions, hours, staff, customer flow, robbery, fuel, banking, vitals from food, saved state | **B10** (the kit) |
| clothing and barber UI | C12; gun store W2; mod shop: the vehicle lanes. They register with `registerType` and reuse hours, prices and transactions |

## OpenCity adapter (`src/game/business/`)

| file | job |
|---|---|
| `index.js` | `createCityBusinesses(...)`: builds the kit, registers slots (`buildings.businesses()` when B9's adapter exists, else the provisional lots), staff figures, open/closed lamps, door shutters (a physics body while shut), charred pump stubs, host events (shots, fires, blasts, quick-load), customers, prompts, keys |
| `lots.js` | **provisional** business lots until B9's shells land: 11 lots in downtown blocks (gas station with four pumps, wash bay and ATM; burger drive-thru; diner; bank; pharmacy; liquor; pawn; convenience; grocery; electronics; pizza). Box shells as city `structures`, so they render, collide and stream with the tiles. Each lot emits a conformant slot |
| `staff.js` | box people behind the counters (idle, serving, hands up, cowering, running off) |
| `signs.js` | every sign in one canvas atlas and one merged mesh |
| `ui.js` | shop, bank/ATM, pawn and drive-thru dialogs (`.shop-dialog.biz-dialog`), stamina bar, buff chips, fuel line, the `.biz-prompt` line |

Other OpenCity changes: `economy/model.js` (`DISTRICT_PRICE`, `wallet.attach(name, component)` so business state rides in the wallet
snapshot; old saves restore business defaults), `combat/index.js` (`worldBlast`, `worldFire` for pump explosions), `vehicles/index.js`
(`vehicles.fuel` state/refill/blocked over the real fuel component), `input.js` (`setSprintGate` so stamina limits sprinting without
editing `player.js`), `vendor-capabilities.js` (the `business` API list, checked at startup), `main.js` wiring.

## Keys

| key | where | does |
|---|---|---|
| J (the shop key) | counter, pawn, bank desk, ATM | opens the dialog |
| J | in a car at the order board / at the window | place an order / collect it |
| J | at a pump with the flap open | start fuelling, J again to stop (the car must be off and stopped, flap opened with E) |
| H | on foot | eat the best food in the bag |
| U | during a stick-up | rush the clerk (smaller payout) |

The shop's J is handled before the transit and activities lanes, so a bus stop next to a gas station does not swallow it.

## What happens

- **Food** restores health and stamina and can add a timed buff (well fed, second wind). It is carried in the bag and survives a save.
- **Prices** are base x type x district x night surcharge, whole dollars. Convenience and gas stay open 24 h, other shops keep hours; a shut shop
  shows a red lamp, a shutter in the door and "closed (07:00-23:00)" on the doorstep.
- **Fuel** goes into the real vehicle fuel component, paid by the litre. Pumps can be shot: a leak, then fire, then an explosion that damages
  what stands near; the pump is left as a charred stub.
- **Banking**: wallet cash and bank balance are separate. Death and arrest take wallet cash only (the economy already spends the wallet).
- **Robbery** reuses the holdup rules: aim at the clerk, the till fills, the alarm goes at once, a report to the police reaches the wanted system
  1.4 s later, the clerk runs, the shop is shut for a cooldown and refills on reopening.
- **Customers** are scripted pedestrians within a tier budget (MINIMAL 2, LOW 4, MEDIUM 8, HIGH 12 bodies); beyond it, or on lots with a car lane,
  they are abstract (the queue still moves). Tiers change budgets, never outcomes.
- **Barks**: V2 voice packs have no shop lines, so staff speak as captions (the V2 caption view, no recorded audio). The kit's
  `BUSINESS_BARK_CATEGORIES` are ready to merge into the V2 scheduler once voice lines exist.

## Verification

`scripts/b10-business-smoke.mjs` (real keys in a real GPU browser, setup uses teleports and cash grants only), evidence in
`test-results/b10-business/` (see the report below for the run that counts). Unit tests: `tests/business.test.js` (lot slots conform to
the contract, reserving lots is idempotent, wallet attach round trip, vendor capability list) and the kit's 28 tests in GameSystems.

RESULTS_PLACEHOLDER

## Known limits

- **Provisional shells.** B9's `buildings.businesses()` adapter has not landed; the layer prefers it as soon as it exists. Until then the box
  lots stand in downtown blocks, with no interiors beyond counters and shelves. The 6x6 core test map has no tiles, so it has no businesses.
- **Stamina** is gated through `input.setSprintGate`, not inside `player.js` (another lane owns it).
- **No voice lines** for staff; captions only.
- **Thermal layer** is not driven directly: a pump blast goes through combat's own burst, which is what reaches the thermal system.
- **Transit shares J.** Near a bus stop the transit lane still answers J when the player is not at a counter, pump or ATM.
- **Vendor lock.** `npm run sync` writes `vendor.lock.json` only from a clean GameSystems main; other lanes' unpushed or dirty files can refuse it.
- **Customers do not path through the door gap with real shoppers on car-lane lots** (they stay abstract there by design).
