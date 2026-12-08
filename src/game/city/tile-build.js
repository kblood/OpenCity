// R4-5: one city tile's instanced batches as plain data: instance matrices, colours and facade attributes in typed arrays, the
// bounding sphere of each batch and the tile's bounds. The city view used to build these on the main thread for every tile at
// boot (makeChunk); now a Worker (tile-worker.js) runs this same code and hands the buffers back as transferables, and the view
// only wraps them in InstancedMeshes (mountTile in view.js). The view's synchronous path (?tileWorker=off, node tests) calls it
// too, so both paths produce the same buffers; tests/tile-build.test.js pins them to the pre-R4-5 build bit for bit.
//
// Engine use is pure math and geometry (no renderer, no DOM): it runs in a Worker.
import * as THREE from 'three';
import { ATTRIBUTES, STRIDE, packFacade } from '../../vendor/extensions/facades/params.js';
import { plazaBenches } from './generate.js';
import { DISTRICTS } from './districts.js';
import {
  copingFacade, downtownFacade, gableFacade, houseFacade, housePane, shedCoping, shedFacade, structureFacade,
} from './facades.js';

const CONCRETE = '#b7b1a2';
const MARKINGS = { yellow: '#deba64', white: '#e4dfcb' };
const NORTH = Math.PI;
const EAST = Math.PI / 2;
const SOUTH = 0;
const WEST = -Math.PI / 2;

/** The shared unit geometries the city batches instance (the view draws them; the builder reads their bounding spheres). */
export function tileGeometries() {
  const gable = new THREE.Shape().moveTo(-0.5, 0).lineTo(0.5, 0).lineTo(0, 1).closePath();
  return {
    box: new THREE.BoxGeometry(), plane: new THREE.PlaneGeometry(), crown: new THREE.IcosahedronGeometry(0.65, 1),
    gable: new THREE.ExtrudeGeometry(gable, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5).rotateY(Math.PI / 2),
    disc: new THREE.CylinderGeometry(0.5, 0.5, 1, 32),
  };
}

export function box(x, y, z, width, height, depth, color) {
  return { x, y, z, width, height, depth, color, yaw: 0, pitch: 0 };
}

export function plane(x, y, z, width, height, color, yaw = 0, pitch = -Math.PI / 2) {
  return { x, y, z, width, height, depth: 1, color, yaw, pitch };
}

const transform = new THREE.Object3D();
const tint = new THREE.Color();
const local = new THREE.Matrix4();
const sphere = new THREE.Sphere();

/**
 * One batch's buffers, exactly as InstancedMesh.setMatrixAt / setColorAt / facades.attach / computeBoundingSphere wrote them
 * when the view built the mesh itself. `faceted` batches carry the packed facade attributes (count x STRIDE).
 */
export function packBatch(name, geometry, material, instances, { cast = false, receive = true, faceted = false, geometries }) {
  if (!instances.length) return null;
  const count = instances.length;
  const matrix = new Float32Array(count * 16);
  const color = new Float32Array(count * 3).fill(1);
  for (let index = 0; index < count; index++) {
    const item = instances[index];
    transform.position.set(item.x, item.y, item.z);
    transform.rotation.set(item.pitch, item.yaw, 0, 'YXZ');
    transform.scale.set(item.width, item.height, item.depth);
    transform.updateMatrix();
    transform.matrix.toArray(matrix, index * 16);
    tint.set(item.color).toArray(color, index * 3);
  }
  // The four vec4 facade attributes (facades runtime.js facadeAttributes: the packed spec split by attribute).
  let facade = null;
  if (faceted && instances.some(item => item.facade)) {
    const packed = new Float32Array(STRIDE);
    facade = ATTRIBUTES.map(() => new Float32Array(count * 4));
    for (let index = 0; index < count; index++) {
      packFacade(packed, 0, instances[index].facade ?? null);
      for (let a = 0; a < 4; a++) for (let k = 0; k < 4; k++) facade[a][index * 4 + k] = packed[a * 4 + k];
    }
  }
  // InstancedMesh.computeBoundingSphere: the unit geometry's sphere through each instance matrix, unioned.
  const base = geometries[geometry];
  if (base.boundingSphere === null) base.computeBoundingSphere();
  const bounds = new THREE.Sphere().makeEmpty();
  for (let index = 0; index < count; index++) {
    local.fromArray(matrix, index * 16);
    bounds.union(sphere.copy(base.boundingSphere).applyMatrix4(local));
  }
  return { name, geometry, material, count, matrix, color, facade, cast, receive, sphere: [...bounds.center.toArray(), bounds.radius] };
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

/**
 * The batches of one tile (`chunk`: a city tile or a core-map chunk). `facades`: the R7-4 facade numbers ride on the masses
 * (false is `?facades=off`, the old flat window planes); `separateRoofs`: roof caps in a batch of their own (a test switch).
 * Returns { bounds: [minX, minY, minZ, maxX, maxY, maxZ], massCount, roofCount, batches } with the batches in the order the
 * view adds them to the tile group (a null batch is an empty one, not drawn).
 */
export function buildTileData(city, chunk, { separateRoofs = false, facades = true, geometries }) {
  const { pitch, curb, roadWidth } = city.grid;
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
    const { x, z, district } = block;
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
  const faceted = facades;
  const batches = [
    packBatch('Building masses and sidewalks', 'box', 'mass', separateRoofs ? masses : masses.concat(roofs), { cast: true, faceted, geometries }),
    packBatch('Road markings', 'plane', 'markings', markings, { geometries }),
    packBatch('Canopies', 'crown', 'city', crowns, { cast: true, geometries }),
    packBatch('Pitched roofs', 'gable', 'mass', gables, { cast: true, faceted, geometries }),
    packBatch('Ponds', 'disc', 'city', ponds, { geometries }),
    packBatch('Facades', 'plane', 'facade', faces, { geometries }),
    separateRoofs ? packBatch('Rooflines', 'box', 'mass', roofs, { cast: true, faceted, geometries }) : null,
  ];
  return { bounds: [...bounds.min.toArray(), ...bounds.max.toArray()], massCount: masses.length, roofCount: roofs.length, batches };
}

/** Instances a tile draws (a rough cost of mounting it). */
export const tileInstances = data => data.batches.reduce((n, batch) => n + (batch?.count ?? 0), 0);
