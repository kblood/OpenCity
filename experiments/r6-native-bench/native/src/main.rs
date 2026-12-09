//! Target C shell: native window (winit) + wgpu (DX12 by default, --backend=vulkan|gl) + native Rapier.
//! Prints JSON-line events (first-frame, warm, done) on stdout, like the web targets POST them.
//!   r6bench [--seconds=60] [--warm=3] [--backend=dx12|vulkan|gl] [--no-vsync] [--label=x] [--stdin-quit] [--exit-after-done]
#[cfg(not(target_arch = "wasm32"))]
mod native {
    use r6core::bench::Bench;
    use r6core::render::Renderer;
    use r6core::workload::*;
    use std::io::BufRead;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use winit::application::ApplicationHandler;
    use winit::dpi::PhysicalSize;
    use winit::event::WindowEvent;
    use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
    use winit::window::{Window, WindowId};

    struct Args { seconds: f64, warm: f64, backend: String, vsync: bool, label: String, stdin_quit: bool, exit_after_done: bool }
    fn args() -> Args {
        let mut a = Args { seconds: 60.0, warm: 3.0, backend: "dx12".into(), vsync: true, label: "native".into(), stdin_quit: false, exit_after_done: false };
        for arg in std::env::args().skip(1) {
            let (k, v) = arg.split_once('=').unwrap_or((arg.as_str(), ""));
            match k {
                "--seconds" => a.seconds = v.parse().unwrap_or(60.0),
                "--warm" => a.warm = v.parse().unwrap_or(3.0),
                "--backend" => a.backend = v.into(),
                "--no-vsync" => a.vsync = false,
                "--label" => a.label = v.into(),
                "--stdin-quit" => a.stdin_quit = true,
                "--exit-after-done" => a.exit_after_done = true,
                _ => eprintln!("unknown argument {arg}"),
            }
        }
        a
    }

    struct App { args: Args, boot: Instant, clock: Instant, window: Option<Arc<Window>>, bench: Option<Bench>, quit: Arc<AtomicBool>, last_start: Option<Instant> }

    impl ApplicationHandler for App {
        fn resumed(&mut self, el: &ActiveEventLoop) {
            if self.window.is_some() { return; }
            let attrs = Window::default_attributes()
                .with_title("R6 bench (native wgpu + Rapier)")
                .with_inner_size(PhysicalSize::new(WIDTH, HEIGHT))
                .with_resizable(false);
            let window = Arc::new(el.create_window(attrs).expect("window"));
            let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
            desc.backends = match self.args.backend.as_str() { "vulkan" => wgpu::Backends::VULKAN, "gl" => wgpu::Backends::GL, _ => wgpu::Backends::DX12 };
            let instance = wgpu::Instance::new(desc);
            let surface = instance.create_surface(window.clone()).expect("surface");
            let w0 = generate(SEED);
            let renderer = pollster::block_on(Renderer::new(&instance, surface, &w0, self.args.vsync)).expect("renderer");
            eprintln!("[r6] adapter: {}", renderer.adapter_info);
            let target = format!("Rust wgpu ({}) + Rapier, native", self.args.backend);
            self.bench = Some(Bench::new(renderer, w0, &target, &self.args.label, self.args.seconds, self.args.warm, self.boot));
            window.request_redraw();
            self.window = Some(window);
        }

        fn window_event(&mut self, el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
            match event {
                WindowEvent::CloseRequested => el.exit(),
                WindowEvent::RedrawRequested => {
                    let Some(bench) = self.bench.as_mut() else { return };
                    // Pacing guard: Fifo paces to vsync; if the compositor stops blocking (occluded window), sleep
                    // instead of spinning so the run stays at about 60 fps like the browser's rAF.
                    if let Some(prev) = self.last_start {
                        let since = prev.elapsed();
                        let min = Duration::from_micros(15_500);
                        if since < min { std::thread::sleep(min - since); bench.pacing_sleeps += 1; }
                    }
                    self.last_start = Some(Instant::now());
                    let done = bench.frame(self.clock.elapsed().as_secs_f64() * 1000.0);
                    for e in bench.take_events() { println!("{e}"); }
                    if self.quit.load(Ordering::Relaxed) || (done && self.args.exit_after_done) { el.exit(); return; }
                    if let Some(w) = &self.window { w.request_redraw(); }
                }
                _ => {}
            }
        }
    }

    pub fn run() {
        let boot = Instant::now();
        let args = args();
        let quit = Arc::new(AtomicBool::new(false));
        if args.stdin_quit {
            let q = quit.clone();
            std::thread::spawn(move || {
                let mut line = String::new();
                let _ = std::io::stdin().lock().read_line(&mut line);
                q.store(true, Ordering::Relaxed);
            });
        }
        let el = EventLoop::new().expect("event loop");
        el.set_control_flow(ControlFlow::Poll);
        let mut app = App { args, boot, clock: Instant::now(), window: None, bench: None, quit, last_start: None };
        el.run_app(&mut app).expect("run");
    }
}

fn main() {
    #[cfg(not(target_arch = "wasm32"))]
    native::run();
}
