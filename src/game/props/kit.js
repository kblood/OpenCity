// The pictures of the street furniture. Original low-poly shapes, each one a single merged geometry with vertex colours so a kind is
// one InstancedMesh (one draw) and a loose prop is one Mesh. Local space: the origin is the middle of the prop's base, +Y up, and the
// prop faces local +Z (the road). `centered(kind)` moves the origin to the body's centre for the pieces that fly or fall.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function part(geometry, color, [x = 0, y = 0, z = 0] = [], rotate) {
  const g = geometry;
  if (rotate) g.rotateX(rotate[0]).rotateY(rotate[1]).rotateZ(rotate[2]);
  g.translate(x, y, z);
  g.deleteAttribute('uv');
  const tint = new THREE.Color(color);
  const colors = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}
const box = (w, h, d, color, at, rotate) => part(new THREE.BoxGeometry(w, h, d), color, at, rotate);
// `open` leaves the end caps off (a cap that is buried in another part is never seen, and the street holds hundreds of these).
const cylinder = (rt, rb, h, color, at, rotate, segments = 6, open = false) => part(new THREE.CylinderGeometry(rt, rb, h, segments, 1, open), color, at, rotate);
const dome = (r, color, at) => part(new THREE.SphereGeometry(r, 8, 2, 0, Math.PI * 2, 0, Math.PI / 2), color, at);
const merge = parts => mergeGeometries(parts);

const RED = '#b5342a', DARK_RED = '#8e2a22', STEEL = '#8c9399', GREEN = '#3f5d4c', DARK_GREEN = '#2f473a', WOOD = '#8b5c36', PLANK = '#a8774a',
  PAINT = '#d8d2c0', IRON = '#3a4046', YELLOW = '#e0b83c';

// The hydrant is split where it pops: the stub stays in the ground, the cap and nozzles fly.
const hydrantStub = () => [cylinder(0.21, 0.23, 0.08, STEEL, [0, 0.04, 0]), cylinder(0.15, 0.17, 0.22, RED, [0, 0.19, 0], undefined, 6, true)];
const hydrantCap = () => [cylinder(0.14, 0.15, 0.2, RED, [0, 0.0, 0], undefined, 6, true), dome(0.15, DARK_RED, [0, 0.1, 0]),
  cylinder(0.06, 0.06, 0.4, RED, [0, 0.02, 0], [0, 0, Math.PI / 2], 5, true), cylinder(0.075, 0.075, 0.05, STEEL, [0.2, 0.02, 0], [0, 0, Math.PI / 2], 6),
  cylinder(0.075, 0.075, 0.05, STEEL, [-0.2, 0.02, 0], [0, 0, Math.PI / 2], 6), cylinder(0.05, 0.05, 0.06, STEEL, [0, 0.12, 0.15], [Math.PI / 2, 0, 0], 5)];

export function createKit() {
  const stub = merge(hydrantStub());
  // The cap's own origin is its middle, which sits about 0.42 m above the stub's base.
  const capParts = hydrantCap();
  const cap = merge(capParts);
  const geometries = {
    hydrant: merge([...hydrantStub(), ...hydrantCap().map(g => g.translate(0, 0.42, 0))]),
    hydrantStub: stub,
    hydrantCap: cap,
    bin: merge([cylinder(0.27, 0.24, 0.84, GREEN, [0, 0.42, 0], undefined, 8), cylinder(0.3, 0.3, 0.06, DARK_GREEN, [0, 0.87, 0], undefined, 8),
      box(0.06, 0.04, 0.2, STEEL, [0, 0.91, 0.1])]),
    bench: merge([box(1.8, 0.06, 0.2, WOOD, [0, 0.45, 0.12]), box(1.8, 0.06, 0.2, PLANK, [0, 0.45, -0.1]),
      box(1.8, 0.1, 0.05, WOOD, [0, 0.78, -0.27]), box(1.8, 0.1, 0.05, PLANK, [0, 0.62, -0.27]),
      box(0.07, 0.45, 0.5, IRON, [-0.78, 0.225, 0]), box(0.07, 0.45, 0.5, IRON, [0.78, 0.225, 0]),
      box(0.07, 0.4, 0.07, IRON, [-0.78, 0.65, -0.26]), box(0.07, 0.4, 0.07, IRON, [0.78, 0.65, -0.26])]),
    fence: merge([box(2.4, 0.07, 0.1, PAINT, [0, 0.28, 0]), box(2.4, 0.07, 0.1, PAINT, [0, 0.66, 0]),
      ...[-1.1, -0.66, -0.22, 0.22, 0.66, 1.1].map(x => box(0.12, 0.84, 0.05, PAINT, [x, 0.42, 0.06])),
      box(0.14, 0.9, 0.14, PLANK, [-1.2, 0.45, 0]), box(0.14, 0.9, 0.14, PLANK, [1.2, 0.45, 0])]),
    bollard: merge([cylinder(0.14, 0.15, 0.82, STEEL, [0, 0.41, 0], undefined, 6, true), cylinder(0.145, 0.145, 0.09, YELLOW, [0, 0.62, 0], undefined, 6, true),
      dome(0.14, STEEL, [0, 0.82, 0]), cylinder(0.2, 0.2, 0.05, IRON, [0, 0.025, 0], undefined, 6)]),
    // A fallen lamp post: the pole and its arm, origin at the pole's centre (the body's centre).
    lamp: merge([box(0.15, 5.5, 0.15, '#4a525b', [0, 0, 0]), box(0.32, 0.15, 1.18, '#4a525b', [0, 2.7, 0.52]), box(0.26, 0.08, 0.43, '#d7c8a8', [0, 2.59, 1])]),
  };
  // Body centre heights, for the pieces that are drawn loose.
  const centre = { bin: 0.45, bench: 0.425, fence: 0.45, lamp: 0, hydrant: 0 };
  const loose = {
    bin: geometries.bin.clone().translate(0, -centre.bin, 0),
    bench: geometries.bench.clone().translate(0, -centre.bench, 0),
    fence: geometries.fence.clone().translate(0, -centre.fence, 0),
    lamp: geometries.lamp,
    hydrant: geometries.hydrantCap,
  };
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.15 });
  return {
    geometries, loose, material,
    dispose() { for (const g of [...Object.values(geometries), ...Object.values(loose)]) g.dispose(); material.dispose(); },
  };
}
