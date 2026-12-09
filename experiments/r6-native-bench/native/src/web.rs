//! Target D shell: the same Rust code compiled to wasm32 and driven by requestAnimationFrame from web/wasm.html.
use crate::bench::Bench;
use crate::render::Renderer;
use crate::workload::{generate, SEED};
use wasm_bindgen::prelude::*;
use web_time::Instant;

#[wasm_bindgen]
pub struct WasmBench { bench: Bench }

/// wgpu's GL backend wants a display handle even in a browser; the web one carries no data.
#[derive(Debug)]
struct WebDisplay;
impl raw_window_handle::HasDisplayHandle for WebDisplay {
    fn display_handle(&self) -> Result<raw_window_handle::DisplayHandle<'_>, raw_window_handle::HandleError> {
        Ok(raw_window_handle::DisplayHandle::web())
    }
}

#[wasm_bindgen]
impl WasmBench {
    /// Runs one frame; returns the events it produced as JSON lines.
    pub fn frame(&mut self, now_ms: f64) -> String {
        self.bench.frame(now_ms);
        self.bench.take_events().join("\n")
    }
    pub fn done(&self) -> bool { self.bench.done }
    pub fn adapter(&self) -> String { self.bench.renderer.adapter_info.clone() }
}

#[wasm_bindgen]
pub async fn create_bench(canvas: web_sys::HtmlCanvasElement, backend: String, label: String, sim_seconds: f64, warm_seconds: f64) -> Result<WasmBench, JsValue> {
    console_error_panic_hook::set_once();
    let boot = Instant::now();
    let mut desc = wgpu::InstanceDescriptor::new_with_display_handle(Box::new(WebDisplay));
    desc.backends = if backend == "webgpu" { wgpu::Backends::BROWSER_WEBGPU } else { wgpu::Backends::GL };
    let instance = wgpu::Instance::new(desc);
    let surface = instance.create_surface(wgpu::SurfaceTarget::Canvas(canvas)).map_err(|e| JsValue::from_str(&format!("surface: {e}")))?;
    let w0 = generate(SEED);
    let renderer = Renderer::new(&instance, surface, &w0, true).await.map_err(|e| JsValue::from_str(&e))?;
    let target = if backend == "webgpu" { "Rust wgpu (WebGPU) + Rapier, WASM" } else { "Rust wgpu (WebGL2) + Rapier, WASM" };
    Ok(WasmBench { bench: Bench::new(renderer, w0, target, &label, sim_seconds, warm_seconds, boot) })
}
