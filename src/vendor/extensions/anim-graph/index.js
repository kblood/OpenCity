// GameSystems anim-graph extension: public API. A layered animation graph for canonical humanoid poses (humanoid
// extension joint names, character frame +X left, +Y up, +Z forward). Engine-agnostic and allocation-free per frame;
// three-binding.js writes the result onto a three.js character. Modules:
//   skeleton.js       flat skeleton (heads, parents, limbs) + FK from a rig (avatar rigdata prepareRig())
//   pose.js           flat pose { q: Float32Array(J*4), root } + blend / additive / mirror / canonical conversion
//   masks.js          per-bone layer masks (upper body, arms, legs, head, fingers), feathered
//   clip.js           baked clips (pose, root motion, effector tracks, events, markers, curves), mirroring, events
//   keyed.js          keyed action authoring (pelvis / wrists / ankles / angles -> IK-baked clip, body-adaptive)
//   nodes.js          clip node, 1D / 2D blend spaces (gradient band) with phase sync
//   state-machine.js  states, conditional / triggered / exit-time transitions, crossfade curves, inertialization, sync
//   inertial.js       inertialization (quintic offset decay)
//   additive.js       spring-driven additive layers: breathing, lean, recoil, flinch
//   ik.js             two-bone limb IK with poles and end rotation, hand frames, grips, look-at, foot grounding
//   warp.js           motion warping offset curve
//   action.js         interaction actions: root warp to runtime anchors, contact / plant IK with weight ramps,
//                     timeline events, paired actions (leader hand drives follower root)
//   approach.js       steer a root to an interaction point
//   graph.js          createAnimator(): state machine + layers + additives + action + IK + tiers
//   tiers.js          HIGH / MEDIUM / LOW / MINIMAL quality tiers
//   three-binding.js  bindCharacter(): pose -> three.js bones / root
//   vehicle-actions.js  original keyed vehicle actions (enter, drive idle, exit, carjack pair; running entry, moving
//                     exit and running carjack for rolling cars)
// Docs: docs/anim_graph.md.
export * from './math.js';
export { JOINT_NAMES, JOINT_COUNT, JOINT_INDEX, PARENT_INDEX, MIRROR_INDEX, J, LIMBS, EFFECTORS, createSkeleton, fk, fkFrom, createFK } from './skeleton.js';
export { createPose, identityPose, copyPose, blendPose, addPose, diffPose, mirrorPose, fromCanonical, toCanonical, canonicalTarget, poseFinite } from './pose.js';
export { createMask, GROUPS, MASKS, combineMasks, invertMask } from './masks.js';
export { EFFECTOR_INDEX, bakeClip, mirrorClip, sampleClip, sampleMotion, sampleCurve, sampleEffector, eventsBetween, fromAvatarClip, poseClip } from './clip.js';
export { fillKeys, keySampler, poseFromChannels, keyedContext, bakeKeyed } from './keyed.js';
export { clipNode, blend1D, blend2D, fnNode } from './nodes.js';
export { createStateMachine } from './state-machine.js';
export { createInertializer } from './inertial.js';
export { createAdditives } from './additive.js';
export { solveLimb, createLimitIK, qFrameZY, handFrames, handRotation, lookAt, gripTable, applyGrip, groundFeet } from './ik.js';
export { WARP_STRIDE, createWarp } from './warp.js';
export { staticAnchors, createActionRunner, createPairedAction } from './action.js';
export { createApproach } from './approach.js';
export { createAnimator } from './graph.js';
export { ANIM_TIERS, TIER_NAMES, tierOf, tierAllowsIK } from './tiers.js';
export { bindCharacter } from './three-binding.js';
export { REFERENCE_ANCHORS, vehicleEnterSpec, vehicleDriveIdleSpec, vehicleExitSpec, vehicleJackSpec, vehicleJackedSpec,
  vehicleEnterRunningSpec, vehicleExitMovingSpec, vehicleJackRunningSpec, bakeVehicleActions } from './vehicle-actions.js';
export { LIMIT_KIND, twistAngle, swingTwist, createJointLimits, limitsFor } from './limits.js';
