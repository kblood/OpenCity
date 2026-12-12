// Launcher v5 (focus guard round 5): nothing a job or a lane starts on this PC may listen on a non-loopback interface.
// A socket on 0.0.0.0 makes Windows Firewall show an "allow access" prompt on the user's desktop (it takes the focus),
// and opening the firewall is the user's call, not ours. So every server in scripts/ and tools/ binds 127.0.0.1, and so
// does `npm run dev` (`npm run dev:lan` is the owner's, for a headset on the LAN). The one exception is the GPU farm
// broker: runners on other machines (LAN, tailnet) reach it; it is started once by hand (docs/GPU_FARM.md "Broker").
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// Servers that must be reachable from other machines, with why.
const NETWORK_SERVERS = new Map([
  ['scripts/gpu-farm/broker.mjs', 'the farm broker: runners on the LAN and the tailnet submit and fetch through it'],
]);

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === 'node_modules') continue;
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(m?js|cjs)$/.test(name)) out.push(path);
  }
  return out;
}

const rel = path => relative(root, path).split('\\').join('/');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Every place in `text` that opens a listening socket, with the text that says where it binds. */
function listeners(text) {
  const found = [];
  // server.listen(port, host, ...) / server.listen({ port, host }) / server.listen() after a vite createServer({ server: { host } }).
  for (const match of text.matchAll(/\.listen\(([^;]{0,240})/g)) found.push({ at: match.index, kind: 'listen', args: match[1] });
  // vite preview({ preview: { host } }) and createServer({ server: { host } }).
  for (const match of text.matchAll(/\b(preview|createServer)\(\{([^;]{0,600})/g)) found.push({ at: match.index, kind: match[1], args: match[2] });
  return found;
}

const loopbackHost = args => /(['"`])(127\.0\.0\.1|localhost|::1)\1/.test(args);

/** Where `text` (file `name`) opens a socket that is not held to loopback. */
function bindProblems(name, text) {
  const problems = [];
  for (const { at, kind, args } of listeners(text)) {
    if (loopbackHost(args)) continue;
    if (kind === 'listen') {
      // `.listen()` / `.listen(port)` on a vite server made just above with a loopback host is fine.
      const before = text.slice(Math.max(0, at - 800), at);
      if (/^\s*\)|^\s*(port|Number\()/.test(args) && /createServer\(\{[^;]*server:\s*\{[^}]*host:\s*'127\.0\.0\.1'/.test(before)) continue;
    }
    if (kind === 'createServer' && !/server:\s*\{|host/.test(args)) continue; // node:http createServer({ options }, handler): bound by .listen
    problems.push(`${name}:${lineOf(text, at)}: ${kind}(${args.slice(0, 100).replace(/\s+/g, ' ')}`);
  }
  return problems;
}

test('the audit itself: a socket on every interface is found', () => {
  assert.equal(bindProblems('x', 'http.createServer(handler).listen(8080, () => {});').length, 1);
  assert.equal(bindProblems('x', "server.listen(port, '0.0.0.0');").length, 1);
  assert.equal(bindProblems('x', 'await preview({ preview: { port: 5000 } });').length, 1);
  assert.equal(bindProblems('x', 'await createServer({ root, server: { port } }); await server.listen();').length, 2);
  assert.deepEqual(bindProblems('x', "server.listen(port, '127.0.0.1', done); await preview({ preview: { host: '127.0.0.1', port } });"), []);
  assert.deepEqual(bindProblems('x', "const server = await createServer({ root, server: { host: '127.0.0.1', port } });\nawait server.listen();"), []);
});

test('every server in scripts/ and tools/ binds 127.0.0.1 (no Windows Firewall prompt on the user\'s desktop)', () => {
  const problems = [];
  for (const file of [...sources(join(root, 'scripts')), ...sources(join(root, 'tools'))]) {
    const name = rel(file);
    if (!NETWORK_SERVERS.has(name)) problems.push(...bindProblems(name, readFileSync(file, 'utf8')));
  }
  // vite.config.js sets no host (vite's default is localhost); a host there would apply to every lane's dev server.
  assert.doesNotMatch(readFileSync(join(root, 'vite.config.js'), 'utf8'), /\bhost\s*:/, 'vite.config.js: leave the host to vite (localhost)');
  assert.deepEqual(problems, [], `servers that would listen on every interface:\n${problems.join('\n')}`);
});

test('npm scripts: `npm run dev` binds 127.0.0.1; only `npm run dev:lan` (the owner, for a headset) serves the LAN, and no script runs it', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(scripts.dev, 'vite --host 127.0.0.1');
  for (const [name, command] of Object.entries(scripts)) {
    if (name === 'dev:lan') continue;
    assert.doesNotMatch(command, /--host(?!\s+127\.0\.0\.1)|0\.0\.0\.0/, `${name}: ${command}`);
  }
  const callers = [...sources(join(root, 'scripts')), ...sources(join(root, 'tools'))]
    .filter(file => /dev:lan|--host['", ]+0\.0\.0\.0/.test(readFileSync(file, 'utf8'))).map(rel);
  assert.deepEqual(callers, []);
});

test('the broker is the only network server, and it says why', () => {
  const broker = readFileSync(join(root, 'scripts/gpu-farm/broker.mjs'), 'utf8');
  assert.equal(bindProblems('broker', broker).length > 0, true, 'the broker listens on its configured host (LAN)');
  assert.ok(NETWORK_SERVERS.get('scripts/gpu-farm/broker.mjs'));
});
