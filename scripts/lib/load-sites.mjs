// A static check for the C16 pattern: a browser script that loads the game a second time on a page that already holds a
// game load (another tier, another world, a rerun, or a reload to test a save).
//
// Chrome keeps earlier documents of a tab alive for a while, each with its wasm, ArrayBuffer and GPU memory. On the
// 2026-12-09 farm trial, c14-animals-smoke's LOW pass loaded the game into the tab of its MEDIUM pass, and the machine's
// commit went from 75 to 91 GB in 25 s (docs/GPU_FARM.md, "First trial"). Every game load gets a page of its own:
// `page = await freshPage(browser, page)` from scripts/smoke-page.mjs right before the `page.goto`.
//
// The check reads one script's source and follows the page through it, in source order, per named function:
//   - a load is `<page>.goto(...)` or `<page>.reload(...)`, where <page> is an identifier that says page or tab
//     (window.__opencityTest.goto is a teleport, not a load);
//   - a fresh page is `freshPage(...)`, `.newPage(...)`, `.launch(...)` (a new browser), or a call to a `fresh...`
//     callback the script was handed (an imported smoke's `fresh` option);
//   - a call to a function of the same file counts as what that function does to the page: it may load on the page it
//     was given (`uses`), start from a fresh page (`fresh`), and leave a loaded or a fresh page behind;
//   - a load (or a call that uses the page) whose nearest earlier event is another load is a violation, and so is one in
//     a loop (`for`, `while`, `.map`, `.forEach`, ...) with no fresh page between two passes. Branches of one `if` never
//     see each other. A function that uses its page is followed to every place that calls it.
// `// fresh-page: ok <why>` on a load's line, or on the line above it, accepts that load (a load on a page the script
// knows is new, which the check cannot see). It is heuristic on purpose: it reads tokens, not a full syntax tree, so a
// load it misses is still possible; a load it flags wrongly is accepted with the comment.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw',
  'case', 'do', 'else', 'yield', 'await']);
const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '?.', '??', '==', '!=',
  '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**'];
const NOT_METHODS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'await', 'typeof']);
const LOOP_METHODS = new Set(['forEach', 'map', 'flatMap', 'reduce', 'reduceRight', 'filter', 'some', 'every', 'find',
  'findIndex', 'setInterval']);
const PAGE_NAME = /page|tab/i;
const ACCEPT = /fresh-page:\s*ok/;

/** Tokens of a JavaScript source: { t: 'id'|'num'|'str'|'tpl'|'re'|'p', v, pos, line }. Comments are dropped. */
export function tokenize(src) {
  const out = [];
  let i = 0;
  let line = 1;
  const braces = []; // brace depth at each open `${` of a template literal
  let depth = 0;
  const push = (t, v, pos) => out.push({ t, v, pos, line });
  const prevAllowsRegex = () => {
    const prev = out[out.length - 1];
    if (!prev) return true;
    if (prev.t === 'id') return KEYWORDS_BEFORE_REGEX.has(prev.v);
    if (prev.t === 'p') return ![')', ']', '}'].includes(prev.v);
    return false;
  };
  const template = start => { // scans template text from `start` (just past ` or }) to the closing ` or a `${`
    let j = start;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '\n') line++;
      if (c === '`') { push('tpl', src.slice(start, j), start); return j + 1; }
      if (c === '$' && src[j + 1] === '{') { push('tpl', src.slice(start, j), start); braces.push(depth); depth++; return j + 2; }
      j++;
    }
    return j;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      for (let j = i; j < stop; j++) if (src[j] === '\n') line++;
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      push('str', src.slice(i + 1, j), i);
      i = j + 1;
      continue;
    }
    if (c === '`') { i = template(i + 1); continue; }
    if (c === '}' && braces.length && depth - 1 === braces[braces.length - 1]) {
      braces.pop();
      depth--;
      i = template(i + 1);
      continue;
    }
    if (c === '/' && prevAllowsRegex()) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      j++;
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      push('re', src.slice(i, j), i);
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      push('id', src.slice(i, j), i);
      i = j;
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1]))) {
      let j = i + 1;
      while (j < src.length && /[\w.]/.test(src[j])) j++;
      push('num', src.slice(i, j), i);
      i = j;
      continue;
    }
    const long = PUNCT.find(p => src.startsWith(p, i));
    const v = long ?? c;
    if (v === '{') depth++;
    else if (v === '}') depth--;
    push('p', v, i);
    i += v.length;
  }
  return out;
}

/** For each `(`, `[` and `{` token, the index of its closing token (and the other way round). */
function pairs(tokens) {
  const match = new Array(tokens.length).fill(-1);
  const stack = [];
  tokens.forEach((token, index) => {
    if (token.t !== 'p') return;
    if ('([{'.includes(token.v)) stack.push(index);
    else if (')]}'.includes(token.v) && stack.length) { const open = stack.pop(); match[open] = index; match[index] = open; }
  });
  return match;
}

/**
 * The structure of a script: named function bodies, loop bodies and `if` branches, as token index ranges, and the page
 * events (load, fresh, call) in source order.
 */
export function structure(src, { imported = [] } = {}) {
  const tokens = tokenize(src);
  const match = pairs(tokens);
  const at = index => tokens[index] ?? { t: 'eof', v: '' };
  const is = (index, v) => at(index).t === 'p' && at(index).v === v;
  const kw = (index, v) => at(index).t === 'id' && at(index).v === v;

  // The last token index of the statement that starts at `index`.
  function statementEnd(index) {
    if (is(index, '{')) return match[index] >= 0 ? match[index] : tokens.length - 1;
    if (kw(index, 'if')) {
      const close = match[index + 1];
      const end0 = statementEnd(close + 1);
      return kw(end0 + 1, 'else') ? statementEnd(end0 + 2) : end0;
    }
    if (kw(index, 'for') || kw(index, 'while')) {
      const open = kw(index + 1, 'await') ? index + 2 : index + 1;
      return statementEnd(match[open] + 1);
    }
    if (kw(index, 'do')) { const body = statementEnd(index + 1); return match[body + 2] >= 0 ? match[body + 2] : body; }
    if (kw(index, 'try')) {
      let end = statementEnd(index + 1);
      if (kw(end + 1, 'catch')) end = statementEnd(is(end + 2, '(') ? match[end + 2] + 1 : end + 2);
      if (kw(end + 1, 'finally')) end = statementEnd(end + 2);
      return end;
    }
    for (let j = index; j < tokens.length; j++) {
      const token = tokens[j];
      if (token.t !== 'p') continue;
      if ('([{'.includes(token.v) && match[j] > j) { j = match[j]; continue; }
      if (token.v === ';') return j;
      if (')]}'.includes(token.v)) return j - 1;
    }
    return tokens.length - 1;
  }

  // The last token index of an arrow function's expression body that starts at `index`.
  function expressionEnd(index) {
    for (let j = index; j < tokens.length; j++) {
      const token = tokens[j];
      if (token.t !== 'p') continue;
      if ('([{'.includes(token.v) && match[j] > j) { j = match[j]; continue; }
      if ([';', ',', ')', ']', '}'].includes(token.v)) return j - 1;
    }
    return tokens.length - 1;
  }

  // The name a function expression is bound to: `const NAME = ...`, `NAME = ...` or `NAME: ...`.
  function boundName(before) {
    let j = before;
    if (kw(j, 'async')) j--;
    if ((is(j, '=') || is(j, ':')) && at(j - 1).t === 'id') return at(j - 1).v;
    return null;
  }

  const functions = []; // { name, start, end } (body token range)
  const loops = []; // { start, end }
  const branches = []; // { id, branch, start, end }
  let ifId = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.t === 'id' && token.v === 'function' && !is(i - 1, '.')) {
      let j = i + 1;
      if (is(j, '*')) j++;
      let name = null;
      if (at(j).t === 'id') { name = at(j).v; j++; }
      if (!is(j, '(')) continue;
      const body = match[j] + 1;
      if (!is(body, '{')) continue;
      functions.push({ name: name ?? boundName(i - 1), start: body, end: match[body] });
    } else if (token.t === 'p' && token.v === '=>') {
      let paramsStart = i - 1;
      if (is(i - 1, ')')) paramsStart = match[i - 1];
      const name = boundName(paramsStart - 1);
      if (is(i + 1, '{')) functions.push({ name, start: i + 1, end: match[i + 1] });
      else functions.push({ name, start: i + 1, end: expressionEnd(i + 1) });
    } else if (token.t === 'id' && is(i + 1, '(') && !NOT_METHODS.has(token.v) && !is(i - 1, '.') && !kw(i - 1, 'function')
      && is(match[i + 1] + 1, '{') && (is(i - 1, '{') || is(i - 1, ',') || is(i - 1, '}') || is(i - 1, ';')
        || kw(i - 1, 'async') || kw(i - 1, 'static') || kw(i - 1, 'get') || kw(i - 1, 'set'))) {
      const body = match[i + 1] + 1;
      functions.push({ name: token.v, start: body, end: match[body] });
    } else if (token.t === 'id' && (token.v === 'for' || token.v === 'while') && !is(i - 1, '.')) {
      const open = kw(i + 1, 'await') ? i + 2 : i + 1;
      if (!is(open, '(') || match[open] < 0) continue;
      if (token.v === 'while' && is(match[open] + 1, ';')) continue; // the tail of a do ... while
      loops.push({ start: match[open] + 1, end: statementEnd(match[open] + 1) });
    } else if (token.t === 'id' && token.v === 'do' && !is(i - 1, '.')) {
      loops.push({ start: i + 1, end: statementEnd(i + 1) });
    } else if (token.t === 'id' && LOOP_METHODS.has(token.v) && is(i + 1, '(') && (is(i - 1, '.') || token.v === 'setInterval')) {
      loops.push({ start: i + 2, end: match[i + 1] - 1 });
    } else if (token.t === 'id' && token.v === 'if' && is(i + 1, '(') && !is(i - 1, '.')) {
      const id = ++ifId;
      const start0 = match[i + 1] + 1;
      const end0 = statementEnd(start0);
      branches.push({ id, branch: 0, start: start0, end: end0 });
      if (kw(end0 + 1, 'else')) branches.push({ id, branch: 1, start: end0 + 2, end: statementEnd(end0 + 2) });
    } else if (token.t === 'p' && token.v === '?' && !is(i - 1, '?')) {
      // cond ? a : b — the two arms never both run
      let depth = 0;
      for (let j = i + 1; j < tokens.length; j++) {
        const t = tokens[j];
        if (t.t !== 'p') continue;
        if ('([{'.includes(t.v) && match[j] > j) { j = match[j]; continue; }
        if (t.v === '?') depth++;
        if (t.v === ':' && depth-- === 0) {
          const id = ++ifId;
          branches.push({ id, branch: 0, start: i + 1, end: j - 1 });
          branches.push({ id, branch: 1, start: j + 1, end: expressionEnd(j + 1) });
          break;
        }
        if ([';', ',', ')', ']', '}'].includes(t.v)) break;
      }
    }
  }

  const names = new Set([...functions.filter(fn => fn.name).map(fn => fn.name), ...imported]);
  const events = [];
  const lines = src.split('\n');
  const accepted = line => ACCEPT.test(lines[line - 1] ?? '') || ACCEPT.test(lines[line - 2] ?? '');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.t !== 'id') continue;
    const member = is(i - 1, '.') || is(i - 1, '?.');
    const receiver = at(i - 2);
    if (member && (token.v === 'goto' || token.v === 'reload') && is(i + 1, '(') && receiver.t === 'id'
      && PAGE_NAME.test(receiver.v) && !(at(i + 2).t === 'str' && /^(about|data):/.test(at(i + 2).v))) {
      events.push({ kind: 'load', index: i, line: token.line, text: `${receiver.v}.${token.v}`, accepted: accepted(token.line) });
    } else if (is(i + 1, '(') && ((!member && (token.v === 'freshPage' || (/^fresh/i.test(token.v) && !names.has(token.v))))
      || (member && (token.v === 'newPage' || token.v === 'launch')))) {
      events.push({ kind: 'fresh', index: i, line: token.line, text: token.v, accepted: accepted(token.line) });
    } else if (!member && is(i + 1, '(') && names.has(token.v) && !kw(i - 1, 'function') && !is(match[i + 1] + 1, '{')) {
      events.push({ kind: 'call', index: i, line: token.line, text: token.v, callee: token.v, accepted: accepted(token.line) });
    }
  }
  return { tokens, functions, loops, branches, events };
}

/**
 * The C16 check on one source text. Returns [{ line, text, reason }], one per load that may run on a page that already
 * holds a game load. `imported` maps names imported from other scripts to what they do to the page (see summarize).
 */
export function findReusedLoads(src, { imported = new Map() } = {}) {
  return analyze(src, imported).violations;
}

/** What each named function of a source does to the page it is given: Map name -> { entry, exit }. */
export function summarize(src, { imported = new Map() } = {}) {
  return analyze(src, imported).summary;
}

function analyze(src, imported) {
  const { tokens, functions, loops, branches, events } = structure(src, { imported: [...imported.keys()] });
  const top = { name: '<top>', start: 0, end: tokens.length - 1 };
  const inside = (range, index) => index >= range.start && index <= range.end;
  // The innermost named function that holds a token; anonymous functions belong to the function around them.
  const ownerOf = index => functions.filter(fn => fn.name && inside(fn, index))
    .reduce((best, fn) => (!best || fn.start > best.start ? fn : best), null) ?? top;
  // A branch that returns, throws or exits (`if (only) { ...; return; }`) never runs on into the code after it.
  for (const branch of branches) {
    branch.exits = tokens.slice(branch.start, branch.end + 1).some((token, k) => token.t === 'id'
      && (token.v === 'return' || token.v === 'throw' || (token.v === 'exit' && tokens[branch.start + k - 2]?.v === 'process'))
      && !functions.some(fn => fn.start > branch.start && inside(fn, branch.start + k)));
  }
  // Two events that can never both run, in this order: `a` earlier, `b` later.
  const exclusive = (a, b) => branches.some(x => inside(x, a) && (
    (x.exits && !inside(x, b)) || branches.some(y => y.id === x.id && y.branch !== x.branch && inside(y, b))));
  for (const event of events) {
    event.owner = ownerOf(event.index);
    event.loops = loops.filter(loop => inside(loop, event.index) && loop.start > event.owner.start)
      .sort((a, b) => b.start - a.start); // innermost first
  }
  const owners = new Map(); // function name -> its body ranges (a name may be bound more than once)
  for (const fn of functions) if (fn.name) owners.set(fn.name, [...(owners.get(fn.name) ?? []), fn]);

  // What each function does to the page: entry 'uses' | 'fresh' | 'none', exit 'loaded' | 'fresh' | 'none'.
  const summary = new Map(imported);
  const effect = event => {
    if (event.kind === 'load') return { entry: 'uses', exit: 'loaded' };
    if (event.kind === 'fresh') return { entry: 'fresh', exit: 'fresh' };
    return summary.get(event.callee) ?? { entry: 'none', exit: 'none' };
  };
  const eventsOf = fn => events.filter(event => event.owner === fn);
  for (let round = 0; round < 8; round++) {
    let changed = false;
    for (const [name, fns] of owners) {
      const own = fns.flatMap(eventsOf).filter(event => effect(event).entry !== 'none' || effect(event).exit !== 'none');
      const first = own.find(event => effect(event).entry !== 'none');
      const last = [...own].reverse().find(event => effect(event).exit !== 'none');
      const next = { entry: first ? effect(first).entry : 'none', exit: last ? effect(last).exit : 'none' };
      const prev = summary.get(name);
      if (!prev || prev.entry !== next.entry || prev.exit !== next.exit) { summary.set(name, next); changed = true; }
    }
    if (!changed) break;
  }

  const violations = [];
  const flag = (event, reason) => { if (!event.accepted) violations.push({ line: event.line, text: event.text, reason }); };
  const scopes = [top, ...functions.filter(fn => fn.name)];
  for (const scope of scopes) {
    const own = events.filter(event => event.owner === scope && (effect(event).entry !== 'none' || effect(event).exit !== 'none'));
    for (const [k, event] of own.entries()) {
      if (effect(event).entry !== 'uses') continue;
      // The nearest earlier event in this function that can run before this one.
      const loop = event.loops[0];
      let found = null;
      for (let j = k - 1; j >= 0; j--) {
        const before = own[j];
        if (exclusive(before.index, event.index)) continue;
        if (loop && !inside(loop, before.index)) break;
        if (effect(before).exit === 'none') continue;
        found = before;
        break;
      }
      if (!found && loop) {
        // The pass before: the last event of the loop body, which may be this one.
        const tail = [...own].reverse().find(after => inside(loop, after.index) && after.index >= event.index
          && effect(after).exit !== 'none' && !exclusive(after.index, event.index));
        if (tail && effect(tail).exit === 'loaded') {
          flag(event, tail === event ? `loads the game again on every pass of a loop (line ${tokens[loop.start]?.line}) without a fresh page`
            : `loads on the page the loop's last pass loaded (line ${tail.line})`);
          continue;
        }
        if (tail) continue;
        for (let j = k - 1; j >= 0; j--) {
          const before = own[j];
          if (inside(loop, before.index) || exclusive(before.index, event.index) || effect(before).exit === 'none') continue;
          found = before;
          break;
        }
      }
      if (found && effect(found).exit === 'loaded') {
        flag(event, `loads the game on the page that line ${found.line} (${found.text}) already loaded`);
      }
    }
  }

  // A new tab per load that never closes the old one piles the loads up in one browser all the same.
  const closes = tokens.map((token, k) => (token.t === 'id' && token.v === 'close' && ['.', '?.'].includes(tokens[k - 1]?.v)
    && tokens[k + 1]?.v === '(') || (token.t === 'id' && token.v === 'freshPage') ? k : -1).filter(k => k >= 0);
  const repeats = fn => fn !== top && events.some(call => call.kind === 'call' && call.callee === fn.name && (call.loops.length
    || events.filter(other => other.kind === 'call' && other.callee === fn.name).length > 1));
  for (const event of events) {
    if (event.kind !== 'fresh' || event.text !== 'newPage') continue;
    const scope = event.loops[0] ?? (repeats(event.owner) ? event.owner : null);
    if (!scope || !loadsIn(scope)) continue;
    if (!closes.some(k => inside(scope, k))) flag(event, 'opens a new tab for every load and never closes the old one');
  }
  return { violations: violations.sort((a, b) => a.line - b.line), summary };

  // Whether a loop or function body loads the game (itself or through a call).
  function loadsIn(range) {
    return events.some(event => inside(range, event.index) && (event.kind === 'load' || (event.kind === 'call' && effect(event).exit === 'loaded')));
  }
}

const IMPORT = /import\s*\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+\.mjs)['"]/g;

/** The functions a script imports from other scripts of the repo, with what they do to the page they are given. */
function importedSummaries(path, src, cache, depth = 2) {
  const imported = new Map();
  if (depth <= 0) return imported;
  for (const [, list, from] of src.matchAll(IMPORT)) {
    const target = resolve(dirname(path), from);
    if (!cache.has(target)) {
      cache.set(target, new Map()); // a cycle reads as "does nothing to the page"
      let text;
      try { text = readFileSync(target, 'utf8'); } catch { continue; }
      cache.set(target, summarize(text, { imported: importedSummaries(target, text, cache, depth - 1) }));
    }
    const summary = cache.get(target);
    for (const item of list.split(',')) {
      const [name, alias] = item.trim().split(/\s+as\s+/);
      const effect = summary.get(name);
      if (effect && (effect.entry !== 'none' || effect.exit !== 'none')) imported.set(alias ?? name, effect);
    }
  }
  return imported;
}

/** The C16 check on one script file, following the functions it imports from other scripts. */
export function checkFile(path, cache = new Map()) {
  const src = readFileSync(path, 'utf8');
  return findReusedLoads(src, { imported: importedSummaries(path, src, cache) });
}

/** Every `*.mjs` under `dir` (scripts/ by default) with a reused-page load: [{ file, violations }]. */
export function scanScripts(dir) {
  const results = [];
  const cache = new Map();
  const walk = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { if (!['gpu-farm', 'node_modules'].includes(entry.name)) walk(path); continue; }
      if (!entry.name.endsWith('.mjs')) continue;
      const violations = checkFile(path, cache);
      if (violations.length) results.push({ file: relative(dir, path).replaceAll('\\', '/'), violations });
    }
  };
  walk(dir);
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = process.argv[2] ?? join(import.meta.dirname, '..');
  const results = scanScripts(dir);
  for (const { file, violations } of results) for (const v of violations) console.log(`${file}:${v.line}  ${v.text}  ${v.reason}`);
  console.log(results.length ? `${results.length} script(s) load the game again on a reused page` : 'no reused-page loads');
  process.exitCode = results.length ? 1 : 0;
}
