import { addDistrictBlock, districtAt, districtFor } from './districts.js';
import { createLaneGraph } from './lane-graph.js';
import { addHighway, highwayPlan } from './highway.js';
import { placeLandmarks } from './landmarks.js';
import { LEGACY_SCALE } from './scale.js';
import { transitStructures } from '../transit/structures.js';
import transitData from '../transit/data/opencity.transit.json' with { type: 'json' };
import { applyWater } from '../water/layout.js';

export function expandCity(city, random) {
  const { blocks, pitch, sidewalk, curb, roadWidth, chunkSize } = city.grid;
  const origin = city.coordinates[0];
  const extension = { ...LEGACY_SCALE.expansion };
  const { boost } = LEGACY_SCALE.downtown;
  const coordinates = (before, after) => Array.from({ length: blocks + 1 + before + after },
    (_, index) => origin + (index - before) * pitch);
  const x = coordinates(extension.west, extension.east);
  const z = coordinates(extension.north, extension.south);
  const border = roadWidth / 2 + 1.5;
  const roadBounds = { minX: x[0] - border, maxX: x.at(-1) + border, minZ: z[0] - border, maxZ: z.at(-1) + border };
  city.expanded = true;
  city.roadCoordinates = { x, z };
  city.roadBounds = roadBounds;
  city.streetEdge = Math.max(...Object.values(roadBounds).map(Math.abs));
  city.cityEdge = city.streetEdge;
  city.tiles = new Map();
  city.districtBlocks = [];
  city.landmarks = [];
  city.rampEnds = [];
  city.parkPaths = [];

  function getTile(column, row) {
    const tx = Math.floor(column / chunkSize), tz = Math.floor(row / chunkSize);
    const id = `${tx}:${tz}`;
    if (!city.tiles.has(id)) city.tiles.set(id, {
      id, column: tx, row: tz, blocks: [], structures: [],
      minX: origin + tx * chunkSize * pitch, maxX: origin + (tx + 1) * chunkSize * pitch,
      minZ: origin + tz * chunkSize * pitch, maxZ: origin + (tz + 1) * chunkSize * pitch,
    });
    return city.tiles.get(id);
  }

  for (const block of city.blocks) {
    block.district = 'downtown';
    for (const building of block.buildings) {
      building.height = Math.round(building.height * (boost.min + random() * boost.range));
      building.color = ['#9ea9aa', '#8e9ba8', '#aba59b', '#a8a6a4', '#738997'][Math.floor(random() * 5)];
    }
    getTile(block.column, block.row).blocks.push(block);
  }
  for (let row = -extension.north; row < blocks + extension.south; row++) {
    for (let column = -extension.west; column < blocks + extension.east; column++) {
      const district = districtFor(row, column, blocks);
      if (district === 'downtown') continue;
      const bx = origin + (column + 0.5) * pitch, bz = origin + (row + 0.5) * pitch;
      const block = { x: bx, z: bz, row, column, district, coreSize: blocks, buildings: [], trees: [] };
      addDistrictBlock(block, random, curb);
      if (block.pond) {
        city.parkPaths.push([[bx, bz - 16.8], [bx - 13.2, bz - 13.2], [bx - 13.2, bz + 13.2], [bx, bz + 16.8]]);
        city.parkPaths.push([[bx, bz - 16.8], [bx + 13.2, bz - 13.2], [bx + 13.2, bz + 13.2], [bx, bz + 16.8]]);
      } else if (district === 'park') {
        city.parkPaths.push([[bx, bz - 17.5], [bx, bz], [bx, bz + 17.5]]);
        city.parkPaths.push([[bx - 17.5, bz], [bx, bz + 0.2], [bx + 17.5, bz]]);
      }
      getTile(column, row).blocks.push(block);
      city.districtBlocks.push(block);
      city.spawns.sidewalks.push({ position: [bx - pitch / 2 + (roadWidth + sidewalk) / 2, curb, bz - 4], yaw: Math.PI });
    }
  }
  const accessX = city.coordinates[Math.floor(blocks / 2)];
  const highway = highwayPlan(city.streetEdge, accessX);
  const { graph, spawns } = createLaneGraph(city.coordinates, roadWidth, {
    x, z, offsetX: extension.west, offsetZ: extension.north,
    district: point => districtAt(city, point),
    spurs: highway.spurs,
  });
  city.laneGraph = graph;
  const legacyLanes = new Set(city.spawns.vehicles.map(spawn => spawn.lane));
  city.districtVehicleSpawns = spawns.filter(spawn => !legacyLanes.has(spawn.lane) &&
    Math.abs(spawn.position[0]) < city.streetEdge && Math.abs(spawn.position[2]) < city.streetEdge);
  function add(item) {
    const column = Math.floor((item.x - origin) / pitch), row = Math.floor((item.z - origin) / pitch);
    getTile(column, row).structures.push(item);
  }
  addHighway(city, highway, add);
  placeLandmarks(city, add);
  applyWater(city, add);
  // T1 transit: bus stop furniture and the elevated metro (the line data decides where)
  for (const item of transitStructures(transitData)) add(item);
  city.tiles = [...city.tiles.values()];
  return city;
}
