import { registry, positive, finite, clamp, vector, extension, tierState } from '../host/system.js';
import {jsonState,booleanState,stateId} from '../host/state.js';
import { vehicleDefinition } from './definition.js';
import { VEHICLE_REVERSE_LIMIT_MPS } from './dynamics-tuning.js';
import { copyCargoItem, createCargo, restoreCargo } from './cargo.js';
export { createVehiclePhysicsAdapter, VEHICLE_COLLISION_BOUNDS } from './physics.js';
export { ASTER_VEHICLE_DEFINITION, loadVehicleDefinition, vehicleDefinition, VEHICLE_PARTS } from './definition.js';
export { CLASS_PART_KINDS, JOINT_TYPES, PART_META_KEYS, SEAT_META_KEYS, VEHICLE_CLASSES, validateSchema3Structure } from './schema3.js';
export { VEHICLE_REVERSE_LIMIT_MPS } from './dynamics-tuning.js';

// Engine-independent, finite-resource vehicle gameplay. Distance m, time s, fuel L, energy Wh.
const INDICATORS = ['off', 'left', 'right', 'hazard'];
const INDICATOR_PERIOD = 2 / 3;

export function createFuelStore({ capacityL = 52, amountL = 28, kind = 'petrol' } = {}) {
  positive(capacityL, 'capacityL'); positive(amountL, 'amountL', true);
  if (amountL > capacityL) throw new RangeError('Fuel exceeds capacity');
  if (typeof kind !== 'string' || !kind) throw new TypeError('Fuel kind required');
  const api={ reversible: true,
    state: () => ({ amountL, capacityL, kind }),
    consume(liters) { positive(liters, 'liters', true); const taken = Math.min(liters, amountL); amountL -= taken; return taken; },
    refill(liters, incoming = kind) { positive(liters, 'liters', true); if (incoming !== kind) return 0; const taken = Math.min(liters, capacityL - amountL); amountL += taken; return taken; },
    capture(){return {schema:'gamesystems.vehicle-fuel.v1',capacityL,amountL,kind};},
    prepareRestore(raw){const d=jsonState(raw);if(d.schema!=='gamesystems.vehicle-fuel.v1'||d.capacityL!==capacityL||d.kind!==kind)throw new Error('Fuel store differs');positive(d.amountL,'amountL',true);if(d.amountL>capacityL)throw new RangeError('Fuel exceeds capacity');return {state:()=>({capacityL,amountL:d.amountL,kind}),commit(){amountL=d.amountL;}};},
  };
  return api;
}
export function createBatteryStore({ capacityWh = 720, energyWh = 540, voltage = 12.6, enabled = true } = {}) {
  positive(capacityWh, 'capacityWh'); positive(energyWh, 'energyWh', true); positive(voltage, 'voltage');
  if (energyWh > capacityWh) throw new RangeError('Energy exceeds capacity');
  const api={ reversible: true,
    state: () => ({ energyWh, capacityWh, voltage: enabled && energyWh > 0 ? voltage : 0, enabled }),
    draw(wh) { positive(wh, 'wh', true); const taken = enabled ? Math.min(wh, energyWh) : 0; energyWh -= taken; return taken; },
    charge(wh) { positive(wh, 'wh', true); const taken = enabled ? Math.min(wh, capacityWh - energyWh) : 0; energyWh += taken; return taken; },
    setEnabled(value) { enabled = !!value; },
    capture(){return {schema:'gamesystems.vehicle-battery.v1',capacityWh,energyWh,voltage,enabled};},
    prepareRestore(raw){const d=jsonState(raw);if(d.schema!=='gamesystems.vehicle-battery.v1'||d.capacityWh!==capacityWh||d.voltage!==voltage)throw new Error('Battery store differs');positive(d.energyWh,'energyWh',true);booleanState(d.enabled);if(d.energyWh>capacityWh)throw new RangeError('Battery energy exceeds capacity');return {state:()=>({capacityWh,energyWh:d.energyWh,voltage:d.enabled&&d.energyWh>0?voltage:0,enabled:d.enabled}),commit(){energyWh=d.energyWh;enabled=d.enabled;}};},
  };
  return api;
}
function adapter(value, type) {
  const methods = type === 'fuel' ? ['state', 'consume', 'refill'] : ['state', 'draw', 'charge'];
  if (!value || methods.some(name => typeof value[name] !== 'function')) throw new TypeError(`Invalid ${type} adapter`);
  if (value.reversible !== true) throw new TypeError(`Invalid ${type} adapter: reversible transfers must be declared`);
  const s = value.state();
  for (const key of type === 'fuel' ? ['amountL', 'capacityL'] : ['energyWh', 'capacityWh', 'voltage']) positive(s[key], key, true);
  return value;
}
function transfer(source, method, amount, ...args) {
  if (!amount) return 0;
  const actual = source[method](amount, ...args);
  if (!Number.isFinite(actual) || actual < 0 || actual > amount + 1e-8) throw new RangeError(`Adapter ${method} returned invalid quantity`);
  return clamp(actual, 0, amount);
}
function modes(current, next) {
  const out = { ...current };
  for (const key of Object.keys(next)) {
    if (!['fuel', 'power'].includes(key) || !['adapter', 'disabled'].includes(next[key])) throw new RangeError('Modes are fuel/power: adapter or disabled');
    out[key] = next[key];
  }
  return out;
}

// Bounded RK4 bicycle integration; resource accounting remains separate from visual frame size.
function move(s,seconds,force,reverseLimitMps=s.definition.dynamics.reverseLimitMps,traction){
  if(seconds<=0)return;
  const c=s.controls, drag=.00036;
  const brakeScale=traction?.brakeScale??1;
  const rolling=.15+9*c.brake*brakeScale+(c.handbrake?13*brakeScale:0)+(traction?.dragMps2??0);
  const curve=Math.tan(c.steer*s.definition.dynamics.maxSteerRad)/s.wheelbase+(traction?.pullPerM??0);
  if(traction && force && traction.speedLimitMps<58){
    // Fade motor output near the tire limit while allowing existing speed to decay.
    const limit=force<0?Math.min(reverseLimitMps,traction.speedLimitMps):traction.speedLimitMps;
    force*=clamp((limit-Math.sign(force)*s.speed)/Math.min(2,limit),0,1);
  }
  const radius = s.definition.dynamics.radiusM;
  const count=Math.min(600,Math.max(1,Math.ceil(seconds*60))),h=seconds/count;
  const arc=t=>{const angle=s.heading+curve*s.speed*t;if(Math.abs(curve)<1e-12){s.position[0]+=Math.sin(s.heading)*s.speed*t;s.position[2]+=Math.cos(s.heading)*s.speed*t;}else{s.position[0]+=(Math.cos(s.heading)-Math.cos(angle))/curve;s.position[2]+=(Math.sin(angle)-Math.sin(s.heading))/curve;}s.heading=angle;s.distanceM+=Math.abs(s.speed*t);s.wheelAngle+=s.speed*t/radius;};
  function integrate(t){
    const sign=Math.sign(s.speed)||Math.sign(force),start=[s.speed,s.heading,s.position[0],s.position[2],s.distanceM,s.wheelAngle];
    const derivative=v=>{const speed=clamp(v[0],-reverseLimitMps,58),acceleration=force-sign*(rolling+drag*speed*speed);return [(speed>=58&&acceleration>0)||(speed<=-reverseLimitMps&&acceleration<0)?0:acceleration,curve*speed,Math.sin(v[1])*speed,Math.cos(v[1])*speed,Math.abs(speed),speed/radius];};
    const add=(a,k,n)=>a.map((v,i)=>v+k[i]*n),a=derivative(start),b=derivative(add(start,a,t/2)),d=derivative(add(start,b,t/2)),e=derivative(add(start,d,t));
    const end=start.map((v,i)=>v+t*(a[i]+2*b[i]+2*d[i]+e[i])/6);s.speed=clamp(end[0],-reverseLimitMps,58);s.heading=end[1];s.position[0]=end[2];s.position[2]=end[3];s.distanceM=end[4];s.wheelAngle=end[5];
  }
  for(let i=0;i<count;i++){
    if(!s.speed&&Math.abs(force)<=rolling)break;
    if((s.speed===58&&force>=rolling+drag*58**2)||(s.speed===-reverseLimitMps&&force<=-rolling-drag*reverseLimitMps**2)){arc(seconds-i*h);break;}
    const sign=Math.sign(s.speed),opposition=rolling-sign*force;
    const stopTime=sign&&opposition>0?Math.atan(Math.abs(s.speed)*Math.sqrt(drag/opposition))/Math.sqrt(drag*opposition):Infinity;
    const first=Math.min(h,stopTime);integrate(first);
    if(stopTime<=h){s.speed=0;if(h-first>1e-12&&Math.abs(force)>rolling)integrate(h-first);}
  }
}

export function createVehicleSystem({ emit = () => {}, quality = 'high' } = {}) {
  const store = registry(), bindings=new Map(),tiers = tierState(quality), motionDrivers = new Map(); let disposed = false,stepping=false;
  function alive() { if (disposed) throw new Error('System is disposed'); }
  const movementSpeed = s => motionDrivers.get(s.id)?.travelSpeed ?? Math.abs(s.speed);
  const canAccessCargo = s => !!s.cargo && movementSpeed(s) <= 0.5 &&
    s.parts[s.definition.cargo.part].fraction >= s.definition.cargo.accessFraction;
  function stopVehicle(s,reason,dispatch=emit){const was=s.running;s.running=false;s.rpm=0;s.lastStop=reason;if(was)dispatch('vehicle:stopped',{id:s.id,reason});}
  const api = {
    get quality() { return tiers.quality; }, setQuality: tiers.setQuality,
    registerAdapters(key,pair){alive();stateId(key,'adapter key');if(bindings.has(key))throw new Error('Duplicate adapter key');const fuel=adapter(pair.fuel,'fuel'),power=adapter(pair.power,'power');bindings.set(key,{fuel,power});},
    bindAdapters(id,key){alive();const pair=bindings.get(key);if(!pair)throw new Error('Unknown adapter key');const s=store.get(id);Object.assign(s,pair,{adapterKey:key,owned:false});return api.state(id);},
    add(id, options = {}) {
      alive();if(options.adapterKey!==undefined){const pair=bindings.get(options.adapterKey);if(!pair)throw new Error('Unknown adapter key');options={...options,...pair};}
      const definition = vehicleDefinition(options.definition);
      const { fuel = createFuelStore(definition.fuel), power = createBatteryStore(definition.battery),
        position = [0, 0, 0], heading = 0, fuelKind = definition.fuel.kind,
        massKg = definition.dynamics.massKg, wheelbase = definition.dynamics.wheelbaseM,
        idleLps = 0.00022, driveLps = 0.0022,
        starterWh = 0.35, alternatorW = 700, resourceModes = {} } = options;
      if (typeof fuelKind !== 'string' || !fuelKind) throw new TypeError('fuelKind required');
      if (positive(wheelbase, 'wheelbase') < 0.1) throw new RangeError('wheelbase must be at least 0.1 m');
      const owned=options.fuel===undefined&&options.power===undefined;
      const s = { id, fuel: adapter(fuel, 'fuel'), power: adapter(power, 'power'), fuelKind,adapterKey:options.adapterKey??null,
        definition, cargo: definition.cargo ? createCargo(definition.cargo) : null,
        owned,inlineStores:owned?{fuel,power}:null,
        massKg: positive(massKg), wheelbase: positive(wheelbase), idleLps: positive(idleLps, 'idleLps', true),
        driveLps: positive(driveLps, 'driveLps', true), starterWh: positive(starterWh), alternatorW: positive(alternatorW, 'alternatorW', true),
        modes: modes({ fuel: 'adapter', power: 'adapter' }, resourceModes), position: vector(position), heading: finite(heading),
        running: false, lights: false, electrics: false, speed: 0, distanceM: 0, wheelAngle: 0, rpm: 0,
        indicators: 'off', indicatorPhase: 0,
        controls: { throttle: 0, brake: 0, steer: 0, gear: 1, handbrake: true },
        parts: Object.fromEntries(Object.keys(definition.parts).map(k => [k, { fraction: 0, target: 0, locked: false }])),
        consumedL: 0, spilledL:0,drawnWh: 0, chargedWh: 0, lastStop: null };
      store.add(id, s); return api.state(id);
    },
    definition(id) { return store.get(id).definition; },
    state(id) {
      const s = store.get(id);
      return { id, definitionId: s.definition.id, indicators: s.indicators, indicatorPhase: s.indicatorPhase, adapterKey:s.adapterKey,running: s.running, lights: s.lights, electrics: s.electrics, speed: s.speed, rpm: s.rpm,
        position: [...s.position], heading: s.heading, distanceM: s.distanceM, wheelAngle: s.wheelAngle,
        controls: { ...s.controls }, parts: Object.fromEntries(Object.entries(s.parts).map(([k, v]) => [k, { ...v }])),
        fuel: { ...s.fuel.state() }, power: { ...s.power.state() }, modes: { ...s.modes },
        consumedL: s.consumedL,spilledL:s.spilledL,drawnWh: s.drawnWh, chargedWh: s.chargedWh, lastStop: s.lastStop };
    },
    setAdapters(id, updates) {
      alive(); const s = store.get(id), next = {};
      for (const key of Object.keys(updates)) { if (!['fuel', 'power'].includes(key)) throw new RangeError('Unknown adapter'); next[key] = adapter(updates[key], key); }
      Object.assign(s, next,{adapterKey:null,owned:false}); return api.state(id);
    },
    setModes(id, next) { alive(); const s = store.get(id); s.modes = modes(s.modes, next); return api.state(id); },
    setControls(id, next) {
      alive(); const s = store.get(id), controls = { ...s.controls };
      for (const [key, value] of Object.entries(next)) {
        if (key === 'handbrake') controls[key] = !!value;
        else if (key === 'gear') { if (![-1, 0, 1].includes(value)) throw new RangeError('gear must be -1, 0, or 1'); controls[key] = value; }
        else if (['throttle', 'brake', 'steer'].includes(key)) controls[key] = clamp(finite(value, key), key === 'steer' ? -1 : 0, 1);
        else throw new RangeError(`Unknown control ${key}`);
      }
      s.controls = controls;
    },
    applyMotionResolution(id, fromValue, resolution) {
      alive();
      if (stepping) throw new Error('Cannot resolve vehicle motion during step');
      const s = store.get(id), from = { position: vector(fromValue?.position, 'from.position'), heading: finite(fromValue?.heading, 'from.heading'),
        distanceM: positive(fromValue?.distanceM, 'from.distanceM', true), wheelAngle: finite(fromValue?.wheelAngle, 'from.wheelAngle') };
      if (!resolution || typeof resolution !== 'object' || typeof resolution.collided !== 'boolean') throw new TypeError('Physics resolution required');
      const position = vector(resolution.pose?.position, 'resolution.pose.position'), heading = finite(resolution.pose?.heading, 'resolution.pose.heading');
      const fraction = finite(resolution.motionFraction, 'resolution.motionFraction');
      if (fraction < 0 || fraction > 1) throw new RangeError('motionFraction must be within [0, 1]');
      let normal = null;
      if (resolution.collisionNormal !== null) {
        normal = vector(resolution.collisionNormal, 'resolution.collisionNormal');
        const length = Math.hypot(...normal);
        if (length < 1e-8) throw new RangeError('collisionNormal cannot be zero');
        normal = normal.map(value => value / length);
      }
      const distance = positive(s.distanceM - from.distanceM, 'step distance', true);
      const wheelDelta = s.wheelAngle - from.wheelAngle;
      // Validate all host data before changing the vehicle. A partial hit keeps
      // distance and visual wheel rotation consistent with the clipped pose.
      s.position = position;
      s.heading = heading;
      s.distanceM = from.distanceM + distance * fraction;
      s.wheelAngle = from.wheelAngle + wheelDelta * fraction;
      if (resolution.collided) {
        s.speed = 0;
        s.controls = { ...s.controls, throttle: 0, brake: 0, steer: 0, handbrake: true };
        s.rpm = s.running ? 800 : 0;
      }
      return { collided: resolution.collided, motionFraction: fraction, collisionNormal: normal, position: [...s.position], heading: s.heading };
    },
    start(id) {
      alive(); const s = store.get(id); if (s.running) return { started: true, reason: 'already-running' };
      if (s.modes.fuel === 'adapter') {
        const f = s.fuel.state();
        if (f.kind && f.kind !== s.fuelKind) return { started: false, reason: 'wrong-fuel' };
        if (!(f.amountL > 0)) return { started: false, reason: 'fuel-empty' };
      }
      const power = s.power, usesPower = s.modes.power === 'adapter';
      if (usesPower) {
        const p = power.state();
        if (p.enabled === false || p.voltage < 10.8 || p.energyWh < s.starterWh) return { started: false, reason: 'battery-flat' };
      }
      const batchable = usesPower && typeof power.beginBatch === 'function' && typeof power.flush === 'function';
      const batchToken = batchable ? power.beginBatch() : undefined;
      let result, firstError, failed = false;
      const rememberError = error => { if (!failed) { firstError = error; failed = true; } };
      try {
        if (usesPower) {
          const drawn = transfer(power, 'draw', s.starterWh); s.drawnWh += drawn;
          if (drawn < s.starterWh - 1e-8) {
            const refunded = transfer(power, 'charge', drawn); s.drawnWh -= refunded;
            if (refunded < drawn - 1e-10) throw new Error('Power adapter violated its reversible transfer contract');
            result = { started: false, reason: 'starter-power' };
          }
        }
        if (!result) {
          s.running = true; s.lastStop = null; s.rpm = 800;
          result = { started: true }; emit('vehicle:started', { id });
        }
      } catch (error) { rememberError(error); }
      finally {
        if (batchable) { try { power.flush(batchToken); } catch (error) { rememberError(error); } }
      }
      if (failed) throw firstError;
      return result;
    },
    stop(id, reason = 'ignition') { alive(); stopVehicle(store.get(id),reason); },
    setLights(id, value) { alive(); store.get(id).lights = !!value; },
    setIndicators(id, value) {
      alive();
      if (!INDICATORS.includes(value)) throw new RangeError('Unknown vehicle indicator state');
      const s = store.get(id);
      if (s.indicators !== value) s.indicatorPhase = 0;
      s.indicators = value;
    },
    setPart(id, name, fraction) {
      alive(); const s = store.get(id);
      if (!Object.hasOwn(s.parts, name)) throw new RangeError(`Unknown vehicle part: ${name}`);
      const part = s.parts[name];
      fraction = clamp(finite(fraction), 0, 1); if (part.locked || (movementSpeed(s) > 0.5 && fraction > part.fraction)) return false;
      part.target = fraction; return true;
    },
    setLocked(id, name, value) {
      alive();
      const s = store.get(id);
      if (!Object.hasOwn(s.parts, name)) throw new RangeError('Unknown vehicle part');
      if (value && !s.definition.parts[name].lockable) return false;
      s.parts[name].locked = !!value;
    },
    cargoState(id) {
      const s = store.get(id);
      return s.cargo ? { ...s.cargo.state(), accessible: canAccessCargo(s) } : null;
    },
    canAccessCargo(id) { return canAccessCargo(store.get(id)); },
    storeCargo(id, item) {
      alive();
      const s = store.get(id);
      if (!canAccessCargo(s)) return { ok: false, reason: s.cargo ? 'cargo-inaccessible' : 'no-cargo' };
      const itemId = stateId(item?.id, 'cargo item id');
      for (const car of store.entries.values()) {
        if (car.cargo?.has(itemId)) return { ok: false, reason: 'duplicate-item' };
      }
      const result = s.cargo.store(item);
      if (result.ok) emit('vehicle:cargo-stored', { id, item: copyCargoItem(result.item) });
      return result;
    },
    takeCargo(id, itemId) {
      alive();
      const s = store.get(id);
      if (!canAccessCargo(s)) return { ok: false, reason: s.cargo ? 'cargo-inaccessible' : 'no-cargo' };
      const result = s.cargo.take(itemId);
      if (result.ok) emit('vehicle:cargo-taken', { id, item: copyCargoItem(result.item) });
      return result;
    },
    refuel(id, liters, kind) {
      alive(); positive(liters, 'liters', true); const s = store.get(id);
      kind = kind === undefined ? s.definition.fuel.kind : kind;
      const flap = s.definition.fuelFlap;
      if (s.running || movementSpeed(s) > 0.1 || (flap !== null && s.parts[flap].fraction < 0.8) || kind !== s.fuelKind) return 0;
      const amountL = transfer(s.fuel, 'refill', liters, kind); if (amountL) emit('vehicle:refueled', { id, amountL, kind }); return amountL;
    },
    charge(id, wh) { alive(); positive(wh, 'wh', true); const s = store.get(id); const actual = transfer(s.power, 'charge', wh); s.chargedWh += actual; return actual; },
    withdrawFuel(id,liters){alive();positive(liters,'liters',true);const s=store.get(id),actual=transfer(s.fuel,'consume',liters);s.spilledL+=actual;
      if(s.running&&s.modes.fuel==='adapter'&&s.fuel.state().amountL<=0)api.stop(id,'fuel-empty');return actual;
    },
    // Managed cars use the caller's fixed clock. The core retains ownership of
    // controls, resource settlement and panels, even with kinematic motion disabled.
    attachMotion(id) {
      alive();
      if (stepping || motionDrivers.has(id)) throw new Error('Vehicle motion is already managed or stepping');
      const s = store.get(id), token = {};
      motionDrivers.set(id, token);
      function current() {
        alive();
        if (motionDrivers.get(id) !== token) throw new Error('Vehicle motion driver is detached');
      }
      return {
        state() {
          current();
          return { position: [...s.position], heading: s.heading, speed: s.speed, distanceM: s.distanceM,
            wheelAngle: s.wheelAngle, controls: { ...s.controls }, running: s.running, rpm: s.rpm };
        },
        cargoMassKg() { current(); return s.cargo?.massKg ?? 0; },
        // True while an unlocked panel is still travelling to its target (step() moves it), without copying the parts.
        panelsMoving() {
          current();
          for (const name in s.parts) { const p = s.parts[name]; if (!p.locked && p.fraction !== p.target) return true; }
          return false;
        },
        step(dt, { kinematic = false, powerScale = 1, reverseLimitMps = VEHICLE_REVERSE_LIMIT_MPS, traction } = {}) {
          current();
          finite(powerScale, 'powerScale');
          if (powerScale < 0 || powerScale > 1) throw new RangeError('powerScale must be within [0, 1]');
          positive(reverseLimitMps, 'reverse speed limit');
          if (reverseLimitMps > VEHICLE_REVERSE_LIMIT_MPS) throw new RangeError('Reverse limit exceeds the vehicle core limit');
          if (traction !== undefined) {
            positive(traction.brakeScale, 'brake scale', true);
            positive(traction.dragMps2, 'extra rolling deceleration', true);
            finite(traction.pullPerM, 'pull curvature');
            positive(traction.speedLimitMps, 'traction speed limit');
            if (traction.brakeScale > 1 || traction.speedLimitMps > 58) throw new RangeError('Invalid bicycle traction');
          }
          const output = { throttle: 0 };
          stepVehicles(dt, { s, kinematic, powerScale, reverseLimitMps, traction, output });
          return output;
        },
        sync({ position, heading, speed, travelSpeed = Math.abs(speed), distanceM = s.distanceM, wheelAngle = s.wheelAngle }) {
          current();
          if (stepping) throw new Error('Cannot sync vehicle motion during step');
          positive(travelSpeed, 'travel speed', true);
          Object.assign(s, { position: vector(position), heading: finite(heading),
            speed: clamp(finite(speed), -VEHICLE_REVERSE_LIMIT_MPS, 58), distanceM: positive(distanceM, 'distanceM', true), wheelAngle: finite(wheelAngle) });
          token.travelSpeed = travelSpeed;
        },
        detach() { if (motionDrivers.get(id) === token) motionDrivers.delete(id); },
      };
    },
    step(dt) { stepVehicles(dt); },
    remove(id) { alive(); motionDrivers.delete(id); return store.remove(id); },
    capture(){
      alive();const vehicles=[];for(const s of store.entries.values()){
        if(!s.owned&&s.adapterKey===null)throw new Error('External vehicle adapters need a registered key for checkpoint');
        const state=api.state(s.id);state.controls={gear:s.controls.gear,handbrake:s.controls.handbrake};
        const settings=Object.fromEntries(['fuelKind','massKg','wheelbase','idleLps','driveLps','starterWh','alternatorW'].map(k=>[k,s[k]]));
        vehicles.push({...state,settings,owned:s.owned,cargo:s.cargo?.capture()??[],...(s.owned?{resources:{fuel:s.fuel.capture(),power:s.power.capture()}}:{})});
      }return jsonState({schema:'gamesystems.vehicle.v1',vehicles});
    },
    prepareRestore(raw,{resourceStates={}}={}){
      alive();const d=jsonState(raw);if(d.schema!=='gamesystems.vehicle.v1'||!Array.isArray(d.vehicles)||d.vehicles.length!==store.entries.size)throw new Error('Vehicle topology differs');const staged=new Map(),cargoIds=new Set();
      for(const saved of d.vehicles){const s=store.get(saved.id);booleanState(saved.owned);if(staged.has(saved.id)||(saved.owned&&!s.inlineStores))throw new Error('Vehicle ownership differs');
        const definitionId = saved.definitionId === undefined && s.definition.schema === 1 ? s.definition.id : saved.definitionId;
        if (definitionId !== s.definition.id) throw new Error('Vehicle definition differs');
        const cargo = restoreCargo(s.definition.cargo, saved.cargo);
        for (const item of cargo?.capture() ?? []) {
          if (cargoIds.has(item.id)) throw new Error('Duplicate saved cargo item');
          cargoIds.add(item.id);
        }
        for(const k of ['fuelKind','massKg','wheelbase','idleLps','driveLps','starterWh','alternatorW'])if(saved.settings?.[k]!==s[k])throw new Error('Vehicle settings differ');
        let pair,plans=[],future;
        if(saved.owned){if(saved.adapterKey!==null)throw new Error('Owned stores cannot name external binding');const f=s.inlineStores.fuel.prepareRestore(saved.resources.fuel),p=s.inlineStores.power.prepareRestore(saved.resources.power);pair=s.inlineStores;plans=[f,p];future={fuel:f.state(),power:p.state()};}
        else{stateId(saved.adapterKey);pair=bindings.get(saved.adapterKey);if(!pair)throw new Error('Unknown saved adapter key');future=resourceStates[saved.adapterKey];if(!future)throw new Error('External vehicle resource state must be staged by its owner');}
        for(const[type,keys]of [['fuel',['amountL','capacityL','kind']],['power',['energyWh','capacityWh','voltage','enabled']]])for(const k of keys){const a=saved[type]?.[k]??null,b=future[type]?.[k]??null;if(typeof a==='number'?(!Number.isFinite(a)||typeof b!=='number'||!Number.isFinite(b)||Math.abs(a-b)>1e-7):a!==b)throw new Error('Vehicle resource snapshot disagrees with owner');}
        if(!saved.modes||Object.keys(saved.modes).length!==2||!Object.hasOwn(saved.modes,'fuel')||!Object.hasOwn(saved.modes,'power'))throw new Error('Invalid saved resource modes');
        const next={position:vector(saved.position),heading:finite(saved.heading),wheelAngle:finite(saved.wheelAngle),running:booleanState(saved.running),lights:booleanState(saved.lights),electrics:booleanState(saved.electrics),modes:modes({fuel:'adapter',power:'adapter'},saved.modes),adapterKey:saved.adapterKey,owned:saved.owned};
        next.indicators = saved.indicators === undefined ? 'off' : saved.indicators;
        next.indicatorPhase = positive(saved.indicatorPhase === undefined ? 0 : saved.indicatorPhase, 'indicator phase', true);
        if (!INDICATORS.includes(next.indicators) || next.indicatorPhase >= 1 ||
            (next.indicators === 'off' && next.indicatorPhase !== 0)) throw new RangeError('Invalid saved indicators');
        next.speed=finite(saved.speed);if(next.speed< -VEHICLE_REVERSE_LIMIT_MPS||next.speed>58)throw new RangeError('Invalid saved speed');next.rpm=positive(saved.rpm,'rpm',true);if(next.rpm>6500)throw new RangeError('Invalid rpm');
        for(const k of ['distanceM','consumedL','drawnWh','chargedWh'])next[k]=positive(saved[k],k,true);
        next.spilledL=positive(saved.spilledL??0,'spilledL',true);
        if(saved.lastStop!==null)stateId(saved.lastStop);next.lastStop=saved.lastStop;
        if(![-1,0,1].includes(saved.controls?.gear))throw new Error('Invalid gear');next.controls={throttle:0,brake:0,steer:0,gear:saved.controls.gear,handbrake:booleanState(saved.controls.handbrake)};
        const parts = Object.entries(s.definition.parts);
        if (!saved.parts || Object.keys(saved.parts).length !== parts.length) throw new Error('Vehicle panels differ');
        next.parts = Object.fromEntries(parts.map(([name, part]) => {
          if (!Object.hasOwn(saved.parts, name) || !saved.parts[name]) throw new Error('Missing panel');
          const panel = saved.parts[name], fraction = finite(panel.fraction), target = finite(panel.target);
          const locked = booleanState(panel.locked);
          if (fraction < 0 || fraction > 1 || target < 0 || target > 1 || (locked && !part.lockable))
            throw new RangeError('Invalid saved panel state');
          return [name, { fraction, target, locked }];
        }));
        staged.set(s.id,{s,next,cargo,pair,plans,future:jsonState(future)});
      }
      return {state(id){const e=staged.get(id);if(!e)throw new Error('Unknown staged vehicle');return jsonState({...e.next,definitionId:e.s.definition.id,cargo:e.cargo?.capture()??[],fuel:e.future.fuel,power:e.future.power});},
        commit(){alive();for(const[id,e]of staged){if(store.get(id)!==e.s)throw new Error('Vehicle replaced after staging');}for(const e of staged.values()){for(const p of e.plans)p.commit();Object.assign(e.s,jsonState(e.next),e.pair,{cargo:restoreCargo(e.s.definition.cargo,e.cargo?.capture())});}},
        notify(){for(const id of staged.keys())emit('vehicle:restored',api.state(id));}};
    },
    restore(data,options){const p=api.prepareRestore(data,options);p.commit();p.notify();},
    dispose() { if(disposed)return;disposed = true; store.dispose();bindings.clear();motionDrivers.clear(); },
  };
  function stepVehicles(dt, driver) {
      alive();if(stepping)throw new Error('Vehicle step is reentrant');positive(dt, 'dt', true);if(dt>86400)throw new RangeError('Vehicle update exceeds one-day catch-up budget'); if (!dt) return;
      stepping=true;let observerError,observerFailed=false;
      const rememberObserverError=error=>{if(!observerFailed){observerError=error;observerFailed=true;}};
      const report=(event,data)=>{try{emit(event,data);}catch(error){rememberObserverError(error);}};
      try{
      // Resources use the whole elapsed interval. Motion is a lightweight bicycle model, not a collision solver.
      for (const s of driver ? [driver.s] : store.entries.values()) {
        if (!driver && motionDrivers.has(s.id)) continue;
        const initialSpeed=movementSpeed(s);
        const power=s.power,powerBatch=s.modes.power==='adapter'&&typeof power.beginBatch==='function'&&typeof power.flush==='function';
        const powerBatchToken=powerBatch?power.beginBatch():undefined;
        try {
        const c = s.controls,wasRunning=s.running,idleW=3+(s.lights?95:0),runningW=idleW+85;
        const rate=s.idleLps+s.driveLps*c.throttle*(.25+Math.min(Math.abs(s.speed)/22,1));let runningTime=wasRunning?dt:0,fuelLimit=Infinity,powerLimit=Infinity,stopReason=null;
        if (s.running && s.modes.fuel === 'adapter') {
          const f = s.fuel.state();
          if(f.kind&&f.kind!==s.fuelKind){runningTime=0;stopReason='wrong-fuel';}else{fuelLimit=f.amountL>0?(rate>0?f.amountL/rate:Infinity):0;runningTime=Math.min(runningTime,fuelLimit);}
        }
        const deficit=Math.max(0,runningW-s.alternatorW);
        if(wasRunning&&s.modes.power==='adapter'&&deficit>0){const p=power.state();powerLimit=p.enabled===false?0:p.energyWh*3600/deficit;runningTime=Math.min(runningTime,powerLimit);}
        let fuelUsed=0;
        const fuelBatch=wasRunning&&s.modes.fuel==='adapter';
        const fuelBatchToken=fuelBatch?s.fuel.beginBatch?.():undefined;
        try {
          if(fuelBatch){const need=rate*runningTime;fuelUsed=transfer(s.fuel,'consume',need);s.consumedL+=fuelUsed;if(rate>0&&fuelUsed<need-1e-10){runningTime=fuelUsed/rate;fuelLimit=runningTime;}}
          if(s.modes.power==='adapter'){
            const needWh=(deficit*runningTime+idleW*(dt-runningTime))/3600,drawn=transfer(power,'draw',needWh);s.drawnWh+=drawn;
            if(deficit>0&&drawn*3600+1e-8<deficit*runningTime){runningTime=drawn*3600/deficit;powerLimit=runningTime;}
          }
          // A power adapter can return less than its advertised reserve after fuel was consumed. Return the fuel for
          // the engine interval that could not run; both built-in and public fuel adapters expose this inverse sink.
          if(rate>0&&fuelUsed>rate*runningTime+1e-10){const excess=fuelUsed-rate*runningTime,refunded=transfer(s.fuel,'refill',excess,s.fuelKind);fuelUsed-=refunded;s.consumedL-=refunded;
            if(refunded<excess-1e-10)throw new Error('Fuel adapter violated its reversible transfer contract');}
        } finally { if(fuelBatchToken!==undefined){try{s.fuel.flush?.(fuelBatchToken);}catch(error){rememberObserverError(error);}} }
        if(s.modes.power==='adapter'){
          const p=power.state();if(p.enabled!==false){const charge=transfer(power,'charge',Math.max(0,s.alternatorW-runningW)*runningTime/3600);s.chargedWh+=charge;}
        }
        if(wasRunning&&(runningTime<dt-1e-10||fuelLimit<=dt||powerLimit<=dt)){stopReason=stopReason??(powerLimit<fuelLimit?'power-loss':'fuel-empty');stopVehicle(s,stopReason,report);}
        const endPower=power.state();s.electrics=s.modes.power==='disabled'||(s.running&&s.alternatorW>=runningW)||(endPower.enabled!==false&&endPower.energyWh>1e-10);
        const throttle = c.throttle * c.gear * (driver?.powerScale ?? 1);
        if (!driver || driver.kinematic) {
          move(s,runningTime,6200/(s.massKg+(s.cargo?.massKg??0))*throttle,driver?.reverseLimitMps,driver?.traction);
          move(s,dt-runningTime,0,driver?.reverseLimitMps,driver?.traction);
        }
        if (driver) driver.output.throttle = throttle * runningTime / dt;
        if (s.indicators !== 'off') s.indicatorPhase = (s.indicatorPhase + dt / INDICATOR_PERIOD) % 1;
        for(const[name,p]of Object.entries(s.parts)){
          if(p.locked||(Math.max(initialSpeed,Math.abs(s.speed))>.5&&p.target>p.fraction))continue;
          const travel = dt * s.definition.parts[name].openRate;
          const before=p.fraction;p.fraction+=clamp(p.target-p.fraction,-travel,travel);if(p.fraction!==before)report('vehicle:part',{id:s.id,part:name,fraction:p.fraction});
        }
        s.rpm = s.running ? Math.min(6500, 800 + Math.abs(s.speed) * 105 + c.throttle * 1400) : 0;
        } finally { if(powerBatch){try{power.flush(powerBatchToken);}catch(error){rememberObserverError(error);}} }
      }
      }finally{stepping=false;}
      if (observerFailed) {
        if (!driver) throw observerError;
        driver.output.observerError = observerError;
      }
  }
  return api;
}
export default options => extension('vehicle', createVehicleSystem, options);
