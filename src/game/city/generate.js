import { Euler, Quaternion } from 'three';
import { createLaneGraph } from './lane-graph.js';
import { expandCity } from './expanded.js';
import { subtractRects } from '../water/layout.js';
import { LEGACY_SCALE } from './scale.js';

export const DEFAULT_SEED = 1704;
// R7: the dimensions live in scale.js (CITY_SCALE); GRID stays the name every consumer imports.
export const GRID = LEGACY_SCALE.grid;
const COLORS = ['#b2a28b', '#a69b83', '#aa7057', '#d2bc9e', '#889895', '#a97d66', '#a7aba2', '#d5cbbb'];

function randomSequence(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

export function plazaBenches({ x, z }) {
  return [-9, 9].flatMap(dz => [-5, 5].map(dx => ({ x: x + dx, z: z + dz })));
}

export function generateCity({ seed = DEFAULT_SEED, blocks = GRID.blocks, expanded = false } = {}) {
  if (!Number.isSafeInteger(seed)) throw new TypeError('City seed must be a safe integer');
  if (!Number.isInteger(blocks) || blocks < 2 || blocks > 12) throw new RangeError('City needs 2–12 blocks per side');
  const { pitch, roadWidth, sidewalk, curb, chunkSize } = GRID;
  const { footprint, height: tall } = LEGACY_SCALE.downtown;
  const halfRoad = roadWidth / 2;
  const cityEdge = blocks * pitch / 2 + halfRoad + 1.5;
  const coordinates = Array.from({ length: blocks + 1 }, (_, index) => (index - blocks / 2) * pitch);
  const island = pitch - roadWidth;
  const plot = (island - 2 * sidewalk) / 2;
  const random = randomSequence(seed);
  const plan = [];
  const chunks = [];
  const sidewalkSpawns = [];
  const chunkColumns = Math.ceil(blocks / chunkSize);
  const center = Math.floor(blocks / 2);
  let repairLot;

  for (let row = 0; row < blocks; row++) {
    for (let column = 0; column < blocks; column++) {
      const x = coordinates[column];
      const z = coordinates[row];
      const plaza = row === center && column === center;
      const block = { x: x + pitch / 2, z: z + pitch / 2, row, column, plaza, buildings: [], trees: [] };
      if (plaza) {
        for (const ox of [-10.5, 10.5]) {
          for (const oz of [-10.5, 10.5]) block.trees.push({ x: block.x + ox, z: block.z + oz });
        }
      } else {
        for (const ox of [-1, 1]) {
          for (const oz of [-1, 1]) {
            const width = plot * (footprint.min + random() * footprint.range);
            const depth = plot * (footprint.min + random() * footprint.range);
            const height = Math.round(tall.base + random() * tall.range + random() ** 3 * tall.tall);
            const building = {
              x: block.x + ox * plot / 2, z: block.z + oz * plot / 2, width, depth, height,
              color: COLORS[Math.floor(random() * COLORS.length)], cap: random() > 0.35,
            };
            if (row === center && column === center - 1 && ox === 1 && oz === -1) {
              repairLot = [building.x, curb + .01, building.z];
            } else block.buildings.push(building);
          }
        }
      }
      plan.push(block);
      sidewalkSpawns.push({ position: [x + halfRoad + sidewalk * 0.5, curb, z + 20], yaw: Math.PI });
      const chunkRow = Math.floor(row / chunkSize);
      const chunkColumn = Math.floor(column / chunkSize);
      const index = chunkRow * chunkColumns + chunkColumn;
      const chunk = chunks[index] ??= { row: chunkRow, column: chunkColumn, blocks: [] };
      chunk.blocks.push(block);
    }
  }

  const { graph: laneGraph, spawns: vehicleSpawns } = createLaneGraph(coordinates, roadWidth);
  const hospitals = [...new Set([center * blocks + center, 0, blocks - 1, (blocks - 1) * blocks, blocks ** 2 - 1])]
    .map((index, i) => ({ ...sidewalkSpawns[index], id: `hospital-${i + 1}` }));
  const city = {
    seed, grid: { ...GRID, blocks }, coordinates, cityEdge, blocks: plan, chunks, laneGraph, repairLot,
    spawns: { player: sidewalkSpawns[center * blocks + center], sidewalks: sidewalkSpawns, vehicles: vehicleSpawns, hospitals },
  };
  return expanded ? expandCity(city, randomSequence(seed ^ 0x7d126a95)) : city;
}

// Each chunk uses one compound body. Camera obstacles use the same boxes as physics.
export function cityCollisionLayout(city) {
  const { pitch, roadWidth, curb } = city.grid;
  const island = pitch - roadWidth;
  const chunks = (city.tiles ?? city.chunks).map(({ blocks, structures, ...tile }) => {
    const surfaces = [];
    const buildings = [];
    for (const block of blocks) {
      // C15: a block with water in it (the canal, the park's pond, lido and fen) keeps its top slab around the hole
      if (block.islandPieces) {
        for (const [x0, z0, x1, z1] of block.islandPieces) surfaces.push({ center: [(x0 + x1) / 2, curb / 2, (z0 + z1) / 2], size: [x1 - x0, curb, z1 - z0] });
      } else surfaces.push({ center: [block.x, curb / 2, block.z], size: [island, curb, island] });
      for (const { x, z, width, height, depth } of block.buildings) {
        buildings.push({ center: [x, curb + height / 2, z], size: [width, height, depth] });
      }
      for (const prop of block.props ?? []) {
        if (prop.solid) buildings.push({ center: [prop.x, prop.y, prop.z], size: [prop.width, prop.height, prop.depth] });
      }
      for (const { x, z, s = 1, trunk = 0.35 * s, trunkH = 2.5 * s } of block.trees) {
        buildings.push(block.plaza
          ? { center: [x, curb + 0.27, z], size: [2.4, 0.54, 2.4] }
          : { center: [x, curb + trunkH / 2, z], size: [trunk, trunkH, trunk] });
      }
    }
    for (const prop of structures ?? []) {
      if (!prop.solid) continue;
      const { x, y, z, width, height, depth, pitch = 0, yaw = 0 } = prop;
      const orientation = pitch || yaw ? new Quaternion().setFromEuler(new Euler(pitch, yaw, 0, 'YXZ')).toArray() : undefined;
      buildings.push({ center: [x, y, z], size: [width, height, depth], orientation });
    }
    return { ...tile, surfaces, buildings };
  });
  const reach = 2 * city.cityEdge + 2;
  const edge = city.cityEdge + 0.5;
  const borders = [
    { center: [-edge, 4, 0], size: [1, 10, reach] }, { center: [edge, 4, 0], size: [1, 10, reach] },
    { center: [0, 4, -edge], size: [reach, 10, 1] }, { center: [0, 4, edge], size: [reach, 10, 1] },
  ];
  const ground = { center: [0, -0.5, 0], size: [reach, 1, reach] };
  // C15: with water the ground is a 12 m slab around the cut-outs; its faces are the quay and canal walls.
  const grounds = city.water
    ? subtractRects([-reach / 2, -reach / 2, reach / 2, reach / 2], city.water.holes)
      .map(([x0, z0, x1, z1]) => ({ center: [(x0 + x1) / 2, -6, (z0 + z1) / 2], size: [x1 - x0, 12, z1 - z0] }))
    : [ground];
  return {
    ground, grounds,
    chunks,
    borders,
    waterBeds: city.water ? city.water.beds.filter(bed => bed.colliders) : [],
  };
}
