import { subtractRects } from '../water/layout.js';
import * as THREE from 'three';
import { createTileStream, distanceToTile } from './tile-stream.js';
import { createStaticInstances } from '../../vendor/extensions/static-instances/index.js';
import { createApplyQueue } from '../../vendor/extensions/stream-jobs/index.js';
import { streetProps } from '../props/layout.js';
import { QUALITY } from '../quality.js';
import { createCityFacades, facadeLighting, facadesEnabled, landmarkFacade } from './facades.js';
import { ATTRIBUTES } from '../../vendor/extensions/facades/params.js';
import { box, buildTileData, plane, tileGeometries, tileInstances } from './tile-build.js';

const ASPHALT = '#363e44';
// R4-5: main-thread milliseconds per frame for mounting tiles the workers built (the R4 budget for streaming work is 1.5 ms;
// the cheap tiers have fewer, smaller tiles in reach and less to spare).
export const TILE_MOUNT_BUDGET = Object.freeze({ HIGH: 1.5, MEDIUM: 1.5, LOW: 1.25, MINIMAL: 1 });

function facadeMaterial() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ece8df';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#bbb9af';
  ctx.fillRect(0, 57, 64, 3);
  ctx.fillStyle = '#4d5e66';
  ctx.fillRect(12, 12, 40, 35);
  ctx.fillStyle = '#7a919a';
  ctx.fillRect(15, 15, 34, 24);
  ctx.fillStyle = '#8fa3a8';
  ctx.fillRect(16, 16, 32, 7);
  ctx.fillStyle = '#c9cbc2';
  ctx.fillRect(31, 12, 2, 35);
  ctx.fillRect(10, 47, 44, 3);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.88, polygonOffset: true,
    polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  material.emissive.set('#ffbf75');
  material.emissiveIntensity = 0;
  material.onBeforeCompile = shader => {
    shader.fragmentShader = 'flat varying float facadeSeed;\n' + shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      vec2 tile = floor(vMapUv);
      vec2 pane = fract(vMapUv);
      float lit = step(0.52, fract(dot(tile, vec2(0.618034, 0.414214)) + facadeSeed));
      float glass = step(0.23, pane.x) * step(pane.x, 0.77) * step(0.38, pane.y) * step(pane.y, 0.75);
      totalEmissiveRadiance *= glass * lit;
    `);
    shader.vertexShader = 'flat varying float facadeSeed;\n' + shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
      facadeSeed = 0.0;
      #ifdef USE_INSTANCING
        facadeSeed = fract(dot(instanceMatrix[3].xz, vec2(0.381966, 0.707107)));
        vec2 face = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
        vMapUv *= max(vec2(1.0), floor(face / vec2(3.0, 3.2) + 0.5));
      #endif`);
  };
  return material;
}

function buildBatch(group, name, geometry, material, instances, { cast = false, receive = true, facades = null } = {}) {
  if (!instances.length) return null;
  // R7-4: a batch whose instances carry `facade` specs gets its own geometry with the four facade attributes.
  const faceted = facades && material.userData.facade && instances.some(item => item.facade);
  const mesh = new THREE.InstancedMesh(faceted ? geometry.clone() : geometry, material, instances.length);
  if (faceted) {
    facades.attach(mesh, instances.map(item => item.facade ?? null));
    mesh.userData.ownGeometry = true;
  }
  const transform = new THREE.Object3D();
  const tint = new THREE.Color();
  for (const [index, item] of instances.entries()) {
    transform.position.set(item.x, item.y, item.z);
    transform.rotation.set(item.pitch, item.yaw, 0, 'YXZ');
    transform.scale.set(item.width, item.height, item.depth);
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
    mesh.setColorAt(index, tint.set(item.color));
  }
  mesh.name = name;
  // The instance matrices already contain world coordinates. City groups stay at the origin.
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.computeBoundingSphere();
  group.add(mesh);
  return mesh;
}

/**
 * The city's static geometry. `tileBuilds` (R4-5): a stream-jobs pool whose workers build tiles (city/tile-worker.js); with
 * it an expanded city's tiles are built in the background, nearest the `start` point first, and mounted under a per-frame
 * budget (`onTileReady` asks for a frame when a built tile waits). Without it (node tests, ?tileWorker=off) every tile is
 * built here at once, as before.
 */
export function createCityView(scene, city, { wet, renderer = null, tier = 'MEDIUM', search, tileBuilds = null, start = [0, 0],
  onTileReady = null, prepareTile = null } = {}) {
  const root = new THREE.Group();
  root.name = 'City';
  root.matrixAutoUpdate = root.matrixWorldAutoUpdate = false;
  scene.add(root);
  const geometries = tileGeometries();
  const materials = {
    city: new THREE.MeshStandardMaterial({ roughness: 0.93 }),
    markings: new THREE.MeshStandardMaterial({ roughness: 0.93 }),
    facade: facadeMaterial(),
    asphalt: new THREE.MeshStandardMaterial({ roughness: 0.93 }),
    landmark: new THREE.MeshStandardMaterial({ roughness: 0.84 }),
    pole: new THREE.MeshStandardMaterial({ color: '#414952' }),
    bulb: new THREE.MeshStandardMaterial({ color: '#e5c597', emissive: '#ffcb81', emissiveIntensity: 0 }),
    pool: new THREE.MeshBasicMaterial({ color: '#ffce80', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }),
  };
  // R7-4: building masses, pitched roofs and the landmark tower draw facades (one patched program, no extra draws). The
  // atlas loads in the background; the kit's one-texel fallbacks draw until it arrives.
  const facades = facadesEnabled(search) ? createCityFacades({ THREE, renderer, tier }) : null;
  materials.mass = facades ? facades.patch(new THREE.MeshStandardMaterial({ roughness: 0.93 })) : materials.city;
  const facadesReady = facades ? facades.load().catch(error => { console.warn('facades: atlas failed, keeping the fallback', error); return null; })
    : Promise.resolve(null);
  const facadeLight = {};
  // How much of the weather's fog range also applies to the distant landmarks (their fixed 95-620 fade would otherwise ignore it).
  const landmarkFog = { value: 0 };
  // R4-1: with the far field the landmarks take its aerial perspective (1 - exp(-d / L)) instead of their fixed fade.
  const landmarkAerial = { value: 0 };
  materials.landmark.onBeforeCompile = shader => {
    shader.uniforms.uWeatherFog = landmarkFog;
    shader.uniforms.uLandmarkAerial = landmarkAerial;
    // Keep silhouettes in the same depth buffer while the city camera culls
    // ordinary geometry at the tier's normal far plane.
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      #include <project_vertex>
      if (gl_Position.w > 0.0 && gl_Position.z >= gl_Position.w) {
        float distanceDepth = 0.999998 - 0.00022 / max(1.0, -mvPosition.z);
        gl_Position.z = gl_Position.w * distanceDepth;
      }
    `);
    shader.fragmentShader = 'uniform float uWeatherFog;\nuniform float uLandmarkAerial;\n' + shader.fragmentShader.replace('#include <fog_fragment>', `
      #ifdef USE_FOG
        float landmarkMist = uLandmarkAerial > 0.0 ? 1.0 - exp(-vFogDepth / uLandmarkAerial)
          : max(smoothstep(95.0, 620.0, vFogDepth), uWeatherFog * smoothstep(fogNear, fogFar, vFogDepth));
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, landmarkMist);
      #endif
    `);
  };
  if (facades) facades.patch(materials.landmark);   // after its own hook (chained), before wet (which reads the cache key)
  // The wet-surface hook patches every city material once, before its first render: weather changes are uniforms only (no relink, A7g).
  if (wet) for (const key of ['city', 'markings', 'asphalt', 'landmark', 'facade', ...(facades ? ['mass'] : [])]) wet.apply(materials[key]);
  const groundSize = Math.max(950, city.cityEdge * 3);
  // C15: the ground and road planes stop at the water's cut-outs; the water beds are drawn by water/index.js.
  const cut = (x0, z0, x1, z1) => city.water ? subtractRects([x0, z0, x1, z1], city.water.holes) : [[x0, z0, x1, z1]];
  const background = buildBatch(root, 'Ground', geometries.plane, materials.city,
    cut(-groundSize / 2, -groundSize / 2, groundSize / 2, groundSize / 2)
      .map(([x0, z0, x1, z1]) => plane((x0 + x1) / 2, -0.035, (z0 + z1) / 2, x1 - x0, z1 - z0, '#858b7b')));
  const { minX, maxX, minZ, maxZ } = city.roadBounds ?? {
    minX: -city.cityEdge, maxX: city.cityEdge, minZ: -city.cityEdge, maxZ: city.cityEdge,
  };
  // R7-5: the real city's roads are one rectangle per street (kerb to kerb), not one plane over the whole grid.
  buildBatch(root, 'Asphalt', geometries.plane, materials.asphalt,
    [...(city.roadSurfaces ?? [[minX, minZ, maxX, maxZ]]), ...(city.alleySurfaces ?? [])].flatMap(rect => cut(...rect)).map(([x0, z0, x1, z1]) => plane((x0 + x1) / 2, 0, (z0 + z1) / 2, x1 - x0, z1 - z0, ASPHALT)));
  if (city.highway && !city.water) {
    const waterWidth = city.cityEdge - maxX;
    buildBatch(root, 'Brindle Basin', geometries.plane, materials.city, [
      plane(maxX + waterWidth / 2, 0.01, (minZ + maxZ) / 2, waterWidth, maxZ - minZ, '#4b7480'),
    ]);
  }
  const chimney = geometries.chimney = new THREE.CylinderGeometry(0.43, 0.5, 1, 10);
  for (const { name, parts } of city.landmarks ?? []) {
    const instances = parts.map((part, index) => ({ yaw: 0, pitch: 0, ...part, facade: facades && landmarkFacade(name, part, index) }));
    const boxes = buildBatch(root, name, geometries.box, materials.landmark, instances.filter(p => !p.shape), { facades });
    const stacks = buildBatch(root, name, chimney, materials.landmark, instances.filter(p => p.shape === 'chimney'));
    if (boxes) boxes.frustumCulled = false;
    if (stacks) stacks.frustumCulled = false;
  }
  // Street lights. The layout owns where they stand (so the props system and the view agree); each lamp is one instance in four
  // single-draw batches, hidden by id when the post snaps, so a smashed lamp leaves its batches cleanly and its light goes out.
  const poles = [], heads = [], bulbs = [], pools = [];
  const lampBulbs = new Map();
  for (const { id, x, z, axis, flip: f = 1 } of streetProps(city).lamps) {
    const along = axis === 'x';
    poles.push({ id, ...box(x, 2.75, z, 0.15, 5.5, 0.15, '#ffffff') });
    heads.push({ id, ...(along ? box(x - f * 0.52, 5.45, z, 1.18, 0.15, 0.32, '#ffffff') : box(x, 5.45, z - f * 0.52, 0.32, 0.15, 1.18, '#ffffff')) });
    const lamp = { id, ...(along ? box(x - f, 5.34, z, 0.43, 0.08, 0.26, '#ffffff') : box(x, 5.34, z - f, 0.26, 0.08, 0.43, '#ffffff')) };
    bulbs.push(lamp);
    lampBulbs.set(id, lamp);
    if (city.real) {
      // R7-7b: the real lamp stands on the sidewalk with its arm over the road (`f` -1 on the far kerb: the arm and pools mirror).
      // One pool lies on the asphalt under the arm, a second (the same decal, id `~s`) along the sidewalk at kerb height, a long
      // strip so the pools of poles 30 m apart meet and the pavement reads lit; no dynamic light on the cheap tiers.
      const [rw, rd] = [15, 17], dx = along ? -3 * f : 0, dz = along ? 0 : -3 * f;
      pools.push({ id, ...(along ? plane(x + dx, 0.011, z, rw, rd, '#ffffff') : plane(x, 0.011, z + dz, rd, rw, '#ffffff')) });
      pools.push({ id: `${id}~s`, ...(along ? plane(x - 0.6 * f, city.grid.curb + 0.012, z, 9, 26, '#ffffff') : plane(x, city.grid.curb + 0.012, z - 0.6 * f, 26, 9, '#ffffff')) });
    } else pools.push({ id, ...(along ? plane(x - 2.5, 0.011, z, 10, 13, '#ffffff') : plane(x, 0.011, z - 2.5, 13, 10, '#ffffff')) });
  }
  const glow = new Uint8Array(32 * 32 * 4);
  for (let i = 0; i < 32 * 32; i++) {
    glow.fill(255, i * 4, i * 4 + 3);
    glow[i * 4 + 3] = 255 * Math.max(0, 1 - Math.hypot(i % 32 - 15.5, Math.floor(i / 32) - 15.5) / 15.5);
  }
  materials.pool.map = new THREE.DataTexture(glow, 32, 32);
  materials.pool.map.magFilter = THREE.LinearFilter;
  materials.pool.map.needsUpdate = true;
  const lampBatch = (name, geometry, material, items) => {
    const group = new THREE.Group();
    group.name = name;
    group.matrixAutoUpdate = group.matrixWorldAutoUpdate = false;
    root.add(group);
    const transform = new THREE.Object3D(), tint = new THREE.Color();
    const instances = items.map(item => {
      transform.position.set(item.x, item.y, item.z);
      transform.rotation.set(item.pitch, item.yaw, 0, 'YXZ');
      transform.scale.set(item.width, item.height, item.depth);
      transform.updateMatrix();
      return { id: item.id, matrix: transform.matrix.clone(), color: tint.set(item.color).clone(), level: 0 };
    });
    const batch = createStaticInstances({ THREE, parent: group, geometry, material, instances, cellSize: Infinity, levelCount: 1 });
    group.traverse(object => { if (object.isInstancedMesh) object.matrixAutoUpdate = object.matrixWorldAutoUpdate = false; });
    return { group, batch };
  };
  const lampPoles = lampBatch('Streetlight poles', geometries.box, materials.pole, poles);
  const lampHeads = lampBatch('Streetlight housings', geometries.box, materials.pole, heads);
  const lampBulbBatch = lampBatch('Streetlight bulbs', geometries.box, materials.bulb, bulbs);
  const lampPools = lampBatch('Streetlight pools', geometries.plane, materials.pool, pools);
  const lightPools = lampPools.group;
  const outLamps = new Set();
  const lamps = {
    /** The post snapped: the pole, arm, bulb and light pool leave their batches and the local light skips it. */
    out(id) {
      if (outLamps.has(id) || !lampBulbs.has(id)) return false;
      outLamps.add(id);
      lampPoles.batch.hide(id); lampHeads.batch.hide(id); lampBulbBatch.batch.hide(id); lampPools.batch.hide(id); if (city.real) lampPools.batch.hide(`${id}~s`);
      last.set(Infinity, 0, Infinity);
      return true;
    },
    restore(id) {
      if (!outLamps.delete(id)) return false;
      lampPoles.batch.show(id); lampHeads.batch.show(id); lampBulbBatch.batch.show(id); lampPools.batch.show(id); if (city.real) lampPools.batch.show(`${id}~s`);
      last.set(Infinity, 0, Infinity);
      return true;
    },
    reset() { for (const id of [...outLamps]) this.restore(id); },
    get outCount() { return outLamps.size; },
  };
  const localLights = Array.from({ length: 2 }, () => new THREE.PointLight('#ffcd8b', 0, 13));
  root.add(...localLights);
  background.frustumCulled = false;
  const params = new URLSearchParams(globalThis.location?.search);
  const separateRoofs = params.get('test') === '1' && params.get('cityRoofBatch') === 'off';
  const tiles = city.tiles ?? city.chunks;
  const buildOptions = { separateRoofs, facades: Boolean(facades), geometries };

  // R4-5: a built tile's buffers become its InstancedMeshes' attributes as they are (no copy, no per-instance work here).
  function mountBatch(group, batch) {
    const mesh = new THREE.InstancedMesh(batch.facade ? geometries[batch.geometry].clone() : geometries[batch.geometry], materials[batch.material], 0);
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(batch.matrix, 16);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(batch.color, 3);
    mesh.count = batch.count;
    // R7-4: a batch whose instances carry facade specs has its own geometry with the four facade attributes.
    if (batch.facade) {
      ATTRIBUTES.forEach((name, a) => mesh.geometry.setAttribute(name, new THREE.InstancedBufferAttribute(batch.facade[a], 4)));
      mesh.userData.ownGeometry = true;
    }
    mesh.name = batch.name;
    // The instance matrices already contain world coordinates. City groups stay at the origin.
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = batch.cast;
    mesh.receiveShadow = batch.receive;
    const [cx, cy, cz, radius] = batch.sphere;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), radius);
    group.add(mesh);
    return mesh;
  }
  function mountTile(chunk, data) {
    const group = new THREE.Group();
    group.name = `City ${chunk.row},${chunk.column}`;
    group.matrixAutoUpdate = group.matrixWorldAutoUpdate = false;
    const [massBatch, , , , , facade, roof] = data.batches.map(batch => batch && mountBatch(group, batch));
    const [x0, y0, z0, x1, y1, z1] = data.bounds;
    return { group, bounds: new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)), facade, roof: roof ?? null,
      massBatch, massCount: data.massCount, roofCount: data.roofCount };
  }

  const lazy = Boolean(tileBuilds && city.expanded);
  const chunks = tiles.map((tile, index) => {
    const chunk = { ...tile, index, group: null, bounds: null, facade: null, roof: null, massBatch: null, massCount: 0, roofCount: 0,
      wanted: false, state: lazy ? 'none' : 'mounted', prepared: !lazy, data: null, pending: null };
    if (!lazy) {
      Object.assign(chunk, mountTile(chunk, buildTileData(city, tile, buildOptions)));
      root.add(chunk.group);
    }
    return chunk;
  });
  const focus = new THREE.Vector3(start[0], 0, start[1]);
  const mountQueue = lazy ? createApplyQueue({ budgetMs: TILE_MOUNT_BUDGET[tier] ?? 1.5 }) : null;
  const builds = { requested: 0, built: 0, mounted: 0, failed: 0, prepared: 0 };
  const tileDistance = chunk => distanceToTile(chunk, focus.x, focus.z);

  // A mounted tile is drawn once it is wanted (in the stream's reach) and its buffers are on the GPU (prepared), so its first
  // frame on screen uploads nothing; until then the far field draws its buildings.
  function show(chunk, force = false) {
    if (!chunk.group || !chunk.wanted || chunk.group.parent || !(chunk.prepared || force)) return;
    chunk.group.visible = false;
    root.add(chunk.group);
    last.set(Infinity, 0, Infinity);
  }
  // `uploaded`: something else puts its buffers on the GPU before it is drawn (the boot warm-up); `force`: draw it now even if
  // that means uploading in this frame (a teleport's landing zone).
  function mount(chunk, { uploaded = false, force = false } = {}) {
    if (chunk.state === 'built') {
      mountQueue.cancel(chunk.index);
      Object.assign(chunk, mountTile(chunk, chunk.data));
      chunk.data = null;
      chunk.state = 'mounted';
      builds.mounted++;
      chunk.prepared = uploaded || !prepareTile;
      // Upload its buffers between frames (activation.js: a staged draw after its programs are ready), then let it show.
      if (!chunk.prepared) prepareTile(chunk.group).then(() => { chunk.prepared = true; builds.prepared++; show(chunk); onTileReady?.(); },
        error => { if (!error?.cancelled && error?.name !== 'AbortError') console.warn('city: tile upload failed', error); chunk.prepared = true; show(chunk); });
    }
    if (chunk.state !== 'mounted') return;
    if (uploaded) chunk.prepared = true;
    show(chunk, force);
  }
  function request(chunk, priority = tileDistance(chunk)) {
    if (chunk.state !== 'none') return chunk.pending;
    chunk.state = 'building';
    builds.requested++;
    chunk.pending = tileBuilds.run('tile', { index: chunk.index }, { key: chunk.index, priority })
      .catch(error => {
        if (error?.cancelled) throw error;
        // A worker that failed (or a browser without module workers): build it here, as before R4-5.
        builds.failed++;
        console.warn('city: tile build failed in the worker, building it here', error);
        return buildTileData(city, tiles[chunk.index], buildOptions);
      })
      .then(data => {
        chunk.data = data;
        chunk.state = 'built';
        builds.built++;
        // A big tile's estimated mount cost (ms) lets the queue leave it for a frame with room.
        mountQueue.push({ key: chunk.index, priority: () => tileDistance(chunk), cost: tileInstances(data) / 40000, run: () => mount(chunk) });
        onTileReady?.();
        return chunk;
      }, error => { chunk.state = 'none'; chunk.pending = null; throw error; });
    return chunk.pending;
  }
  if (lazy) {
    // Every tile is built in the background, nearest the start first; the stream decides which ones are drawn.
    for (const chunk of [...chunks].sort((a, b) => tileDistance(a) - tileDistance(b))) request(chunk).catch(() => {});
  }
  let reprioritisedAt = null;
  function reprioritise() {
    if (!lazy || (reprioritisedAt && Math.hypot(focus.x - reprioritisedAt.x, focus.z - reprioritisedAt.z) < 24)) return;
    reprioritisedAt = { x: focus.x, z: focus.z };
    for (const chunk of chunks) if (chunk.state === 'building') tileBuilds.prioritise(chunk.index, tileDistance(chunk));
  }

  const stream = city.expanded && createTileStream(chunks,
    chunk => { chunk.wanted = true; show(chunk); }, chunk => { chunk.wanted = false; chunk.group?.removeFromParent(); });
  if (stream) for (const { group } of chunks) group?.removeFromParent();
  const last = new THREE.Vector3(Infinity, 0, Infinity);
  let settings, night = false, localLighting = false;
  let visibleChunks = chunks.length;
  // R4-1: the tiles drawn this frame (the far field draws the others' buildings); the version changes with the set.
  let shownTiles = new Set(), shownVersion = 0;
  let firstBulb, secondBulb;

  function updateVisibility(x, z, force = false) {
    const jump = Math.hypot(x - focus.x, z - focus.z) >= 45;
    if (mountQueue?.size) {
      focus.set(x, 0, z);
      mountQueue.drain();
    }
    const streamed = stream && stream.update(x, z, settings.distance + 18, force);
    // A teleport or a checkpoint load needs its landing zone now: every wanted tile that is built mounts at once.
    if (lazy && (force || jump)) for (const chunk of chunks) if (chunk.wanted) mount(chunk, { force: true });
    if (!force && !streamed && Math.hypot(x - last.x, z - last.z) < 1) return false;
    focus.set(x, 0, z);
    reprioritise();
    last.copy(focus);
    if (localLighting) {
      firstBulb = secondBulb = undefined;
      let firstDistance = 33 ** 2, secondDistance = firstDistance;
      for (const bulb of bulbs) {
        const distance = (x - bulb.x) ** 2 + (z - bulb.z) ** 2;
        if (distance < firstDistance) {
          secondDistance = firstDistance;
          secondBulb = firstBulb;
          firstDistance = distance;
          firstBulb = bulb;
        } else if (distance < secondDistance) {
          secondDistance = distance;
          secondBulb = bulb;
        }
      }
    }
    const facadeDistance = settings.facade || (night ? settings.distance * 0.4 : 0);
    let shadowChanged = false;
    visibleChunks = 0;
    const shown = new Set();
    for (const { id, group, facade, roof, bounds, massBatch, massCount, roofCount } of chunks) {
      if (!group?.parent) continue;
      const distance = bounds.distanceToPoint(focus);
      const show = distance <= settings.distance;
      shadowChanged ||= group.visible !== show;
      group.visible = show;
      if (show) { visibleChunks++; shown.add(id); }
      if (facade) facade.visible = facadeDistance > 0 && distance <= facadeDistance;
      if (roofCount) {
        const detail = settings.roof > 0 && distance <= settings.roof;
        if (roof) {
          shadowChanged ||= roof.visible !== detail;
          roof.visible = detail;
        } else {
          const count = massCount + (detail ? roofCount : 0);
          shadowChanged ||= massBatch.count !== count;
          massBatch.count = count;
        }
      }
    }
    if (shown.size !== shownTiles.size || [...shown].some(id => !shownTiles.has(id))) { shownTiles = shown; shownVersion++; }
    return shadowChanged;
  }

  return {
    setQuality(next, x, z) {
      settings = next;
      const name = Object.keys(QUALITY).find(key => QUALITY[key] === next);
      if (facades && name) facades.setQuality(name);
      updateVisibility(x, z, true);
    },
    updateVisibility,
    setWeather({ dark, rain, fog = 0 }) {
      landmarkFog.value = fog > 0.02 ? 1 : 0;
      const nextNight = dark > 0.2;
      const nextLocalLighting = settings.shadows && dark > 0.01;
      if (night !== nextNight || localLighting !== nextLocalLighting) {
        night = nextNight;
        localLighting = nextLocalLighting;
        last.set(Infinity, 0, Infinity);
      }
      materials.facade.emissiveIntensity = dark * 1.65;
      if (facades && scene.background?.isColor) facades.setLighting(facadeLighting(dark, scene.background, scene.fog?.color ?? scene.background, facadeLight));
      materials.bulb.emissiveIntensity = dark * 3;
      // R7-7b: the real streets are wide and the cheap tiers have no dynamic light, so their baked pools are stronger.
      materials.pool.opacity = dark * (0.25 + rain * 0.22) * (city.real ? (settings.shadows ? 1.7 : 3) : 1);
      lightPools.visible = dark > 0.01;
      if (!wet) {
        materials.asphalt.roughness = 0.93 - rain * 0.68;
        materials.asphalt.color.setScalar(1 - rain * 0.45);
      }
      localLights.forEach((light, index) => {
        const bulb = index === 0 ? firstBulb : secondBulb;
        // Visible for the whole tier and dark by day: switching visibility at dusk changed the point-light count
        // that every lit program is keyed on and relinked them all in one frame (A7g).
        light.visible = Boolean(settings.shadows);
        light.intensity = localLighting && bulb ? dark * 29 : 0;
        if (bulb) light.position.set(bulb.x, bulb.y, bulb.z);
      });
    },
    lamps,
    /** R7-4 facade system (null with ?facades=off); `facadesReady` resolves once the atlas is on the GPU. */
    facades,
    facadesReady,
    get visibleChunks() { return visibleChunks; },
    /** R4-1: ids of the tiles drawn now, and a counter that changes whenever that set does. */
    get shownTiles() { return shownTiles; },
    get shownVersion() { return shownVersion; },
    /** R4-1: the far field's haze length for the landmarks (metres; 0 = their own fixed fade). */
    setAerial(length) { landmarkAerial.value = length; },
    get streaming() { return stream ? stream.stats() : null; },
    /** R4-5: background tile builds (null without workers): counts, and the mount queue's per-frame work. */
    get builds() { return lazy ? { tiles: chunks.length, ...builds, ...mountQueue.stats(), pool: tileBuilds.stats() } : null; },
    /**
     * R4-5: resolves once every tile within `radius` of (x, z) is built and mounted (boot: the first frame needs them). The
     * mounts run at once, outside the frame budget: nothing is drawn yet.
     */
    async prepareNear(x, z, radius) {
      if (!lazy) return;
      focus.set(x, 0, z);
      const near = chunks.filter(chunk => distanceToTile(chunk, x, z) <= radius);
      for (const chunk of near) if (chunk.state === 'building') tileBuilds.prioritise(chunk.index, -1);
      await Promise.all(near.map(chunk => chunk.state === 'none' ? request(chunk, -1) : chunk.pending));
      // The boot warm-up (activation.js warmCityTiles) uploads these with the rest of the scene.
      for (const chunk of near) mount(chunk, { uploaded: true });
    },
    /** Mounts every built tile now (tests, and a teleport's landing zone). */
    flushMounts() { for (const chunk of chunks) mount(chunk, { uploaded: true }); },
    get warmRoots() { return chunks.filter(({ group }) => group).map(({ group }) => group); },
    dispose() {
      root.removeFromParent();
      const release = object => {
        if (!object.isInstancedMesh) return;
        object.dispose();
        if (object.userData.ownGeometry) object.geometry.dispose();
      };
      root.traverse(release);
      for (const { group } of chunks) if (group && !group.parent) group.traverse(release);
      mountQueue?.clear();
      facades?.dispose();
      materials.facade.map.dispose();
      materials.pool.map.dispose();
      for (const material of Object.values(materials)) material.dispose();
      for (const geometry of Object.values(geometries)) geometry.dispose();
    },
  };
}
