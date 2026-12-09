// GameSystems barks extension: voice-pack manifests. Pure (no fetch, no DOM): give it the parsed JSON and a base URL.
//
// A pack is a folder <voice>/<category>/<line>.<ext> plus manifest.json. The loader accepts several manifest shapes so a
// generated pack drops in without code changes:
//
//   { "voices": [ { "id": "f_young_1", "sex": "female", "age": 0.25, "build": "slim",
//                   "lines": { "greeting": [ { "file": "l01.opus", "text": "Hi!", "duration": 0.8 }, "l02.opus" ] } } ] }
//   { "voices": { "f_young_1": { "sex": "female", "age": "young", "categories": { "greeting": [...] } } } }
//   { "voices": [ { "id": "m_old_1", "lines": [ { "category": "greeting", "file": "m_old_1/greeting/l01.opus" } ] } ] }
//   { "files": [ "f_young_1/greeting/l01.opus", ... ], "voices": { "f_young_1": { "sex": "female" } } }
//
// A file without a '/' resolves to <voice>/<category>/<file>; with one, relative to the manifest. Smalltalk lines may
// carry { pair, role } or be named like "pair03_a.opus". Age: 0..1, years (> 1) or 'child' | 'young' | 'adult' |
// 'middle' | 'old'. Build: -1..1 or 'slim' | 'average' | 'heavy' | 'muscular'.
const AGE = { child: 0.08, teen: 0.15, young: 0.22, adult: 0.4, middle: 0.55, old: 0.8, elderly: 0.9 };
const BUILD = { slim: -0.6, thin: -0.6, average: 0, medium: 0, heavy: 0.7, large: 0.6, muscular: 0.6, stocky: 0.5 };
const SEX = { f: 'female', female: 'female', woman: 'female', m: 'male', male: 'male', man: 'male' };

const ageOf = a => typeof a === 'number' ? (a > 1 ? Math.min(1, a / 85) : a) : AGE[String(a ?? '').toLowerCase()] ?? 0.4;
const buildOf = b => typeof b === 'number' ? Math.max(-1, Math.min(1, b)) : BUILD[String(b ?? '').toLowerCase()] ?? 0;
const sexOf = s => SEX[String(s ?? '').toLowerCase()] ?? null;

function guessFromId(id) {
  // Ids like "f_young_2", "male-old-1", "m_adult_heavy" carry hints when a manifest lists no attributes.
  const parts = String(id).toLowerCase().split(/[^a-z0-9]+/);
  const out = {};
  for (const p of parts) {
    if (SEX[p]) out.sex = SEX[p];
    if (AGE[p] !== undefined) out.age = AGE[p];
    if (BUILD[p] !== undefined) out.build = BUILD[p];
  }
  return out;
}

function join(base, path) {
  if (/^[a-z]+:|^\//i.test(path)) return path;
  if (!base) return path;
  return base.endsWith('/') ? base + path : base + '/' + path;
}

function lineFrom(entry, voiceId, category, baseURL, index) {
  const raw = typeof entry === 'string' ? { file: entry } : entry ?? {};
  const file = raw.file ?? raw.path ?? raw.url ?? raw.src;
  if (typeof file !== 'string' || !file) return null;
  const rel = file.includes('/') ? file : `${voiceId}/${category}/${file}`;
  const name = file.split('/').pop().replace(/\.[a-z0-9]+$/i, '');
  const pairMatch = /pair[_-]?(\d+)[_-]?([ab])$/i.exec(name);
  const duration = Number(raw.duration ?? raw.seconds ?? raw.length);
  return {
    id: raw.id ?? `${voiceId}/${category}/${name}`,
    index,
    url: join(baseURL, rel),
    text: typeof raw.text === 'string' ? raw.text : typeof raw.caption === 'string' ? raw.caption : typeof raw.transcript === 'string' ? raw.transcript : null,
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    gain: Number.isFinite(Number(raw.gain)) ? Number(raw.gain) : 1,
    pair: raw.pair != null ? Number(raw.pair) : pairMatch ? Number(pairMatch[1]) : null,
    role: raw.role ?? (pairMatch ? pairMatch[2].toLowerCase() : null),
  };
}

/** Normalise a manifest into { voices: Map id -> voice, categories: Set, lines: count, problems: [] }. */
export function parseVoiceManifest(json, { baseURL = '' } = {}) {
  if (!json || typeof json !== 'object') throw new TypeError('voice manifest must be an object');
  const problems = [];
  const voices = new Map(), categories = new Set();
  let lines = 0;
  const voiceList = Array.isArray(json.voices) ? json.voices
    : json.voices && typeof json.voices === 'object' ? Object.entries(json.voices).map(([id, v]) => ({ id, ...v })) : [];
  function voice(id, attrs = {}) {
    let v = voices.get(id);
    if (!v) {
      const hint = guessFromId(id);
      v = { id, sex: sexOf(attrs.sex ?? attrs.gender) ?? hint.sex ?? null, age: attrs.age != null ? ageOf(attrs.age) : hint.age ?? 0.4,
        build: attrs.build != null ? buildOf(attrs.build) : hint.build ?? 0, tags: Array.isArray(attrs.tags) ? attrs.tags.map(String) : [],
        gain: Number.isFinite(Number(attrs.gain)) ? Number(attrs.gain) : 1, categories: new Map() };
      voices.set(id, v);
    }
    return v;
  }
  function add(v, category, entry) {
    const list = v.categories.get(category) ?? [];
    const line = lineFrom(entry, v.id, category, baseURL, list.length);
    if (!line) { problems.push(`${v.id}/${category}: a line without a file`); return; }
    list.push(line);
    v.categories.set(category, list);
    categories.add(category);
    lines++;
  }
  for (const raw of voiceList) {
    if (!raw || typeof raw !== 'object' || !raw.id) { problems.push('a voice without an id'); continue; }
    const v = voice(String(raw.id), raw);
    const source = raw.lines ?? raw.categories ?? raw.clips ?? {};
    if (Array.isArray(source)) {
      for (const entry of source) {
        const category = entry?.category ?? (typeof entry === 'string' ? entry.split('/').at(-2) : null);
        if (!category) { problems.push(`${v.id}: a line without a category`); continue; }
        add(v, category, entry);
      }
    } else for (const [category, list] of Object.entries(source)) for (const entry of Array.isArray(list) ? list : [list]) add(v, category, entry);
  }
  if (Array.isArray(json.files)) {
    for (const path of json.files) {
      const parts = String(path).split('/');
      if (parts.length < 3) { problems.push(`${path}: expected <voice>/<category>/<line>`); continue; }
      const [category, voiceId] = [parts.at(-2), parts.at(-3)];
      add(voice(voiceId, json.voices?.[voiceId] ?? {}), category, { file: path, text: json.texts?.[path] });
    }
  }
  for (const v of voices.values()) if (!v.categories.size) problems.push(`${v.id}: no lines`);
  return { voices, categories, lines, problems, provenance: json.provenance ?? json.generator ?? null };
}

/** Fetch and parse. fetchJSON(url) -> Promise<object> is injected (fetch in the browser, readFile in tests). */
export async function loadVoiceManifest(url, fetchJSON) {
  const json = await fetchJSON(url);
  const baseURL = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : '';
  return parseVoiceManifest(json, { baseURL });
}

/** Lines of a voice for a category, following fallbacks (categoryChain), or [] with the resolved category. */
export function voiceLines(manifest, voiceId, chain) {
  const v = manifest?.voices.get(voiceId);
  if (!v) return { category: chain[0], lines: [] };
  for (const category of chain) {
    const lines = v.categories.get(category);
    if (lines?.length) return { category, lines };
  }
  return { category: chain[0], lines: [] };
}
