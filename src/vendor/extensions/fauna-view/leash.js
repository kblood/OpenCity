// Leashes: every leash in one draw. Each leash runs from a hand to a collar and sags under its own weight when slack (a
// catenary approximated by a parabola), and straightens as it goes taut. Drawn as a thin four-sided strap (default) so it
// reads at a few metres, where a one-pixel line vanishes against a dark wall; `style: 'line'` keeps the old LineSegments.
// three.js is passed in.
//
//   const leashes = createLeashLines({ THREE, parent: scene, capacity: 16 });
//   leashes.update([{ from: [x, y, z], to: [x, y, z], length: 1.8 }, ...]);

/** Points along a leash of rope length L from a to b (segments + 1 points), sagging by the slack. Pure. */
export function leashCurve(a, b, length, segments = 8, out = []) {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const slack = Math.max(0, length - d);
  // a parabola's midpoint sag that keeps the arc length about equal to the rope: s ~ sqrt(3/8 * d * slack)
  const sag = Math.min(length * 0.5, Math.sqrt(0.375 * Math.max(d, 0.05) * slack));
  out.length = 0;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (b[2] - a[2]) * t]);
  }
  return out;
}

const SIDES = 4;

export function createLeashLines({ THREE, parent, capacity = 16, segments = 8, color = 0x8c2a24, radius = 0.009, style = 'strap' }) {
  const strap = style !== 'line';
  const rings = segments + 1;
  const vertsPer = strap ? rings * SIDES : segments * 2;
  const positions = new Float32Array(capacity * vertsPer * 3);
  const normals = strap ? new Float32Array(capacity * vertsPer * 3) : null;
  const geometry = new THREE.BufferGeometry();
  const attribute = new THREE.BufferAttribute(positions, 3);
  attribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', attribute);
  let normalAttribute = null, indexPer = 0;
  if (strap) {
    normalAttribute = new THREE.BufferAttribute(normals, 3);
    normalAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('normal', normalAttribute);
    // static index: four quads between each pair of rings
    indexPer = segments * SIDES * 6;
    const index = new (capacity * vertsPer > 65535 ? Uint32Array : Uint16Array)(capacity * indexPer);
    let k = 0;
    for (let l = 0; l < capacity; l++) {
      const base = l * vertsPer;
      for (let i = 0; i < segments; i++) for (let s = 0; s < SIDES; s++) {
        const a = base + i * SIDES + s, b = base + i * SIDES + (s + 1) % SIDES, c = a + SIDES, d = b + SIDES;
        index[k++] = a; index[k++] = c; index[k++] = b; index[k++] = b; index[k++] = c; index[k++] = d;
      }
    }
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }
  geometry.setDrawRange(0, 0);
  const material = strap ? new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0 })
    : new THREE.LineBasicMaterial({ color, fog: true });
  const lines = strap ? new THREE.Mesh(geometry, material) : new THREE.LineSegments(geometry, material);
  lines.name = 'leashes';
  lines.frustumCulled = false;
  parent.add(lines);
  const points = [];
  let count = 0;

  // a ring of SIDES vertices round point p, perpendicular to the tangent t
  function ring(k, p, t) {
    // side = t x up (horizontal), up' = side x t
    let sx = -t[2], sz = t[0];
    const sl = Math.hypot(sx, sz) || 1;
    sx /= sl; sz /= sl;
    const ux = -sz * t[1], uy = sz * t[0] - sx * t[2], uz = sx * t[1];
    const ul = Math.hypot(ux, uy, uz) || 1;
    for (let s = 0; s < SIDES; s++) {
      const ang = (s / SIDES) * Math.PI * 2 + Math.PI / 4;
      const c = Math.cos(ang), n = Math.sin(ang);
      // a flat strap: twice as wide as thick
      const nx = sx * c * 2 + (ux / ul) * n, ny = (uy / ul) * n, nz = sz * c * 2 + (uz / ul) * n;
      const o = (k + s) * 3;
      positions[o] = p[0] + nx * radius; positions[o + 1] = p[1] + ny * radius; positions[o + 2] = p[2] + nz * radius;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals[o] = nx / nl; normals[o + 1] = ny / nl; normals[o + 2] = nz / nl;
    }
  }

  function update(leashes) {
    count = 0;
    let k = 0;
    const t = [0, 0, 0];
    for (const leash of leashes) {
      if (count >= capacity) break;
      leashCurve(leash.from, leash.to, leash.length ?? 1.8, segments, points);
      if (strap) {
        for (let i = 0; i <= segments; i++) {
          const p = points[Math.max(0, i - 1)], q = points[Math.min(segments, i + 1)];
          t[0] = q[0] - p[0]; t[1] = q[1] - p[1]; t[2] = q[2] - p[2];
          const l = Math.hypot(t[0], t[1], t[2]) || 1;
          t[0] /= l; t[1] /= l; t[2] /= l;
          ring(count * vertsPer + i * SIDES, points[i], t);
        }
      } else {
        for (let i = 0; i < segments; i++) {
          const p = points[i], q = points[i + 1];
          positions[k++] = p[0]; positions[k++] = p[1]; positions[k++] = p[2];
          positions[k++] = q[0]; positions[k++] = q[1]; positions[k++] = q[2];
        }
      }
      count++;
    }
    geometry.setDrawRange(0, strap ? count * indexPer : count * segments * 2);
    lines.visible = count > 0;
    if (count) { attribute.needsUpdate = true; if (normalAttribute) normalAttribute.needsUpdate = true; }
    return count;
  }

  return {
    update,
    get count() { return count; },
    get object() { return lines; },
    dispose() { lines.removeFromParent(); geometry.dispose(); material.dispose(); },
  };
}
