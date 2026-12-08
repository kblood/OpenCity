import { subtractRects } from '../water/layout.js';
import { plazaBenches } from './generate.js';
import * as THREE from 'three';
import { DISTRICTS } from './districts.js';
import { createTileStream } from './tile-stream.js';
import { createStaticInstances } from '../../vendor/extensions/static-instances/index.js';
import { streetProps } from '../props/layout.js';
import { QUALITY } from '../quality.js';
import {
  copingFacade, createCityFacades, downtownFacade, facadeLighting, facadesEnabled, gableFacade, houseFacade, housePane, landmarkFacade,
  shedCoping, shedFacade, structureFacade,
} from './facades.js';

const ASPHALT = '#363e44';
const CONCRETE = '#b7b1a2';
const MARKINGS = { yellow: '#deba64', white: '#e4dfcb' };
const NORTH = Math.PI;
const EAST = Math.PI / 2;
const SOUTH = 0;
const WEST = -Math.PI / 2;

function box(x, y, z, width, height, depth, color) {
  return { x, y, z, width, height, depth, color, yaw: 0, pitch: 0 };
}

function plane(x, y, z, width, height, color, yaw = 0, pitch = -Math.PI / 2) {
  return { x, y, z, width, height, depth: 1, color, yaw, pitch };
}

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

function createMarkings(out, x, z, dx, dz, { pitch, roadWidth }) {
  const half = roadWidth / 2;
  const line = (distance, across, length, width, color) => out.push(plane(
    x + dx * distance - dz * across, 0.009, z + dz * distance + dx * across,
    dx ? length : width, dz ? length : width, color,
  ));
  for (let distance = half + 8; distance < pitch - half - 6; distance += 5.2) {
    line(distance, 0, 2.45, 0.13, MARKINGS.yellow);
  }
  for (const distance of [half + 1.35, pitch - half - 1.35]) {
    for (let across = -4; across <= 4; across += 0.8) {
      line(distance, across, 1.9, 0.36, MARKINGS.white);
    }
  }
  line(half + 3.05, -2.95, 0.2, 5.25, MARKINGS.white);
  line(pitch - half - 3.05, 2.95, 0.2, 5.25, MARKINGS.white);
}

function makeChunk(city, chunk, geometries, materials, parent, separateRoofs, facades = null) {
  const { pitch, curb, roadWidth } = city.grid;
  const group = new THREE.Group();
  group.name = `City ${chunk.row},${chunk.column}`;
  group.matrixAutoUpdate = group.matrixWorldAutoUpdate = false;
  parent.add(group);
  const masses = [];
  const faces = [];
  const roofs = [];
  const markings = [];
  const crowns = [];
  const gables = [];
  const ponds = [];
  const bounds = new THREE.Box3();
  const extent = new THREE.Vector3();
  for (const block of chunk.blocks) {
    const { x, z, row, column, district } = block;
    // R7-5: a real-scale block carries its own slab rectangle (`extent`) and its paint; it has no 48 m pitch to mark out.
    const [ex0, ez0, ex1, ez1] = block.extent ?? [x - pitch / 2, z - pitch / 2, x + pitch / 2, z + pitch / 2];
    bounds.expandByPoint(extent.set(ex0, 0, ez0));
    bounds.expandByPoint(extent.set(ex1, 1, ez1));
    const island = pitch - roadWidth;
    const pavement = DISTRICTS[district]?.pavement ?? CONCRETE;
    // C15: blocks with water keep their top slab around the hole (water/layout.js)
    if (block.islandPieces) {
      for (const [x0, z0, x1, z1] of block.islandPieces) masses.push(box((x0 + x1) / 2, curb / 2, (z0 + z1) / 2, x1 - x0, curb, z1 - z0, pavement));
    } else masses.push(box(x, curb / 2, z, island, curb, island, pavement));
    const west = x - pitch / 2;
    const north = z - pitch / 2;
    if (!block.real) {
      createMarkings(markings, west, north, 1, 0, city.grid);
      createMarkings(markings, west, north, 0, 1, city.grid);
      if (north + pitch === (city.roadCoordinates?.z ?? city.coordinates).at(-1)) {
        createMarkings(markings, west, north + pitch, 1, 0, city.grid);
      }
      if (west + pitch === (city.roadCoordinates?.x ?? city.coordinates).at(-1)) {
        createMarkings(markings, west + pitch, north, 0, 1, city.grid);
      }
    }

    for (const building of block.buildings) {
      const { x: bx, z: bz, width, depth, height, color, cap, style, facing } = building;
      const y = curb + height / 2;
      // R7-4: the wall, window and roof numbers ride on the mass instance (facades.js picks them).
      const wall = facades ? (style === 'house' ? houseFacade(building) : style === 'shed' ? shedFacade(building) : downtownFacade(building, block)) : null;
      masses.push({ ...box(bx, y, bz, width, height, depth, color), facade: wall });
      if (style === 'house') {
        gables.push({ ...box(bx, curb + height - 0.02, bz, width + 0.48, 1.65, depth + 0.55, building.roof), facade: facades && gableFacade(building) });
        const front = bz + facing * (depth / 2 + 0.04);
        masses.push(box(bx, curb + 1.05, front, 0.92, 2.1, 0.09, '#5e5147'));
        for (const ox of [-2.1, 2.1]) {
          masses.push(box(bx + ox, curb + 1.8, front, 1.2, 1.03, 0.1, '#e9e1d1'));
          masses.push({ ...box(bx + ox, curb + 1.8, front + facing * 0.061, 0.98, 0.83, 0.035, '#637e83'),
            facade: facades && housePane(building, ox, 1.8 - 0.415) });
        }
        continue;
      }
      if (cap && facades) roofs.push({ ...box(bx, curb + height + 0.12, bz, width + 0.24, 0.24, depth + 0.24, '#8a8275'),
        facade: style === 'shed' ? shedCoping(building) : copingFacade(building) });
      if (facades) continue;
      const wallH = height - 1.4;
      if (style !== 'shed') faces.push(
        plane(bx, y, bz + depth / 2 + 0.014, width - 0.55, wallH, color, SOUTH, 0),
        plane(bx, y, bz - depth / 2 - 0.014, width - 0.55, wallH, color, NORTH, 0),
        plane(bx + width / 2 + 0.014, y, bz, depth - 0.55, wallH, color, EAST, 0),
        plane(bx - width / 2 - 0.014, y, bz, depth - 0.55, wallH, color, WEST, 0),
      );
      if (cap) roofs.push(box(bx, curb + height + 0.12, bz, width + 0.24, 0.24, depth + 0.24, '#8a8275'));
    }
    for (const prop of block.props ?? []) {
      if (prop.shape === 'disc') ponds.push({ yaw: 0, pitch: 0, ...prop });
      else if (facades && prop.door) continue; // R7-4: the facade shader draws the shed's roll-up doors
      else if (prop.height <= 0.08 && !prop.pitch && !prop.yaw) {
        markings.push(plane(prop.x, prop.y + prop.height / 2, prop.z, prop.width, prop.depth, prop.color));
      } else masses.push({ yaw: 0, pitch: 0, ...prop, facade: facades && structureFacade(prop, district) });
    }
    if (!block.plaza) {
      for (const { x: tx, z: tz, s = 1, crown = '#4d724d', kit } of block.trees) {
        if (kit && city.assetTrees) continue;   // R7-7b-2: drawn as real tree models by game/city/street-trees.js
        // R7-7b: a street tree carries its scale and crown colour (`s` is 1 for the legacy trees, so they draw as before).
        masses.push(box(tx, curb + 1.32 * s, tz, 0.29 * s, 2.64 * s, 0.29 * s, '#6d5943'));
        crowns.push(box(tx, curb + 3.2 * s, tz, 3.5 * s, 3.4 * s, 3.3 * s, crown));
        crowns.push(box(tx + 0.62 * s, curb + 4.1 * s, tz + 0.4 * s, 2.95 * s, 2.6 * s, 2.7 * s, s === 1 ? '#789054' : crown));
      }
    }

    if (block.plaza) {
      markings.push(
        plane(x, curb + 0.012, z, 28, 28, '#a89f89'),
        plane(x, curb + 0.016, z, 5, 28, '#c6bda8'),
        plane(x, curb + 0.018, z, 28, 5, '#c6bda8'),
      );
      for (const bench of plazaBenches(block)) {
        const { x: bx, z: bz } = bench;
        masses.push(
          box(bx, curb + 0.44, bz, 1.8, 0.1, 0.52, '#765443'),
          box(bx, curb + 0.74, bz - 0.21, 1.8, 0.42, 0.1, '#765443'),
          box(bx - 0.65, curb + 0.2, bz, 0.12, 0.4, 0.45, '#3c4445'),
          box(bx + 0.65, curb + 0.2, bz, 0.12, 0.4, 0.45, '#3c4445'),
        );
      }
      for (const { x: tx, z: tz } of block.trees) {
        masses.push(
          box(tx, curb + 0.27, tz, 2.4, 0.54, 2.4, '#888379'),
          box(tx, curb + 0.56, tz, 2.15, 0.04, 2.15, '#60604a'),
          box(tx, curb + 1.55, tz, 0.25, 2.3, 0.25, '#665647'),
        );
        crowns.push(
          box(tx, curb + 3.3, tz, 3.1, 2.6, 3.15, '#657d61'),
          box(tx - 0.6, curb + 3.95, tz + 0.4, 2.55, 1.9, 2.25, '#82916d'),
        );
      }
    }
  }
  for (const prop of chunk.structures ?? []) {
    if (prop.hidden) continue;
    const { x, y, z, height, width, depth } = prop;
    const extentXZ = Math.hypot(width, depth) / 2;
    bounds.expandByPoint(extent.set(x - extentXZ, y - height / 2, z - extentXZ));
    bounds.expandByPoint(extent.set(x + extentXZ, y + height / 2, z + extentXZ));
    masses.push({ yaw: 0, pitch: 0, ...prop, facade: facades && structureFacade(prop) });
  }
  // Roof caps share the box geometry and material. Keep them at the end so
  // distance LOD can drop them by shortening the draw without uploading data.
  const massBatch = buildBatch(group, 'Building masses and sidewalks', geometries.box, materials.mass,
    separateRoofs ? masses : masses.concat(roofs), { cast: true, facades });
  buildBatch(group, 'Road markings', geometries.plane, materials.markings, markings);
  buildBatch(group, 'Canopies', geometries.crown, materials.city, crowns, { cast: true });
  buildBatch(group, 'Pitched roofs', geometries.gable, materials.mass, gables, { cast: true, facades });
  buildBatch(group, 'Ponds', geometries.disc, materials.city, ponds);
  const facade = buildBatch(group, 'Facades', geometries.plane, materials.facade, faces);
  const roof = separateRoofs ? buildBatch(group, 'Rooflines', geometries.box, materials.mass, roofs, { cast: true, facades }) : null;
  return { group, bounds, facade, roof, massBatch, massCount: masses.length, roofCount: roofs.length };
}

export function createCityView(scene, city, { wet, renderer = null, tier = 'MEDIUM', search } = {}) {
  const root = new THREE.Group();
  root.name = 'City';
  root.matrixAutoUpdate = root.matrixWorldAutoUpdate = false;
  scene.add(root);
  const geometries = {
    box: new THREE.BoxGeometry(), plane: new THREE.PlaneGeometry(), crown: new THREE.IcosahedronGeometry(0.65, 1),
  };
  const gable = new THREE.Shape().moveTo(-0.5, 0).lineTo(0.5, 0).lineTo(0, 1).closePath();
  geometries.gable = new THREE.ExtrudeGeometry(gable, { depth: 1, bevelEnabled: false })
    .translate(0, 0, -0.5).rotateY(Math.PI / 2);
  geometries.disc = new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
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
  const chunks = (city.tiles ?? city.chunks).map(tile => ({
    ...tile, ...makeChunk(city, tile, geometries, materials, root, separateRoofs, facades),
  }));
  const stream = city.expanded && createTileStream(chunks,
    ({ group }) => { group.visible = false; root.add(group); }, ({ group }) => group.removeFromParent());
  if (stream) for (const { group } of chunks) group.removeFromParent();
  const focus = new THREE.Vector3();
  const last = new THREE.Vector3(Infinity, 0, Infinity);
  let settings, night = false, localLighting = false;
  let visibleChunks = chunks.length;
  // R4-1: the tiles drawn this frame (the far field draws the others' buildings); the version changes with the set.
  let shownTiles = new Set(), shownVersion = 0;
  let firstBulb, secondBulb;

  function updateVisibility(x, z, force = false) {
    const streamed = stream && stream.update(x, z, settings.distance + 18, force);
    if (!force && !streamed && Math.hypot(x - last.x, z - last.z) < 1) return false;
    focus.set(x, 0, z);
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
      if (!group.parent) continue;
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
    get warmRoots() { return chunks.map(({ group }) => group); },
    dispose() {
      root.removeFromParent();
      const release = object => {
        if (!object.isInstancedMesh) return;
        object.dispose();
        if (object.userData.ownGeometry) object.geometry.dispose();
      };
      root.traverse(release);
      for (const { group } of chunks) if (!group.parent) group.traverse(release);
      facades?.dispose();
      materials.facade.map.dispose();
      materials.pool.map.dispose();
      for (const material of Object.values(materials)) material.dispose();
      for (const geometry of Object.values(geometries)) geometry.dispose();
    },
  };
}
