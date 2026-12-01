// Adapted from NightfallContracts/src/weapons/audio.js (see LICENSE-NOTES.md).
// Resume ownership is per context, including advanced shared consumers.
const pendingResumes = new WeakMap();
const failedResumes = new WeakSet();
function requestResume(context) {
  if (pendingResumes.has(context)) return true;
  failedResumes.delete(context);
  try {
    const request = Promise.resolve(context.resume());
    pendingResumes.set(context, request);
    const settled = rejected => {
      if (pendingResumes.get(context) !== request) return;
      pendingResumes.delete(context);
      if (rejected && context.state !== 'running' && context.state !== 'closed') failedResumes.add(context);
      else failedResumes.delete(context);
    };
    request.then(() => settled(false), () => settled(true)); // later explicit gestures may retry
    return true;
  } catch { return false; }
}

/** Original deterministic Web Audio synthesis. Only unlock() may create/resume a context;
 * call it from a user gesture. play() is silent before unlock, including scripted shots.
 */
export function createWeaponAudio() {
  let context=null,master=null,noise=null,listener=null,disposed=false,muted=false,seed=617,createdContexts=0,dropped=0,activationFailure=false;
  const voices=new Map(), MAX_VOICES=16;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  // Context time freezes during suspension: unfinished tails must not replay on resume.
  function retireInterruptedVoices() {
    if (!context || context.state === 'running') return;
    for (const [source, { cleanup }] of [...voices]) {
      try { source.stop(); } catch { /* Already ended. */ }
      cleanup();
    }
  }
  function onContextStateChange(event) {
    if (!disposed && event.target === context) retireInterruptedVoices();
  }
  function unlock() {
    if(disposed||globalThis.navigator?.userActivation?.isActive===false) return false;
    activationFailure=false;
    if(!context) {
      const AudioContext=globalThis.AudioContext||globalThis.webkitAudioContext;
      if(!AudioContext) return false;
      try {
        context=new AudioContext(); createdContexts++;
        context.addEventListener('statechange', onContextStateChange);
        master=context.createGain(); master.gain.value=muted?0:.13; master.connect(context.destination);
        noise=context.createBuffer(1,Math.ceil(context.sampleRate*.25),context.sampleRate);
        const samples=noise.getChannelData(0);
        for(let i=0;i<samples.length;i++) samples[i]=rand()*2-1;
      } catch {
        activationFailure=true;
        context?.removeEventListener('statechange', onContextStateChange);
        master?.disconnect();
        if(context&&context.state!=='closed') Promise.resolve(context.close()).catch(()=>{});
        context=master=noise=null; return false;
      }
    }
    retireInterruptedVoices();
    if(context.state==='suspended'&&!requestResume(context)) { activationFailure=true; return false; }
    return context.state!=='closed';
  }
  function activationFailed() {
    if (disposed || context?.state === 'closed') return false;
    if (context?.state === 'running') { activationFailure = false; failedResumes.delete(context); return false; }
    return activationFailure || !!context && failedResumes.has(context);
  }
  function positionGain(options) {
    const p=options?.position,l=options?.listener?.position||options?.listener?.pos||options?.listener;
    if(![p,l].every(a=>a?.length===3&&Array.from(a).every(Number.isFinite))) return {amount:1,pan:0};
    const dx=p[0]-l[0],dy=p[1]-l[1],dz=p[2]-l[2],distance=Math.hypot(dx,dy,dz);
    // Optional world position gives modest distance attenuation and stereo direction;
    // listener quaternion, when supplied, rotates world displacement into listener space.
    const q=options.listener?.quat;
    let side=dx;
    if(q?.length===4&&Array.from(q).every(Number.isFinite)&&Math.hypot(...q)>1e-6) {
      const len=Math.hypot(...q),x=-q[0]/len,y=-q[1]/len,z=-q[2]/len,w=q[3]/len;
      const tx=2*(y*dz-z*dy),ty=2*(z*dx-x*dz),tz=2*(x*dy-y*dx);
      side=dx+w*tx+y*tz-z*ty;
    }
    return {amount:1/(1+.6*distance),pan:distance?Math.max(-1,Math.min(1,side/distance)):0};
  }
  function voice(duration,frequency,amount,noisy=false,delay=0,filterType='bandpass',options) {
    if(!context||context.state!=='running'||disposed) return;
    if(voices.size>=MAX_VOICES) { dropped++; return; }
    let source,gain,filter,panner;
    const cleanup=()=>{
      if(!voices.has(source)) return;
      voices.delete(source); source.onended=null;
      for(const node of [source,filter,gain,panner]) node?.disconnect();
    };
    try {
      const now=context.currentTime+delay,jitter=.94+rand()*.12,spatial=positionGain(options);
      source=noisy?context.createBufferSource():context.createOscillator();
      gain=context.createGain(); filter=context.createBiquadFilter();
      if(noisy) { source.buffer=noise; if(source.playbackRate) source.playbackRate.value=jitter; }
      else { source.type='triangle'; source.frequency.setValueAtTime(frequency*jitter,now); source.frequency.exponentialRampToValueAtTime(Math.max(30,frequency*.48),now+duration); }
      filter.type=options?.occluded ? 'lowpass' : filterType;
      filter.frequency.value=frequency*jitter*(options?.occluded ? .4 : 1);
      if(filter.Q) filter.Q.value=noisy?.8:1.4;
      gain.gain.setValueAtTime(Math.max(.001,amount*spatial.amount*(options?.occluded ? .45 : 1)),now);
      gain.gain.exponentialRampToValueAtTime(.0001,now+duration);
      source.connect(filter); filter.connect(gain);
      if(options?.position&&context.createStereoPanner) { panner=context.createStereoPanner(); panner.pan.value=spatial.pan; gain.connect(panner); panner.connect(master); }
      else gain.connect(master);
      voices.set(source,{cleanup,startAt:now}); source.onended=cleanup;
      source.start(now); source.stop(now+duration);
    } catch {
      if(source&&voices.has(source)) cleanup();
      else for(const node of [source,filter,gain,panner]) node?.disconnect();
    }
  }
  // [duration, frequency, level, noise, delay, filter]. Noise friction vs resonant ticks
  // distinguishes slide travel, spring release, hollow magazine seating and dry sear.
  const mechanical={
    'dry-fire':[[.012,2800,.20,true,0,'highpass'],[.027,730,.12,false,.008,'bandpass']],
    safety:[[.008,3100,.10,true,0,'highpass'],[.016,1150,.08,false,.005,'bandpass']],
    rack:[[.090,1350,.27,true,0,'bandpass'],[.030,460,.20,false,.067,'bandpass'],[.017,3400,.19,true,.075,'highpass']],
    'press-check':[[.050,980,.14,true,0,'bandpass'],[.022,630,.09,false,.043,'bandpass']],
    'slide-released':[[.038,2100,.26,true,0,'highpass'],[.046,390,.22,false,.013,'bandpass']],
    'magazine-inserted':[[.050,760,.17,true,0,'bandpass'],[.035,240,.22,false,.022,'lowpass'],[.012,3200,.15,true,.040,'highpass']],
    'magazine-ejected':[[.028,1900,.12,true,0,'bandpass'],[.021,580,.11,false,.008,'bandpass']],
    'magazine-grabbed':[[.033,640,.10,true,0,'lowpass']],
    reload:[[.070,1240,.19,true,0,'bandpass'],[.038,390,.15,false,.12,'lowpass']],
    'impact-hard':[[.045,1430,.32,true,0,'bandpass'],[.038,290,.14,false,0,'lowpass']],
    'impact-soft':[[.055,490,.24,true,0,'lowpass']],
    'tire-hiss':[[.22,2100,.43,true,0,'bandpass'],[.21,3400,.22,true,.17,'highpass']],
    glass:[[.062,3200,.34,true,0,'highpass'],[.045,1800,.13,false,.018,'bandpass']],
    honk:[[.36,455,.75,false,0,'lowpass'],[.31,337,.46,false,.04,'lowpass']],
    siren:[[.39,970,1.3,false,0,'lowpass'],[.39,1220,1.1,false,.36,'lowpass']],
    explosion:[[.19,460,.8,true,0,'lowpass'],[.32,58,.92,false,0,'lowpass'],[.1,1850,.29,true,0,'bandpass']],
    'casing-tap':[[.013,4200,.09,true,0,'highpass'],[.043,2400,.07,false,.002,'bandpass']],
    'round-ejected':[[.018,1800,.08,true,0,'bandpass']],
    footstep:[[.070,310,.12,true,0,'lowpass'],[.048,85,.12,false,0,'lowpass']],
    'footstep-concrete':[[.067,730,.15,true,0,'lowpass'],[.055,100,.13,false,0,'lowpass']],
    'footstep-metal':[[.035,1700,.12,true,0,'bandpass'],[.090,280,.11,false,.008,'bandpass']],
    'footstep-wood':[[.045,580,.13,true,0,'lowpass'],[.075,145,.14,false,.004,'bandpass']],
  };
  return {
    unlock,
    cancelPendingStarts() {
      if (!context || disposed) return;
      retireInterruptedVoices();
      const now = context.currentTime;
      for (const [source, { cleanup, startAt }] of [...voices]) if (startAt > now) {
        try { source.stop(now); } catch { /* Already ended. */ }
        cleanup();
      }
    },
    setMuted(value) {
      if (disposed) return;
      muted = !!value;
      if (master) master.gain.value = muted ? 0 : .13;
      // Muting ends these audible events; unmute must not reveal their old tails.
      if (muted) for (const [source, { cleanup }] of [...voices]) {
        try { source.stop(); } catch { /* Already ended. */ }
        cleanup();
      }
    },
    setListener(head) {
      if(disposed) return false;
      if(head==null) { listener=null; return true; }
      const pos=head.pos||head.position,quat=head.quat;
      if(!pos||pos.length!==3||!Array.from(pos).every(Number.isFinite)) return false;
      if(quat&&(quat.length!==4||!Array.from(quat).every(Number.isFinite)||Math.hypot(...quat)<1e-6)) return false;
      listener={pos:Array.from(pos),quat:quat?Array.from(quat):[0,0,0,1]};return true;
    },
    play(type,options) {
      if(disposed||muted||!context||context.state!=='running') return;
      if(listener && !options?.listener) options={...options,listener};
      if(type==='shot' || type==='rifle') {
        const rifle = type === 'rifle';
        voice(.029,rifle ? 3850 : 4800,.95,true,0,'highpass',options);
        voice(.145,rifle ? 510 : 680,.48,true,.012,'lowpass',options);
        voice(.115,rifle ? 92 : 125,.72,false,0,'lowpass',options);
      } else for(const spec of mechanical[type]||[]) voice(...spec,options);
    },
    stats:()=>({voices:voices.size,maxVoices:MAX_VOICES,dropped,createdContexts,noiseBytes:noise?Math.ceil(context.sampleRate*.25)*4:0,unlocked:!!context&&context.state==='running',contextState:context?.state??'uninitialized',activationPending:!!context&&pendingResumes.has(context),activationFailure:activationFailed(),disposed}),
    dispose() {
      if(disposed) return; disposed=true;
      context?.removeEventListener('statechange', onContextStateChange);
      for(const [source,{cleanup}] of [...voices]) { try { source.stop(); } catch { /* Already ended. */ } cleanup(); }
      master?.disconnect();
      if(context&&context.state!=='closed') Promise.resolve(context.close()).catch(()=>{});
      noise=master=context=listener=null;
    },
  };
}
