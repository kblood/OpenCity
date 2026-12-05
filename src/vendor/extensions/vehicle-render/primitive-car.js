import * as THREE from 'three';
import { vehicleVisualNodes } from '../vehicle/visuals.js';

// The `carVisual: 'box'` test car: a plain box body, cabin and pane with the wheel hierarchy the binding steers. Physics is unchanged.
export function primitiveCar(definition, lod) {
  const [width, height, length] = definition.dimensionsM;
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: '#b8452f', roughness: 0.45, metalness: 0.2 });
  const glass = new THREE.MeshStandardMaterial({ color: '#7fa3b0', transparent: true, opacity: 0.45 });
  const tire = new THREE.MeshStandardMaterial({ color: '#1c1c1c', roughness: 0.9 });
  const add = (geometry, material, [x, y, z], name) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.name = name;
    root.add(mesh);
    return mesh;
  };
  add(new THREE.BoxGeometry(width, height * 0.42, length, 14, 6, 34), paint, [0, height * 0.21 + 0.28, 0], 'Body');
  add(new THREE.BoxGeometry(width * 0.86, height * 0.34, length * 0.5, 12, 5, 16), paint, [0, height * 0.42 + 0.28 + height * 0.17, -length * 0.05], 'Box_Cabin');
  add(new THREE.BoxGeometry(width * 0.8, height * 0.26, 0.02, 6, 3, 1), glass, [0, height * 0.6 + 0.3, length * 0.2 + 0.012], 'Box_Pane');
  // The game's binding animates named pivots (steering, wheels, doors, lamps): give it the wheel hierarchy it steers and empty
  // placeholders for the rest. The crumple sees only the plain boxes above.
  for (const [label, x, z] of [['FL', 1, 1], ['FR', -1, 1], ['RL', 1, -1], ['RR', -1, -1]]) {
    const steer = new THREE.Group(), wheel = new THREE.Group();
    steer.name = `Steer_${label}`;
    wheel.name = `Wheel_${label}`;
    steer.position.set(x * (width / 2 - 0.1), 0.33, z * length * 0.32);
    const rubber = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18), tire);
    rubber.name = `Tire_${label}`;
    rubber.rotation.z = Math.PI / 2;
    root.add(steer);
    steer.add(wheel);
    wheel.add(rubber);
  }
  for (const name of vehicleVisualNodes(definition, lod)) {
    if (root.getObjectByName(name)) continue;
    const placeholder = new THREE.Group();
    placeholder.name = name;
    root.add(placeholder);
  }
  return root;
}
