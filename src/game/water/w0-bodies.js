// R7-7b: the authored W0 water bodies the real-scale core takes its water from (docs/evidence/w0/world-macro.v1.json, `water`).
// Only the two bodies that meet the 1.2 km core are kept, with the numbers W0 authored for them. The core is not W0's legacy
// 672 m square (its frame is about twice as wide), so each body is re-placed against the real frame, as R7 section 4 says:
// Brindle Bay keeps its west shore on the core's east edge and its W0 depth; Mallowmere Lake keeps its centre column, and its
// authored ellipse is scaled to the strip of ground south of the mid-rise district. `tests/real-water.test.js` checks the ids,
// kinds and depths against the W0 document, so a change there shows up here.
export const W0_BODIES = Object.freeze({
  'brindle-bay': Object.freeze({
    id: 'brindle-bay', name: 'Brindle Bay', kind: 'bay', depth: Object.freeze([1.5, 4.5]),
    // W0 shore: x 420 to 450 beside the legacy core (672 m); the real core's east edge is the quay (the arterial's end).
    note: 'east of the core; the quay stands on the arterial end, the beach runs south of the mole',
  }),
  'mallowmere-lake': Object.freeze({
    id: 'mallowmere-lake', name: 'Mallowmere Lake', kind: 'lake', depth: Object.freeze([1.5, 3.5]),
    // W0 ellipse [cx, cz, rx, rz, rotation]; fitted: the centre column is kept, the radii shrink to the 124 m strip south of the core.
    ellipse: Object.freeze([-190, 640, 210, 115, 6]),
    fitted: Object.freeze({ centre: Object.freeze([-190, 600]), radius: Object.freeze([126, 31]) }),
  }),
});
