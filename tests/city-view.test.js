import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene } from 'three';
import { generateCity } from '../src/game/city/generate.js';
import { createCityView } from '../src/game/city/view.js';

test('roof LOD shortens the box batch and invalidates the shadow cache', t => {
  const document = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ getContext: () => ({ fillRect() {} }) }),
  } });
  t.after(() => {
    if (document) Object.defineProperty(globalThis, 'document', document);
    else delete globalThis.document;
  });
  const scene = new Scene();
  const city = generateCity({ seed: 1704 });
  const view = createCityView(scene, city);
  t.after(() => view.dispose());
  const chunk = city.chunks.find(({ blocks }) => blocks.some(block => block.buildings.some(building => building.cap)));
  const mesh = scene.getObjectByName(`City ${chunk.row},${chunk.column}`)
    .getObjectByName('Building masses and sidewalks');
  const { x, z } = chunk.blocks[0];
  const allBoxes = mesh.count;
  const roofs = chunk.blocks.flatMap(block => block.buildings).filter(building => building.cap).length;
  const buffer = mesh.instanceMatrix;
  const bounds = mesh.boundingSphere;

  view.setQuality({ distance: Infinity, facade: 0, roof: 20 }, x, z);
  assert.equal(mesh.count, allBoxes);
  assert.equal(view.updateVisibility(x + 1000, z), true);
  assert.equal(mesh.count, allBoxes - roofs);
  assert.equal(view.updateVisibility(x + 1001, z), false);
  assert.equal(view.updateVisibility(x, z), true);
  assert.equal(mesh.count, allBoxes);
  assert.equal(mesh.instanceMatrix, buffer);
  assert.equal(mesh.boundingSphere, bounds);
});
