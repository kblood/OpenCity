import { ShaderChunk } from 'three';

// The vehicle binding still sets the actual lamp materials. Batch the opaque
// lenses using their current emissive value instead of duplicating that logic.
export function lampChannel(name) {
  const pair = /^Lamp_(Head|Tail|Brake|Reverse)_[LR]$/.exec(name);
  if (pair) return pair[1];
  const indicator = /^Lamp_Indicator_[FR]([LR])$/.exec(name);
  if (indicator) return `Indicator_${indicator[1]}`;
  return null;
}

export function instancedLampMaterial(source) {
  const material = source.clone();
  // Chain a patch the source already carries (a host's material extension) instead of dropping it.
  const before = Object.hasOwn(material, 'onBeforeCompile') ? material.onBeforeCompile : null;
  const keyBefore = Object.hasOwn(material, 'customProgramCacheKey') ? material.customProgramCacheKey : null;
  material.customProgramCacheKey = () => `${keyBefore ? keyBefore.call(material) : ''}|vehicle-lamp-instances`;
  material.onBeforeCompile = (shader, renderer) => {
    before?.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vVehicleEmission;
      `)
      .replace('#include <color_vertex>', `
        ${ShaderChunk.color_vertex.replace('vColor.xyz *= instanceColor.xyz;', '')}
        vVehicleEmission = instanceColor;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vVehicleEmission;
      `)
      .replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = vVehicleEmission;');
  };
  return material;
}

