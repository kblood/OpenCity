import * as THREE from 'three';

// Each row contains the moving pivots for one visible car. Slot zero is the
// chassis, which already uses the normal instanceMatrix in Three's shader.
export function createVehiclePivots(anchors) {
  const width = anchors.length * 4;
  const inverse = new THREE.Matrix4(), local = new THREE.Matrix4();
  const matrix = new Float32Array(16);
  const uniform = { value: null };
  const cars = [];
  let capacity = 0;

  function reserve(count) {
    if (count <= capacity) return;
    capacity = Math.max(count, capacity * 2);
    uniform.value?.dispose();
    const data = new Float32Array(width * capacity * 4);
    const identity = new THREE.Matrix4().elements;
    for (let offset = 0; offset < data.length; offset += 16) data.set(identity, offset);
    uniform.value = new THREE.DataTexture(data, width, capacity, THREE.RGBAFormat, THREE.FloatType);
    uniform.value.needsUpdate = true;
  }

  function update() {
    reserve(cars.length);
    const { data } = uniform.value.image;
    let changed = false;
    for (const [row, car] of cars.entries()) {
      inverse.copy(car.root.matrixWorld).invert();
      for (const [slot, anchor] of car.pivots.entries()) {
        matrix.set(local.multiplyMatrices(inverse, anchor.matrixWorld).elements);
        const offset = (row * anchors.length + slot) * matrix.length;
        if (matrix.every((value, i) => value === data[offset + i])) continue;
        data.set(matrix, offset);
        changed = true;
      }
    }
    if (changed) uniform.value.needsUpdate = true;
    cars.length = 0;
  }

  function material(source) {
    const result = source.clone();
    // Chain a patch the source already carries (a host's material extension, e.g. vehicle-materials paint) instead of dropping it.
    const before = Object.hasOwn(result, 'onBeforeCompile') ? result.onBeforeCompile : null;
    const keyBefore = Object.hasOwn(result, 'customProgramCacheKey') ? result.customProgramCacheKey : null;
    result.customProgramCacheKey = () => `${keyBefore ? keyBefore.call(result) : ''}|vehicle-pivots`;
    result.onBeforeCompile = (shader, renderer) => {
      before?.call(result, shader, renderer);
      shader.uniforms.vehiclePivots = uniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          uniform highp sampler2D vehiclePivots;
          attribute float vehiclePivot;
        `)
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
          mat4 pivotMatrix = mat4(1.0);
          if (vehiclePivot > 0.0) {
            ivec2 at = ivec2((int(vehiclePivot) - 1) * 4, gl_InstanceID);
            pivotMatrix = mat4(texelFetch(vehiclePivots, at, 0),
              texelFetch(vehiclePivots, at + ivec2(1, 0), 0),
              texelFetch(vehiclePivots, at + ivec2(2, 0), 0),
              texelFetch(vehiclePivots, at + ivec2(3, 0), 0));
            mat3 basis = mat3(pivotMatrix);
            objectNormal = basis * (objectNormal / vec3(
              dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2])));
            #ifdef USE_TANGENT
              objectTangent = basis * objectTangent;
            #endif
          }
        `)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          transformed = (pivotMatrix * vec4(transformed, 1.0)).xyz;
        `);
    };
    return result;
  }

  return {
    anchors, cars, reserve, update, material,
    dispose() { uniform.value?.dispose(); },
  };
}
