//! R6 renderer: wgpu directly (no engine), the "well-optimised native" baseline. Same 350 draws as the three.js
//! target (245 instanced building batches, 49 road + 49 pavement meshes, ground, 6 dynamic instanced batches),
//! same 4x MSAA, same Lambert lighting, no culling. Draws are ordered by mesh so a vertex buffer is bound once per
//! archetype, which is what a hand-tuned native renderer would do.
use crate::workload::*;
use rapier3d::glamx::{Mat4, Quat, Vec3};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use web_time::Instant;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Instance { pub m: [[f32; 4]; 4], pub color: [f32; 4] }
impl Instance {
    pub fn new(m: Mat4, c: [f32; 3]) -> Self { Instance { m: m.to_cols_array_2d(), color: [c[0], c[1], c[2], 1.0] } }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Globals { view_proj: [[f32; 4]; 4], light_dir: [f32; 4], ambient: [f32; 4], sun: [f32; 4] }

const SHADER: &str = r#"
struct Globals { view_proj: mat4x4<f32>, light_dir: vec4<f32>, ambient: vec4<f32>, sun: vec4<f32> };
@group(0) @binding(0) var<uniform> g: Globals;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>, @location(2) col: vec3<f32>,
  @location(3) m0: vec4<f32>, @location(4) m1: vec4<f32>, @location(5) m2: vec4<f32>, @location(6) m3: vec4<f32>,
  @location(7) icol: vec4<f32>,
};
struct VOut { @builtin(position) clip: vec4<f32>, @location(0) nrm: vec3<f32>, @location(1) col: vec3<f32> };
@vertex fn vs(v: VIn) -> VOut {
  let m = mat4x4<f32>(v.m0, v.m1, v.m2, v.m3);
  var o: VOut;
  o.clip = g.view_proj * (m * vec4<f32>(v.pos, 1.0));
  o.nrm = (m * vec4<f32>(v.nrm, 0.0)).xyz;
  o.col = v.col * v.icol.rgb;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
  let n = normalize(i.nrm);
  let d = max(dot(n, g.light_dir.xyz), 0.0);
  return vec4<f32>(i.col * (g.ambient.rgb + g.sun.rgb * d), 1.0);
}
"#;

struct Mesh { vb: wgpu::Buffer, ib: wgpu::Buffer, count: u32 }
#[derive(Clone, Copy)]
struct Draw { mesh: usize, dynamic: bool, first: u32, count: u32 }

/// Ring of timestamp read-back buffers; GPU ms arrive a few frames late.
struct GpuTimer { set: wgpu::QuerySet, resolve: wgpu::Buffer, slots: Vec<(wgpu::Buffer, Arc<AtomicU8>)>, period_ns: f32, next: usize }
const SLOT_FREE: u8 = 0;
const SLOT_PENDING: u8 = 1;
const SLOT_READY: u8 = 2;

pub struct FrameTiming { pub acquire_ms: f64, pub present_ms: f64, pub presented: bool }

pub struct Renderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    view_format: wgpu::TextureFormat,
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    globals: wgpu::Buffer,
    msaa: wgpu::TextureView,
    depth: wgpu::TextureView,
    meshes: Vec<Mesh>,
    static_inst: wgpu::Buffer,
    dyn_inst: wgpu::Buffer,
    draws: Vec<Draw>,
    timer: Option<GpuTimer>,
    pub gpu_ms: Vec<f64>,
    pub record_gpu: bool,
    pub adapter_info: String,
    pub backend: String,
    pub dyn_capacity: u32,
}

pub const DYN_CHASSIS: u32 = 0;
pub const DYN_WHEELS: u32 = DYN_CHASSIS + N_PHYS as u32;
pub const DYN_TBODY: u32 = DYN_WHEELS + 4 * N_PHYS as u32;
pub const DYN_TCABIN: u32 = DYN_TBODY + N_TRAFFIC as u32;
pub const DYN_WBODY: u32 = DYN_TCABIN + N_TRAFFIC as u32;
pub const DYN_WHEAD: u32 = DYN_WBODY + N_WALKERS as u32;
pub const DYN_TOTAL: u32 = DYN_WHEAD + N_WALKERS as u32;

fn make_mesh(device: &wgpu::Device, m: &MeshBuilder) -> Mesh {
    use wgpu::util::DeviceExt;
    let vb = device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: None, contents: bytemuck::cast_slice(&m.verts), usage: wgpu::BufferUsages::VERTEX });
    let ib = device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: None, contents: bytemuck::cast_slice(&m.idx), usage: wgpu::BufferUsages::INDEX });
    Mesh { vb, ib, count: m.idx.len() as u32 }
}

fn targets(device: &wgpu::Device, format: wgpu::TextureFormat, w: u32, h: u32) -> (wgpu::TextureView, wgpu::TextureView) {
    let size = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
    let mk = |format, label| {
        device.create_texture(&wgpu::TextureDescriptor {
            label: Some(label), size, mip_level_count: 1, sample_count: 4, dimension: wgpu::TextureDimension::D2, format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT, view_formats: &[],
        }).create_view(&wgpu::TextureViewDescriptor::default())
    };
    (mk(format, "msaa"), mk(wgpu::TextureFormat::Depth24Plus, "depth"))
}

impl Renderer {
    pub async fn new(instance: &wgpu::Instance, surface: wgpu::Surface<'static>, w0: &World0, vsync: bool) -> Result<Self, String> {
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
            })
            .await
            .map_err(|e| format!("no adapter: {e}"))?;
        let info = adapter.get_info();
        let want_ts = adapter.features().contains(wgpu::Features::TIMESTAMP_QUERY);
        let features = if want_ts { wgpu::Features::TIMESTAMP_QUERY } else { wgpu::Features::empty() };
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("r6"),
                required_features: features,
                required_limits: wgpu::Limits::downlevel_webgl2_defaults().using_resolution(adapter.limits()),
                ..Default::default()
            })
            .await
            .map_err(|e| format!("no device: {e}"))?;

        let caps = surface.get_capabilities(&adapter);
        let srgb = caps.formats.iter().copied().find(|f| f.is_srgb());
        let (format, view_format) = match srgb {
            Some(f) => (f, f),
            None => (caps.formats[0], caps.formats[0].add_srgb_suffix()),
        };
        let present_mode = if vsync { wgpu::PresentMode::Fifo } else if caps.present_modes.contains(&wgpu::PresentMode::Immediate) { wgpu::PresentMode::Immediate } else { wgpu::PresentMode::AutoNoVsync };
        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            width: WIDTH,
            height: HEIGHT,
            present_mode,
            desired_maximum_frame_latency: 2,
            alpha_mode: caps.alpha_modes[0],
            view_formats: if view_format != format { vec![view_format] } else { vec![] },
        };
        surface.configure(&device, &config);

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("r6"), source: wgpu::ShaderSource::Wgsl(SHADER.into()) });
        let bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
                count: None,
            }],
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&bgl)], immediate_size: 0 });
        let vertex_attrs = wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x3];
        let inst_attrs = wgpu::vertex_attr_array![3 => Float32x4, 4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4];
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("lambert"),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[
                    wgpu::VertexBufferLayout { array_stride: std::mem::size_of::<Vertex>() as u64, step_mode: wgpu::VertexStepMode::Vertex, attributes: &vertex_attrs },
                    wgpu::VertexBufferLayout { array_stride: std::mem::size_of::<Instance>() as u64, step_mode: wgpu::VertexStepMode::Instance, attributes: &inst_attrs },
                ],
            },
            primitive: wgpu::PrimitiveState { cull_mode: Some(wgpu::Face::Back), front_face: wgpu::FrontFace::Ccw, ..Default::default() },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24Plus,
                depth_write_enabled: Some(true),
                depth_compare: Some(wgpu::CompareFunction::Less),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: wgpu::MultisampleState { count: 4, ..Default::default() },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format: view_format, blend: None, write_mask: wgpu::ColorWrites::ALL })],
            }),
            multiview_mask: None,
            cache: None,
        });
        let globals = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("globals"), size: std::mem::size_of::<Globals>() as u64, usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false,
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None, layout: &bgl, entries: &[wgpu::BindGroupEntry { binding: 0, resource: globals.as_entire_binding() }],
        });
        let (msaa, depth) = targets(&device, view_format, WIDTH, HEIGHT);

        // Meshes: 0..5 archetypes, then per chunk road and pavement, then ground and the six dynamic meshes.
        let mut meshes: Vec<Mesh> = (0..ARCHETYPES).map(|k| make_mesh(&device, &archetype_mesh(k))).collect();
        let road0 = meshes.len();
        for c in 0..CHUNKS * CHUNKS {
            meshes.push(make_mesh(&device, &road_mesh(c)));
            meshes.push(make_mesh(&device, &pavement_mesh(c)));
        }
        let ground = meshes.len();
        meshes.push(make_mesh(&device, &ground_mesh()));
        let dyn0 = meshes.len();
        for m in [chassis_mesh(), wheel_mesh(), traffic_body_mesh(), traffic_cabin_mesh(), walker_body_mesh(), walker_head_mesh()] {
            meshes.push(make_mesh(&device, &m));
        }

        // Static instances: building batches grouped by archetype then chunk, then one identity instance shared by
        // every non-instanced mesh (roads, pavements, ground).
        let mut statics: Vec<Instance> = Vec::with_capacity(w0.buildings.len() + 1);
        let mut draws = Vec::new();
        for k in 0..ARCHETYPES {
            for c in 0..CHUNKS * CHUNKS {
                let first = statics.len() as u32;
                for b in w0.buildings.iter().filter(|b| b.chunk == c && b.arche == k) {
                    let m = Mat4::from_scale_rotation_translation(Vec3::new(b.w as f32, b.h as f32, b.d as f32), Quat::IDENTITY, Vec3::new(b.x as f32, 0.0, b.z as f32));
                    statics.push(Instance::new(m, b.color));
                }
                draws.push(Draw { mesh: k, dynamic: false, first, count: statics.len() as u32 - first });
            }
        }
        let identity = statics.len() as u32;
        statics.push(Instance::new(Mat4::IDENTITY, [1.0, 1.0, 1.0]));
        for i in 0..CHUNKS * CHUNKS * 2 { draws.push(Draw { mesh: road0 + i, dynamic: false, first: identity, count: 1 }); }
        draws.push(Draw { mesh: ground, dynamic: false, first: identity, count: 1 });
        let ranges = [(DYN_CHASSIS, N_PHYS), (DYN_WHEELS, 4 * N_PHYS), (DYN_TBODY, N_TRAFFIC), (DYN_TCABIN, N_TRAFFIC), (DYN_WBODY, N_WALKERS), (DYN_WHEAD, N_WALKERS)];
        for (i, (first, count)) in ranges.iter().enumerate() {
            draws.push(Draw { mesh: dyn0 + i, dynamic: true, first: *first, count: *count as u32 });
        }
        use wgpu::util::DeviceExt;
        let static_inst = device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: Some("static-inst"), contents: bytemuck::cast_slice(&statics), usage: wgpu::BufferUsages::VERTEX });
        let dyn_inst = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("dyn-inst"), size: DYN_TOTAL as u64 * std::mem::size_of::<Instance>() as u64, usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false,
        });

        let timer = if want_ts {
            let set = device.create_query_set(&wgpu::QuerySetDescriptor { label: Some("ts"), ty: wgpu::QueryType::Timestamp, count: 2 });
            let resolve = device.create_buffer(&wgpu::BufferDescriptor { label: Some("ts-resolve"), size: 16, usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC, mapped_at_creation: false });
            let slots = (0..6)
                .map(|_| {
                    (device.create_buffer(&wgpu::BufferDescriptor { label: Some("ts-read"), size: 16, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false }),
                     Arc::new(AtomicU8::new(SLOT_FREE)))
                })
                .collect();
            Some(GpuTimer { set, resolve, slots, period_ns: queue.get_timestamp_period(), next: 0 })
        } else {
            None
        };

        Ok(Renderer {
            device, queue, surface, config, view_format, pipeline, bind_group, globals, msaa, depth, meshes, static_inst, dyn_inst, draws, timer,
            gpu_ms: Vec::new(), record_gpu: false,
            adapter_info: format!("{} ({:?}, driver {} {})", info.name, info.backend, info.driver, info.driver_info),
            backend: format!("{:?}", info.backend), dyn_capacity: DYN_TOTAL,
        })
    }

    pub fn draw_calls(&self) -> usize { self.draws.len() }
    pub fn has_timer(&self) -> bool { self.timer.is_some() }

    fn poll_timer(&mut self) {
        let Some(timer) = &self.timer else { return };
        let _ = self.device.poll(wgpu::PollType::Poll);
        for (buf, state) in &timer.slots {
            if state.load(Ordering::Acquire) != SLOT_READY { continue; }
            let ticks = {
                let data = buf.slice(..).get_mapped_range();
                let v: &[u64] = bytemuck::cast_slice(&data);
                v[1].wrapping_sub(v[0])
            };
            buf.unmap();
            state.store(SLOT_FREE, Ordering::Release);
            if self.record_gpu { self.gpu_ms.push(ticks as f64 * timer.period_ns as f64 / 1e6); }
        }
    }

    /// Writes the per-frame data, encodes the 350 draws and submits. Returns the waits (acquire, present) so the
    /// caller can subtract them from submission CPU time.
    pub fn render(&mut self, view_proj: Mat4, dyn_instances: &[Instance]) -> FrameTiming {
        self.poll_timer();
        let sd = sun_dir();
        let g = Globals {
            view_proj: view_proj.to_cols_array_2d(),
            light_dir: [sd[0], sd[1], sd[2], 0.0],
            ambient: [AMBIENT[0], AMBIENT[1], AMBIENT[2], 1.0],
            sun: [SUN[0], SUN[1], SUN[2], 1.0],
        };
        self.queue.write_buffer(&self.globals, 0, bytemuck::bytes_of(&g));
        self.queue.write_buffer(&self.dyn_inst, 0, bytemuck::cast_slice(dyn_instances));

        let a0 = Instant::now();
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(t) | wgpu::CurrentSurfaceTexture::Suboptimal(t) => t,
            _ => {
                self.surface.configure(&self.device, &self.config);
                return FrameTiming { acquire_ms: a0.elapsed().as_secs_f64() * 1000.0, present_ms: 0.0, presented: false };
            }
        };
        let acquire_ms = a0.elapsed().as_secs_f64() * 1000.0;
        let view = frame.texture.create_view(&wgpu::TextureViewDescriptor { format: Some(self.view_format), ..Default::default() });
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });

        let slot = self.timer.as_ref().and_then(|t| {
            let i = t.next;
            (t.slots[i].1.load(Ordering::Acquire) == SLOT_FREE).then_some(i)
        });
        {
            let timestamp_writes = match (&self.timer, slot) {
                (Some(t), Some(_)) => Some(wgpu::RenderPassTimestampWrites { query_set: &t.set, beginning_of_pass_write_index: Some(0), end_of_pass_write_index: Some(1) }),
                _ => None,
            };
            let s = SKY;
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("main"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.msaa,
                    depth_slice: None,
                    resolve_target: Some(&view),
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color { r: s[0], g: s[1], b: s[2], a: 1.0 }), store: wgpu::StoreOp::Discard },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &self.depth,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(1.0), store: wgpu::StoreOp::Discard }),
                    stencil_ops: None,
                }),
                timestamp_writes,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.bind_group, &[]);
            let stride = std::mem::size_of::<Instance>() as u64;
            let mut bound_mesh = usize::MAX;
            for d in &self.draws {
                if d.count == 0 { continue; }
                let mesh = &self.meshes[d.mesh];
                if bound_mesh != d.mesh {
                    pass.set_vertex_buffer(0, mesh.vb.slice(..));
                    pass.set_index_buffer(mesh.ib.slice(..), wgpu::IndexFormat::Uint32);
                    bound_mesh = d.mesh;
                }
                let buf = if d.dynamic { &self.dyn_inst } else { &self.static_inst };
                let start = d.first as u64 * stride;
                pass.set_vertex_buffer(1, buf.slice(start..start + d.count as u64 * stride));
                pass.draw_indexed(0..mesh.count, 0, 0..d.count);
            }
        }
        if let (Some(t), Some(i)) = (&self.timer, slot) {
            encoder.resolve_query_set(&t.set, 0..2, &t.resolve, 0);
            encoder.copy_buffer_to_buffer(&t.resolve, 0, &t.slots[i].0, 0, 16);
        }
        self.queue.submit(Some(encoder.finish()));
        if let (Some(t), Some(i)) = (&mut self.timer, slot) {
            let state = t.slots[i].1.clone();
            state.store(SLOT_PENDING, Ordering::Release);
            t.slots[i].0.slice(..).map_async(wgpu::MapMode::Read, move |r| state.store(if r.is_ok() { SLOT_READY } else { SLOT_FREE }, Ordering::Release));
            t.next = (i + 1) % t.slots.len();
        }
        let p0 = Instant::now();
        frame.present();
        FrameTiming { acquire_ms, present_ms: p0.elapsed().as_secs_f64() * 1000.0, presented: true }
    }
}
