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
| `storefront.js` | data-only dressing of one shop unit: facade (window glass, frames, door, mat, awning, parapet, blade sign), painted walls and ceiling, light strips, counter with till and price board, shelving, islands, fridges, rack goods, seats and tables, per-type specials (pawn bars and guitars, bank queue posts and vault, diner menu board, gun-store pegboards, clothing racks and mirror, barber chairs and pole) |
| `decor.js` | merges a unit's decor boxes into 1-3 meshes per detail level (solid / glow / glass); tiers show levels 0 (MINIMAL: facade, walls, counter) up to 3 (HIGH: clutter, price tags); far units are culled by distance; glow brightens and windows light up after dark |
| `plaza.js` | the plaza storefronts that replace the four early kiosks (below) plus ATM booths |
| `staff.js` | box people behind the counters (idle, serving, hands up, cowering, running off) |
| `signs.js` | every sign in one canvas atlas and one merged mesh |
| `ui.js` | shop, bank/ATM, pawn and drive-thru dialogs (`.shop-dialog.biz-dialog`), stamina bar, buff chips, fuel line, the `.biz-prompt` line |

Other OpenCity changes: `economy/model.js` (`DISTRICT_PRICE`, `wallet.attach(name, component)` so business state rides in the wallet
snapshot; old saves restore business defaults), `combat/index.js` (`worldBlast`, `worldFire` for pump explosions), `vehicles/index.js`
(`vehicles.fuel` state/refill/blocked over the real fuel component), `input.js` (`setSprintGate` so stamina limits sprinting without
editing `player.js`), `vendor-capabilities.js` (the `business` API list, checked at startup), `main.js` wiring.

## Storefronts and the plaza kiosks

Every lot and the plaza shops are dressed by `storefront.js` + `decor.js`. Solid furniture (counter, shelves, islands, fridges, tables, window glass colliders) are
city `structures`, so they collide and stream with the tile; the rest is merged decor. One shared night glow, no per-unit lights.

The early plaza kiosks (Wren Corner Market, Latch & Lead armory, Thread & Tack outfitter, Brass Comb Barbers, 51b0606 / C16) are replaced by walk-in shops
built around the same origins, so the economy logic keeps working unchanged: the market and armory counters sit where the old hit boxes expect them,
the C16 fitting spots and walk-in rectangles are inside the new rooms and free of solid boxes (a unit test checks this), the clerk and alarm beacon are
the economy's own. The contract with the economy code is `city.replacedKiosks`, a Set of `'store' | 'armory' | 'outfitter' | 'barber'`; economy
`index.js`, `storefronts.js` and `locations.js` (`shopCollisionLayout`) skip a kiosk's old boxes, shelves and sign when its id is in the set. Anyone
(B9's shells) that replaces a kiosk sets the same id. The ATMs stay the economy's; the plaza gets a booth (back, side walls, lit roof) around each.
On the 6x6 core test map (no tiles) the set is not created and the old kiosks stay.

Before and after, same camera: `scripts/b10-plaza-shots.mjs`, images in `test-results/b10-business/plaza/{before,after}/<tier>-<view>.png`.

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

### Results (2026-12-05)

Real keys in a real GPU browser (Chrome on an RTX 3080 Ti through the shared build lock), run once per tier with `scripts/b10-business-smoke.mjs`
(two groups per tier: p1 = shop/eat/ATM/pump/drive-thru/closed-night, p2 = pump shot to wreck, robbery with police, quick-save round trip).
All eight groups (MEDIUM, LOW, MINIMAL, HIGH x p1, p2) exited 0 with `passed: true` and no page errors from this lane.

| Check | MINIMAL | LOW | MEDIUM | HIGH |
|---|---|---|---|---|
| walk in the corner-store door, J buys a sandwich, H eats it, health rises | pass | pass | pass | pass |
| ATM with J: deposit $150, withdraw $40, cash and bank move exactly that | pass | pass | pass | pass |
| fuel pump: E opens the flap, J fuels, charged per litre | pass | pass | pass | pass |
| drive-thru from a car (menu, order, window, collect) | pass | pass | pass | pass |
| 02:00: the grocer is closed (07:00-23:00), the shutter holds the player out; the 24 h corner store stays open | pass | pass | pass | pass |
| pump shot with a pistol: leak, fire, charred wreck | pass | pass | pass | pass |
| robbery at the clerk: bag, alarm, stars, store shut for cooldown | pass | pass | pass | pass |
| quick-save, change cash, quick-load: cash, bank, food bag restored | pass | pass | pass | pass |

Evidence (gitignored, on the author's machine): `test-results/b10-business/<tier>/*.png` and `report-p1.json` / `report-p2.json`.
Plaza before/after from the same camera: `test-results/b10-business/plaza/{before,after}/<tier>-<view>.png` (4 tiers x 16 views;
`scripts/b10-plaza-shots.mjs`). Unit tests: 342/342 on the rebased tree; `npm run build` clean.

Commits: OpenCity 169e78d (adapter and lots), 38f8ac3 (food, pumps, drive-thru, robbery wiring), ef79f61 (storefronts and plaza interiors);
GameSystems `extensions/business` c01627c, b3162dc, db0e874.

## Known limits

- **Interim shells.** B9's `buildings.businesses()` adapter has not landed; the layer prefers it as soon as it exists. Until then the lots stand in
  downtown blocks as walled shops dressed by `storefront.js` (walk-in, one room, no upper floors). The 6x6 core test map has no tiles, so it has no businesses.
- **Night lighting** is one shared glow level and lit window glass; a closed shop's windows stay as lit as an open one's (the red lamp and shutter show it is closed).
- **Stamina** is gated through `input.setSprintGate`, not inside `player.js` (another lane owns it).
- **No voice lines** for staff; captions only.
- **Thermal layer** is not driven directly: a pump blast goes through combat's own burst, which is what reaches the thermal system.
- **Transit shares J.** Near a bus stop the transit lane still answers J when the player is not at a counter, pump or ATM.
- **Vendor lock.** `npm run sync` writes `vendor.lock.json` only from a clean GameSystems main; other lanes' unpushed or dirty files can refuse it.
- **Customers do not path through the door gap with real shoppers on car-lane lots** (they stay abstract there by design).
