// Split rules per vehicle model file. Coordinates are car space: +Z forward, +X right, Y up, metres.

// Materials of cabin and lamp internals never belong to a bumper.
const NOT_BUMPER = /interior|leather|carpet|fabric|headliner|gauge|reservoir|engine_metal|glass|lamp|lens|display|seat|cargo/i;

// Bumper origin: on the car axis, at the middle of the bumper's height and depth (its mount centre).
const bumperPivot = box => [0, box.center[1], box.center[2]];

// Convex region(s) in car space; triangles are clipped on the region boundary so the cut is exact.
const plane = (n, d) => ({ n, d });
const inside = (planes, [x, y, z]) => planes.every(({ n, d }) => n[0] * x + n[1] * y + n[2] * z - d >= -1e-6);
const regionBumpers = (from, regions) => ({
  from, by: 'triangle', regions, pivot: bumperPivot, accept: material => !NOT_BUMPER.test(material ?? ''),
  test: box => regions.find(region => inside(region.planes, box.center))?.group ?? null,
});

// ---- Vireo Coupe: the body shell is one welded surface, so cut by region ----
// Front: forward of the side shut-line (2.13, 0.618) -> (1.67, 0.45), below the headlamp openings.
const SEAM = (2.13 - 1.67) / (0.618 - 0.45);
const vireoFront = { group: 'Bumper_Front', planes: [plane([0, 0, 1], 1.67), plane([0, -SEAM, 1], 1.67 - SEAM * 0.45), plane([0, -1, 0], -0.56)] };
const vireoRear = { group: 'Bumper_Rear', planes: [plane([0, 0, -1], 1.68), plane([0, -1, 0], -0.775)] };
// LOD0 keeps the rear bumper as its own welded island; the LODs fuse it with the shell.
const vireoRearIsland = box => box.min[2] >= -2.25 && box.max[2] <= -1.66 && box.max[1] <= 0.80;
const VIREO = [{
  ...regionBumpers('Body_Mesh', [vireoFront]),
  test: box => (inside(vireoFront.planes, box.center) ? 'Bumper_Front' : vireoRearIsland(box.island) ? 'Bumper_Rear' : null),
}];
const VIREO_LOD = [regionBumpers('Body_Mesh', [vireoFront, vireoRear])];

// ---- Mote Hatch: the generator cuts the bumpers as the body ahead of z=1.695 / behind -1.695 below 0.62 ----
const MOTE = [regionBumpers('Body_Mesh', [
  { group: 'Bumper_Front', planes: [plane([0, 0, 1], 1.695), plane([0, -1, 0], -0.625)] },
  { group: 'Bumper_Rear', planes: [plane([0, 0, -1], 1.695), plane([0, -1, 0], -0.615)] },
])];

// ---- Halden SUV: generator profile polygons (side view), z forward ----
// The generator's side-view profile (0.30 -> 0.60 -> top) is convex, so three planes reproduce it.
const HALDEN = [regionBumpers('Body_Exterior', [
  { group: 'Bumper_Front', planes: [plane([0, 0, 1], 1.80), plane([0, -0.45, 1], 1.665), plane([0, -1, 0], -0.872)] },
  { group: 'Bumper_Rear', planes: [plane([0, 0, -1], 1.80), plane([0, -0.45, -1], 1.665), plane([0, -1, 0], -0.795)] },
])];

// ---- Tolvan box truck: bumpers, mirrors, glass panes and lamps are authored as separate nodes ----
const TOLVAN = [];

// ---- carkit cars (Skarv GT, Linden saloon): panels are cut with real gaps, so the bumpers, the panes and the lamps are their
// own nodes ----
const CARKIT = [];

export const vehicleSplitRules = {
  vireo_coupe: VIREO, vireo_coupe_lod1: VIREO_LOD, vireo_coupe_lod2: VIREO_LOD,
  mote_hatch: MOTE, mote_hatch_lod1: MOTE, mote_hatch_lod2: MOTE,
  halden_suv: HALDEN, halden_suv_lod1: HALDEN, halden_suv_lod2: HALDEN,
  tolvan_box: TOLVAN, tolvan_box_lod1: TOLVAN, tolvan_box_lod2: TOLVAN,
  skarv_gt: CARKIT, skarv_gt_lod1: CARKIT, skarv_gt_lod2: CARKIT,
  linden_saloon: CARKIT, linden_saloon_lod1: CARKIT, linden_saloon_lod2: CARKIT,
};
