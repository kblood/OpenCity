// Model-agnostic crumple deformation for any vehicle Object3D.
//
// `createCrumple({ THREE, root })` discovers every mesh under `root` (all LOD levels, skinned or not, hidden or not), sorts them into
// body, panel lining, glass and lamps by name, material and transparency heuristics, and skips wheels, tires, brakes and seats. Nothing has
// to be named or prepared: a hit is a model-space contact point, an outward contact normal and a severity (the crash's delta-v, or a
// damage amount for shots and blasts), and every vertex near the point is crushed towards a plane behind the contact:
//
//   h = (v - P) . n            height of the vertex over the contact plane (n points out of the car)
//   d = D * f(lateral / R) * (1 + w * wrinkle(v))      local crush depth, f(t) = (1 - t^2)^2, w the tier's wrinkle amount, the
//                                                      lateral distance counting horizontal offsets 1 / widthRatio (a wide footprint)
//   v' = v - n * max(0, h + d)                         everything in front of the crushed plane is pushed back onto it
//   v'' = v' + u * min(h + d, D) * b * buckle(v)       surfaces running along n (hood, roof, wings) fold sideways
//
// where u is the vertex normal with its n component removed, b the tier's buckle amount and buckle(v) a smooth fold pattern biased
// outwards. Faces that point into the hit (a door skin, a bumper face) have u = 0 and dish in cleanly; a hood or roof buckles.
// Only vertices within max(0.3 m, 1.5 D) in front of the contact plane are touched: the contact is on the surface, so metal far
// ahead of it (the nose, for a contact on the door) is not part of this dent.
//
// So a flat face caves in, a curved bumper or wing flattens and folds, and points already crushed further do not move again (a
// harder hit at the same spot deepens it, a softer one does nothing). The depth D grows with delta-v and is limited by the tier and
// by the car's own extent along the push direction. Geometry is cloned on first write, so instances that share a loaded model never
// share dents; normals are recomputed for the touched vertices only (seams that share a position and a similar original normal stay
// smooth, hard edges stay hard). All of the work happens inside `hit`, or in the jobs `hitJobs` returns for a host that spreads a
// crash over several frames (one job per struck mesh); an idle car costs nothing.
// Glass and lamps break once, through `onBreak`, when their own vertices are crushed a few centimetres, or (glass) when the metal
// round the pane is: any vertex the hit moves over FRAME_BREAK_M within FRAME_REACH_M of the pane's box breaks it.
// Crash marks: a mesh that carries a `crumple` vertex attribute (vec2, normalised, the host adds it: vehicle-materials does) gets x
// the crush each vertex took on a face turned into the hit (over CRUMPLE_MARK_DEPTH_M; a face more than 60 degrees off the push
// gets none) and y how sharply the surface there is bent now, beyond its
// shape at rest (over CRUMPLE_MARK_BEND_RAD): the spread of its triangles' normals round their mean, less that spread when whole, so a
// panel pushed in flat or turned as one piece is not bent and a fold is. A material layer draws scuffs and cracked paint from them,
// so the marks are in the dent. (Edge strain was tried first: a crush squeezes most edges of a dent by half or more, so it marked
// the whole dent as a fold: gate 19q.)
// `(?<!lamp_?)brake`: a brake disc or drum is a wheel part, a brake lamp (A8 carkit Lamp_Brake_L/R) is not.
const WHEEL = /wheel|tire|tyre|(^|[^t])rim($|[^a-z])|hub|(?<!lamp_?)brake|caliper|^steer_/i;
const INTERIOR = /interior|seat|dash|steering|pedal|gauge|cabin_in/i;
const PANEL = /door|quarter|fender|wing|hood|bonnet|trunk|boot|tailgate/i;
const GLASS = /glass|window|windshield|windscreen/i;
const LAMP = /lamp|light|led|indicator|beacon/i;
const MAX_FIT_PASSES = 3;
// A pane breaks when metal this close to its box (m) is crushed this far (m): blind review 10 had the wing and A-pillar folded back
// ~20 cm next to a whole windscreen, whose own vertices the dent never reached.
export const FRAME_BREAK_M = 0.06, FRAME_REACH_M = 0.05;
// The crush (m) the `crumple` attribute's x reaches 1 at.
export const CRUMPLE_MARK_DEPTH_M = 0.25;
// The bend (rad) beyond the rest shape the attribute's y reaches 1 at (~57 degrees: a fold doubled over).
export const CRUMPLE_MARK_BEND_RAD = 1;

// Per-tier limits. `vertices` caps the vertices one hit may move (the dent shrinks to fit rather than thinning out), `wrinkle` is
// the amplitude of the folds on the crushed surface, `buckle` how far crushed metal on surfaces along the push folds sideways (as a
// fraction of its crush), `normals` recomputes shading normals for the touched vertices.
export const CRUMPLE_TIERS = Object.freeze({
  HIGH: Object.freeze({ vertices: 14000, wrinkle: 0.32, buckle: 0.5, normals: true }),
  MEDIUM: Object.freeze({ vertices: 9000, wrinkle: 0.3, buckle: 0.45, normals: true }),
  LOW: Object.freeze({ vertices: 5000, wrinkle: 0.22, buckle: 0.38, normals: true }),
  MINIMAL: Object.freeze({ vertices: 3000, wrinkle: 0, buckle: 0.3, normals: true }),
});

// Crush depth from a crash's delta-v (m/s). The crash dissipates e = (dv - thresholdMps)^2 / 2 per kg above the elastic threshold
// into the crushed structure; a crush zone of roughly constant stiffness k per kg stores e = k x^2 / 2, so the crush x = dv' / sqrt(k)
// grows linearly with delta-v: depthPerMps is 1 / sqrt(k) of the front and rear crush zones. A car's flank (doors, sills, B-pillar) is
// far softer than its nose: a contact whose normal runs across the car crushes sideSoftness times deeper (blended by n.x^2, so a
// corner hit gets part of it). The depth is at most maxDepthM and maxFraction of the car's extent along the push.
// Delta-v is per car: in a 40 km/h (11 m/s) hit on a parked car of the same mass each car takes ~5.5 m/s, a quarter of the wall
// energy each, so the rammer's nose crushes ~24 cm and the struck door ~36 cm; the same 40 km/h into a wall (dv ~11 m/s) crushes the
// nose ~53 cm, 70 km/h into a wall saturates. Damage amounts without a delta-v (shots, blasts) dent damageDepthM * sqrt(damage).
// Visual only: health, zones and parts never read these numbers.
export const CRUMPLE_CURVE = Object.freeze({
  thresholdMps: 0.8, depthPerMps: 0.052, sideSoftness: 1.5, maxDepthM: 0.7, maxFraction: 0.36, radiusM: 0.4, radiusGain: 0.9,
  widthRatio: 1.5, damageDepthM: 0.3, minDepthM: 0.004, cornerZone: 0.22, cornerGain: 0.6,
});

export function crumpleCurve(...overrides) {
  const curve = { ...CRUMPLE_CURVE };
  for (const override of overrides) {
    for (const [key, value] of Object.entries(override ?? {})) {
      if (!(key in curve)) throw new RangeError(`Unknown crumple curve key: ${key}`);
      if (!(Number.isFinite(value) && value >= 0)) throw new RangeError(`Crumple curve ${key} must be a non-negative number`);
      curve[key] = value;
    }
  }
  return curve;
}

// Crush energy per kg of car (J/kg) a delta-v dissipates beyond the elastic threshold.
export const crumpleEnergy = (deltaV, curve = CRUMPLE_CURVE) => 0.5 * Math.max(0, deltaV - curve.thresholdMps) ** 2;
// How much softer than the nose the structure behind an outward normal is (1 front and rear, sideSoftness straight across).
export const crumpleSoftness = (normal, curve = CRUMPLE_CURVE) => {
  if (!normal) return 1;
  const length = Math.hypot(...normal) || 1;
  return 1 + (curve.sideSoftness - 1) * (normal[0] / length) ** 2;
};
// x = sqrt(2 e / k): linear in the delta-v above the threshold.
export const crumpleDepth = (deltaV, curve = CRUMPLE_CURVE, normal) =>
  Math.min(curve.maxDepthM, curve.depthPerMps * crumpleSoftness(normal, curve) * Math.sqrt(2 * crumpleEnergy(deltaV, curve)));
export const damageDepth = (damage, curve = CRUMPLE_CURVE) => Math.min(curve.maxDepthM, curve.damageDepthM * Math.sqrt(Math.max(0, damage)));
export const crumpleRadius = (depth, curve = CRUMPLE_CURVE) => curve.radiusM + curve.radiusGain * depth;
const falloff = t => t >= 1 ? 0 : (1 - t * t) ** 2;
// The dent's footprint: what strikes a car (another car's bumper and nose, a wall, a kerb-side pole's base) meets it in a band that
// is wider along the ground than it is tall, so the crush reaches `wide` times further horizontally across the face than vertically.
// `lx, ly, lz` is the offset from the contact with its n component removed; returns the distance to compare with the radius. A hit
// from above or below (n near vertical) stays round.
function footprint(lx, ly, lz, n, wide) {
  const all = lx * lx + ly * ly + lz * lz;
  if (wide === 1) return Math.sqrt(all);
  const ax = -n[1] * n[0], ay = 1 - n[1] * n[1], az = -n[1] * n[2];
  const length = Math.sqrt(ax * ax + ay * ay + az * az);
  if (length < 0.3) return Math.sqrt(all);
  const up = (lx * ax + ly * ay + lz * az) / length;
  return Math.sqrt(up * up + Math.max(0, all - up * up) / (wide * wide));
}
// Smooth, deterministic folds: a function of position only, so vertices split along a UV or normal seam move together.
const wrinkle = (x, y, z) => 0.6 * Math.sin(7.3 * x + 3.1 * z + 1.7) * Math.cos(6.1 * y - 4.3 * z) + 0.4 * Math.sin(11.9 * y + 5.3 * x - 2.1 * z);
// Fold pattern for buckling, in [-0.25, 1]: mostly outwards (crushed sheet metal bulges), with a few creases pulled in.
const buckle = (x, y, z) => 0.375 + 0.625 * Math.sin(5.7 * x - 4.9 * y + 6.3 * z + 0.4) * Math.cos(4.1 * x + 3.3 * z);

const named = (node, root, pattern) => {
  for (let at = node; at; at = at === root ? null : at.parent) if (pattern.test(at.name ?? '')) return true;
  return false;
};
const materialsOf = node => [node.material].flat().filter(Boolean);

// Surface kinds, including door and hatch linings that need to follow the metal. `wheels` lists extra node names to skip.
export function classifyMesh(node, root, { wheels = [], skip } = {}) {
  if (!node.isMesh || node.isInstancedMesh || !node.geometry?.attributes?.position) return null;
  if (skip?.(node)) return null;
  const wheelNames = wheels instanceof Set ? wheels : new Set(wheels);
  for (let at = node; at; at = at === root ? null : at.parent) {
    if (wheelNames.has(at.name) || WHEEL.test(at.name ?? '')) return null;
  }
  const materials = materialsOf(node);
  if (named(node, root, INTERIOR) || materials.some(m => INTERIOR.test(m.name ?? ''))) {
    return named(node, root, PANEL) ? 'lining' : null;
  }
  if (materials.some(m => m.transmission > 0 || (m.transparent && (m.opacity ?? 1) < 0.95) || GLASS.test(m.name ?? '')) ||
      named(node, root, GLASS)) return 'glass';
  if (materials.some(m => LAMP.test(m.name ?? '')) || named(node, root, LAMP)) return 'lamp';
  return 'body';
}

// Vertex -> triangles of a geometry, in flat arrays, for normals that are patched around the moved vertices instead of recomputed
// over the whole mesh. A crushed clone keeps the topology of its source, so the table is cached on the source's index (or position)
// attribute and serves every clone.
const adjacencies = new WeakMap();
function adjacencyOf(geometry) {
  const key = geometry.index ?? geometry.attributes.position;
  let table = adjacencies.get(key);
  if (table) return table;
  const vertices = geometry.attributes.position.count;
  const indices = geometry.index?.array;
  const corners = indices ? indices.length - (indices.length % 3) : vertices - (vertices % 3);
  const vertexAt = indices ? corner => indices[corner] : corner => corner;
  const start = new Uint32Array(vertices + 1);
  for (let corner = 0; corner < corners; corner++) start[vertexAt(corner) + 1]++;
  for (let vertex = 0; vertex < vertices; vertex++) start[vertex + 1] += start[vertex];
  const next = start.slice(0, vertices);
  const triangles = new Uint32Array(corners);
  for (let corner = 0; corner < corners; corner++) triangles[next[vertexAt(corner)]++] = (corner / 3) | 0;
  table = { start, triangles, vertexAt };
  adjacencies.set(key, table);
  return table;
}

// The vertices at each rest position (UV and normal seams split one point into several): position key -> vertices, per source
// geometry, built once on its first crash mark.
const twinTables = new WeakMap();
const restKey = (attribute, vertex) =>
  `${Math.round(attribute.getX(vertex) * 1e4)},${Math.round(attribute.getY(vertex) * 1e4)},${Math.round(attribute.getZ(vertex) * 1e4)}`;
function twinsOf(geometry) {
  const rest = geometry.attributes.position;
  let table = twinTables.get(rest);
  if (table) return table;
  table = new Map();
  for (let vertex = 0; vertex < rest.count; vertex++) {
    const key = restKey(rest, vertex), list = table.get(key);
    if (list) list.push(vertex);
    else table.set(key, [vertex]);
  }
  twinTables.set(rest, table);
  return table;
}

export function createCrumple({ THREE, root, quality = 'HIGH', wheels, skip, curve: curveOptions, onBreak = () => {} }) {
  const tier = CRUMPLE_TIERS[quality] ?? CRUMPLE_TIERS.MEDIUM;
  const curve = crumpleCurve(curveOptions);
  const records = [];
  const toModel = new THREE.Matrix4(), toNode = new THREE.Matrix4(), linear = new THREE.Matrix3(), normalToModel = new THREE.Matrix3();
  const v = new THREE.Vector3(), w = new THREE.Vector3(), u = new THREE.Vector3(), center = new THREE.Vector3();
  const bounds = new THREE.Box3(), meshBox = new THREE.Box3();
  const spots = new Map(), dents = [], broken = new Set();
  let hitting = null;
  let stats = { hits: 0, vertices: 0, meshes: 0 };

  root.updateWorldMatrix(true, true);
  const rootInverse = root.matrixWorld.clone().invert();
  root.traverse(node => {
    const kind = classifyMesh(node, root, { wheels, skip });
    if (!kind) return;
    records.push({ node, kind, source: node.geometry, owned: null, pristine: null, groups: null, rest: null });
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    if (kind === 'body') bounds.union(meshBox.copy(node.geometry.boundingBox).applyMatrix4(toModel.multiplyMatrices(rootInverse, node.matrixWorld)));
  });
  if (bounds.isEmpty()) {
    for (const { node } of records) bounds.union(meshBox.copy(node.geometry.boundingBox).applyMatrix4(toModel.multiplyMatrices(rootInverse, node.matrixWorld)));
  }
  const size = bounds.isEmpty() ? [2, 1.5, 4.5] : bounds.getSize(new THREE.Vector3()).toArray();
  const middle = bounds.isEmpty() ? [0, 0.75, 0] : bounds.getCenter(new THREE.Vector3()).toArray();

  const extentAlong = n => Math.abs(n[0]) * size[0] + Math.abs(n[1]) * size[1] + Math.abs(n[2]) * size[2];

  // The outward normal of a hit without one: the dominant axis from the car's centre to the point, scaled by the car's size. Never
  // downwards: a host that reports a point in its body frame (origin at the centre of mass or the floor) puts side and rear hits low,
  // and those are side and rear hits, not underbody scrapes. Only a point well above the roof line counts as a hit from above.
  function outward(point) {
    const r = point.map((value, i) => (value - middle[i]) / Math.max(0.1, size[i]));
    if (r[1] < 0.5) r[1] = 0;
    const axis = r.map(Math.abs).indexOf(Math.max(...r.map(Math.abs)));
    return [0, 1, 2].map(i => i === axis ? Math.sign(r[i]) || 1 : 0);
  }
  // A hit near the end of a face is a corner hit: a physics host reports the normal of one box face (a flank, or the nose), so a plane
  // along it crushes the wing but slides along the bumper corner, which then reads as a fold seen from the front or the chase. Turn the
  // normal towards the neighbouring face by how close the contact is to that face, up to 45 degrees at the very corner, so the wing,
  // the bumper corner and the lamp all cave in along the diagonal. Hits mid-face and hits from above or below keep their normal.
  // Returns the turned normal and the corner weight (0 mid-face, 1 at the corner): a corner is the softest part of the structure
  // (a wing, a lamp and a bumper end with nothing behind them), so the crush grows by `cornerGain` at the corner.
  function cornerNormal(point, n) {
    if (!(curve.cornerZone > 0) || Math.abs(n[1]) > 0.5) return [n, 0];
    const a = Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : 2, b = 2 - a;
    // Near the neighbouring face, and on the face the normal points at (a flank contact reported with a lengthwise normal is no corner).
    const nearness = axis => 1 - Math.max(0, size[axis] / 2 - Math.abs(point[axis] - middle[axis])) / (curve.cornerZone * size[axis]);
    const near = Math.min(nearness(a), nearness(b));
    if (near <= 0) return [n, 0];
    const side = point[b] >= middle[b] ? 1 : -1;
    // A host normal already leaning away from the corner (a glancing contact sliding off it) is left alone.
    if (n[b] * side < -0.25 * Math.abs(n[a])) return [n, 0];
    const weight = near >= 1 ? 1 : near * near * (3 - 2 * near);
    const wanted = weight * Math.abs(n[a]);
    if (n[b] * side >= wanted) return [n, weight];
    const turned = [...n];
    turned[b] = side * wanted;
    const length = Math.hypot(...turned);
    return [turned.map(value => value / length), weight];
  }

  // A guessed hit point is moved onto the body: onto its bounding face along the guessed normal, and across it into the panel area
  // (a point below the sills goes up to their height), so the dent lands on metal rather than in the air beside it.
  const onBody = (point, n) => point.map((value, i) => n[i] ? middle[i] + n[i] * size[i] / 2
    : Math.min(middle[i] + size[i] * 0.42, Math.max(middle[i] - size[i] * 0.3, value)));

  // A guessed point sits on the bounding face, but a curved body (tumblehome, a door inside its arches or mirrors) is often several
  // centimetres further in, more than a light scrape's dent reaches. Slide the point along -n onto the outermost body vertex near it.
  // The same holds for a reported contact: a physics host reports it on its collision shape (a box around the car), often 5-10 cm
  // outside a door's skin, and a dent measured from that plane loses those centimetres. Only body meshes whose bounds reach the line
  // through the point are read.
  function onSurface(P, n, R) {
    let best = -Infinity;
    for (const record of records) {
      if (record.kind !== 'body') continue;
      // The undented surface: the spot bookkeeping measures every dent from it, so an earlier dent must not pull a later contact in.
      const geometry = record.source;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      toModel.multiplyMatrices(rootInverse, record.node.matrixWorld);
      center.copy(geometry.boundingSphere.center).applyMatrix4(toModel);
      const cx = center.x - P[0], cy = center.y - P[1], cz = center.z - P[2];
      const ch = cx * n[0] + cy * n[1] + cz * n[2];
      if (Math.hypot(cx - ch * n[0], cy - ch * n[1], cz - ch * n[2]) > R + geometry.boundingSphere.radius * toModel.getMaxScaleOnAxis()) continue;
      const position = geometry.attributes.position;
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(toModel);
        const dx = v.x - P[0], dy = v.y - P[1], dz = v.z - P[2];
        const h = dx * n[0] + dy * n[1] + dz * n[2];
        if (h <= best) continue;
        if ((dx - h * n[0]) ** 2 + (dy - h * n[1]) ** 2 + (dz - h * n[2]) ** 2 < R * R) best = h;
      }
    }
    return Number.isFinite(best) ? P.map((value, i) => value + n[i] * Math.min(0, best)) : P;
  }

  function writable(record) {
    if (!record.owned) {
      record.owned = record.source.clone();
      // The crushed copy names its rest shape (same triangles, same order): the crush tears apart vertices welded at a seam, so a
      // host that needs the mesh's connected pieces (a lamp cover in a merged lens mesh) reads them there (a fresh object: clone
      // shares the source's userData).
      record.owned.userData = { ...record.source.userData, restGeometry: record.source };
      record.node.geometry = record.owned;
      const normal = record.owned.attributes.normal;
      record.pristine = !normal ? null : normal.isInterleavedBufferAttribute
        ? Float32Array.from({ length: normal.count * 3 }, (_, k) => normal.getComponent(Math.floor(k / 3), k % 3))
        : Float32Array.from(normal.array);
    }
    return record.owned;
  }

  // The node -> model transform of a record, from the current poses (a job may run frames after the hit, on a car that has moved).
  function frame(node) {
    node.updateWorldMatrix(true, false);
    rootInverse.copy(root.matrixWorld).invert();
    return toModel.multiplyMatrices(rootInverse, node.matrixWorld);
  }

  // The records whose bounds reach the dent.
  function candidates(P, D, R) {
    const reach = R * Math.max(1, curve.widthRatio) + D + 0.05;
    return records.filter(({ node }) => {
      const geometry = node.geometry;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      frame(node);
      center.copy(geometry.boundingSphere.center).applyMatrix4(toModel);
      return center.distanceTo(w.set(...P)) <= geometry.boundingSphere.radius * toModel.getMaxScaleOnAxis() + reach;
    });
  }

  // Small, dense detail (plate lettering, a lamp's reflector, badges) moves as one piece with the crush at its centre: per vertex it
  // would spend the tier's vertex cap on a few centimetres of the car and shrink the dent around it to nothing.
  const DETAIL_RADIUS_M = 0.3, DETAIL_VERTICES = 400;
  const detail = record => {
    const geometry = record.node.geometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    return geometry.attributes.position.count >= DETAIL_VERTICES &&
      geometry.boundingSphere.radius * frame(record.node).getMaxScaleOnAxis() < DETAIL_RADIUS_M;
  };
  function gatherRigid(record, P, n, D, R) {
    const { node } = record;
    const band = Math.max(0.3, 1.5 * D);
    v.copy(node.geometry.boundingSphere.center).applyMatrix4(frame(node));
    const dx = v.x - P[0], dy = v.y - P[1], dz = v.z - P[2];
    const h = dx * n[0] + dy * n[1] + dz * n[2];
    if (h < -D - 0.02 || h > band) return null;
    const lateral = footprint(dx - h * n[0], dy - h * n[1], dz - h * n[2], n, curve.widthRatio);
    if (lateral >= R) return null;
    const amount = h + D * falloff(lateral / R);
    if (amount <= 1e-5) return null;
    return moveRigid(record, n, amount);
  }

  function moveRigid(record, n, amount) {
    const { node } = record;
    // Model-space push into the parent's frame (the node's position lives there).
    w.set(-n[0] * amount, -n[1] * amount, -n[2] * amount);
    if (node.parent) {
      toNode.multiplyMatrices(rootInverse, node.parent.matrixWorld).invert();
      linear.setFromMatrix4(toNode);
      w.applyMatrix3(linear);
    }
    return { record, rigid: [w.x, w.y, w.z], amount };
  }

  // One crush pass over one record: the vertices to move and their push in node space, without writing anything.
  function gather(record, P, n, D, R) {
    const lining = record.kind === 'lining';
    if (!lining && detail(record)) return gatherRigid(record, P, n, D, R);
    const { node } = record;
    const geometry = node.geometry;
    const band = Math.max(0.3, 1.5 * D);
    const clearance = lining ? Math.min(0.09, D * 0.4) : 0;
    const deepest = D * (1 + tier.wrinkle) + clearance;
    frame(node);
    toNode.copy(toModel).invert();
    linear.setFromMatrix4(toNode);
    normalToModel.getNormalMatrix(toModel);
    const position = geometry.attributes.position;
    const normals = tier.buckle > 0 && !lining ? geometry.attributes.normal : null;
    // The crush facing the hit, for the crash marks (only on a mesh that carries them).
    const facings = !lining && geometry.attributes.crumple ? geometry.attributes.normal : null;
    const push = [], marks = facings ? [] : null;
    let linerShift = 0;
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(toModel);
      const dx = v.x - P[0], dy = v.y - P[1], dz = v.z - P[2];
      const h = dx * n[0] + dy * n[1] + dz * n[2];
      // Only the metal around the contact: behind the crushed plane nothing moves, and far in front of the contact plane is not
      // where the contact is (a glancing or side contact reported with a lengthwise normal would otherwise shove the whole nose
      // back onto a plane through the door).
      if (h < -deepest || h > band) continue;
      const lx = dx - h * n[0], ly = dy - h * n[1], lz = dz - h * n[2];
      const lateral = footprint(lx, ly, lz, n, curve.widthRatio);
      if (lateral >= R) continue;
      // Use the same wrinkle over every layer at this spot. Push panel linings slightly deeper so a crushed skin cannot expose
      // its backing on the outside of the car.
      const fold = tier.wrinkle ? tier.wrinkle * wrinkle(v.x - h * n[0], v.y - h * n[1], v.z - h * n[2]) : 0;
      const local = falloff(lateral / R) * (D * (1 + fold) + clearance);
      const amount = h + local;
      if (amount <= 1e-5) continue;
      if (lining) {
        // A liner can have much larger triangles than the visible skin. Move the entire section behind the deepest point it
        // reaches rather than leaving those triangles bridging across the dent.
        linerShift = Math.max(linerShift, amount);
        continue;
      }
      // Displacement in model space: back onto the plane, plus the buckle of a surface that runs along n. Then into node space (the
      // inverse of the node's linear part).
      w.set(-n[0] * amount, -n[1] * amount, -n[2] * amount);
      if (marks) {
        // Only a face turned into the hit rubbed on what it hit: weighted by its facing from 0.5 (60 degrees off the push) to 0.9.
        // Linear in the facing, a wing shoved back with the nose took full marks all over (blind review 11).
        u.fromBufferAttribute(facings, i).applyMatrix3(normalToModel).normalize();
        const into = Math.min(1, Math.max(0, ((u.x * n[0] + u.y * n[1] + u.z * n[2]) - 0.5) / 0.4));
        marks.push(into * into * (3 - 2 * into) * amount);
      }
      if (normals) {
        u.fromBufferAttribute(normals, i).applyMatrix3(normalToModel);
        const along = u.x * n[0] + u.y * n[1] + u.z * n[2];
        u.set(u.x - along * n[0], u.y - along * n[1], u.z - along * n[2]);
        const side = u.length();
        // Not for downward-facing panels (an undertray or valance would fold into the road), and never more than the dent's own
        // depth times the buckle amount (a part sticking out ahead of the contact is pushed back far, but must not fold as far).
        if (side > 0.3 && u.y > -0.5 * side) w.addScaledVector(u, Math.min(amount, D) * tier.buckle * buckle(v.x, v.y, v.z) / side);
      }
      w.applyMatrix3(linear);
      push.push(i, w.x, w.y, w.z, lateral, amount);
    }
    if (linerShift > 0) return moveRigid(record, n, linerShift);
    return push.length ? { record, push, marks } : null;
  }

  function count(found) { return found.reduce((sum, { push }) => sum + (push ? push.length / 6 : 0), 0); }

  // Shading normals of the vertices on triangles that touch a moved vertex, from those triangles only (area-weighted face normals,
  // as computeVertexNormals does): a crush costs in proportion to the dent, not to the mesh.
  function relight(geometry, record, moved) {
    const normal = geometry.attributes.normal;
    if (!normal || !tier.normals || !moved.length) return;
    const position = geometry.attributes.position;
    const { start, triangles, vertexAt } = adjacencyOf(record.source);
    const touched = new Set();
    for (const vertex of moved) {
      for (let k = start[vertex]; k < start[vertex + 1]; k++) {
        const corner = triangles[k] * 3;
        touched.add(vertexAt(corner)).add(vertexAt(corner + 1)).add(vertexAt(corner + 2));
      }
    }
    const sums = new Map();
    for (const vertex of touched) {
      let x = 0, y = 0, z = 0;
      for (let k = start[vertex]; k < start[vertex + 1]; k++) {
        const corner = triangles[k] * 3;
        const a = vertexAt(corner), b = vertexAt(corner + 1), c = vertexAt(corner + 2);
        const bx = position.getX(b), by = position.getY(b), bz = position.getZ(b);
        const cx = position.getX(c) - bx, cy = position.getY(c) - by, cz = position.getZ(c) - bz;
        const ax = position.getX(a) - bx, ay = position.getY(a) - by, az = position.getZ(a) - bz;
        x += cy * az - cz * ay;
        y += cz * ax - cx * az;
        z += cx * ay - cy * ax;
      }
      sums.set(vertex, [x, y, z]);
    }
    // Split vertices at one position: share the sum with those whose original normal is similar (a UV seam), not a hard edge.
    const groups = new Map();
    const key = i => `${Math.round(position.getX(i) * 1e4)},${Math.round(position.getY(i) * 1e4)},${Math.round(position.getZ(i) * 1e4)}`;
    for (const vertex of sums.keys()) {
      const k = key(vertex);
      (groups.get(k) ?? groups.set(k, []).get(k)).push(vertex);
    }
    const original = record.pristine;
    for (const members of groups.values()) {
      for (const vertex of members) {
        let x = 0, y = 0, z = 0;
        for (const other of members) {
          const similar = other === vertex || !original ||
            original[3 * vertex] * original[3 * other] + original[3 * vertex + 1] * original[3 * other + 1] + original[3 * vertex + 2] * original[3 * other + 2] > 0.6;
          if (!similar) continue;
          const sum = sums.get(other);
          x += sum[0]; y += sum[1]; z += sum[2];
        }
        const length = Math.hypot(x, y, z);
        if (length > 1e-12) normal.setXYZ(vertex, x / length, y / length, z / length);
      }
    }
    normal.needsUpdate = true;
  }

  function breakSurface(record, amount, point = hitting) {
    if (record.kind !== 'glass' && record.kind !== 'lamp') return;
    if (broken.has(record.node) || amount < (record.kind === 'glass' ? 0.03 : 0.015)) return;
    broken.add(record.node);
    // Where it broke (the hit being written, or the crushed frame metal nearest the pane) and how far this pane or lamp was crushed:
    // a material layer centres the crack there.
    onBreak(record.node, record.kind, { point: point?.slice(), depth: amount });
  }

  // The crash marks of the vertices a write moved: x the most crush facing a hit, y the bend now (see the module notes), the same for
  // every vertex at one position (a UV seam must not step): its triangles are those of every vertex there, so a fold along a hard
  // edge or a seam counts both sides.
  function markCrumple(geometry, record, moved, marks) {
    const attribute = geometry.attributes.crumple;
    const position = geometry.attributes.position, rest = record.source.attributes.position;
    for (let k = 0; k < moved.length; k++) {
      attribute.setX(moved[k], Math.min(1, Math.max(attribute.getX(moved[k]), marks[k] / CRUMPLE_MARK_DEPTH_M)));
    }
    const { start, triangles, vertexAt } = adjacencyOf(record.source);
    const touched = new Set();
    for (const vertex of moved) {
      for (let k = start[vertex]; k < start[vertex + 1]; k++) {
        const corner = triangles[k] * 3;
        touched.add(vertexAt(corner)).add(vertexAt(corner + 1)).add(vertexAt(corner + 2));
      }
    }
    const twins = twinsOf(record.source), groups = new Map();
    for (const vertex of touched) {
      const key = restKey(rest, vertex);
      if (!groups.has(key)) groups.set(key, twins.get(key));
    }
    // A triangle's unit normal (0 for a degenerate one) into out[at..at + 2].
    const face = (attribute, triangle, out, at) => {
      const a = vertexAt(triangle * 3), b = vertexAt(triangle * 3 + 1), c = vertexAt(triangle * 3 + 2);
      const ux = attribute.getX(b) - attribute.getX(a), uy = attribute.getY(b) - attribute.getY(a), uz = attribute.getZ(b) - attribute.getZ(a);
      const vx = attribute.getX(c) - attribute.getX(a), vy = attribute.getY(c) - attribute.getY(a), vz = attribute.getZ(c) - attribute.getZ(a);
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, length = Math.hypot(nx, ny, nz);
      out[at] = length > 1e-12 ? nx / length : 0; out[at + 1] = length > 1e-12 ? ny / length : 0; out[at + 2] = length > 1e-12 ? nz / length : 0;
    };
    // The largest angle between one of the normals and their mean (0 when they all agree or cancel).
    const spread = (normals, count) => {
      let mx = 0, my = 0, mz = 0;
      for (let k = 0; k < count * 3; k += 3) { mx += normals[k]; my += normals[k + 1]; mz += normals[k + 2]; }
      const length = Math.hypot(mx, my, mz);
      if (length < 1e-9) return 0;
      let least = 1;
      for (let k = 0; k < count * 3; k += 3) {
        if (normals[k] || normals[k + 1] || normals[k + 2]) least = Math.min(least, (normals[k] * mx + normals[k + 1] * my + normals[k + 2] * mz) / length);
      }
      return Math.acos(Math.max(-1, Math.min(1, least)));
    };
    let now = new Float32Array(48), before = new Float32Array(48);
    for (const members of groups.values()) {
      let count = 0;
      for (const vertex of members) count += start[vertex + 1] - start[vertex];
      if (now.length < count * 3) { now = new Float32Array(count * 3); before = new Float32Array(count * 3); }
      let at = 0;
      for (const vertex of members) {
        for (let k = start[vertex]; k < start[vertex + 1]; k++, at += 3) { face(position, triangles[k], now, at); face(rest, triangles[k], before, at); }
      }
      const bend = Math.max(0, spread(now, count) - spread(before, count)) / CRUMPLE_MARK_BEND_RAD;
      for (const vertex of members) attribute.setY(vertex, Math.min(1, bend));
    }
    attribute.needsUpdate = true;
  }

  // Panes whose frame this hit crushed (see FRAME_BREAK_M): the vertices it moved over the limit, where they were, inside a pane's
  // box (model frame) grown by FRAME_REACH_M. The panes' own crush already broke those it reached. The crack starts at the deepest
  // of them, by the pane's edge: from the hit itself, snapped onto the pane, it sat in a corner the folded wing hid (gate 19q).
  function breakFramed(found) {
    const panes = records.filter(record => record.kind === 'glass' && !broken.has(record.node));
    if (!panes.length) return;
    const boxes = panes.map(({ node }) => {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      return node.geometry.boundingBox.clone().applyMatrix4(frame(node)).expandByScalar(FRAME_REACH_M);
    });
    const deepest = new Float32Array(panes.length), at = panes.map(() => [0, 0, 0]);
    for (const { record, push } of found) {
      if (!push) continue;
      const position = record.node.geometry.attributes.position;
      frame(record.node);
      for (let k = 0; k < push.length; k += 6) {
        const moved = Math.hypot(push[k + 1], push[k + 2], push[k + 3]);
        if (moved < FRAME_BREAK_M) continue;
        const i = push[k];
        v.set(position.getX(i) - push[k + 1], position.getY(i) - push[k + 2], position.getZ(i) - push[k + 3]).applyMatrix4(toModel);
        for (let j = 0; j < panes.length; j++) {
          if (moved > deepest[j] && boxes[j].containsPoint(v)) { deepest[j] = moved; v.toArray(at[j]); }
        }
      }
    }
    panes.forEach((record, j) => { if (deepest[j] > 0) breakSurface(record, deepest[j], at[j]); });
  }

  // How far the full planned crush (no tier cap, no wrinkle) would push a pane or lamp, and where (model frame): the same test as
  // `gather` per vertex, nothing written.
  function reachOf(record, P, n, D, R) {
    const position = record.node.geometry.attributes.position;
    const band = Math.max(0.3, 1.5 * D);
    frame(record.node);
    let amount = 0;
    const point = [0, 0, 0];
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(toModel);
      const dx = v.x - P[0], dy = v.y - P[1], dz = v.z - P[2];
      const h = dx * n[0] + dy * n[1] + dz * n[2];
      if (h < -D || h > band) continue;
      const lateral = footprint(dx - h * n[0], dy - h * n[1], dz - h * n[2], n, curve.widthRatio);
      if (lateral >= R) continue;
      const crush = h + D * falloff(lateral / R);
      if (crush > amount) { amount = crush; v.toArray(point); }
    }
    return amount > 0 ? { record, amount, point } : null;
  }

  function write({ record, push, rigid, amount, marks }) {
    if (rigid) {
      record.rest ??= record.node.position.clone();
      record.node.position.x += rigid[0];
      record.node.position.y += rigid[1];
      record.node.position.z += rigid[2];
      record.node.updateMatrix();
      breakSurface(record, amount);
      return 0;
    }
    const geometry = writable(record);
    const position = geometry.attributes.position;
    const moved = [];
    let deepest = 0, origin = null;
    for (let k = 0; k < push.length; k += 6) {
      const i = push[k];
      // A pane cracks from its most crushed spot (where it was before this write, model frame), not from the hit snapped onto it.
      if (record.kind === 'glass' && push[k + 5] > deepest) origin = [position.getX(i), position.getY(i), position.getZ(i)];
      position.setXYZ(i, position.getX(i) + push[k + 1], position.getY(i) + push[k + 2], position.getZ(i) + push[k + 3]);
      moved.push(i);
      deepest = Math.max(deepest, push[k + 5]);
    }
    position.needsUpdate = true;
    relight(geometry, record, moved);
    if (marks && geometry.attributes.crumple) markCrumple(geometry, record, moved, marks);
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    // Glass and lamps crushed past a few centimetres break once (the host cracks or darkens them).
    breakSurface(record, deepest, origin ? v.fromArray(origin).applyMatrix4(frame(record.node)).toArray() : hitting);
    return push.length / 6;
  }

  // Where and how deep a hit crushes, and the bookkeeping of the spot it lands on. Cheap: no mesh is read or written.
  function plan({ localPoint, localNormal, deltaV, damage, crash, zone }) {
    if (!localPoint || !records.length) return null;
    const guessed = !(localNormal && Math.hypot(...localNormal) > 1e-6);
    let n = guessed ? outward(localPoint) : localNormal;
    if (guessed) localPoint = onBody(localPoint, n);
    const length = Math.hypot(...n);
    let corner;
    [n, corner] = cornerNormal(localPoint, n.map(value => value / length));
    // The underbody bottoming out or scraping is not crushed (it would fold the sills up from below).
    if (n[1] < -0.7) return null;
    const base = Number.isFinite(deltaV) ? crumpleDepth(deltaV, curve, n) : Math.min(curve.maxDepthM, damageDepth(damage ?? 0, curve) * crumpleSoftness(n, curve));
    const depth = Math.min(curve.maxDepthM, base * (1 + curve.cornerGain * corner));
    if (depth < curve.minDepthM) return null;
    // Hits at one spot (zone + 0.5 m cell) accumulate: the reports of one crash replace each other (its delta-v only grows), a new
    // crash adds to what earlier ones left, sqrt(a^2 + b^2).
    const key = `${zone ?? ''}:${localPoint.map(value => Math.round(value / 0.5)).join(',')}`;
    const spot = spots.get(key) ?? { crash: undefined, before: 0, current: 0, total: 0 };
    if (crash === undefined || spot.crash !== crash) {
      spot.before = spot.total;
      spot.current = 0;
      spot.crash = crash;
    }
    spot.current = Math.max(spot.current, depth);
    spot.total = Math.hypot(spot.before, spot.current);
    spots.set(key, spot);
    const limit = Math.min(curve.maxDepthM, curve.maxFraction * extentAlong(n));
    const D = Math.min(limit, spot.total);
    return { P: [...localPoint], n, D, R: crumpleRadius(D, curve), guessed };
  }

  // The crush itself, one mesh per step: gather every struck mesh (shrinking the dent while it moves too many vertices for the tier,
  // rather than thinning it out), then write them. Returns the hit's result.
  function* crush(planned) {
    let { P } = planned;
    const { n, D, R } = planned;
    // Onto the outermost body surface near the point, guessed or reported (only ever inwards: a bumper that sticks out past a
    // reported contact is crushed back to it and beyond).
    yield;
    root.updateWorldMatrix(true, true);
    rootInverse.copy(root.matrixWorld).invert();
    P = onSurface(P, n, Math.max(0.12, 0.35 * R));
    let radius = R, depth = D, found = [], fit = null, tooBig = Infinity;
    for (let tries = 0; ; tries++) {
      found = [];
      for (const record of candidates(P, depth, radius)) {
        yield;
        const result = gather(record, P, n, depth, radius);
        if (result) found.push(result);
      }
      const total = count(found);
      const last = tries + 1 >= MAX_FIT_PASSES;
      if (total <= tier.vertices) {
        // Keep the largest dent that fits. A pass that came in well under the cap tries again half way to a radius known to be too
        // big: the cap-th lateral guess below overshoots on dense bodies (a grille, a lamp cluster) and would leave a thin dent.
        fit = { found, radius, depth };
        if (last || tooBig === Infinity || total >= 0.7 * tier.vertices || tooBig - radius < 0.03) break;
        radius = (radius + tooBig) / 2;
      } else {
        tooBig = Math.min(tooBig, radius);
        if (last) break;
        // The largest radius that fits: a smaller dent moves a subset of these vertices (each one's crush only falls as the radius and
        // depth shrink), so the cap-th smallest lateral distance bounds the next pass, without the overshoot of a sqrt(cap / count)
        // guess on bodies whose vertices crowd towards the contact.
        const laterals = new Float32Array(total);
        let at = 0;
        for (const { push } of found) if (push) for (let k = 4; k < push.length; k += 6) laterals[at++] = push[k];
        laterals.sort();
        radius = Math.min(radius * 0.97, laterals[tier.vertices]);
      }
      depth = Math.min(D, radius);
    }
    if (fit) ({ found, radius, depth } = fit);
    // The tier's vertex cap trims the dent, not the crash: glass and lamps the planned crush reaches break on every tier. MINIMAL's
    // cap shrank a front crash's dent to ~14 cm, short of the headlamp HIGH's ~45 cm one crazed (blind review 13). Measured before
    // the writes move anything, broken after them as the dent's own breaks are.
    const reached = [];
    if (radius < R - 1e-6) {
      for (const record of candidates(P, D, R)) {
        if ((record.kind !== 'glass' && record.kind !== 'lamp') || broken.has(record.node)) continue;
        yield;
        const reach = reachOf(record, P, n, D, R);
        if (reach) reached.push(reach);
      }
    }
    let vertices = 0;
    for (const entry of found) {
      yield;
      hitting = P;
      try { vertices += write(entry); } finally { hitting = null; }
    }
    yield;
    hitting = P;
    try { breakFramed(found); } finally { hitting = null; }
    for (const { record, amount, point } of reached) breakSurface(record, amount, point);
    dents.push({ point: [...P], normal: n, depth: D, radius });
    stats = { hits: stats.hits + 1, vertices: stats.vertices + vertices, meshes: Math.max(stats.meshes, found.length) };
    return { depth: D, vertices, radius, meshes: found.length };
  }

  function finish(task) {
    let step;
    do step = task.next(); while (!step.done);
    return step.value;
  }

  return {
    get size() { return size; },
    get meshes() { return records.map(({ node, kind }) => ({ name: node.name, kind })); },
    get dents() { return dents.slice(); },
    get stats() { return { ...stats, dents: dents.length, dentedMeshes: records.filter(r => r.owned || r.rest).length, broken: broken.size }; },
    // { localPoint (model frame), localNormal (out of the car), deltaV | damage, crash (one id per crash), zone }
    hit(detail) {
      const planned = plan(detail ?? {});
      return planned ? finish(crush(planned)) : null;
    },
    // The same crush as `hit`, as jobs to run in order, about one struck mesh each, for a host that spreads it over several frames.
    // The spot bookkeeping happens now, the mesh work in the jobs; they read the car's pose when they run, so a car that drove on
    // in between is crushed in the right place. Hits of one car must run their jobs in the order the hits came in.
    hitJobs(detail) {
      const planned = plan(detail ?? {});
      if (!planned) return [];
      const task = crush(planned);
      // Fitting the tier budget can gather the same mesh again. Reserve a step for every possible gather and write so the last
      // job cannot fall back to processing all the remaining meshes on one frame. Unused jobs return immediately.
      const slots = 3 + (MAX_FIT_PASSES + 2) * records.length;   // + the reach and frame-break passes
      let done = false;
      const step = () => {
        if (done) return;
        done = Boolean(task.next().done);
      };
      return Array(slots).fill(step);
    },
    // Crush depth (m) at a model-space point: what a door, lamp or pane at that spot went through.
    crushAt(point) {
      let best = 0;
      for (const { point: P, normal: n, depth, radius } of dents) {
        const d = point.map((value, i) => value - P[i]);
        const h = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        if (h < -depth - 0.35) continue;
        const lateral = footprint(d[0] - h * n[0], d[1] - h * n[1], d[2] - h * n[2], n, curve.widthRatio);
        best = Math.max(best, depth * falloff(lateral / (radius * 1.15)));
      }
      return best;
    },
    reset() {
      for (const record of records) {
        if (record.rest) {
          record.node.position.copy(record.rest);
          record.node.updateMatrix();
          record.rest = null;
        }
        if (!record.owned) continue;
        record.node.geometry = record.source;
        record.owned.dispose();
        record.owned = record.pristine = null;
      }
      spots.clear();
      dents.length = 0;
      broken.clear();
      stats = { hits: 0, vertices: 0, meshes: 0 };
    },
    dispose() { this.reset(); records.length = 0; },
  };
}
