// Quality tiers for vehicle materials. Every value here is a uniform, a texture size or a CPU budget: switching a tier never compiles a
// shader (the A7 rules: prewarm every program, no compile inside a frame, bounded uploads, uncapped frame time as the measure).
//
//   wear       per-car wear field edge in texels (UV1 atlas), the most fields alive at once, the strokes one car keeps. A scrape's
//              band is 10-18 cm tall and the field's spline filter spreads a mark ~2 texels, so a texel must stay near 2 cm: at
//              256 on a car at ~12 m per UV a texel was ~5 cm and a scrape's lines spread over the whole door (blind review 6)
//   livery     livery texture edge in texels (UV1 atlas, one per model or per car); a 0.55 m decal on a car at ~10 m per UV
//              unit is ~55 texels across at 1024, ~28 at 512; below 512 a decal turns to mush (a texture size, not a shading cost)
//   detail     1 draws the fine streak octave and the grooves' normal tilt, 0 neither
//   flake      metallic flake normal on (sparkle) and how strongly
//   peel       clear-coat orange peel on
//   grime      procedural dirt and mud breakup on (0 keeps only the flat dirt tint)
//   ao         runtime grime bake: atlas edge in texels (0: no bake) and AO view directions. 0 directions bakes only the dirt and mud
//              affinities (height, facing, the wheels: five full-screen passes, no AO); without them MINIMAL's grime had only the
//              facing to go by and read as clean (blind review 8). 32 directions mottled a hood (blind review 8). Models with a
//              baked AO keep theirs.
//   shards     tempered-glass fragments per shattered pane; crackRings the spider-web rings a laminated crack can grow
//   uploadMs   main-thread milliseconds per frame the material system may spend on texture paints and uploads
export const MATERIAL_TIERS = Object.freeze({
  HIGH: Object.freeze({ wear: 768, livery: 1024, wearFields: 10, strokes: 192, detail: 1, flake: 1, peel: 1, grime: 1, ao: 512,
    aoDirections: 96, shards: 160, crackRings: 6, uploadMs: 2 }),
  MEDIUM: Object.freeze({ wear: 512, livery: 1024, wearFields: 8, strokes: 160, detail: 1, flake: 0.8, peel: 1, grime: 1, ao: 512,
    aoDirections: 64, shards: 90, crackRings: 5, uploadMs: 1.5 }),
  LOW: Object.freeze({ wear: 512, livery: 512, wearFields: 6, strokes: 128, detail: 0, flake: 0.5, peel: 0, grime: 1, ao: 256,
    aoDirections: 64, shards: 36, crackRings: 4, uploadMs: 1 }),
  MINIMAL: Object.freeze({ wear: 384, livery: 512, wearFields: 4, strokes: 64, detail: 0, flake: 0, peel: 0, grime: 0, ao: 256,
    aoDirections: 0, shards: 0, crackRings: 3, uploadMs: 0.75 }),
});
export const TIER_NAMES = Object.freeze(Object.keys(MATERIAL_TIERS));
export const materialTier = quality => MATERIAL_TIERS[quality] ?? MATERIAL_TIERS.MEDIUM;

// A per-frame budget for CPU paints and texture uploads, shared by every car's wear field and the AO bake. `spend(cost)` reports
// whether a job may run now; a job that does not fit waits for the next frame, except that one job always runs per frame so work
// never stalls behind a budget smaller than its cheapest job.
export function createFrameBudget({ now = () => performance.now(), ms = 1.5 } = {}) {
  let frame = -1, started = 0, used = 0, jobs = 0, limit = ms, running = false, runStart = 0;
  const stats = { frames: 0, jobs: 0, deferred: 0, overruns: 0, maxMs: 0 };
  return {
    // Call once per rendered frame before any job.
    begin(frameId) {
      if (frameId === frame) return;
      frame = frameId;
      started = now();
      used = 0;
      jobs = 0;
      stats.frames++;
    },
    // Whether a job of about `estimateMs` may run in this frame. Asked from inside a running job (a stroke or a livery painted a
    // slice at a time), whether it may go on: its own time so far counts.
    allows(estimateMs = 0) {
      if (running) return used + (now() - runStart) + estimateMs <= limit;
      if (jobs === 0) return true;
      if (used + estimateMs <= limit) return true;
      stats.deferred++;
      return false;
    },
    // Time a job: returns its result and books its cost.
    run(job) {
      const start = now();
      running = true;
      runStart = start;
      let result;
      try { result = job(); } finally { running = false; }
      const cost = now() - start;
      used += cost;
      jobs++;
      stats.jobs++;
      if (used > limit) stats.overruns++;
      stats.maxMs = Math.max(stats.maxMs, cost);
      return result;
    },
    setLimit(next) { limit = next; },
    get used() { return used; },
    get limit() { return limit; },
    get stats() { return { ...stats, sinceFrameStartMs: now() - started }; },
  };
}
