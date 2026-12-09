# OpenCity: motorvalg, browser mod Godot mod Unity/Unreal (2026-12-09)

Afgjort af Fable 5.2 ud fra et faktanotat og tre partsindlæg (web, Godot, Unity/Unreal) mod `origin/master` a400de7d. Master er nu 021fd93a; kun et review-dokument er kommet til. Intet er kørt i en browser.

- **Efterprøvet af mig:** den rå probe-fil (`temp/oc-mintq2/test-results/load-memory/medium.json`), README-rækken med 5,2 GB, `extensions/character-cc/avatar.js:49,74` i GameSystems, `docs/L1_LOD_NOTES.md` og `docs/research/R6_BROWSER_VS_NATIVE.md`.
- **Ikke efterprøvet:** MB-regnestykket pr. figur (statisk beregnet), alle tal for Godot, Unity og Unreal (estimater), og web-kilderne, som er partsindlæggenes og ikke hentet igen.
- Effort er lane-tid på væguret med parallelle agent-lanes.

## 1. Anbefaling

Bliv i browseren, og ret vores egen stak først. De 5,2 GB er overvejende vores egen fejl: 17 private kopier af figur-assets, som rettes på dage her mod måneder for en port. Ret figur-delingen, komprimér teksturerne (KTX2), luk bitmaps, og skær antallet af levende scene-grafer; det er 6–8 lane-uger mod 45–60 for en port, og URL'en, farmen og kittene bevares. Sælg desktop-udgaven i en Electron-wrapper, når der er en salgsdato. Holder de målte tærskler i afsnit 4 ikke, er udvejen Godot 4, ikke Unity eller Unreal, og kun efter et vertical slice.

## 2. Hvad de 5 GB egentlig er

Målt: én frisk MEDIUM-load på Mint topper på 5.198 MB lagt sammen over 11 Chrome-processer. Fordelingen nedenfor er målt i toppen og bunden og statisk beregnet i midten.

| Del | GB | Andel | Ansvar |
|---|---|---|---|
| 17 private kopier af figur-sættet (92 morph targets pr. mesh, egne billeder og buffere) | ca. 2,2 | 42 % | Vores fejl |
| Ukomprimerede teksturer med beholdt CPU-kopi, GLB-buffere, facade-arrays, bydata som objekter | op til 0,6 | 12 % | Vores valg |
| Jolt WASM-heap, fast størrelse | 0,13 | 2 % | Vores opsætning |
| Ikke forklaret endnu | ca. 0,8 | 15 % | Ukendt |
| Vækst i GPU-processen og de øvrige Chrome-processer | 0,5 | 10 % | Blandet; følger det, vi uploader |
| Chrome før siden indlæses | 0,9 | 17 % | Browseren |

- **Mindst 55 % er vores eget**, 17 % er sikkert browserens, og resten er uforklaret eller blandet.
- **Browserens del er sat for højt.** Proben lægger RSS sammen pr. proces, så delte sider tælles flere gange.
- **Det er ikke en læk.** Renderer er på 3,0 GB efter 6 s og flad efter 14 s.
- **Årsagen.** `createAvatar` laver en ny `GLTFLoader` pr. figur og parser `base_body.glb` forfra. three.js lægger alle 92 morph targets i en float-tekstur pr. geometri og beholder CPU-kopien. MINIMAL indlæser 8 rigs mere end de andre tiers.
- **Hvorfor det blev overset.** "JS heap er 50 MiB" i R4 og PROJECT_REVIEW talte kun V8-heapen, ikke ArrayBuffers.
- **Efter rettelse (estimat, ikke målt):** 2,5–3 GB i alt, heraf 0,9 GB Chrome. Figur-VRAM falder fra ca. 2,3 til under 0,3 GB.
- **Browserens reelle merpris** er dermed ca. 1–2 GB oven i et native-estimat på 1–1,5 GB, ikke 4 GB.

Frame rate følger samme mønster. L1 måler, at en by uden biler og mennesker ligger inden for 7 % af baseline; tabet er levende bil- og rig-scene-grafer (`projectObject`, `updateMatrixWorld`, `setProgram`). Det er vores struktur. Browseren gør den dyrere: 2–5× native pr. draw plus ca. 7 ms pr. frame i GPU-processen (R6).

## 3. Sammenligning

| Mulighed | Hukommelse og ydelse | Visuelt loft | Porteringsindsats | Licens og vilkår | Offentligt repo | WebXR og URL | Headless testfarm | Mange AI-agenter |
|---|---|---|---|---|---|---|---|---|
| **Web (rettet)** | 2,5–3 GB (estimat). Pr. draw 2–5× native | WebGL2: god forrige generation. WebGPU giver compute og SSGI. Ingen hardware ray tracing | 6–8 lane-uger; intet omskrives | MIT og Apache-2.0; ingen afgifter | Ja | Begge. 1,7 MB gzip, deploy hvert 10. minut | Findes: 97 Puppeteer-scripts | Bedst: ren tekst, ingen editor, `vite build` på sekunder |
| **Web + Electron** | Samme motor, ingen fartgevinst (R6). V8-heap stadig højst 4 GB | Som web | +1 lane-uge | MIT. Hold lyd på Opus/WebM pga. ffmpeg-codecs | Ja | URL'en lever videre ved siden af. 156 MB download | Samme smokes | Som web |
| **Godot 4** | 1–1,5 GB (estimat). Rigtige tråde, native Jolt. GDScript har ingen JIT | Over WebGL2: SDFGI, VoxelGI, HDR. Ingen mesh streaming | 45–60 lane-uger; 8 lanes i 6–8 uger, realistisk 10–12 | MIT; ingen royalty eller sæder | Ja, alt | URL'en mistes i praksis (kun WebGL2 Compatibility). Native OpenXR | Skal bygges: `--headless` tegner ikke, så GPU-smokes kører i vindue | God: tekstscener, CLI uden aktivering. Import-cache pr. worktree |
| **Unity 6** | 1–1,5 GB (estimat). Jobs/Burst, GPU Resident Drawer | HDRP højt, men ikke på svage maskiner. URP lavere; de to kan ikke blandes | 45–60 lane-uger; 10–12 uger | Gratis til $200k, så $2.310 pr. sæde pr. år. Vilkår kan ændres | Vores C# og CC0-assets ja; motor og Asset Store nej | Web kun URP på WebGL2. Ingen WebXR | `-batchmode -runTests` findes; farm-licens uafklaret | Middel: `Library` på flere GB pr. worktree, én editor pr. mappe, tavse `.meta`-fejl |
| **Unreal 5** | Tungest: editoren anbefaler 32 GB RAM. Nanite og Lumen passer dårligt til MINIMAL | Højest: Nanite, Lumen, World Partition | Ca. 70–120 lane-uger (1,5–2× Unity) | 5 % royalty over $1M pr. produkt | Spilkode ja, Engine Code nej | Ingen web-eksport | Ikke undersøgt | Dårligst: binære `.uasset`, Blueprints, lange C++-builds |

**Afgjorte uenigheder**

- **Godot frem for Unity som udvej.** Unity-indlægget vinder på visuelt loft, men HDRP kører ikke på de svage tiers, og licensen til mange agent-editorer på farmen er uafklaret. Godot er MIT som repoet, kører fra CLI uden aktivering, bruger samme Jolt, og `gs_host` findes allerede. Unreal falder på arbejdsgangen og MINIMAL-tieren.
- **Loftet binder ikke i dag.** Unity-indlægget gør udseendet til hovedargument. Jeg følger web-indlægget: det forrige review fandt, at nærfeltet mangler lys, himmel og environment map, og det kan WebGL2 levere. Loftet bliver først et argument, når de mangler er lukket.
- **Wrapperen løser ikke hukommelse.** Web-indlægget indrømmer selv, at Electron ikke hæver grænserne. Wrapperen begrundes med salg: Steam, fastlåst Chromium, ingen tab-eviction.
- **WebGPU er en måling, ikke en plan.** R6 anbefalede WebGPU som næste skridt; web-indlægget viser, at `WebGPURenderer` kan være langsommere, og at 30 shader-filer skal skrives om. Kun en bench på én lane-dag nu.
- **Frame rate er ikke kun browseren.** Unity-indlægget læser "målet er ikke nået på nogen tier" som en platformsgrænse. L1's mål er relativt (−15 % mod baseline), og L1 peger selv på scene-graferne. Tærsklen i afsnit 4 er derfor absolut.
- **Native-tallene er gæt.** Begge native-indlæg siger 1–1,5 GB uden måling, og R6's native tal er Rust og wgpu, ikke Godot eller Unity. Lane 4 skaffer målte tal.
- **Indsats.** Det forrige review satte figur-rettelsen til ca. 2 dage, web-indlægget til 2 lane-uger. Begge passer: delingen er dage, bagte morphs og eviction er resten.

## 4. Hvad der skal til for at skifte mening

Byg et Godot-slice, hvis ét af disse holder, efter lane 1–3 er landet:

1. **Hukommelse:** en frisk MEDIUM-load på Mint er over 3,0 GB i alt eller over 1,8 GB i renderer (`load-memory-probe`), eller MINIMAL ligger over MEDIUM.
2. **HIGH:** walk eller drive på DESKTOP-4CE4B1R (RTX 3080 Ti, farmens CPU-loft) har frame p50 over 18 ms eller p95 over 33 ms. Det svarer til L1's mål på −15 %. I dag er walk 30,5 / 46,5 ms; før L1 var den 14,8 / 31,6 ms.
3. **Svag maskine:** LOW har frame p95 over 33 ms på en svag referencemaskine. Den findes ikke i dag; ejeren skal udpege én (forslag: 4 kerner, integreret GPU, 8 GB RAM).
4. **Skala:** et typisk downtown-view i den streamede by kræver over 1.000 draws efter batching, som er R6's egen grænse.
5. **Produkt:** en konsoludgivelse besluttes. Browseren har ingen konsolvej, og Godot går gennem tredjepartsportere, så her skal Unity vejes mod Godot igen.
6. **Udseende:** ejeren kræver realtids-GI eller ray tracing på HIGH, og en WebGPU-prøve kan ikke levere det.

Slicet skal selv bestå: mindst 40 % mindre hukommelse og dobbelt så meget luft på main thread på LOW som den rettede browser-build. Ellers bliver vi. Holder den rettede build punkt 1–3, lukkes spørgsmålet til efter 0.5.

## 5. Næste skridt

Alle målinger går gennem `scripts/gpu-run.mjs`, én ad gangen. Lane 1 først; lane 2 og 3 parallelt bagefter; ca. 3 uger på væguret.

**Lane 1: mem-1 (branchen findes), 2 lanes, højst 1 uge**
- **Spike, dag 1–2:** del ét parset figur-sæt mellem alle rigs i `character-cc` i GameSystems. Mål alle fire tiers med `load-memory-probe`, og tag ét heap snapshot og én memory-infra trace.
- **Stopregel:** falder renderer ikke mindst 1,5 GB, er diagnosen forkert, og lanen bliver en bred fejlsøgning.
- **Derefter:** bagte body-shape-morphs for NPC'er og fælles tøj-cache med eviction.
- **Accept:** renderer højst 1,8 GB på MEDIUM; MINIMAL ikke over MEDIUM; uforklaret rest under 0,3 GB; proben er budget-gate på farmen; rettelsen ligger upstream i kittet.

**Lane 2: asset-1, 2 lanes, 1 uge**
- KTX2 og meshopt i asset-værktøjerne, `ImageBitmap.close()`, og CPU-arrays frigives efter upload.
- **Accept:** renderer højst 1,5 GB og højst 3,0 GB i alt på MEDIUM; blind review ser ingen forskel; encoder-licenser noteret (Basis Universal Apache-2.0, meshoptimizer MIT).

**Lane 3: draw-1, 2 lanes, 1–2 uger**
- Parkerede biler tegnes direkte fra batches uden `Object3D` pr. bil; en rig-pulje, der ikke genopbygges ved skift; færre bilmaterialer.
- **Accept:** HIGH-gaden højst 400 draws; alle tiers inden for −15 % af 63b5ca2 (L1's eget mål); punkt 2 i afsnit 4 holdt; L1's spillerbil-smoke grøn på alle tiers.

**Lane 4: engine-spike, 1 lane, højst 5 dage, ingen spilkode portes**
- **Dag 1:** R6's `web/bench.js` på `WebGPURenderer`.
- **Dag 2–5:** R6-workloaden plus 17 figurer fra de samme GLB'er i Godot 4 Forward+, kørt i vindue som farm-job på Mint og på den svage referencemaskine.
- **Accept:** `docs/research/R8_GODOT_SPIKE.md` med hukommelse, main thread-ms og CPU-ms pr. frame mod lane 1's build, plus hvad en Godot-smoke koster på farmen. Tallene erstatter estimaterne i afsnit 3.

Electron-wrapperen venter på en salgsdato og hører til ship-1.

## Kilder

- Repo: `README.md:71`, `scripts/load-memory-probe.mjs`, `docs/L1_LOD_NOTES.md`, `docs/research/R6_BROWSER_VS_NATIVE.md`, `docs/research/R4_CITY_STREAMING.md`, `docs/reviews/2026-12-09-fable-review.md`; GameSystems `extensions/character-cc/avatar.js`.
- Licens: [Godot](https://godotengine.org/license/), [Unity-priser](https://unity.com/products/pricing-updates), [Unreal](https://www.unrealengine.com/license).
- Web-eksport: [Godot 4.7](https://docs.godotengine.org/en/4.7/tutorials/export/exporting_for_web.html), [Unity WebGPU](https://docs.unity3d.com/Manual/WebGPU-limitations.html), [HDRP på web](https://discussions.unity.com/t/unity-6-hdrp-on-webgpu/1540460), [Unreal HTML5](https://forums.unrealengine.com/t/html5-support/1172997).
- Test og farm: [Godot CLI](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html), [Unity CLI](https://docs.unity3d.com/Manual/EditorCommandLineArguments.html), [Unity-aktivering](https://docs.unity3d.com/Manual/LicenseActivationMethods.html).
- Web-stakken: [KTX2Loader](https://threejs.org/docs/pages/KTX2Loader.html), [WebGPURenderer](https://threejs.org/manual/pages/webgpurenderer), [Electron og V8-hukommelse](https://electronjs.org/blog/v8-memory-cage).
