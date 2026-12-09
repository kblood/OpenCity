// vehicle-render: everything that draws, batches and damages vehicles, independent of any one game. A host passes its model
// resolver, damage rigs and switches (see createVehicleRenderer) and gets the car visuals back.
export { createVehicleRenderer } from './renderer.js';
export { createVehicleBatches, PAINT_MATERIALS } from './batches.js';
export { createVehiclePivots } from './pivots.js';
export { instancedLampMaterial, lampChannel } from './lamp-batches.js';
export { createDentBacklog, createDentQueue } from './dent-queue.js';
export { DEFAULT_RENDER_FLAGS, renderFlagsFromSearch } from './flags.js';
export { partRig, sideOfLabel, WHEEL_LABELS } from './rig.js';
export { prepareVehicleSource, skyGlass, SKY_GLASS, SKY_GLASS_TINT, setSkyGlass, setSkyGlassFromHemisphere, skyGlassSky } from './glass.js';
export { crackGlass, crackedGlassStage, scratchStage } from './warm.js';
export { measureDents } from './dents.js';
export { WHEEL_NODES } from './wheel-nodes.js';
export { createVehicleImpostors, vehicleImpostorClassifier, VEHICLE_IMPOSTOR_TIERS, IMPOSTOR_FADE_SECONDS } from './impostors.js';
export { buildCityBus, busLayout, busTriangles, BusMeshBuilder, CITY_BUS_12M } from './city-bus.js';
export { createBusFleet, createSignAtlas, drawBusSign, BUS_LOD_COUNT } from './bus-fleet.js';
export { buildMetroCar, trainLayout, trainTriangles, TrainMeshBuilder, METRO_CAR_12M, TRAIN_LOD_COUNT } from './metro-train.js';
export { createTrainFleet, drawTrainSign } from './train-fleet.js';
export { cityBusVehicle, cityBusCabEye } from './city-bus-vehicle.js';
