// GameSystems anim-graph extension: animation state machine.
//   states:      { name: { node, sync?: 'feet', next?: 'idle' (one-shots return here), blend?, mode? } }
//   transitions: [{ from: 'name' | '*' | [names], to, when?: (params, sm) => bool, exitTime?: 0..1 (normalised, one-shots),
//                   blend: seconds, mode: 'inertial' | 'crossfade' | 'snap', curve: 'smooth' | 'linear' | fn, sync?: bool }]
// Transitions are checked in order each update; the first that passes fires. States in the same sync group (or a
// transition with sync: true) start at the outgoing state's normalised phase, so a walk -> run change keeps the feet.
// Events (notifies on the clip timelines) are delivered through onEvent(cb) as cb(event, stateName) in timeline order.
// 'inertial' blends evaluate only the new state; 'crossfade' evaluates both for the blend time.
import { createPose, copyPose, blendPose } from './pose.js';
import { createInertializer } from './inertial.js';
import { curveFn } from './math.js';

export function createStateMachine({ states, transitions = [], initial, params = {}, defaults = {} }) {
  const names = Object.keys(states);
  if (!names.length) throw new Error('createStateMachine: no states');
  const P = { ...params }, triggers = new Set(), listeners = new Set();
  const inert = createInertializer();
  const out1 = createPose(), out2 = createPose(), fadePose = createPose();
  let cur = initial ?? names[0], prevState = null, fade = null, lastDt = 1 / 60, frames = 0, stateTime = 0;
  const forced = [];
  let pending = 0, handoff = 0;
  const D = { blend: 0.2, mode: 'inertial', curve: 'smooth', ...defaults };
  states[cur].node.reset(0);

  const deliver = (state) => ev => { for (const cb of listeners) cb(ev, state); };
  const matchFrom = (from, s) => from === '*' || from === s || (Array.isArray(from) && from.includes(s));

  function enter(to, { blend = states[to].blend ?? D.blend, mode = states[to].mode ?? D.mode, curve = D.curve, sync = false, phase } = {}) {
    if (!states[to]) throw new Error(`state machine: unknown state "${to}"`);
    const from = cur, fs = states[from], ts = states[to];
    const carry = phase ?? ((sync || (fs.sync && fs.sync === ts.sync)) ? fs.node.phase : 0);
    if (mode === 'crossfade' && blend > 0 && from !== to) fade = { node: fs.node, t: 0, T: blend, curve: curveFn(curve) };
    else fade = null;
    prevState = from; cur = to; stateTime = 0;
    ts.node.reset(carry);
    pending = mode === 'inertial' && frames > 1 ? blend : 0;
    if (mode === 'snap') inert.cancel();
    for (const cb of listeners) cb({ name: 'state_enter', t: 0, data: { from, to } }, to);
  }

  const sm = {
    params: P,
    get current() { return cur; }, get previous() { return prevState; }, get stateTime() { return stateTime; },
    get node() { return states[cur].node; }, get blending() { return inert.active || !!fade; },
    set(k, v) { P[k] = v; return sm; },
    trigger(k) { triggers.add(k); return sm; },
    isTriggered: k => triggers.has(k),
    /** Force a state change now (game-driven actions, interrupts). */
    play(to, opts = {}) { forced.push([to, opts]); return sm; },
    onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    /** Advance by dt and write the pose into out. */
    update(dt, out) {
      // transitions
      if (forced.length) { const [to, o] = forced.shift(); forced.length = 0; enter(to, o); }
      else {
        const node = states[cur].node;
        for (const tr of transitions) {
          if (!matchFrom(tr.from, cur) || tr.to === cur) continue;
          if (tr.exitTime != null && node.phase < tr.exitTime && !node.done) continue;
          if (tr.when && !tr.when(P, sm)) continue;
          if (tr.trigger && !triggers.has(tr.trigger)) continue;
          if (tr.trigger) triggers.delete(tr.trigger);
          enter(tr.to, tr); break;
        }
        if (cur === sm.current && states[cur].next && states[cur].node.done) enter(states[cur].next, states[states[cur].next]);
      }
      triggers.clear();
      if (handoff > 0) { pending = handoff; handoff = 0; }
      const s = states[cur];
      s.node.advance(dt, P);
      stateTime += dt;
      s.node.evaluate(out);
      s.node.fire(deliver(cur));
      if (fade) {
        fade.t += dt;
        fade.node.advance(dt, P);
        fade.node.evaluate(fadePose);
        const w = fade.curve(fade.t / fade.T);
        blendPose(out, fadePose, out, w);
        if (fade.t >= fade.T) fade = null;
      }
      if (pending > 0) { inert.start(out1, frames > 1 ? out2 : null, out, lastDt, pending); pending = 0; }
      inert.apply(out, pending ? 0 : dt);
      copyPose(out2, out1); copyPose(out1, out);
      lastDt = dt > 0 ? dt : lastDt; frames++;
      return out;
    },
    /** Hand the current output to an outside owner and back without a pop: blend from `pose` into the next update. */
    blendFrom(pose, blend = D.blend) { copyPose(out1, pose); copyPose(out2, pose); handoff = Math.max(blend, 1e-3); },
  };
  return sm;
}
