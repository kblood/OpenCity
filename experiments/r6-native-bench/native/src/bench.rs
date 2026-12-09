//! Platform-neutral frame loop for targets C (native) and D (WASM): fixed 60 Hz steps with a 4-step cap, transform
//! sync, scripted camera, render; per-frame CPU split and the same events/results JSON as web/bench.js.
use crate::render::*;
use crate::sim::Sim;
use crate::workload::*;
use rapier3d::glamx::{Mat4, Quat, Vec3};
use web_time::{Instant, SystemTime, UNIX_EPOCH};

pub fn epoch_ms() -> f64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0) }

pub struct Bench {
    w0: World0,
    sim: Sim,
    pub renderer: Renderer,
    pub target: String,
    pub label: String,
    sim_seconds: f64,
    warm_seconds: f64,
    acc: f64,
    last: Option<f64>,
    measuring: bool,
    warm: Option<(f64, u64, u64)>,
    first_sent: bool,
    frames: u64,
    last_frame_start: f64,
    sim_ms: Vec<f64>,
    render_ms: Vec<f64>,
    wait_ms: Vec<f64>,
    interval_ms: Vec<f64>,
    dyn_inst: Vec<Instance>,
    pub boot_ms: f64,
    pub done: bool,
    pub pacing_sleeps: u64,
    events: Vec<String>,
}

fn stats(values: &[f64]) -> String {
    if values.is_empty() { return "null".into(); }
    let mut s = values.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let q = |p: f64| s[((p * (s.len() - 1) as f64) + 0.5).floor().min((s.len() - 1) as f64) as usize];
    let mean = s.iter().sum::<f64>() / s.len() as f64;
    format!(r#"{{"n":{},"mean":{:.5},"p50":{:.5},"p95":{:.5},"p99":{:.5},"max":{:.5}}}"#, s.len(), mean, q(0.5), q(0.95), q(0.99), s[s.len() - 1])
}
fn esc(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

impl Bench {
    pub fn new(renderer: Renderer, w0: World0, target: &str, label: &str, sim_seconds: f64, warm_seconds: f64, boot_start: Instant) -> Self {
        let sim = Sim::new(&w0);
        let boot_ms = boot_start.elapsed().as_secs_f64() * 1000.0;
        Bench {
            w0, sim, renderer, target: target.into(), label: label.into(), sim_seconds, warm_seconds, acc: 0.0, last: None, measuring: false,
            warm: None, first_sent: false, frames: 0, last_frame_start: 0.0, sim_ms: vec![], render_ms: vec![], wait_ms: vec![], interval_ms: vec![],
            dyn_inst: vec![Instance::new(Mat4::IDENTITY, [1.0; 3]); DYN_TOTAL as usize], boot_ms, done: false, pacing_sleeps: 0, events: vec![],
        }
    }

    fn event(&mut self, name: &str, extra: &str) {
        let sep = if extra.is_empty() { "" } else { "," };
        self.events.push(format!(r#"{{"event":"{}","label":"{}","epochMs":{:.1}{}{}}}"#, name, esc(&self.label), epoch_ms(), sep, extra));
    }
    pub fn take_events(&mut self) -> Vec<String> { std::mem::take(&mut self.events) }

    fn sync_instances(&mut self) {
        let world = &self.sim.world;
        for (i, car) in self.sim.cars.iter().enumerate() {
            let b = &world.bodies[car.body];
            let chassis = Mat4::from_rotation_translation(*b.rotation(), b.translation());
            self.dyn_inst[(DYN_CHASSIS as usize) + i] = Instance::new(chassis, car.spec.color);
            for (w, wheel) in car.vc.wheels().iter().enumerate() {
                let c = wheel.chassis_connection_point_cs;
                let len = wheel.raycast_info().suspension_length;
                let rot = Quat::from_rotation_y(wheel.steering) * Quat::from_rotation_z(-wheel.rotation);
                let local = Mat4::from_rotation_translation(rot, Vec3::new(c.x, c.y - len, c.z));
                self.dyn_inst[DYN_WHEELS as usize + i * 4 + w] = Instance::new(chassis * local, [1.0; 3]);
            }
        }
        for (i, t) in self.sim.traffic.iter().enumerate() {
            let b = &world.bodies[t.body];
            let m = Mat4::from_rotation_translation(*b.rotation(), b.translation());
            self.dyn_inst[DYN_TBODY as usize + i] = Instance::new(m, t.spec.color);
            self.dyn_inst[DYN_TCABIN as usize + i] = Instance::new(m, [1.0; 3]);
        }
        let wk = &self.sim.walkers;
        for i in 0..N_WALKERS {
            let yaw = wk.vx[i].atan2(wk.vz[i]) as f32;
            let m = Mat4::from_rotation_translation(Quat::from_rotation_y(yaw), Vec3::new(wk.px[i] as f32, 0.15, wk.pz[i] as f32));
            self.dyn_inst[DYN_WBODY as usize + i] = Instance::new(m, CAR_COLORS[i % 6]);
            self.dyn_inst[DYN_WHEAD as usize + i] = Instance::new(m, [1.0; 3]);
        }
    }

    /// One frame at `now_ms` (a monotonic clock). Returns true once the measured run is complete.
    pub fn frame(&mut self, now_ms: f64) -> bool {
        if self.done {
            return true;
        }
        let frame_start = now_ms;
        let last = self.last.unwrap_or(now_ms);
        self.acc += ((now_ms - last) / 1000.0).min(0.25);
        self.last = Some(now_ms);
        let t0 = Instant::now();
        let mut n = 0;
        while self.acc >= STEP && n < MAX_STEPS_PER_FRAME {
            self.sim.step();
            self.acc -= STEP;
            n += 1;
        }
        if n == MAX_STEPS_PER_FRAME { self.acc = 0.0; }
        let sim_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let t1 = Instant::now();
        self.sync_instances();
        let (eye, target) = camera_at(self.sim.sim_time);
        #[allow(deprecated)]
        let view = Mat4::look_at_rh(Vec3::from(eye), Vec3::from(target), Vec3::Y);
        #[allow(deprecated)]
        let proj = Mat4::perspective_rh(60f32.to_radians(), WIDTH as f32 / HEIGHT as f32, 0.5, 2000.0);
        self.renderer.record_gpu = self.measuring;
        let timing = self.renderer.render(proj * view, &self.dyn_inst);
        let total_ms = t1.elapsed().as_secs_f64() * 1000.0;
        let wait = timing.acquire_ms + timing.present_ms;
        self.frames += 1;
        if !self.first_sent {
            self.first_sent = true;
            let extra = format!(r#""bootMs":{:.1},"drawCalls":{}"#, self.boot_ms, self.renderer.draw_calls());
            self.event("first-frame", &extra);
        }
        if self.measuring {
            self.sim_ms.push(sim_ms);
            self.render_ms.push(total_ms - wait);
            self.wait_ms.push(wait);
            self.interval_ms.push(frame_start - self.last_frame_start);
        }
        self.last_frame_start = frame_start;
        if !self.measuring && self.sim.sim_time >= self.warm_seconds {
            self.measuring = true;
            self.warm = Some((epoch_ms(), self.frames, self.sim.steps));
            let extra = format!(r#""frames":{},"steps":{},"simTime":{:.4}"#, self.frames, self.sim.steps, self.sim.sim_time);
            self.event("warm", &extra);
        }
        if self.measuring && self.sim.sim_time >= self.sim_seconds {
            self.finish();
        }
        self.done
    }

    fn finish(&mut self) {
        self.done = true;
        let (warm_epoch, warm_frames, warm_steps) = self.warm.unwrap();
        let wall_s = (epoch_ms() - warm_epoch) / 1000.0;
        let frames = self.frames - warm_frames;
        let steps = self.sim.steps - warm_steps;
        let cpu_main: Vec<f64> = self.sim_ms.iter().zip(&self.render_ms).map(|(a, b)| a + b).collect();
        let results = format!(
            concat!(
                r#"{{"target":"{}","renderer":"{}","backend":"{}","label":"{}","checksum":{:.9},"buildings":{},"drawCalls":{},"bootMs":{:.1},"#,
                r#""measuredWallS":{:.3},"frames":{},"steps":{},"fps":{:.3},"stepsPerS":{:.3},"#,
                r#""simMs":{},"renderMs":{},"cpuMainMs":{},"presentWaitMs":{},"intervalMs":{},"gpuMs":{},"timerQuery":{},"pacingSleeps":{},"#,
                r#""sanity":{{"avgCarSpeed":{:.4},"minChassisY":{:.4}}}}}"#
            ),
            esc(&self.target), esc(&self.renderer.adapter_info), esc(&self.renderer.backend), esc(&self.label), self.w0.checksum, self.w0.buildings.len(),
            self.renderer.draw_calls(), self.boot_ms, wall_s, frames, steps, frames as f64 / wall_s, steps as f64 / wall_s,
            stats(&self.sim_ms), stats(&self.render_ms), stats(&cpu_main), stats(&self.wait_ms), stats(&self.interval_ms),
            stats(&self.renderer.gpu_ms), self.renderer.has_timer(), self.pacing_sleeps, self.sim.avg_car_speed(), self.sim.min_chassis_y()
        );
        let extra = format!(r#""results":{}"#, results);
        self.event("done", &extra);
    }
}
