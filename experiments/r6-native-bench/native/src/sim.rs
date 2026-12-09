//! R6 simulation: native Rapier 0.36 (the same Rust core rapier.js 0.21 compiles to WASM). Mirrors the sim half of
//! web/bench.js: 30 ray-cast vehicles, 100 kinematic rail cars, 60 walkers, 2,000 static building colliders.
use crate::workload::*;
use rapier3d::control::{DynamicRayCastVehicleController, WheelTuning};
use rapier3d::glamx::{Quat, Vec3};
use rapier3d::prelude::*;

pub struct Car { pub spec: CarSpec, pub body: RigidBodyHandle, pub vc: DynamicRayCastVehicleController, corner: usize, pub distance: f64 }
pub struct Traffic { pub spec: TrafficSpec, pub body: RigidBodyHandle, s: f64 }

pub struct Sim {
    pub world: PhysicsWorld,
    pub cars: Vec<Car>,
    pub traffic: Vec<Traffic>,
    pub walkers: Walkers,
    pub sim_time: f64,
    pub steps: u64,
}

fn yaw_of(dx: f64, dz: f64) -> f32 { (-dz).atan2(dx) as f32 }

impl Sim {
    pub fn new(w0: &World0) -> Self {
        let mut world = PhysicsWorld::default();
        world.gravity = Vec3::new(0.0, -9.81, 0.0);
        world.integration_parameters.dt = STEP as f32;
        let ground = world.insert_body(RigidBodyBuilder::fixed());
        world.insert_collider(ColliderBuilder::cuboid(400.0, 0.5, 400.0).translation(Vec3::new(0.0, -0.5, 0.0)), Some(ground));
        for c in 0..CHUNKS * CHUNKS {
            let body = world.insert_body(RigidBodyBuilder::fixed());
            for b in w0.buildings.iter().filter(|b| b.chunk == c) {
                world.insert_collider(
                    ColliderBuilder::cuboid((b.w / 2.0) as f32, (b.h / 2.0) as f32, (b.d / 2.0) as f32)
                        .translation(Vec3::new(b.x as f32, (b.h / 2.0) as f32, b.z as f32)),
                    Some(body),
                );
            }
        }
        let side3 = BLOCK + 6.0;
        let mut cars = Vec::new();
        for spec in &w0.cars {
            let (x, z, dx, dz) = loop_point(spec.block, 3.0, spec.s0);
            let body = world.insert_body(
                RigidBodyBuilder::dynamic().translation(Vec3::new(x as f32, 1.0, z as f32)).rotation(Vec3::new(0.0, yaw_of(dx, dz), 0.0)),
            );
            world.insert_collider(ColliderBuilder::cuboid(CHASSIS_HALF[0], CHASSIS_HALF[1], CHASSIS_HALF[2]).density(200.0), Some(body));
            let mut vc = DynamicRayCastVehicleController::new(body);
            let tuning = WheelTuning::default();
            for (wx, wz) in [(1.3, -0.8), (1.3, 0.8), (-1.3, -0.8), (-1.3, 0.8)] {
                let wheel = vc.add_wheel(Vec3::new(wx, -0.15, wz), Vec3::new(0.0, -1.0, 0.0), Vec3::new(0.0, 0.0, 1.0), 0.3, WHEEL_RADIUS, &tuning);
                wheel.suspension_stiffness = 30.0;
                wheel.damping_compression = 4.4;
                wheel.damping_relaxation = 2.3;
                wheel.max_suspension_force = 100000.0;
                wheel.friction_slip = 2.5;
            }
            let corner = ((spec.s0 % (4.0 * side3)) / side3).floor() as usize;
            cars.push(Car { spec: *spec, body, vc, corner, distance: 0.0 });
        }
        let mut traffic = Vec::new();
        for spec in &w0.traffic {
            let (x, z, dx, dz) = loop_point(spec.block, 3.0, spec.s0);
            let body = world.insert_body(
                RigidBodyBuilder::kinematic_position_based()
                    .translation(Vec3::new(x as f32, 0.75, z as f32))
                    .rotation(Vec3::new(0.0, yaw_of(dx, dz), 0.0)),
            );
            world.insert_collider(ColliderBuilder::cuboid(2.0, 0.6, 0.9), Some(body));
            traffic.push(Traffic { spec: *spec, body, s: spec.s0 });
        }
        let walkers = Walkers::new(&w0.walkers);
        Sim { world, cars, traffic, walkers, sim_time: 0.0, steps: 0 }
    }

    fn drive(world: &mut PhysicsWorld, car: &mut Car) {
        let (p, r, lv) = {
            let b = &world.bodies[car.body];
            (b.translation(), *b.rotation(), b.linvel())
        };
        let (px, pz) = (p.x as f64, p.z as f64);
        let (rx, ry, rz, rw) = (r.x as f64, r.y as f64, r.z as f64, r.w as f64);
        let fx = 1.0 - 2.0 * (ry * ry + rz * rz);
        let fz = 2.0 * (rx * rz - rw * ry);
        let (cx, cz) = loop_corner(car.spec.block, 3.0, car.corner);
        let tx = cx - px;
        let tz = cz - pz;
        let dist = tx.hypot(tz);
        if dist < 7.0 { car.corner = (car.corner + 1) % 4; }
        let cross = fz * tx - fx * tz;
        let dot = fx * tx + fz * tz;
        let steer = cross.atan2(dot).clamp(-0.5, 0.5) as f32;
        let speed = lv.x as f64 * fx + lv.z as f64 * fz;
        let target = if dist < 15.0 { car.spec.cruise.min(5.0) } else { car.spec.cruise };
        let force = (600.0 * (target - speed)).clamp(-1500.0, 2500.0) as f32;
        {
            let wheels = car.vc.wheels_mut();
            wheels[0].steering = steer;
            wheels[1].steering = steer;
            wheels[2].engine_force = force / 2.0;
            wheels[3].engine_force = force / 2.0;
        }
        let filter = QueryFilter::default().exclude_rigid_body(car.body);
        let queries = world.broad_phase.as_query_pipeline_mut(
            world.narrow_phase.query_dispatcher(),
            &mut world.bodies,
            &mut world.colliders,
            filter,
        );
        car.vc.update_vehicle(STEP as f32, queries);
        car.distance += speed.abs() * STEP;
    }

    pub fn step(&mut self) {
        for car in self.cars.iter_mut() { Self::drive(&mut self.world, car); }
        for t in self.traffic.iter_mut() {
            t.s += t.spec.speed * STEP;
            let (x, z, dx, dz) = loop_point(t.spec.block, 3.0, t.s);
            let body = &mut self.world.bodies[t.body];
            body.set_next_kinematic_translation(Vec3::new(x as f32, 0.75, z as f32));
            body.set_next_kinematic_rotation(Quat::from_rotation_y(yaw_of(dx, dz)));
        }
        self.walkers.step(STEP);
        self.world.step();
        self.sim_time += STEP;
        self.steps += 1;
    }

    pub fn avg_car_speed(&self) -> f64 {
        self.cars.iter().map(|c| c.distance).sum::<f64>() / self.cars.len() as f64 / self.sim_time.max(1e-9)
    }
    pub fn min_chassis_y(&self) -> f64 {
        self.cars.iter().map(|c| self.world.bodies[c.body].translation().y as f64).fold(f64::INFINITY, f64::min)
    }
}
