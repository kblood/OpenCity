import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createCarMaterials } from '../src/game/vehicles/car-materials.js';
import { SKY_GLASS, setSkyGlass, skyGlassSky } from '../src/vendor/extensions/vehicle-render/index.js';

// M1-E wiring: the vehicle-materials kit behind the vehicle renderer's hooks (docs/M1E_MATERIALS_NOTES.md).
test('M1-E car materials: ?carMaterials=off is the old renderer, the tier follows the governor, the sky follows the hemisphere', () => {
  assert.equal(createCarMaterials({ scene: new THREE.Scene(), renderer: null, search: '?carMaterials=off' }), null);

  const scene = new THREE.Scene();
  const hemisphere = new THREE.HemisphereLight('#9ec3ff', '#3a3530', 1.2);
  scene.add(hemisphere);
  let invalidated = 0;
  const cars = createCarMaterials({ scene, renderer: null, quality: 'LOW', invalidate: () => invalidated++,
    search: '?carMaterialsBake=off' });
  assert.ok(cars, 'on by default');
  for (const hook of ['onSourceLoaded', 'warm', 'scratches']) assert.ok(cars.hooks[hook], `vehicle-render hook ${hook}`);
  assert.equal(cars.materials.quality, 'LOW', 'the start tier reaches the kit');

  // The governor's tier steps reach the kit (uniforms only there: the kit's own tests check that nothing compiles).
  for (const tier of ['MINIMAL', 'HIGH', 'MEDIUM', 'MEDIUM']) {
    cars.setQuality(tier);
    assert.equal(cars.materials.quality, tier);
  }

  // At rest a frame asks for no redraw; a night sky (a new hemisphere colour) reaches the paint and the sky glass. The flat
  // hemisphere sky reaches the metallic flakes at a reduced share (the milky veil of blind review 1).
  let skies = 0;
  const setSky = cars.materials.setSkyFromHemisphere;
  const options = [];
  cars.materials.setSkyFromHemisphere = (light, opts) => { skies++; options.push(opts); return setSky(light, opts); };
  cars.frame();
  cars.frame();
  assert.equal(skies, 1, 'an unchanged sky is not pushed again');
  assert.ok(options[0]?.base > 0 && options[0].base < 1, 'the flakes mirror a reduced share of the flat sky');
  const daySky = skyGlassSky().clone();
  hemisphere.color.set('#101830');
  hemisphere.intensity = 0.42;
  cars.frame();
  assert.equal(skies, 2, 'the night sky reaches the paint');
  assert.ok(skyGlassSky().r < daySky.r * 0.2 && Math.max(...skyGlassSky().toArray()) < 0.05, 'and darkens the windscreens');
  // With a colour background (time-weather's sky) the panes mirror that sky: the hemisphere keeps a 0.42 floor at night that
  // would still light them.
  hemisphere.color.set('#e0eef0');
  scene.background = new THREE.Color('#a8c9df');
  cars.frame();
  assert.deepEqual(skyGlassSky().toArray(), scene.background.toArray(), 'the day sky');
  scene.background.set('#14213e');
  cars.frame();
  assert.equal(skies, 4, 'a sky change alone is pushed too');
  assert.ok(Math.max(...skyGlassSky().toArray()) < 0.05, 'the night sky, not the hemisphere floor');
  assert.equal(invalidated, 0, 'nothing to bake or upload: no extra frames');
  cars.dispose();
  setSkyGlass(...SKY_GLASS.sky.split(',').map(Number));
});
