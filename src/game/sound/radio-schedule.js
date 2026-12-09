// Radio manifest validation and the shared "live" schedule (goal C9). Pure: no DOM, no WebAudio.
//
// Every station is an endless programme built from its manifest. A programme "cycle" is one pass over
// the station's tracks in a seeded shuffle, with a break (a DJ clip or an ad) after every
// `tracksPerBreak` tracks. Break slots do not depend on the shuffle, so every cycle has the same length
// and `locate` can jump straight to any moment on the wall clock. Switching to a station therefore
// lands in the middle of whatever is "on air", and two stations never share a position.

const MAX_STATIONS = 64, MAX_CLIPS = 512, MIN_SECONDS = .5;

export function hashText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ a >>> 15, a | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const text = (value, fallback = '') => typeof value === 'string' ? value.trim().slice(0, 80) || fallback : fallback;
const colour = value => typeof value === 'string' && /^#[\da-f]{3,8}$/i.test(value) ? value : '#f0c77e';

function clip(raw, kind, base, problems, where) {
  const list = (Array.isArray(raw?.src) ? raw.src : [raw?.src]).filter(item => typeof item === 'string' && item);
  const duration = Number(raw?.duration);
  if (!list.length) { problems.push(where + ': no src'); return null; }
  if (!Number.isFinite(duration) || duration < MIN_SECONDS) {
    problems.push(where + ': duration must be a number of seconds, got ' + raw?.duration);
    return null;
  }
  let srcs;
  try { srcs = list.map(item => new URL(item, base).href); }
  catch { problems.push(where + ': bad src'); return null; }
  return { kind, title: text(raw.title, kind === 'track' ? 'Untitled' : kind === 'ad' ? 'Ad break' : 'DJ'),
    artist: text(raw.artist), srcs, duration };
}

/** Validates a parsed stations.json. Bad stations or clips are dropped and listed in `problems`. */
export function normalizeManifest(raw, baseURL) {
  const problems = [], stations = [], seen = new Set();
  if (!Array.isArray(raw?.stations)) return { stations, problems: ['manifest has no stations array'] };
  for (const [i, entry] of raw.stations.slice(0, MAX_STATIONS).entries()) {
    const id = text(entry?.id), where = 'station ' + (id || i);
    if (!id || seen.has(id)) { problems.push(where + ': missing or repeated id'); continue; }
    const read = (key, kind) => (Array.isArray(entry[key]) ? entry[key] : []).slice(0, MAX_CLIPS)
      .map((item, k) => clip(item, kind, baseURL, problems, `${where} ${key}[${k}]`)).filter(Boolean);
    const tracks = read('tracks', 'track');
    if (!tracks.length) { problems.push(where + ': no playable tracks'); continue; }
    const rotation = entry.rotation ?? {};
    seen.add(id);
    stations.push({
      id, name: text(entry.name, id), frequency: text(entry.frequency), genre: text(entry.genre), mood: text(entry.mood),
      color: colour(entry.color), gain: Math.min(2, Math.max(0, Number.isFinite(entry.gain) ? entry.gain : 1)),
      placeholder: entry.placeholder === true, tracks, dj: read('dj', 'dj'), ads: read('ads', 'ad'),
      rotation: {
        tracksPerBreak: Math.max(1, Math.min(8, Math.round(Number(rotation.tracksPerBreak)) || 2)),
        adEvery: Math.max(1, Math.min(8, Math.round(Number(rotation.adEvery)) || 3)),
      },
    });
  }
  return { stations, problems };
}

/** The shared schedule of a normalised station, with its wall-clock phase. */
export function createSchedule(station) {
  const { tracks, dj, ads, rotation } = station;
  const cycles = new Map();
  let slot = 0, djCount = 0, adCount = 0, trackTime = 0, breakTime = 0;
  const plan = [];
  // The break layout is fixed: a break follows every tracksPerBreak-th track and the last track.
  // `plan` holds TRACK where the shuffled track goes and a clip for each break.
  const TRACK = 'track';
  for (let i = 0; i < tracks.length; i++) {
    plan.push(TRACK);
    if ((i + 1) % rotation.tracksPerBreak !== 0 && i !== tracks.length - 1) continue;
    const ad = ads.length && (++slot) % rotation.adEvery === 0;
    const pick = ad ? ads[adCount++ % ads.length] : dj.length ? dj[djCount++ % dj.length] : null;
    if (pick) plan.push(pick);
  }
  for (const track of tracks) trackTime += track.duration;
  for (const item of plan) if (item !== TRACK) breakTime += item.duration;
  const length = trackTime + breakTime;
  const phase = hashText(station.id) / 4294967296 * length;

  function order(cycle) {
    if (tracks.length < 3) return tracks;
    const random = seeded(hashText(station.id) ^ Math.imul(cycle + 1, 0x9E3779B1));
    const list = tracks.slice();
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }
  function items(cycle) {
    if (cycles.has(cycle)) return cycles.get(cycle);
    const list = [], shuffled = order(cycle);
    let next = 0, at = 0;
    for (const entry of plan) {
      const item = entry === TRACK ? shuffled[next++] : entry;
      list.push({ ...item, start: at });
      at += item.duration;
    }
    cycles.set(cycle, list);
    if (cycles.size > 4) cycles.delete(cycles.keys().next().value);
    return list;
  }
  return {
    length, phase,
    /** Station time for a unix-seconds timestamp. */
    time: unix => unix + phase,
    /** The item on air at station time `t`: its cycle, index, item and the offset into it. */
    locate(t) {
      const cycle = Math.floor(t / length), list = items(cycle);
      const inside = t - cycle * length;
      let index = list.length - 1;
      while (index > 0 && list[index].start > inside) index--;
      const item = list[index];
      const offset = Math.min(item.duration, Math.max(0, inside - item.start));
      return { cycle, index, item, offset, startsAt: t - offset, endsAt: t - offset + item.duration };
    },
    /** The item that follows `cursor`, starting at offset zero. */
    next(cursor) {
      const list = items(cursor.cycle);
      const index = cursor.index + 1;
      const [cycle, i] = index < list.length ? [cursor.cycle, index] : [cursor.cycle + 1, 0];
      const item = items(cycle)[i];
      return { cycle, index: i, item, offset: 0, startsAt: cursor.endsAt, endsAt: cursor.endsAt + item.duration };
    },
  };
}
