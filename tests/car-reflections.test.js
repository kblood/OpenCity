// Car reflections (GameSystems vehicle/reflections.js): which materials reflect the surround, and the game-wide specular-only
// environment policy. The surround itself needs WebGL: tools/scratch-lab (env=on) and the GPU smokes draw it.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { REFLECTION_SKIP, specularOnlyEnvironment } from '../src/vendor/extensions/vehicle/reflections.js';

test('the car exterior reflects the surround and the cabin does not, by material name, on every model', () => {
  const exterior = ['Paint', 'Paint_DeepPetrol_MetallicClearcoat', 'Paint_Caliper', 'Glass_Laminated_Smoke', 'Glass_Tinted', 'Glass',
    'Metal_MachinedRim', 'Metal_Chrome', 'Wheel_Alloy', 'Trim_SatinGraphite', 'Trim_GlossBlack', 'Plastic_Textured', 'Rubber_Tire', 'Tire',
    'Lamp_LED_Red', 'Lens_Clear', 'Lettering_Silver', 'Bumper_Steel', 'Box_Skin', 'Plate', 'LOD_Atlas', 'BrakeCaliper_OxideRed'];
  const cabin = ['Leather_Charcoal', 'Leather_Seat', 'Carpet_Anthracite', 'Carpet', 'Display_Cyan', 'Display_Screen', 'Cavity_Black', 'Headliner',
    'Interior_Plastic', 'Interior_SoftTouch', 'Fabric_Seat', 'Seat_Fabric', 'Gauge_Face', 'Cargo_Floor', 'Cargo_Liner', 'Engine_Metal',
    'Reservoir_White', '__cargo_volume'];
  for (const name of exterior) assert.equal(REFLECTION_SKIP.test(name), false, name);
  for (const name of cabin) assert.equal(REFLECTION_SKIP.test(name), true, name);
});

test('environment maps light specular only, once, for every material (the hemisphere is the diffuse sky)', () => {
  const before = THREE.ShaderChunk.lights_fragment_maps;
  assert.match(before, /iblIrradiance \+= getIBLIrradiance\( geometryNormal \);/);
  assert.equal(specularOnlyEnvironment(THREE), true);
  const after = THREE.ShaderChunk.lights_fragment_maps;
  assert.doesNotMatch(after, /iblIrradiance \+= getIBLIrradiance/);
  assert.match(after, /radiance \+= getIBLRadiance/, 'the reflections stay');
  assert.equal(specularOnlyEnvironment(THREE), true, 'a second call is a no-op');
  assert.equal(THREE.ShaderChunk.lights_fragment_maps, after);
});
