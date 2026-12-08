# OpenCity: samlet gennemgang af plan og forbedringer (2026-12-09)

Fire delreviews (plan, ydelse, udseende, gameplay) af `origin/master` a400de7d er her samlet og afstemt af Fable 5.2. Intet er kørt; alt bygger på kode, dokumenter, benches og skærmbilleder i `docs/evidence`.

- **Efterprøvet af mig:** heap-tallene pr. tier, gatingen i `src/game/main.js`, kodelinjerne for lys, himmel og underlag, rig-indlæsningen i `avatar.js` og fire skærmbilleder.
- **Ikke efterprøvet:** antallet af rigs og MiB-regnestykket, smoke-optællingen og lane-branches.
- Stier med `extensions/` ligger i GameSystems (pin 73243e5). `E/` betyder `docs/evidence/`. Effort er lane-tid på væguret.

## 1. Kort konklusion

- **Ret hukommelsen først.** De 3–5 GB kommer efter alt at dømme fra 22 figur-rigs og ikke fra byen. To små ændringer (ca. 2 dage) fjerner sandsynligvis 2–3 GB.
- **Gør master til at stole på.** Omkring 25 smokes er røde, og ingen gate måler hukommelse, draw calls eller andre tiers end MEDIUM. Lav én smoke-tavle og én budget-gate, før flere features lander.
- **Flyt alt nyt til den rigtige by, og luk hullet i den.** `?world=real` har hverken missioner eller aktiviteter. Gameplay-porten skal være en betingelse for R7-9.
- **Brug to dage på lys, himmel og environment map.** Det ændrer hvert skærmbillede på alle tiers og er forudsætningen for at bedømme bil og lak. Stop skyline-runderne ved 3,5.
- **Giv spillet et loop.** "Huslejen forfalder" og en pristabel med kurve giver de første 20 minutter et formål. Derefter: en by, der husker spilleren.

## 2. Forbedringer til planen

**Sporing**
- **Genopbyg `docs/GOALS.md`.** Seneste commit er fra 12-06, og filen har ingen rækker for R7-1…9, R4-1…5, L1, bus, sig-1 eller smoke-fix. Én række pr. kørende lane, loop-loggen flyttes til `docs/log/`, og en lane merges ikke uden opdateret række. Grund: det største arbejde i repoet er i dag kun beskrevet i evidence-README'er.
- **Tilføj R7 til `docs/milestones/0.4.md`.** `docs/research/R7_CITY_SCALE.md` §5 lægger R7 i 0.4, men listen nævner kun R4.

**Milestones**
- **0.2:** tag den, som den er. Master er 292 commits foran, og playtestens hovedkritik (små bygninger, for mange veje) er netop det, R7 erstatter.
- **0.3:** luk den med kun stabilisering: mem-1, smoke-board og gate-1. Sæt flueben ved B9-1/2 og flyt B9-3…9 til 0.4, fordi de afhænger af R7-3 og R7-6. V1 og M1-E flyttes ud.
- **0.4 bliver "den rigtige by som standard":** paritet og cutover, R4-3, R4-5, lys, himmel, underlag og det første loop.
- **Ny 0.5 "byen husker":** gameplay med hukommelse, gadeinventar, R4-2 og R4-4.
- **Exit-kriterier:** hver milestone får 5–8 stykker, for eksempel smoke-tavlen grøn, budgetter overholdt og 20 minutters spil uden fixtures på alle fire tiers. I dag er milestone-filerne kun "nyt i denne version"-lister.

**Afgjort (milestone-placering):** gameplay-, ydelses- og udseende-reviewet lagde tilsammen 18 punkter i 0.3, mens plan-reviewet ville lukke 0.3. Jeg følger plan-reviewet. Det, der bygges på legacy-byen, skal laves om efter cutover, så nye features hører til i 0.4 og bygges på `city.anchors`.

**R7 og legacy**
- **Ny lane r7-9a "paritet" før R7-9.** `src/game/main.js:892` og `:900` springer missioner og aktiviteter over i den rigtige by, og R7-9 har ingen indholdsport i sit scope. Uden r7-9a udkommer 0.4 med en større by og mindre at lave.
- **Distriktsnavne ser ikke ud til at være portet.** Alle fire skærmbilleder, jeg åbnede fra den rigtige by, viser "Mallowmere Park" uanset position.
- **Frys features i legacy;** kun rettelser. Vælg en cutover-dato, og slet legacy én milestone senere.
- **Afgjort (sig-1 og bus-2):** plan-reviewet ville fryse dem som legacy-arbejde, mens gameplay-reviewet efterlyser netop aktuerede signaler. Hold-målingerne (45–71 % af tiden under 1 m/s, `E/r7-7a-2/README.md`) er fra den rigtige by. Begge lanes fortsætter derfor, men accepteres kun i `?world=real`.

**Review-sløjfer**
- **Højst tre blind-runder.** Derefter accepterer ejeren, sænker baren eller skifter metode. Skyline har fået 2,85 → 3,33 → 3,50 → 3,49 mod 3,8. Lad r4-1c lande sin runde, accepter 3,5, og fjern R4-1 som betingelse for R7-9.
- **Indfør et blind-review i gadehøjde.** Skyline-rubrikken udelukker nærfeltet (`E/r4-1/RUBRIC.md`), og det er dér, spillet ser ufærdigt ud.

**Skær**
- Parkér Solvarra-staten (138 km², GOALS linje 127), C4, C5, C6, C10 og bredden i B9, til 1,22 km-byen er standard, holder budgettet og har 45 minutters indhold.
- R4-2 og R4-4 til 0.5. Fjern trafik og fjerne menneskemængder er finpudsning på afstand, mens nærfeltet mangler underlag og lys.

**Salg**
- **Ny lane ship-1.** `tools/asset-licences.mjs` tjekker kun `public/assets` og `public/audio` og blokerer intet. Alt, spilleren ser (biler, figurer, våben, facader), er vendor-indhold uden licenstjek.
- Koden er MIT med CC0-assets, så enhver må genudgive hele spillet. Det skal afgøres skriftligt, hvad der faktisk sælges.

**Spillerens bil**
- **Afgjort:** plan-reviewet ville vælge retning i denne uge; udseende-reviewet ville vente på environment map. Jeg følger udseende-reviewet, fordi enhver bil ser mat ud uden `scene.environment`, også en ny. Land look-1, se `p1_sedan` i spillet, beslut så, og saml M1-E og A3e-R i én lane.

## 3. Ydelse

**Diagnose.** `usedJSHeapSize` er 2,8–3,3 GB på alle fire tiers og i begge verdener (`E/r7-6/bench/r76-all-tiers.json`), mens V8-heapen er ca. 50 MiB. Forbruget følger altså hverken tier eller by. Det passer med ydelses-reviewets forklaring:
- Hver rig laver sin egen `GLTFLoader` og parser `base_body.glb` forfra (`extensions/character-cc/avatar.js:49,74`).
- Hvert mesh bærer 92 morph targets, som three.js lægger i en float-tekstur og beholder en CPU-kopi af.
- Det er en udledning, som skal bekræftes med én kørsel.

**Afgjort (hukommelse):** plan-reviewet foreslog en bred MEM-lane på 3–5 dage til at finde årsagen. Jeg følger ydelses-reviewets hypotese: bekræft på 2–3 timer, ret på ca. 2 dage. Den brede lane bliver kun nødvendig, hvis kørslen afkræfter.

**Afgjort (forlad browseren?):** plan-reviewet mente, at grænserne i `docs/research/R4_CITY_STREAMING.md` §4.5 (over 450 draw calls, over 2 GB arbejdssæt) ser overskredne ud.
- Draw calls er kun overskredet i legacy: 759 på HIGH mod 219–284 i den rigtige by.
- Hukommelsen er overskredet, men af duplikerede rigs og ikke af indhold.
- Bliv i browseren, og skriv status ind i GOALS.

| # | Ændring | Fil | Mekanisme | Forventet gevinst | Effort |
|---|---|---|---|---|---|
| 1 | **Bekræft og gate hukommelsen** | bench- og smoke-gates | T6A-gaten læser kun V8-heap. Kør én gang uden rigs; sæt loft på `usedJSHeapSize` og `renderer.info.memory.textures` | Stopper gentagelser; en 3× overskridelse gik ubemærket igennem | 2–3 t |
| 2 | **Bag slider-morphs ind i NPC-geometrien** | `extensions/character-cc/avatar.js`; metoden findes i `extensions/lod/simplify.js:117-130` | Ingen spilkode animerer morphs. Behold levende morphs kun på spilleren | ca. −1,5 GiB RAM og −1,5 GiB VRAM; ingen upload-hak | 0,5–1 dag |
| 3 | **Parse hver avatar-GLB én gang** | `avatar.js`, `clothing.js:45`, `lifecycle.js` | `SkeletonUtils.clone`; materialer klones kun for farve. Kræver ref-tælling i ressource-ejeren | 527 → ca. 60 teksturer, yderligere ca. −1 GB | 1–1,5 dag |
| 4 | **Saml hver rig til 2–3 skinned draws** | character-cc; `docs/L1_LOD_NOTES.md` | I dag 103 skinned meshes for 8 nære personer. Kræver #2 | ca. 100 → 25 draws; 1,5–3 ms CPU på HIGH/MEDIUM | 2 dage |
| 5 | **Dirty flag på batchede biler** | `extensions/vehicle-render/batches.js:246-345` | Hver parkeret bil skubber alle dele i arrays hver frame og får en 16-float matrix læst tilbage | 1–2 ms på HIGH/MEDIUM | 1–2 dage |
| 6 | **Meshopt og kvantisering** | `tools/lod`, `setMeshoptDecoder` | Bil-GLB'er er 74 MB float32 | 74 → 12–15 MB; halv vertex-hukommelse | 1,5 dag |
| 7 | **Boot-rækkefølge** | `src/game/main.js:771-941` | Jolt som streamet `.wasm` i stedet for 3,6 MB base64; player, combat og life hentes parallelt | Boot er 28–90 s i dag | 1 dag |
| 8 | **Facade-shader** | `extensions/facades/shader.js` | 48 KB program med `texture()` i grene; ét link på 9–16 s på D3D11 | Link under 2 s | 1 dag |
| 9 | **Tidsbudget for tile-stream** | `src/game/city/tile-stream.js:55-61` | Ingen ms-grænse; alle ventende tiles indlæses synkront efter et spring | Færre hak ved fart og teleport | 1 dag oven på r4-5 |
| 10 | **Scratch-objekter** | `src/systems/traffic/index.js:199,580,653`, `src/game/combat/pedestrians.js:955-993` | Spread, sort og nye arrays hvert tick | p95 og p99, ikke p50 | 0,5 dag |
| 11 | **KTX2** | hook findes: `loadFacadeAtlas({ decode })` | Transkodning i en worker | ca. 300 → 60 MiB VRAM efter #3 | 1,5 dag |

**Ikke nu**
- GPU-skinned crowd: det er R4-4 og hører til 0.5.
- WebGPU og simulation i en worker: framen er bundet af scene-grafen på CPU'en, og ca. 35 `onBeforeCompile`-hooks skulle portes.

## 4. Udseende

Spillet ligner en ryddelig prototype og ikke en realistisk by. Skala, facader, fjern skyline og vand er foran resten. Det, der holder billedet tilbage, er billigt at rette, og intet af det ligger i en kørende lane.

| # | Forbedring | Tiers | Bevis | Effort |
|---|---|---|---|---|
| 1 | **Lysbalance.** Hemisphere er 2,15 mod sol 2,5 (`src/game/main.js:138-140`), så skyggesider er næsten lige så lyse som solsider. Sæt ca. 1,0 mod 3,5–4, og ca. 0,2 om natten. Kun konstanter | alle | `E/r7-6b/high-street/high-day-high-street-left.jpg` | 2–3 t |
| 2 | **Himmelkuppel.** I dag er himlen én farve (`main.js:103`). Gradient, solskive, måne, stjerner og ét skylag styret af `cloudCover` | alle; MINIMAL kun gradient | `E/r7-7b-2/shots/high-day-downtown-walk.jpg`, `high-night-quay-night.jpg` | 5–7 t |
| 3 | **Environment map fra himlen.** `scene.environment` sættes kun i `workbench-preview.js`, så lak, krom og glas har intet at spejle. PMREM, som genbages ved skift i time eller vejr | LOW+; statisk på MINIMAL | `E/l1/player-car/fixed-high-drive.jpg`, `E/c15/storm-high.jpg` | 5–8 t |
| 4 | **Underlag.** Asfalt, fortov, græs og sand er ensfarvede flader (`src/game/city/view.js:268-271`) og fylder 40–70 % af billedet. CC0-teksturer med world-space UV og makro-variation | albedo alle; normal og roughness LOW+ | `E/r7-7b-2/shots/high-day-suburb-walk.jpg`, `high-day-beach-start.jpg` | 8–10 t |
| 5 | **Bagt forankring.** Vertex-AO ved væg mod jord, AO-decal under biler og props. Ingen runtime-pris | alle | `E/bus-1/shots/high-day-2-side-10m.jpg` | 5–7 t |
| 6 | **Natpas.** Glød-sprites på lamper, lygter og skilte; lys-decals foran butikker; variation i vinduer | sprites alle; bloom MEDIUM+ | `E/r7-6b/high-street/high-night-high-street-left.jpg`, `E/r4-1b/real-high-waterfront-night.jpg` | 7–9 t |
| 7 | **Gadeinventar og tæthed.** Lamper, læskure og skraldespande er primitiver, og der er 20–60 m bar belægning. CC0-modeller, portet upstream til props-kittet | alle; tæthed pr. tier | `E/bus-1/shots/high-day-1-stop-chase.jpg`, `E/r7-6/high/day-plaza.jpg` | 12–16 t, 2 lanes |
| 8 | **Træ-LOD.** Træer bliver bladløse stubbe efter ca. 100 m på HIGH og blokkede impostors på MEDIUM | alle | `E/r7-7b-2/shots/high-day-midrise-walk.jpg`, `E/r7-8b/gate/real-bus-riding.png` | 6–8 t |
| 9 | **Snavs og vejdecals.** Oliepletter, lapper, revner, riste | MEDIUM+; få på LOW | — | 5–6 t |
| 10 | **Farvegrade** i output-shaderen, uden ekstra pass | alle | — | 3–4 t |
| 11 | **Interiører og butiksfacader.** Varer er farveblokke, og skiltebånd er tomme | alle; parallax MEDIUM+ | `E/r7-6/high/day-store-inside.jpg` | 10–12 t, senere |

**Afgjort (HIGH-effekter mod ydelse):** udseende-reviewet foreslår SSAO, bloom og clear coat; l1-perf2 er stadig 23–43 % bagud. Bagte og analytiske løsninger kommer først. Skærmrums-pass tilføjes først, når gate-1 viser, at HIGH holder budgettet. HIGH skal i stedet blive rigere gennem materialer, for i dag er MINIMAL og HIGH næsten samme billede.

**Afgjort (træ-LOD):** udseende-reviewet vil skubbe skiftet længere ud; ydelses-reviewet viser, at draw calls og ikke trekanter er det dyre. Bladkort i LOD1 er derfor i orden, men lanen accepteres kun, hvis antallet af draw calls ikke stiger.

**Afgjort (7 FPS på MINIMAL):** `E/r7-7b-2/shots/minimal-day-downtown-walk.jpg` viser 7 FPS, men benchen måler p50 16,7 ms og p95 16,8 ms på MINIMAL i den rigtige by. Det er en optagefejl; optagescriptet bør vente på stabile frames.

**Tagbilledet** `E/r4-1b/real-high-high-day.jpg` har en god horisont, men den nære by er hvide kasser på en bleg flade. Det taler for #4 frem for mere dis.

## 5. Gameplay og koncept

**Forbedringer, bedste først**
1. **Gameplay-porten som betingelse for R7-9** (r7-9a). **Afgjort:** plan-reviewet anslog 3–4 dage, gameplay-reviewet 1–2. Jeg sætter 2–3 dage på to lanes, fordi save-stempel og distriktsnavne er med.
2. **Bekræft, at bilen tegnes på alle tiers.** `E/r7-7a-2/shots/medium-day-downtown-drive.png` viser spilleren siddende på vejen ved 38 km/t uden bil på MEDIUM; README'en nævner kun LOW og MINIMAL. **Afgjort:** gameplay-reviewet har ret. Billedet er fra build 121092f, og L1 har siden landet en rettelse, så kør `scripts/l1-player-car-smoke.mjs` i `?world=real` på alle tiers.
3. **Huslejen forfalder.** Spilleren vågner på motellet med én nat betalt. Telefonen tilbyder tre veje til huslejen: en lovlig vagt, kurérjobbet eller et røveri. Daglige udgifter bliver loopets ur.
4. **Pristabel med kurve.** I dag starter man med $350, alle våben koster $15–900, en bil $240, og næste køb er en lock-up til $7.500, cirka 140 taxiture væk. Pris biler efter klasse, og læg udgifter mellem $1.000 og $6.000 (forsikring, impound). Mål: 20–40 minutters spil pr. trin.
5. **Arrest og død skal koste.** I dag $75 og $150, og våbnene beholdes. Konfiskér våben, impound bilen, og lad bøder vokse med straffeattesten.
6. **Feel og onboarding.** Skyd med én hånd fra førersædet, animér ekspedienten i røveriet, saml handlinger på én kontekst-tast, og lad de otte tips forklare telefon, penge og mål.
7. **Karrierer af vagter.** Arbejdsgiver, 3–5 trin, vagtplan, uniform og ét gode pr. job. En busvagt er i dag seks stop, og paramediciner-niveauet nulstilles efter vagten.
8. **Grunde til at udforske.** Stedbundne fund i stedet for samleobjekter: gyder på kortet, linjer låst op ved at køre med, distriktets egne herreløse dyr.

**Større idéer.** Rammen er et *dobbeltliv i en by, der husker*: et dagjob med vagtplan og et natarbejde, hvor kunsten er at styre, hvem der har set hvad. De fleste dele findes; det, der mangler, er hukommelse. Nulstillingen i dag: heat køles til nul, folk glemmer spilleren efter 180 s, og en røvet butik fyldes op igen.

- **Vidner beskriver personen.** Anmeldelser bærer jakkefarve, hår og hat. Tøjskift eller en klipning forkorter eftersøgningen, ligesom omlakering gør for bilen. Genbruger B7, C16 og V2.
- **Omdømme pr. distrikt.** To gemte tal: lovligt omdømme og hængende berygtethed. De styrer jobtrin, priser, betjening og politiets opmærksomhed, så kriminalitet ét sted betyder arbejde et andet.
- **Butikker og stamgæster husker.** En røvet ekspedient genkender spilleren, lukker skodderne eller bevæbner sig; en fast kunde får rabat. Dertil 20–40 navngivne stamgæster med hjem, job og tidsplan.
- **Hændelses-instruktør.** Hændelser fra ambient crime, dispatch og transit bliver til tilbud: aflevér en stjålen pung, hent en stjålet bil, tip politiet, kør et offer på hospitalet. I dag bemærker ingen, at spilleren jagter en røver.
- **Byens nyheder på telefonen** (min tilføjelse). Næste morgen står gårsdagen som korte notitser: "Mand i orange jakke røvede kiosk i Mallowmere". Det gør byens hukommelse synlig og fortæller spilleren, hvilket signalement der er i omløb. Det læser de samme hændelser som instruktøren.

Senere: ej en butik og kør selv varerne med lastbil mellem distrikter med prisforskel.

## 6. Forslag til nye lanes

| Lane | Titel | Mål | Acceptkriterier | Milestone | Effort |
|---|---|---|---|---|---|
| plan-1 | Genopbyg tracker | GOALS og milestone-lister afspejler det, der faktisk kører | Række for hver kørende lane; R7 i `0.4.md`; loop-log i `docs/log/`; 5–8 exit-kriterier pr. milestone | 0.3 | 0,5 dag |
| mem-1 | Rig-hukommelse | Fjern duplikeret rig-data | Kørsel uden rigs bekræfter årsagen; renderer-top ≤ 2 GB på MEDIUM, derefter W0-budget (JS heap HIGH ≤ 1 GB, MINIMAL ≤ 600 MB); garderobe og spillerens sliders virker på alle fire tiers | 0.3 | 2–3 dage |
| gate-1 | Budget-gate | Regressioner i draws, p95 og hukommelse stopper et merge | Farm-gaten måler pr. tier mod forrige master; `npm run gate` dækker MINIMAL til HIGH; §4.5-status står i GOALS | 0.3 | 2 dage |
| smoke-board | Smoke-tavle | Ingen røde smokes uden ejer | Genereret `docs/SMOKES.md` (smoke × verden × tier); hver rød er rettet, i karantæne med ejer eller slettet; c1-missions i real er afklaret, da `main.js:892` slår missioner fra | 0.3 | 2 dage plus smoke-fix |
| look-0 | Blind-review i gadehøjde | Et tal for nærfeltet | Rubrik og baseline på alle fire tiers, dag og nat, før look-1 lander | 0.4 | 0,5 dag |
| look-1 | Lys, himmel, environment map | Dybde i lyset og noget at spejle | Udseende #1–3; tydelig forskel på sol- og skyggeside; biler spejler himlen på LOW+; ingen p95-regression; bilbeslutning truffet bagefter | 0.4, start nu | 12–18 t |
| look-2 | Underlag og forankring | Jorden ligner materialer | Udseende #4–5 med CC0-kilder i licensrapporten; look-0 stiger med mindst 0,5; draws uændrede | 0.4 | 13–17 t |
| look-3 | Natpas | Mørke med lyspletter | Udseende #6; lamper og skilte gløder på alle tiers; bloom kun MEDIUM+ og kun med grøn gate-1 | 0.4 | 7–9 t |
| look-4 | Gadeinventar | Byen virker beboet i rigtig skala | Udseende #7; kit portet til GameSystems; tæthed pr. tier; ingen flade over 20 m uden inventar i downtown | 0.5 | 12–16 t, 2 lanes |
| r7-9a | Paritet i den rigtige by | Alt, der virker i legacy, virker i real | Tabel over system × verden; missioner, C7 og redningsjobs på `city.anchors`; distriktsnavne, ATM, drive-thru, t2-parked; save world stamp og relocation table | 0.4, før R7-9 | 2 lanes, 2–3 dage |
| l1-perf3 | Rig-draws og bil-batching | Luk hullet på 23–43 % | Ydelse #4–5 efter mem-1; HIGH og MEDIUM inden for 10 % af baseline; `l1-player-car-smoke` grøn i begge verdener | 0.4 | 3–4 dage |
| r4-3 (udvid) | Første indlæsning | Hurtigere koldstart | Ydelse #6–8 lagt ind i den kørende lane; facade-link under 2 s; bil-download under 20 MB | 0.4 | +3 dage |
| loop-1 | Huslejen forfalder | De første 20 minutter har et formål | Ny spiller får et mål inden for 60 s; tre veje til huslejen kan gennemføres med rigtige taster i `?world=real` på alle tiers | 0.4 | 1–2 dage |
| loop-2 | Pristabel og konsekvens | Økonomi med kurve | Én testet tabel; 20–40 min pr. trin; arrest konfiskerer våben og impounder bilen | 0.4 | 2 dage |
| feel-1 | Feel og onboarding | Luk de fire huller i følelsen | Skud fra førersædet; animeret ekspedient; én kontekst-tast; tips nævner telefon og mål | 0.4 | 2 lanes, 2 dage |
| rep-1 | Vidner beskriver personen | Tøj og hår som skjul | Signalement med jakke, hår og hat; tøjskift forkorter eftersøgningen målbart | 0.5 | 2 dage |
| rep-2 | Omdømme pr. distrikt | Handlinger hænger ved | To gemte tal pr. distrikt, som styrer jobtrin, priser og politi | 0.5 | 2 dage |
| rep-3 | Butikker og stamgæster husker | Byen genkender spilleren | Røvet ekspedient reagerer ved næste besøg; 20–40 navngivne stamgæster overlever et save | 0.5 | 3 dage |
| dir-1 | Hændelses-instruktør og nyheder | Systemerne skaber historier | Mindst fire tilbudstyper fra hændelser; nyhedsfeed på telefonen næste morgen | 0.5 | 2–3 dage |
| ship-1 | Salgsklar | Spillet kan sælges lovligt | Licenstjek `--strict` over vendor-mapper via `vendor.lock.json`; credits-skærm; skriftlig beslutning om, hvad der sælges; SaveService med migrationer | 0.4 → senere | 3–4 dage |

**Rækkefølge:** plan-1, mem-1, gate-1 og smoke-board først, med look-0 og look-1 parallelt. Derefter r7-9a, look-2 og loop-1/2 som den kritiske vej til 0.4.
