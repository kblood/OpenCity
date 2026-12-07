// R4-1 Skyline: the city past the near field, to the horizon (docs/research/R4_CITY_STREAMING.md, L1; R7 §3.5 item 5).
//
//   city masses    every building of the playable city as one box per volume (plus its pitched roof), with the same R7-4
//                  facade numbers the near city draws, batched per 768 m macro cell. A tile's masses are drawn exactly when
//                  the near tile is not (setNearTiles), so a building is always drawn once: no gap, no overlap, no pop-in.
//   region         the rest of the State of Solvarra from the W0 macro layout (docs/evidence/w0/world-macro.v1.json):
//                  Bayfront towers, the Quay, Alderbank's houses, Garrow's skyline 7 km north, filled per district kind.
//   horizon        land and sea from the same layout to 16 km: Tallow Ridge and the Thornback range, the bay, the Strand.
//   night          street lights of the city, the region streets and the macro roads as point sprites.
//   haze           1 - exp(-d / L) aerial perspective to the sky colour; the scene fog is re-tuned so the near field matches.
//
// The generic parts (massing, region fill, terrain ring, batches and shaders) are GameSystems extensions/far-field.
// `?farField=off` is the A/B baseline (the fog wall at the near distance).
import * as THREE from 'three';
import {
  FAR_TIERS, boxVolumes, createFarField, deckAlong, descriptorVolumes, fbm, fillRegion, hillField, insidePolygon, installFarFog, lightsAlong,
  mass, polygonBounds, polylineDistance, ringGrid, setFarFog, shadeRing, shoreline,
} from '../../vendor/extensions/far-field/index.js';
import { streetProps } from '../props/layout.js';
import { downtownFacade, gableFacade, houseFacade, shedFacade } from './facades.js';

export const farFieldEnabled = (search = globalThis.location?.search) => new URLSearchParams(search ?? '').get('farField') !== 'off';

/** A far proxy sits this far inside the building it stands for (sides and top). */
const INSET = 0.3;
/** The city's sea level (water/layout.js SEA_LEVEL): the far sea meets the near bay at the quay. */
export const SEA_LEVEL = -2;

// The scene fog's far-field mode (exponential haze, see extensions/far-field/fog.js). Installed at import, before any program
// compiles: a fog with near >= 0 (?farField=off, the underwater fog) is still three's plain linear fog.
installFarFog(THREE);

/** The far field's haze scale on a clear day: fog.far / far is the weather's share of the tier's haze length. */
export const fogFor = (tierName, settings = FAR_TIERS[tierName] ?? FAR_TIERS.HIGH) => ({ near: 0, far: 0.75 * settings.aerial });

const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Sets scene.fog for this frame: on a clear day the near field hazes exactly like the far field (1 - exp(-d / L), the
 * fog's far-field mode), and as the weather's own fog thickens it is pulled back to the old near-field fog wall (fog banks
 * and storms still close the view in as before R4-1). Returns the haze for farField.update: { far, clearFar }.
 */
export function applyFarFog(fog, timeWeather, tierName, distance, haze = { far: 0, clearFar: 0 }) {
  const clear = fogFor(tierName);
  timeWeather.applyFog(fog, distance * 0.46, distance);
  const legacyNear = fog.near, legacyFar = fog.far;
  const w = smooth(0, 0.35, timeWeather.fog ?? 0);
  // The weather's scale on the clear range (rain haze) without its fog bank.
  timeWeather.applyFog(fog, clear.near, clear.far);
  haze.far = Math.max(1, fog.far + (legacyFar - fog.far) * w);
  haze.clearFar = clear.far;
  const aerial = (FAR_TIERS[tierName] ?? FAR_TIERS.HIGH).aerial;
  setFarFog(fog, { haze: aerial * Math.min(1, Math.max(0.02, haze.far / clear.far)), wall: legacyFar, near: legacyNear, weight: w });
  return haze;
}

// --- city masses -------------------------------------------------------------------------------------------------------

const tileOf = (city, x, z) => (city.tiles ?? []).find(t => x >= t.minX && x < t.maxX && z >= t.minZ && z < t.maxZ) ?? null;

/**
 * Every building of the playable city as far masses: legacy block buildings and B9 sites, or the real city's R7-3 sites
 * and stations, plus the pavement slabs. Each carries `tile` (the near tile that draws it).
 */
export function cityMasses(city) {
  const out = [];
  const curb = city.grid?.curb ?? 0.15;
  const pitch = city.grid?.pitch ?? 48, road = city.grid?.roadWidth ?? 12;
  for (const tile of city.tiles ?? []) {
    const key = tile.id;
    for (const block of tile.blocks ?? []) {
      // The pavement slab: kerb-high, so the far streets keep their sidewalks.
      const island = pitch - road;
      const pieces = block.islandPieces ?? [[block.x - island / 2, block.z - island / 2, block.x + island / 2, block.z + island / 2]];
      for (const [x0, z0, x1, z1] of pieces) {
        if (x1 - x0 < 2 || z1 - z0 < 2) continue;
        out.push(mass({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, y0: -0.05, y1: curb, width: x1 - x0, depth: z1 - z0,
          color: '#b4ae9f', group: 'city', type: 'slab', tile: key }, 0.15));
      }
      for (const b of block.buildings ?? []) {
        const wall = b.style === 'house' ? houseFacade(b) : b.style === 'shed' ? shedFacade(b) : downtownFacade(b, block);
        out.push(mass({ x: b.x, z: b.z, y0: curb, y1: curb + b.height, width: b.width, depth: b.depth, color: b.color, facade: wall,
          group: 'city', type: b.style ?? 'downtown', tile: key }, INSET));
        // view.js: a house's gable sits at curb + height - 0.02, 1.65 m high, 0.48 / 0.55 m of eave over the walls.
        if (b.style === 'house') {
          out.push({ x: b.x, z: b.z, y0: curb + b.height - 0.02, y1: curb + b.height + 1.6, width: b.width + 0.4, depth: b.depth + 0.45,
            yaw: 0, color: b.roof, facade: gableFacade(b), kind: 'gable', group: 'city', type: 'roof', tile: key });
        }
      }
    }
  }
  for (const site of city.buildingSites ?? []) {
    const tile = tileOf(city, site.lot.x, site.lot.z);
    for (const m of descriptorVolumes(site, { group: 'city', inset: INSET })) out.push({ ...m, tile: tile?.id ?? null, type: site.site?.archetype ?? 'site' });
  }
  for (const station of city.policeStations ?? []) {
    const tile = tileOf(city, station.x, station.z), [x0, z0, x1, z1] = station.bounds ?? [];
    if (!tile || x0 === undefined) continue;
    const boxes = tile.structures.filter(s => !s.hidden && s.x >= x0 - 0.5 && s.x <= x1 + 0.5 && s.z >= z0 - 0.5 && s.z <= z1 + 0.5);
    for (const m of boxVolumes(boxes, { group: 'city', inset: INSET })) out.push({ ...m, tile: tile.id, type: 'station' });
  }
  return out;
}

// --- the W0 macro layout -----------------------------------------------------------------------------------------------

/** How each W0 macro district is built past the playable city (far-field PROFILES); null = open land. */
export const DISTRICT_PROFILES = Object.freeze({
  'ledger-heights': 'cbd', 'ledger-bayfront': 'cbd', 'brindle-quay': 'midrise', cinderworks: 'industrial', 'cinderworks-north': 'midrise',
  'cinder-junction': 'industrial', 'mallowmere-park': null, alderbank: 'suburb', 'vesper-row': 'midrise', saltgrass: 'suburb',
  'gannet-island': 'industrial', 'heron-isles': 'village', ribbonwater: 'suburb', 'coralline-strand': 'resort', 'tern-flats': 'rural',
  southshore: 'suburb', 'larkspur-lakes': 'suburb', 'drowned-pines': null, 'tallow-ridge': 'rural', 'lantern-keys': 'village',
  northgate: 'suburb', 'fenwick-beach': 'resort', 'ashby-mills': 'village', 'garrow-heights': 'midrise', 'navy-yard': 'industrial',
  'garrow-downtown': 'cbd', 'casino-pier': 'resort', 'varsity-hill': 'suburb', 'garrow-south': 'midrise', 'garrow-mills': 'industrial',
  'mistral-island': null, 'dunmore-cross': 'village', 'orrin-landing': 'village', 'orrin-farmlands': 'rural', 'great-sedge': null,
  'corwin-field': null, 'outer-keys': 'village', 'thornback-range': null, 'corran-valley': 'rural', 'gallowglass-forest': null,
});

/** Ground colour (sRGB) of each kind of land, seen from kilometres away. */
const COVER = {
  cbd: '#77736b', midrise: '#7a776d', industrial: '#7e7c73', resort: '#8a8574', suburb: '#66704f', village: '#6c7650',
  rural: '#7f8452', wild: '#4a5a38', swamp: '#4b573a', forest: '#38482f', park: '#4f6a3c', sand: '#c8b893', rock: '#7a786d',
  bed: '#4d4e46', // the sea floor past the beach: the near bay's deep bed colour (water/layout.js), seen through its water
};
const linear = hex => new THREE.Color(hex).toArray();
const COVER_LINEAR = Object.fromEntries(Object.entries(COVER).map(([k, v]) => [k, linear(v)]));

function ellipseInside([cx, cz, rx, rz, deg = 0], x, z) {
  const a = -deg * Math.PI / 180, dx = x - cx, dz = z - cz;
  const u = dx * Math.cos(a) - dz * Math.sin(a), v = dx * Math.sin(a) + dz * Math.cos(a);
  return (u / rx) ** 2 + (v / rz) ** 2 <= 1;
}

/** view.js: the playable ground plane's half-size. */
export const groundHalf = city => Math.max(950, (city.cityEdge ?? 600) * 3) / 2;

/**
 * Land, water and district lookups over the macro layout. `city` (optional) overrides it round the playable city: the
 * city's own sea (water.holes 'bay' / 'sea') is water and the rest of its ground plane is land, so the two agree.
 */
export function macroWorld(macro, city = null) {
  const islets = [];
  for (const land of macro.land) {
    if (!land.cluster) continue;
    const { center: [cx, cz], spread: [sx, sz], count, size: [s0, s1], seed = 1 } = land.cluster;
    let h = seed * 2654435761 >>> 0;
    const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0) / 4294967296);
    for (let i = 0; i < count; i++) islets.push([cx + (rnd() - 0.5) * 2 * sx, cz + (rnd() - 0.5) * 2 * sz, s0 + (s1 - s0) * rnd(), s0 + (s1 - s0) * rnd(), rnd() * 180]);
  }
  // Each shape with its bounds, so a lookup only tests the few shapes round the point (the shore pass makes many).
  const ellipseBox = ([cx, cz, rx, rz]) => { const r = Math.max(rx, rz); return [cx - r, cz - r, cx + r, cz + r]; };
  const grow = ([x0, z0, x1, z1], m) => [x0 - m, z0 - m, x1 + m, z1 + m];
  const inBox = (b, x, z) => x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3];
  const lands = [];
  for (const l of macro.land) {
    if (l.poly) lands.push({ box: polygonBounds(l.poly), test: (x, z) => insidePolygon(l.poly, x, z) });
    else if (l.ellipse) lands.push({ box: ellipseBox(l.ellipse), test: (x, z) => ellipseInside(l.ellipse, x, z) });
  }
  for (const e of islets) lands.push({ box: ellipseBox(e), test: (x, z) => ellipseInside(e, x, z) });
  const waters = [];
  for (const w of macro.water) {
    if (w.kind === 'ocean') continue;
    if (w.poly) { waters.push({ box: polygonBounds(w.poly), test: (x, z) => insidePolygon(w.poly, x, z) }); continue; }
    if (w.ellipse) { waters.push({ box: ellipseBox(w.ellipse), test: (x, z) => ellipseInside(w.ellipse, x, z) }); continue; }
    const lines = w.lines ?? (w.line ? [w.line] : []);
    const width = w.width ?? Math.max(...(w.widths ?? [40]));
    for (const line of lines) waters.push({ box: grow(polygonBounds(line), width / 2), test: (x, z) => polylineDistance(line, x, z) < width / 2 });
  }
  const onLand = (x, z) => lands.some(l => inBox(l.box, x, z) && l.test(x, z));
  const inWater = (x, z) => waters.some(w => inBox(w.box, x, z) && w.test(x, z));
  const half = city ? groundHalf(city) : 0;
  const seas = (city?.water?.holes ?? []).filter(h => h.id === 'bay' || h.id === 'sea');
  const citySea = (x, z) => seas.some(({ min, max }) => x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1]);
  const macroWet = (x, z) => !onLand(x, z) || inWater(x, z);
  // A sliver of land between the city's sea and the macro water (the two were drawn apart) is water: no sand bars.
  const GAP = 140;
  const sliver = (x, z) => [[GAP, 0], [-GAP, 0], [0, GAP], [0, -GAP]].some(([dx, dz]) => citySea(x + dx, z + dz) && macroWet(x - dx, z - dz)
    && (Math.abs(x - dx) >= half || Math.abs(z - dz) >= half));
  const wet = (x, z) => {
    if (citySea(x, z)) return true;
    if (Math.abs(x) < half && Math.abs(z) < half) return false;
    return macroWet(x, z) || (seas.length > 0 && sliver(x, z));
  };
  const districtAt = (x, z) => macro.districts.find(d => insidePolygon(d.poly, x, z)) ?? null;
  const bigRoads = macro.roads.filter(r => r.class === 'highway' || r.class === 'causeway');
  return { onLand, inWater, wet, citySea, districtAt, bigRoads, hills: macro.terrain?.hills ?? [] };
}

/** Natural ground height of the horizon (metres; under 0 is sea floor): gentle relief plus the W0 hills. */
export function groundHeight(world) {
  const hills = hillField(world.hills);
  const natural = (x, z) => {
    if (world.wet(x, z)) return world.inWater(x, z) && world.onLand(x, z) ? -3 : -9;
    return 1.2 + 3.2 * fbm(x / 900, z / 900, 3) + hills(x, z);
  };
  // Shores meet the sea surface where the water really ends, not on the ring grid's steps.
  return shoreline(world.wet, natural, { level: SEA_LEVEL });
}

/**
 * The ground as the horizon ring draws it: land eases down to the playable ground plane within `blend` of the ring's inner
 * square (terrain.js shadeRing), so region masses and lights stand on the drawn ground, not the natural one.
 */
export function drawnGround(ground, inner, { blend = 420, edgeHeight = 0.1 } = {}) {
  return (x, z) => {
    const h = ground(x, z);
    if (h < 0) return h;
    const r = Math.hypot(x, z);
    if (r < 1) return edgeHeight;
    const fromEdge = r - inner * r / Math.max(Math.abs(x), Math.abs(z));
    const e = smooth(0, blend, fromEdge);
    return edgeHeight + (h - edgeHeight) * e;
  };
}

/** Region masses and street lights from the macro districts, outside `exclude` ([x0, z0, x1, z1]). */
export function regionContent(macro, world, exclude, { seed = 1704, ground = () => 0 } = {}) {
  const [ex0, ez0, ex1, ez1] = exclude;
  const outside = (x, z) => x < ex0 || x > ex1 || z < ez0 || z > ez1;
  const blocked = (x, z) => !outside(x, z) || world.wet(x, z) || world.bigRoads.some(r => polylineDistance(r.line, x, z) < 34);
  const zones = macro.districts.filter(d => DISTRICT_PROFILES[d.id]).map(d => ({ id: d.id, poly: d.poly, profile: DISTRICT_PROFILES[d.id] }));
  const { masses, lights } = fillRegion(zones, { seed, blocked, ground });
  for (const road of macro.roads) {
    if (!['highway', 'causeway', 'arterial'].includes(road.class)) continue;
    const bridge = road.class === 'causeway';
    // A causeway out of the playable city would be the city's to build (with its collision); the far field does not start
    // one in the game's own water.
    if (bridge && !outside(...road.line[0])) continue;
    // A causeway crosses the water on an embankment: draw its deck, so its lights stand on something.
    if (bridge) {
      const deck = deckAlong(road.line, {
        y0: SEA_LEVEL - 1.5, y1: SEA_LEVEL + 3, width: 22, color: '#77736a', keep: (x, z) => outside(x, z) && world.wet(x, z), seed,
      });
      masses.push(...deck.filter(m => outside(m.x, m.z)));
    }
    lightsAlong(road.line, { spacing: road.class === 'arterial' ? 38 : 48, offset: road.class === 'arterial' ? 11 : 15, height: 9,
      blocked: (x, z) => !outside(x, z) || (!bridge && world.wet(x, z)), ground: (x, z) => Math.max(SEA_LEVEL + 3, ground(x, z)), out: lights });
  }
  return { masses, lights };
}

/** The horizon ring: heights from `ground`, ground colour from the district under each vertex. */
export function horizonTerrain(world, ground, { inner, outer = 16000, edgeColor = linear('#858b7b') } = {}) {
  const grid = ringGrid({ inner, outer, rings: 84, segments: 320 });
  const near = (x, z, r) => world.wet(x + r, z) || world.wet(x - r, z) || world.wet(x, z + r) || world.wet(x, z - r);
  const cover = (x, z, h) => {
    // Wet sand down to a metre under the sea surface, then the dark bed the game's own water shows over its deep bay.
    if (h < SEA_LEVEL - 1) return COVER_LINEAR.sand.map((v, i) => v + (COVER_LINEAR.bed[i] - v) * Math.min(1, (SEA_LEVEL - 1 - h) / 1.5));
    if (h < 0) return COVER_LINEAR.sand;
    if (h < 7 && near(x, z, 70)) return COVER_LINEAR.sand; // beaches and shore
    const d = world.districtAt(x, z);
    const kind = d ? (DISTRICT_PROFILES[d.id] ?? (/pines|sedge/.test(d.id) ? 'swamp' : /park|field/.test(d.id) ? 'park' : 'forest')) : 'wild';
    const c = COVER_LINEAR[kind] ?? COVER_LINEAR.wild;
    if (h > 120) return COVER_LINEAR.rock.map((v, i) => v + (c[i] - v) * Math.max(0, 1 - (h - 120) / 180));
    return c;
  };
  return shadeRing(grid, { height: ground, cover, edgeHeight: 0.1, edgeColor, blend: 420 });
}

/**
 * The rectangle the game's own sea covers (the bay body's bounds), where the far sea fades in over its last 500 m: a
 * narrower band drew the near water's pale last band as a stripe under the far sea (the far sea stays off the water
 * within 60 m of the camera, fading in to 200 m).
 */
export function nearSeaOf(city, band = 500) {
  const bay = city.water?.bodies?.find(b => b.id === 'bay');
  const points = bay?.shape?.points;
  if (!points?.length) return null;
  const [x0, z0, x1, z1] = polygonBounds(points);
  return { rect: [x0, z0, x1, z1], band };
}

/**
 * The ring's floor under the game's own sea: deep, so the water shader (which reads the depth behind it) draws open sea
 * there, as it did over nothing before the far field; the far sea fades in over its last band (runtime nearSea).
 */
export function deepUnderNearSea(ground, world, nearSea, depth = -40, margin = 900) {
  if (!nearSea) return ground;
  // Past the rectangle by `margin`: the ring's vertices are sparse there, and a triangle that climbed from the deep floor
  // to the natural shallows across the near water's edge showed it a shallow (turquoise) column in a stripe and wedges.
  // Out there only the far sea is drawn, and it does not read the depth.
  const [x0, z0, x1, z1] = nearSea.rect;
  return (x, z) => (x >= x0 - margin && x <= x1 + margin && z >= z0 - margin && z <= z1 + margin && world.wet(x, z) ? depth : ground(x, z));
}

/**
 * Before R4-1 the camera's far plane (the near distance + 9 m) also culled the small near-only objects of systems that
 * never cull by distance themselves (business lamps, shutters and signs, economy props: about 50 draws on the real city
 * from a roof). The far field moves the far plane to the horizon, so this puts that cull back for those roots: a mesh
 * whose bounding sphere lies wholly past `distance` leaves layer 0, which the camera draws. Its own `visible`, which those
 * systems drive, is left alone. `roots()` returns an array; the systems join it as they load.
 */
export function createNearCull(roots, { step = 8, rescan = 8 } = {}) {
  const sphere = new THREE.Sphere(), at = new THREE.Vector3(), last = new THREE.Vector3(Infinity, 0, 0);
  let lastDistance = -1, lastCount = 0, updates = 0, meshes = [];
  const drawn = object => (object.isMesh || object.isPoints || object.isLine || object.isSprite) && object.frustumCulled !== false;
  const scan = list => {
    meshes = [];
    for (const root of list) root.traverse(object => { if (drawn(object)) meshes.push(object); });
  };
  const cull = (object, position, distance) => {
    let bounds;
    if (object.isInstancedMesh) bounds = object.boundingSphere ?? (object.computeBoundingSphere(), object.boundingSphere);
    else if (object.geometry) bounds = object.geometry.boundingSphere ?? (object.geometry.computeBoundingSphere(), object.geometry.boundingSphere);
    if (!bounds) return;
    sphere.copy(bounds).applyMatrix4(object.matrixWorld);
    if (sphere.center.distanceTo(position) - sphere.radius > distance) object.layers.disable(0);
    else object.layers.enable(0);
  };
  return {
    /**
     * Re-culls when the camera moved `step` metres, the distance changed or a root joined; the mesh list is re-read
     * every `rescan` culls (systems add meshes as they go).
     */
    update(camera, distance) {
      const position = camera.getWorldPosition(at), list = roots();
      if (distance === lastDistance && list.length === lastCount && last.distanceToSquared(position) < step * step) return;
      if (list.length !== lastCount || updates++ % rescan === 0) scan(list);
      last.copy(position); lastDistance = distance; lastCount = list.length;
      for (const object of meshes) cull(object, position, distance);
    },
    /** Every object back on layer 0 (the far field off). */
    reset() {
      lastDistance = -1;
      for (const root of roots()) root.traverse(object => object.layers.enable(0));
    },
  };
}

// --- the game's far field ----------------------------------------------------------------------------------------------

/**
 * Creates the far field and fills it in the background (the macro layout is a separate chunk). Returns the far-field
 * runtime plus `ready` (a promise of its stats). Null with ?farField=off.
 */
export function createCityFarField({ scene, city, facades, tier = 'HIGH', search, loadMacro } = {}) {
  if (!farFieldEnabled(search)) return null;
  const far = createFarField({ THREE, parent: scene, facades, tier, seaLevel: SEA_LEVEL, nearSea: nearSeaOf(city) });
  const edge = city.cityEdge ?? 600;
  const ready = (async () => {
    // Let the first frames through before the fill (a few hundred ms of CPU on the real city).
    await new Promise(resolve => setTimeout(resolve, 0));
    const masses = cityMasses(city);
    const lights = [];
    for (const lamp of streetProps(city).lamps) lights.push(lamp.bulb?.[0] ?? lamp.x, lamp.bulb?.[1] ?? 5.4, lamp.bulb?.[2] ?? lamp.z);
    let terrain = null;
    try {
      const macro = await (loadMacro ? loadMacro() : import('../../../docs/evidence/w0/world-macro.v1.json').then(m => m.default));
      const world = macroWorld(macro, city);
      const ground = groundHeight(world), inner = edge + 30;
      const region = regionContent(macro, world, [-edge - 40, -edge - 40, edge + 40, edge + 40], { ground: drawnGround(ground, inner) });
      masses.push(...region.masses);
      lights.push(...region.lights);
      terrain = horizonTerrain(world, deepUnderNearSea(ground, world, nearSeaOf(city)), { inner });
    } catch (error) {
      console.warn('far field: macro layout unavailable, city masses only', error);
    }
    far.setContent({ masses, lights: new Float32Array(lights), terrain });
    return far.stats();
  })();
  return Object.assign(far, { ready, edge });
}
