// R6 workload, platform-neutral half: the seeded city, routes, walkers, camera path and mesh builders.
// native/src/workload.rs mirrors this file line for line (same PRNG, same call order, same f64 maths), so every
// target builds the same 2,000 buildings and 350 draws. Both print a layout checksum; the harness compares them.

export const SEED = 1337;
export const STEP = 1 / 60;
export const GRID = 14; // blocks per side
export const PITCH = 48; // block pitch (OpenCity GRID)
export const ROAD = 12;
export const BLOCK = 36; // block interior
export const CHUNKS = 7; // 7 x 7 chunks of 2 x 2 blocks (96 m, like OpenCity tiles)
export const HALF = (GRID * PITCH) / 2;
export const N_PHYS = 30;
export const N_TRAFFIC = 100;
export const N_WALKERS = 60;
export const WALKER_BLOCKS = 20;
export const ARCHETYPES = 5;
export const MAX_STEPS_PER_FRAME = 4;
export const WIDTH = 1280;
export const HEIGHT = 720;

const PALETTE = [[0.62, 0.6, 0.56], [0.5, 0.52, 0.58], [0.66, 0.55, 0.45], [0.42, 0.44, 0.44]];
export const CAR_COLORS = [[0.7, 0.1, 0.08], [0.1, 0.25, 0.6], [0.85, 0.75, 0.2], [0.15, 0.5, 0.2], [0.8, 0.8, 0.82], [0.12, 0.12, 0.14]];
export const SKY = [0.62, 0.72, 0.85];
export const AMBIENT = [0.45, 0.47, 0.52];
export const SUN = [0.75, 0.72, 0.65];
const SUN_DIR_RAW = [0.4, 0.8, 0.3];
const sunLen = Math.hypot(...SUN_DIR_RAW);
export const SUN_DIR = SUN_DIR_RAW.map(v => v / sunLen);

export function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Interior min corner of block (bx, bz). */
export const blockMin = (bx, bz) => [-HALF + bx * PITCH + ROAD / 2, -HALF + bz * PITCH + ROAD / 2];

/** A point on the rectangular loop `off` metres outside a block, at arc length s (wraps). */
export function loopPoint(block, off, s) {
  const [x0, z0] = blockMin(block % GRID, Math.floor(block / GRID));
  const a = x0 - off;
  const b = z0 - off;
  const side = BLOCK + 2 * off;
  const per = 4 * side;
  let u = s % per;
  if (u < 0) u += per;
  const seg = Math.floor(u / side);
  const f = u - seg * side;
  if (seg === 0) return [a + f, b, 1, 0];
  if (seg === 1) return [a + side, b + f, 0, 1];
  if (seg === 2) return [a + side - f, b + side, -1, 0];
  return [a, b + side - f, 0, -1];
}
export const loopPerimeter = off => 4 * (BLOCK + 2 * off);
/** Corner k (0..3) of the loop: the end of segment k. */
export function loopCorner(block, off, k) {
  const side = BLOCK + 2 * off;
  const [x, z] = loopPoint(block, off, (k + 1) * side - 1e-6);
  return [x, z];
}

export function generate(seed = SEED) {
  const rng = mulberry32(seed);
  const buildings = []; // { chunk, arche, x, z, w, d, h, color }
  for (let c = 0; c < CHUNKS * CHUNKS; c += 1) {
    const cx = c % CHUNKS;
    const cz = Math.floor(c / CHUNKS);
    const n = c < 40 ? 41 : 40;
    const order = Array.from({ length: 48 }, (_, i) => i);
    for (let i = 47; i >= 1; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
    }
    for (let t = 0; t < n; t += 1) {
      const lot = order[t];
      const k = Math.floor(lot / 12);
      const l = lot % 12;
      const [x0, z0] = blockMin(2 * cx + (k % 2), 2 * cz + Math.floor(k / 2));
      const x = x0 + 4.5 + (l % 4) * 9;
      const z = z0 + 6 + Math.floor(l / 4) * 12;
      const w = 9 * (0.55 + 0.35 * rng());
      const d = 12 * (0.55 + 0.35 * rng());
      const u = rng();
      const h = 8 + 70 * u * u * u;
      const shade = 0.55 + 0.4 * rng();
      const pal = PALETTE[Math.floor(rng() * 4)];
      buildings.push({ chunk: c, arche: t % ARCHETYPES, x, z, w, d, h, color: pal.map(v => v * shade) });
    }
  }
  const blocks = Array.from({ length: GRID * GRID }, (_, i) => i);
  for (let i = blocks.length - 1; i >= 1; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = blocks[i]; blocks[i] = blocks[j]; blocks[j] = tmp;
  }
  const cars = [];
  for (let i = 0; i < N_PHYS; i += 1) cars.push({ block: blocks[i], s0: rng() * loopPerimeter(3), cruise: 9 + 3 * rng(), color: CAR_COLORS[i % 6] });
  const traffic = [];
  for (let i = 0; i < N_TRAFFIC; i += 1) traffic.push({ block: blocks[N_PHYS + i], s0: rng() * loopPerimeter(3), speed: 6 + 4 * rng(), color: CAR_COLORS[(i + 3) % 6] });
  const walkers = [];
  for (let i = 0; i < N_WALKERS; i += 1) {
    walkers.push({ block: blocks[N_PHYS + N_TRAFFIC + (i % WALKER_BLOCKS)], s0: rng() * loopPerimeter(1), speed: 1.1 + 0.6 * rng(), dir: rng() < 0.5 ? 1 : -1 });
  }
  let checksum = 0;
  for (const b of buildings) checksum += b.x * 0.001 + b.z * 0.002 + b.w * 0.3 + b.d * 0.5 + b.h * 0.7 + b.arche;
  for (const c of cars) checksum += c.block + c.s0 + c.cruise;
  for (const c of traffic) checksum += c.block + c.s0 + c.speed;
  for (const w of walkers) checksum += w.block + w.s0 + w.speed + w.dir;
  return { buildings, cars, traffic, walkers, checksum };
}

/** Scripted camera at sim time t: one slow orbit of the city in about 60 s, height and radius breathing. */
export function cameraAt(t) {
  const tx = 120 * Math.sin(t * 0.11);
  const tz = 120 * Math.cos(t * 0.07);
  const a = t * 0.105;
  const r = 230 + 60 * Math.sin(t * 0.23);
  const h = 45 + 35 * (0.5 + 0.5 * Math.sin(t * 0.17));
  return { eye: [tx + r * Math.cos(a), h, tz + r * Math.sin(a)], target: [tx, 0, tz] };
}

// ------------------------------------------------------------------ mesh builders (flat-shaded, vertex colours)

export class MeshBuilder {
  constructor() { this.pos = []; this.nrm = []; this.col = []; this.idx = []; }
  get vertexCount() { return this.pos.length / 3; }
  quad(a, b, c, d, n, color) { // counter-clockwise seen from n
    const base = this.vertexCount;
    for (const p of [a, b, c, d]) { this.pos.push(...p); this.nrm.push(...n); this.col.push(...color); }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  box(x0, y0, z0, x1, y1, z1, color) {
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], color); // top
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], color); // bottom
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color); // +z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], color); // -z
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], color); // +x
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], color); // -x
  }
  topQuad(x0, z0, x1, z1, y, color) { this.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], [0, 1, 0], color); }
  /** Prism around +y: `sides` walls plus a top cap. */
  prism(sides, radius, y0, y1, color) {
    for (let i = 0; i < sides; i += 1) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const p0 = [Math.cos(a0) * radius, Math.sin(a0) * radius];
      const p1 = [Math.cos(a1) * radius, Math.sin(a1) * radius];
      this.quad([p1[0], y0, p1[1]], [p0[0], y0, p0[1]], [p0[0], y1, p0[1]], [p1[0], y1, p1[1]], [Math.cos(am), 0, Math.sin(am)], color);
    }
    const base = this.vertexCount;
    this.pos.push(0, y1, 0); this.nrm.push(0, 1, 0); this.col.push(...color);
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2;
      this.pos.push(Math.cos(a) * radius, y1, Math.sin(a) * radius); this.nrm.push(0, 1, 0); this.col.push(...color);
    }
    for (let i = 0; i < sides; i += 1) this.idx.push(base, base + 1 + ((i + 1) % sides), base + 1 + i);
  }
  /** Cylinder around +z (a wheel on its axle): `segments` treads plus two caps. */
  cylinderZ(segments, radius, halfWidth, color) {
    for (let i = 0; i < segments; i += 1) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const q0 = [Math.cos(a0) * radius, Math.sin(a0) * radius];
      const q1 = [Math.cos(a1) * radius, Math.sin(a1) * radius];
      this.quad([q0[0], q0[1], -halfWidth], [q1[0], q1[1], -halfWidth], [q1[0], q1[1], halfWidth], [q0[0], q0[1], halfWidth], [Math.cos(am), Math.sin(am), 0], color);
    }
    for (const side of [-1, 1]) {
      const base = this.vertexCount;
      this.pos.push(0, 0, side * halfWidth); this.nrm.push(0, 0, side); this.col.push(...color);
      for (let i = 0; i < segments; i += 1) {
        const a = (i / segments) * Math.PI * 2;
        this.pos.push(Math.cos(a) * radius, Math.sin(a) * radius, side * halfWidth); this.nrm.push(0, 0, side); this.col.push(...color);
      }
      for (let i = 0; i < segments; i += 1) {
        const a = base + 1 + i;
        const b = base + 1 + ((i + 1) % segments);
        if (side > 0) this.idx.push(base, a, b); else this.idx.push(base, b, a);
      }
    }
  }
}

const WHITE = [1, 1, 1];
/** Unit building archetypes: footprint [-0.5, 0.5]^2, height [0, 1]; scaled per instance. */
export function archetypeMesh(k) {
  const m = new MeshBuilder();
  if (k === 0) m.box(-0.5, 0, -0.5, 0.5, 1, 0.5, WHITE);
  else if (k === 1) { m.box(-0.5, 0, -0.5, 0.5, 0.6, 0.5, WHITE); m.box(-0.3, 0.6, -0.3, 0.3, 1, 0.3, WHITE); }
  else if (k === 2) m.prism(8, 0.5, 0, 1, WHITE);
  else if (k === 3) { m.box(-0.5, 0, -0.5, 0.5, 0.9, 0.5, WHITE); m.box(-0.15, 0.9, -0.15, 0.15, 1, 0.15, WHITE); }
  else { m.box(-0.5, 0, -0.5, 0.5, 1, 0, WHITE); m.box(-0.5, 0, 0, 0, 1, 0.5, WHITE); }
  return m;
}

const ASPHALT = [0.08, 0.08, 0.09];
const PAINT = [0.8, 0.8, 0.7];
const KERB = [0.55, 0.55, 0.53];
/** One chunk's road surface: an asphalt sheet plus dashed centre lines (one merged mesh, one draw). */
export function roadMesh(c) {
  const m = new MeshBuilder();
  const cx = c % CHUNKS;
  const cz = Math.floor(c / CHUNKS);
  const x0 = -HALF + cx * 2 * PITCH;
  const z0 = -HALF + cz * 2 * PITCH;
  m.topQuad(x0, z0, x0 + 2 * PITCH, z0 + 2 * PITCH, 0.02, ASPHALT);
  for (let k = 0; k < 4; k += 1) {
    const [bx0, bz0] = blockMin(2 * cx + (k % 2), 2 * cz + Math.floor(k / 2));
    for (let i = 0; i < 8; i += 1) {
      const s = bx0 - ROAD / 2 + i * 6 + 1.5;
      m.topQuad(s, bz0 - ROAD / 2 - 0.1, s + 3, bz0 - ROAD / 2 + 0.1, 0.03, PAINT);
      const t = bz0 - ROAD / 2 + i * 6 + 1.5;
      m.topQuad(bx0 - ROAD / 2 - 0.1, t, bx0 - ROAD / 2 + 0.1, t + 3, 0.03, PAINT);
    }
  }
  return m;
}
/** One chunk's pavements: a raised kerb slab per block (one merged mesh, one draw). */
export function pavementMesh(c) {
  const m = new MeshBuilder();
  const cx = c % CHUNKS;
  const cz = Math.floor(c / CHUNKS);
  for (let k = 0; k < 4; k += 1) {
    const [bx0, bz0] = blockMin(2 * cx + (k % 2), 2 * cz + Math.floor(k / 2));
    m.box(bx0 - 2, 0, bz0 - 2, bx0 + BLOCK + 2, 0.15, bz0 + BLOCK + 2, KERB);
  }
  return m;
}
export function groundMesh() {
  const m = new MeshBuilder();
  m.topQuad(-500, -500, 500, 500, 0, [0.25, 0.32, 0.2]);
  return m;
}
export const CHASSIS_HALF = [2.0, 0.35, 0.9];
export function chassisMesh() {
  const m = new MeshBuilder();
  m.box(-2.0, -0.35, -0.9, 2.0, 0.35, 0.9, WHITE);
  m.box(-0.9, 0.35, -0.8, 0.8, 0.85, 0.8, WHITE);
  return m;
}
export const WHEEL_RADIUS = 0.35;
export function wheelMesh() { const m = new MeshBuilder(); m.cylinderZ(12, WHEEL_RADIUS, 0.12, [0.1, 0.1, 0.1]); return m; }
export function trafficBodyMesh() { const m = new MeshBuilder(); m.box(-2.0, -0.45, -0.9, 2.0, 0.25, 0.9, WHITE); return m; }
export function trafficCabinMesh() { const m = new MeshBuilder(); m.box(-1.0, 0.25, -0.8, 0.9, 0.75, 0.8, [0.75, 0.85, 0.95]); return m; }
export function walkerBodyMesh() { const m = new MeshBuilder(); m.box(-0.2, 0, -0.15, 0.2, 1.5, 0.15, WHITE); return m; }
export function walkerHeadMesh() { const m = new MeshBuilder(); m.box(-0.12, 1.55, -0.12, 0.12, 1.8, 0.12, [0.85, 0.7, 0.55]); return m; }

// ------------------------------------------------------------------ walkers (pure maths, no physics)

/** Walkers: rail progress plus seek-the-carrot steering with O(n^2) separation. State arrays, no allocation per step. */
export function createWalkers(list) {
  const n = list.length;
  const px = new Float64Array(n), pz = new Float64Array(n), vx = new Float64Array(n), vz = new Float64Array(n), s = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    s[i] = list[i].s0;
    const [x, z] = loopPoint(list[i].block, 1, s[i]);
    px[i] = x; pz[i] = z;
  }
  function step(dt) {
    for (let i = 0; i < n; i += 1) {
      const w = list[i];
      s[i] += w.dir * w.speed * dt;
      const [tx, tz] = loopPoint(w.block, 1, s[i] + w.dir * 2);
      let dx = tx - px[i];
      let dz = tz - pz[i];
      const len = Math.hypot(dx, dz) || 1;
      let desx = (dx / len) * w.speed;
      let desz = (dz / len) * w.speed;
      for (let j = 0; j < n; j += 1) {
        if (j === i) continue;
        const ox = px[i] - px[j];
        const oz = pz[i] - pz[j];
        const d2 = ox * ox + oz * oz;
        if (d2 < 1.44 && d2 > 1e-6) { desx += (ox / d2) * 0.8; desz += (oz / d2) * 0.8; }
      }
      let ax = (desx - vx[i]) * 4;
      let az = (desz - vz[i]) * 4;
      const al = Math.hypot(ax, az);
      if (al > 3) { ax *= 3 / al; az *= 3 / al; }
      vx[i] += ax * dt; vz[i] += az * dt;
      const vl = Math.hypot(vx[i], vz[i]);
      if (vl > 2) { vx[i] *= 2 / vl; vz[i] *= 2 / vl; }
      px[i] += vx[i] * dt; pz[i] += vz[i] * dt;
    }
  }
  return { px, pz, vx, vz, step };
}
