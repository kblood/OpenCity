//! R6 workload, platform-neutral half. Mirrors web/workload.js line for line: same mulberry32 PRNG, same call
//! order, f64 maths for generation, so the layout checksum matches the JS build bit for bit.

pub const SEED: u32 = 1337;
pub const STEP: f64 = 1.0 / 60.0;
pub const GRID: usize = 14;
pub const PITCH: f64 = 48.0;
pub const ROAD: f64 = 12.0;
pub const BLOCK: f64 = 36.0;
pub const CHUNKS: usize = 7;
pub const HALF: f64 = (GRID as f64 * PITCH) / 2.0;
pub const N_PHYS: usize = 30;
pub const N_TRAFFIC: usize = 100;
pub const N_WALKERS: usize = 60;
pub const WALKER_BLOCKS: usize = 20;
pub const ARCHETYPES: usize = 5;
pub const MAX_STEPS_PER_FRAME: u32 = 4;
pub const WIDTH: u32 = 1280;
pub const HEIGHT: u32 = 720;

const PALETTE: [[f64; 3]; 4] = [[0.62, 0.6, 0.56], [0.5, 0.52, 0.58], [0.66, 0.55, 0.45], [0.42, 0.44, 0.44]];
pub const CAR_COLORS: [[f32; 3]; 6] =
    [[0.7, 0.1, 0.08], [0.1, 0.25, 0.6], [0.85, 0.75, 0.2], [0.15, 0.5, 0.2], [0.8, 0.8, 0.82], [0.12, 0.12, 0.14]];
pub const SKY: [f64; 3] = [0.62, 0.72, 0.85];
pub const AMBIENT: [f32; 3] = [0.45, 0.47, 0.52];
pub const SUN: [f32; 3] = [0.75, 0.72, 0.65];
pub fn sun_dir() -> [f32; 3] {
    let r = [0.4f64, 0.8, 0.3];
    let l = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt();
    [(r[0] / l) as f32, (r[1] / l) as f32, (r[2] / l) as f32]
}

pub struct Rng(u32);
impl Rng {
    pub fn new(seed: u32) -> Self { Rng(seed) }
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let a = self.0;
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}

pub fn block_min(bx: usize, bz: usize) -> (f64, f64) {
    (-HALF + bx as f64 * PITCH + ROAD / 2.0, -HALF + bz as f64 * PITCH + ROAD / 2.0)
}

/// (x, z, dir_x, dir_z) on the loop `off` metres outside `block`, at arc length s.
pub fn loop_point(block: usize, off: f64, s: f64) -> (f64, f64, f64, f64) {
    let (x0, z0) = block_min(block % GRID, block / GRID);
    let a = x0 - off;
    let b = z0 - off;
    let side = BLOCK + 2.0 * off;
    let per = 4.0 * side;
    let mut u = s % per;
    if u < 0.0 { u += per; }
    let seg = (u / side).floor();
    let f = u - seg * side;
    match seg as i32 {
        0 => (a + f, b, 1.0, 0.0),
        1 => (a + side, b + f, 0.0, 1.0),
        2 => (a + side - f, b + side, -1.0, 0.0),
        _ => (a, b + side - f, 0.0, -1.0),
    }
}
pub fn loop_perimeter(off: f64) -> f64 { 4.0 * (BLOCK + 2.0 * off) }
pub fn loop_corner(block: usize, off: f64, k: usize) -> (f64, f64) {
    let side = BLOCK + 2.0 * off;
    let (x, z, _, _) = loop_point(block, off, (k as f64 + 1.0) * side - 1e-6);
    (x, z)
}

#[derive(Clone, Copy)]
pub struct Building { pub chunk: usize, pub arche: usize, pub x: f64, pub z: f64, pub w: f64, pub d: f64, pub h: f64, pub color: [f32; 3] }
#[derive(Clone, Copy)]
pub struct CarSpec { pub block: usize, pub s0: f64, pub cruise: f64, pub color: [f32; 3] }
#[derive(Clone, Copy)]
pub struct TrafficSpec { pub block: usize, pub s0: f64, pub speed: f64, pub color: [f32; 3] }
#[derive(Clone, Copy)]
pub struct WalkerSpec { pub block: usize, pub s0: f64, pub speed: f64, pub dir: f64 }

pub struct World0 {
    pub buildings: Vec<Building>,
    pub cars: Vec<CarSpec>,
    pub traffic: Vec<TrafficSpec>,
    pub walkers: Vec<WalkerSpec>,
    pub checksum: f64,
}

pub fn generate(seed: u32) -> World0 {
    let mut rng = Rng::new(seed);
    let mut buildings = Vec::with_capacity(2000);
    for c in 0..CHUNKS * CHUNKS {
        let cx = c % CHUNKS;
        let cz = c / CHUNKS;
        let n = if c < 40 { 41 } else { 40 };
        let mut order: Vec<usize> = (0..48).collect();
        for i in (1..=47).rev() {
            let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
            order.swap(i, j);
        }
        for t in 0..n {
            let lot = order[t];
            let k = lot / 12;
            let l = lot % 12;
            let (x0, z0) = block_min(2 * cx + (k % 2), 2 * cz + k / 2);
            let x = x0 + 4.5 + (l % 4) as f64 * 9.0;
            let z = z0 + 6.0 + (l / 4) as f64 * 12.0;
            let w = 9.0 * (0.55 + 0.35 * rng.next());
            let d = 12.0 * (0.55 + 0.35 * rng.next());
            let u = rng.next();
            let h = 8.0 + 70.0 * u * u * u;
            let shade = 0.55 + 0.4 * rng.next();
            let pal = PALETTE[(rng.next() * 4.0).floor() as usize];
            let color = [(pal[0] * shade) as f32, (pal[1] * shade) as f32, (pal[2] * shade) as f32];
            buildings.push(Building { chunk: c, arche: t % ARCHETYPES, x, z, w, d, h, color });
        }
    }
    let mut blocks: Vec<usize> = (0..GRID * GRID).collect();
    for i in (1..blocks.len()).rev() {
        let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
        blocks.swap(i, j);
    }
    let mut cars = Vec::new();
    for i in 0..N_PHYS {
        let s0 = rng.next() * loop_perimeter(3.0);
        let cruise = 9.0 + 3.0 * rng.next();
        cars.push(CarSpec { block: blocks[i], s0, cruise, color: CAR_COLORS[i % 6] });
    }
    let mut traffic = Vec::new();
    for i in 0..N_TRAFFIC {
        let s0 = rng.next() * loop_perimeter(3.0);
        let speed = 6.0 + 4.0 * rng.next();
        traffic.push(TrafficSpec { block: blocks[N_PHYS + i], s0, speed, color: CAR_COLORS[(i + 3) % 6] });
    }
    let mut walkers = Vec::new();
    for i in 0..N_WALKERS {
        let s0 = rng.next() * loop_perimeter(1.0);
        let speed = 1.1 + 0.6 * rng.next();
        let dir = if rng.next() < 0.5 { 1.0 } else { -1.0 };
        walkers.push(WalkerSpec { block: blocks[N_PHYS + N_TRAFFIC + (i % WALKER_BLOCKS)], s0, speed, dir });
    }
    let mut checksum = 0.0;
    for b in &buildings { checksum += b.x * 0.001 + b.z * 0.002 + b.w * 0.3 + b.d * 0.5 + b.h * 0.7 + b.arche as f64; }
    for c in &cars { checksum += c.block as f64 + c.s0 + c.cruise; }
    for c in &traffic { checksum += c.block as f64 + c.s0 + c.speed; }
    for w in &walkers { checksum += w.block as f64 + w.s0 + w.speed + w.dir; }
    World0 { buildings, cars, traffic, walkers, checksum }
}

/// Scripted camera at sim time t (eye, target).
pub fn camera_at(t: f64) -> ([f32; 3], [f32; 3]) {
    let tx = 120.0 * (t * 0.11).sin();
    let tz = 120.0 * (t * 0.07).cos();
    let a = t * 0.105;
    let r = 230.0 + 60.0 * (t * 0.23).sin();
    let h = 45.0 + 35.0 * (0.5 + 0.5 * (t * 0.17).sin());
    ([(tx + r * a.cos()) as f32, h as f32, (tz + r * a.sin()) as f32], [tx as f32, 0.0, tz as f32])
}

// ------------------------------------------------------------------ mesh builders

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Vertex { pub pos: [f32; 3], pub nrm: [f32; 3], pub col: [f32; 3] }

#[derive(Default)]
pub struct MeshBuilder { pub verts: Vec<Vertex>, pub idx: Vec<u32> }

type P3 = [f64; 3];
impl MeshBuilder {
    fn push(&mut self, p: P3, n: P3, c: [f32; 3]) {
        self.verts.push(Vertex { pos: [p[0] as f32, p[1] as f32, p[2] as f32], nrm: [n[0] as f32, n[1] as f32, n[2] as f32], col: c });
    }
    pub fn quad(&mut self, a: P3, b: P3, c: P3, d: P3, n: P3, color: [f32; 3]) {
        let base = self.verts.len() as u32;
        for p in [a, b, c, d] { self.push(p, n, color); }
        self.idx.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    #[allow(clippy::too_many_arguments)]
    pub fn cuboid(&mut self, x0: f64, y0: f64, z0: f64, x1: f64, y1: f64, z1: f64, c: [f32; 3]) {
        self.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0.0, 1.0, 0.0], c);
        self.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0.0, -1.0, 0.0], c);
        self.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0.0, 0.0, 1.0], c);
        self.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0.0, 0.0, -1.0], c);
        self.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1.0, 0.0, 0.0], c);
        self.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1.0, 0.0, 0.0], c);
    }
    pub fn top_quad(&mut self, x0: f64, z0: f64, x1: f64, z1: f64, y: f64, c: [f32; 3]) {
        self.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], [0.0, 1.0, 0.0], c);
    }
    pub fn prism(&mut self, sides: usize, radius: f64, y0: f64, y1: f64, c: [f32; 3]) {
        use std::f64::consts::PI;
        for i in 0..sides {
            let a0 = (i as f64 / sides as f64) * PI * 2.0;
            let a1 = ((i + 1) as f64 / sides as f64) * PI * 2.0;
            let am = (a0 + a1) / 2.0;
            let p0 = [a0.cos() * radius, a0.sin() * radius];
            let p1 = [a1.cos() * radius, a1.sin() * radius];
            self.quad([p1[0], y0, p1[1]], [p0[0], y0, p0[1]], [p0[0], y1, p0[1]], [p1[0], y1, p1[1]], [am.cos(), 0.0, am.sin()], c);
        }
        let base = self.verts.len() as u32;
        self.push([0.0, y1, 0.0], [0.0, 1.0, 0.0], c);
        for i in 0..sides {
            let a = (i as f64 / sides as f64) * PI * 2.0;
            self.push([a.cos() * radius, y1, a.sin() * radius], [0.0, 1.0, 0.0], c);
        }
        for i in 0..sides as u32 {
            self.idx.extend_from_slice(&[base, base + 1 + ((i + 1) % sides as u32), base + 1 + i]);
        }
    }
    pub fn cylinder_z(&mut self, segments: usize, radius: f64, hw: f64, c: [f32; 3]) {
        use std::f64::consts::PI;
        for i in 0..segments {
            let a0 = (i as f64 / segments as f64) * PI * 2.0;
            let a1 = ((i + 1) as f64 / segments as f64) * PI * 2.0;
            let am = (a0 + a1) / 2.0;
            let q0 = [a0.cos() * radius, a0.sin() * radius];
            let q1 = [a1.cos() * radius, a1.sin() * radius];
            self.quad([q0[0], q0[1], -hw], [q1[0], q1[1], -hw], [q1[0], q1[1], hw], [q0[0], q0[1], hw], [am.cos(), am.sin(), 0.0], c);
        }
        for side in [-1.0f64, 1.0] {
            let base = self.verts.len() as u32;
            self.push([0.0, 0.0, side * hw], [0.0, 0.0, side], c);
            for i in 0..segments {
                let a = (i as f64 / segments as f64) * PI * 2.0;
                self.push([a.cos() * radius, a.sin() * radius, side * hw], [0.0, 0.0, side], c);
            }
            let s = segments as u32;
            for i in 0..s {
                let a = base + 1 + i;
                let b = base + 1 + ((i + 1) % s);
                if side > 0.0 { self.idx.extend_from_slice(&[base, a, b]); } else { self.idx.extend_from_slice(&[base, b, a]); }
            }
        }
    }
}

const WHITE: [f32; 3] = [1.0, 1.0, 1.0];
pub fn archetype_mesh(k: usize) -> MeshBuilder {
    let mut m = MeshBuilder::default();
    match k {
        0 => m.cuboid(-0.5, 0.0, -0.5, 0.5, 1.0, 0.5, WHITE),
        1 => { m.cuboid(-0.5, 0.0, -0.5, 0.5, 0.6, 0.5, WHITE); m.cuboid(-0.3, 0.6, -0.3, 0.3, 1.0, 0.3, WHITE); }
        2 => m.prism(8, 0.5, 0.0, 1.0, WHITE),
        3 => { m.cuboid(-0.5, 0.0, -0.5, 0.5, 0.9, 0.5, WHITE); m.cuboid(-0.15, 0.9, -0.15, 0.15, 1.0, 0.15, WHITE); }
        _ => { m.cuboid(-0.5, 0.0, -0.5, 0.5, 1.0, 0.0, WHITE); m.cuboid(-0.5, 0.0, 0.0, 0.0, 1.0, 0.5, WHITE); }
    }
    m
}
const ASPHALT: [f32; 3] = [0.08, 0.08, 0.09];
const PAINT: [f32; 3] = [0.8, 0.8, 0.7];
const KERB: [f32; 3] = [0.55, 0.55, 0.53];
pub fn road_mesh(c: usize) -> MeshBuilder {
    let mut m = MeshBuilder::default();
    let (cx, cz) = (c % CHUNKS, c / CHUNKS);
    let x0 = -HALF + cx as f64 * 2.0 * PITCH;
    let z0 = -HALF + cz as f64 * 2.0 * PITCH;
    m.top_quad(x0, z0, x0 + 2.0 * PITCH, z0 + 2.0 * PITCH, 0.02, ASPHALT);
    for k in 0..4 {
        let (bx0, bz0) = block_min(2 * cx + (k % 2), 2 * cz + k / 2);
        for i in 0..8 {
            let s = bx0 - ROAD / 2.0 + i as f64 * 6.0 + 1.5;
            m.top_quad(s, bz0 - ROAD / 2.0 - 0.1, s + 3.0, bz0 - ROAD / 2.0 + 0.1, 0.03, PAINT);
            let t = bz0 - ROAD / 2.0 + i as f64 * 6.0 + 1.5;
            m.top_quad(bx0 - ROAD / 2.0 - 0.1, t, bx0 - ROAD / 2.0 + 0.1, t + 3.0, 0.03, PAINT);
        }
    }
    m
}
pub fn pavement_mesh(c: usize) -> MeshBuilder {
    let mut m = MeshBuilder::default();
    let (cx, cz) = (c % CHUNKS, c / CHUNKS);
    for k in 0..4 {
        let (bx0, bz0) = block_min(2 * cx + (k % 2), 2 * cz + k / 2);
        m.cuboid(bx0 - 2.0, 0.0, bz0 - 2.0, bx0 + BLOCK + 2.0, 0.15, bz0 + BLOCK + 2.0, KERB);
    }
    m
}
pub fn ground_mesh() -> MeshBuilder { let mut m = MeshBuilder::default(); m.top_quad(-500.0, -500.0, 500.0, 500.0, 0.0, [0.25, 0.32, 0.2]); m }
pub const CHASSIS_HALF: [f32; 3] = [2.0, 0.35, 0.9];
pub fn chassis_mesh() -> MeshBuilder {
    let mut m = MeshBuilder::default();
    m.cuboid(-2.0, -0.35, -0.9, 2.0, 0.35, 0.9, WHITE);
    m.cuboid(-0.9, 0.35, -0.8, 0.8, 0.85, 0.8, WHITE);
    m
}
pub const WHEEL_RADIUS: f32 = 0.35;
pub fn wheel_mesh() -> MeshBuilder { let mut m = MeshBuilder::default(); m.cylinder_z(12, WHEEL_RADIUS as f64, 0.12, [0.1, 0.1, 0.1]); m }
pub fn traffic_body_mesh() -> MeshBuilder { let mut m = MeshBuilder::default(); m.cuboid(-2.0, -0.45, -0.9, 2.0, 0.25, 0.9, WHITE); m }
pub fn traffic_cabin_mesh() -> MeshBuilder { let mut m = MeshBuilder::default(); m.cuboid(-1.0, 0.25, -0.8, 0.9, 0.75, 0.8, [0.75, 0.85, 0.95]); m }
pub fn walker_body_mesh() -> MeshBuilder { let mut m = MeshBuilder::default(); m.cuboid(-0.2, 0.0, -0.15, 0.2, 1.5, 0.15, WHITE); m }
pub fn walker_head_mesh() -> MeshBuilder { let mut m = MeshBuilder::default(); m.cuboid(-0.12, 1.55, -0.12, 0.12, 1.8, 0.12, [0.85, 0.7, 0.55]); m }

// ------------------------------------------------------------------ walkers

pub struct Walkers { pub spec: Vec<WalkerSpec>, pub px: Vec<f64>, pub pz: Vec<f64>, pub vx: Vec<f64>, pub vz: Vec<f64>, s: Vec<f64> }
impl Walkers {
    pub fn new(spec: &[WalkerSpec]) -> Self {
        let n = spec.len();
        let mut w = Walkers { spec: spec.to_vec(), px: vec![0.0; n], pz: vec![0.0; n], vx: vec![0.0; n], vz: vec![0.0; n], s: vec![0.0; n] };
        for i in 0..n {
            w.s[i] = spec[i].s0;
            let (x, z, _, _) = loop_point(spec[i].block, 1.0, w.s[i]);
            w.px[i] = x;
            w.pz[i] = z;
        }
        w
    }
    pub fn step(&mut self, dt: f64) {
        let n = self.spec.len();
        for i in 0..n {
            let w = self.spec[i];
            self.s[i] += w.dir * w.speed * dt;
            let (tx, tz, _, _) = loop_point(w.block, 1.0, self.s[i] + w.dir * 2.0);
            let dx = tx - self.px[i];
            let dz = tz - self.pz[i];
            let mut len = dx.hypot(dz);
            if len == 0.0 { len = 1.0; }
            let mut desx = (dx / len) * w.speed;
            let mut desz = (dz / len) * w.speed;
            for j in 0..n {
                if j == i { continue; }
                let ox = self.px[i] - self.px[j];
                let oz = self.pz[i] - self.pz[j];
                let d2 = ox * ox + oz * oz;
                if d2 < 1.44 && d2 > 1e-6 { desx += (ox / d2) * 0.8; desz += (oz / d2) * 0.8; }
            }
            let mut ax = (desx - self.vx[i]) * 4.0;
            let mut az = (desz - self.vz[i]) * 4.0;
            let al = ax.hypot(az);
            if al > 3.0 { ax *= 3.0 / al; az *= 3.0 / al; }
            self.vx[i] += ax * dt;
            self.vz[i] += az * dt;
            let vl = self.vx[i].hypot(self.vz[i]);
            if vl > 2.0 { self.vx[i] *= 2.0 / vl; self.vz[i] *= 2.0 / vl; }
            self.px[i] += self.vx[i] * dt;
            self.pz[i] += self.vz[i] * dt;
        }
    }
}
