// Cold wake: the port binds at once, the public pages never touch Ollama or a connector, the model loads lazily on
// the first turn (that turn uses the fallback), and a stray exception or rejection does not stop the service.
const { mocks } = require('./helpers');
process.env.SKALD_LOCAL_WARM = '1';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const store = require('../lib/store');
const clients = require('../lib/clients');
const guests = require('../lib/guest');
const { createSkald } = require('../lib/skald');
const { createServer } = require('../server');
const { seedPerson } = require('../scripts/seed-data');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const deadCloud = async () => { throw Object.assign(new Error('ollama: HTTP 402'), { status: 402 }); };
const timed = async (url, opts) => { const t0 = performance.now(); const r = await fetch(url, opts); await r.arrayBuffer(); return { status: r.status, ms: performance.now() - t0, r }; };
// A TCP server that accepts connections and never answers: a hung Ollama or gateway.
const blackHole = () => new Promise((r) => { const sockets = new Set(); const s = net.createServer((c) => { sockets.add(c); c.on('error', () => {}); }).listen(0, '127.0.0.1', () => r({ port: s.address().port, close: () => { sockets.forEach((c) => c.destroy()); s.close(); } })); });

test('the public pages answer from memory, fast, and touch no connector, no Ollama and no network', async (t) => {
  process.env.SKALD_PASSCODE = 'pw';
  const m = mocks();
  const calls = [];
  const spy = (obj, name, label) => { const o = obj[name]; obj[name] = (...a) => { calls.push(label); return o.apply(obj, a); }; };
  m.deps.ollama = { chat: async () => { calls.push('ollama.chat'); return '{}'; }, warm: async () => { calls.push('ollama.warm'); } };
  for (const k of ['transcribe', 'speak']) spy(m.deps.deepgram, k, 'deepgram.' + k);
  for (const k of ['embed', 'upsert', 'query']) spy(m.deps.pinecone, k, 'pinecone.' + k);
  for (const k of ['ensurePath', 'upload']) spy(m.deps.box, k, 'box.' + k);
  store.people.save(seedPerson());
  const server = createServer(createSkald(m.deps));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const outbound = []; const realFetch = global.fetch;
  global.fetch = (u, ...a) => { if (!String(u).startsWith(base)) outbound.push(String(u)); return realFetch(u, ...a); };
  t.after(() => { global.fetch = realFetch; server.close(); delete process.env.SKALD_PASSCODE; });
  const paths = ['/', '/healthz', '/demo', '/try', '/logo-192.png', '/og.png', '/fonts/inter-latin.woff2', '/fonts/instrument-serif.woff2'];
  for (const p of paths) {
    const first = await timed(base + p, { redirect: 'manual' });
    assert.ok(first.status === 200, `${p} first request: ${first.status}`);
    assert.ok(first.ms < 500, `${p} first request ${Math.round(first.ms)} ms`);
    const second = await timed(base + p, { redirect: 'manual' });
    assert.ok(second.ms < 50, `${p} second request ${Math.round(second.ms)} ms`);
  }
  const landing = await (await fetch(base + '/')).text();
  assert.match(landing, /Hand them the phone/);
  assert.deepStrictEqual(calls, [], 'no Ollama or connector call: ' + calls.join(', '));
  assert.deepStrictEqual(outbound, [], 'no outbound network request: ' + outbound.join(', '));
});

test('/try no longer seeds Pinecone; the guest\'s memory is seeded on the first conversation request instead', async (t) => {
  process.env.SKALD_PASSCODE = 'pw';
  const m = mocks();
  store.people.save(seedPerson());
  const server = createServer(createSkald(m.deps));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.close(); delete process.env.SKALD_PASSCODE; });
  const trial = await fetch(base + '/try', { redirect: 'manual', headers: { 'x-forwarded-for': '198.51.100.9' } });
  assert.strictEqual(trial.status, 200);
  assert.deepStrictEqual(m.calls.pinecone, [], 'nothing sent to Pinecone by /try');
  const cookie = trial.headers.get('set-cookie').split(';')[0];
  const people = await (await fetch(base + '/api/people', { headers: { cookie } })).json();
  const id = people.people[0].id;
  assert.deepStrictEqual(m.calls.pinecone, [], 'nor by listing the guest');
  const open = await fetch(`${base}/api/people/${id}/open`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ fresh: true }) }).then((r) => r.json());
  assert.ok(open.question);
  assert.ok(m.calls.pinecone.some((c) => c[0] === 'upsert' && c[1] === id), 'seeded now, in the guest\'s own namespace');
  const upserts = () => m.calls.pinecone.filter((c) => c[0] === 'upsert').length;
  const n = upserts();
  await fetch(`${base}/api/people/${id}/open`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ fresh: true }) });
  assert.strictEqual(upserts(), n, 'seeded once per guest, not on every open');
});

// ---------------- a real child process: dead and hung dependencies ----------------
async function startChild(extraEnv = {}, nodeOptions = '') {
  const port = await freePort();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'skald-cold-'));
  const env = { ...process.env, PORT: String(port), SKALD_DATA: data, SKALD_PASSCODE: 'pw', SKALD_PUBLIC_URL: `http://127.0.0.1:${port}`, DEMO_MODE: '', ...extraEnv };
  if (nodeOptions) env.NODE_OPTIONS = nodeOptions;
  const t0 = Date.now();
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = { out: '', err: '' };
  child.stdout.on('data', (d) => (log.out += d)); child.stderr.on('data', (d) => (log.err += d));
  let up = false;
  while (Date.now() - t0 < 6000 && !up) { try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); up = r.ok; } catch { await sleep(25); } }
  return { child, port, log, bootMs: Date.now() - t0, up, base: `http://127.0.0.1:${port}`, stop: () => { child.kill('SIGKILL'); fs.rmSync(data, { recursive: true, force: true }); } };
}

test('real process: with Ollama unreachable and the gateway unreachable, the port binds at once and / and /healthz answer inside 50 ms', async (t) => {
  const c = await startChild({ SKALD_LOCAL_OLLAMA: 'http://127.0.0.1:1', SKALD_GATEWAY: 'http://127.0.0.1:1/v1/gateway' });
  t.after(c.stop);
  assert.ok(c.up, 'listening: ' + c.log.err);
  assert.ok(c.bootMs < 3000, `up after ${c.bootMs} ms`);
  for (const p of ['/', '/healthz', '/demo', '/try', '/logo-192.png']) {
    await timed(c.base + p, { redirect: 'manual' }); // first hit renders and caches
    const again = await timed(c.base + p, { redirect: 'manual' });
    assert.strictEqual(again.status, 200, p);
    assert.ok(again.ms < 50, `${p}: ${Math.round(again.ms)} ms`);
  }
  assert.match(await (await fetch(c.base + '/')).text(), /Hand them the phone/);
});

test('real process: with Ollama and the gateway both hung (accept, never answer), it still binds at once and serves', async (t) => {
  const oll = await blackHole(), gw = await blackHole();
  t.after(() => { oll.close(); gw.close(); });
  const c = await startChild({ SKALD_LOCAL_OLLAMA: `http://127.0.0.1:${oll.port}`, SKALD_GATEWAY: `http://127.0.0.1:${gw.port}/v1/gateway`, SKALD_GW_LIST_TIMEOUT_MS: '60000' });
  t.after(c.stop);
  assert.ok(c.up && c.bootMs < 3000, `up after ${c.bootMs} ms`);
  const h = await timed(c.base + '/healthz'); const root = await timed(c.base + '/'); const root2 = await timed(c.base + '/');
  assert.ok(h.ms < 50 && root2.ms < 50, `healthz ${Math.round(h.ms)} ms, / ${Math.round(root2.ms)} ms`);
  assert.strictEqual(root.status, 200);
});

test('real process: an uncaught exception and an unhandled rejection are logged and the service keeps serving', async (t) => {
  const c = await startChild({ SKALD_LOCAL_OLLAMA: 'http://127.0.0.1:1', SKALD_GATEWAY: 'http://127.0.0.1:1/v1/gateway' }, `--require=${path.join(__dirname, 'fixtures', 'crash-after.js')}`);
  t.after(c.stop);
  assert.ok(c.up);
  await sleep(1300); // both explosions have happened
  assert.strictEqual(c.child.exitCode, null, 'the process is still running');
  assert.match(c.log.err, /uncaughtException \(still serving\)[\s\S]*boom: uncaught from a timer/);
  assert.match(c.log.err, /unhandledRejection \(still serving\)[\s\S]*boom: unhandled rejection/);
  const after = await timed(c.base + '/healthz');
  assert.strictEqual(after.status, 200);
  assert.strictEqual((await timed(c.base + '/')).status, 200);
});

// ---------------- lazy model load ----------------
function fakeOllama({ loaded = false } = {}) {
  const st = { loaded, chat: 0, generate: 0, ps: 0, finishLoad: null };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      if (req.url === '/api/ps') { st.ps++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ models: st.loaded ? [{ name: 'llama3.2:3b' }] : [] })); }
      if (req.url === '/api/generate') { st.generate++; st.finishLoad = () => { st.loaded = true; res.end('{"done":true}'); }; return; } // the load takes as long as the test wants
      st.chat++; res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.end(JSON.stringify({ message: { content: '{"next_question":"Who rocked the boat with you?"}' }, done: true }) + '\n');
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ st, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } })));
}

test('lazy load: the first turn finds the model unloaded, starts the load in the background and answers with the fallback at once', async () => {
  const f = await fakeOllama({ loaded: false });
  const m = mocks();
  m.deps.ollama = clients.ollama(deadCloud, { localUrl: f.url });
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  assert.strictEqual(f.st.generate, 0, 'open does not load the model');
  assert.strictEqual(f.st.ps + f.st.chat, 0, 'open does not touch Ollama at all');
  const t0 = Date.now();
  const a = await sk.answer('grandma-ada', o.story.id, { text: 'We held the naming ceremony in Ibadan and my mother cooked the party jollof.' });
  assert.ok(Date.now() - t0 < 1500, `first turn took ${Date.now() - t0} ms, not the 5 s budget`);
  assert.strictEqual(a.engine, 'built-in interviewer');
  assert.strictEqual(f.st.chat, 0, 'no chat request was sent into an unloaded model');
  await sleep(100);
  assert.strictEqual(f.st.generate, 1, 'the load was started, in the background');
  const t1 = Date.now();
  await sk.answer('grandma-ada', o.story.id, { text: 'Uncle Tunde sang from the doorway all night.' });
  assert.ok(Date.now() - t1 < 1500, 'while it loads, turns still use the fallback');
  assert.strictEqual(f.st.generate, 1, 'one load, however many turns arrive meanwhile');
  assert.strictEqual(f.st.chat, 0);
  f.st.finishLoad(); // the model is now in memory
  await sleep(100);
  const a3 = await sk.answer('grandma-ada', o.story.id, { text: 'The boat was named Iya Mi after his mother.' });
  assert.strictEqual(a3.question, 'Who rocked the boat with you?', 'once loaded, the model answers');
  assert.strictEqual(f.st.chat, 1);
  f.close();
});

test('lazy load: a model that is already in memory is used on the first turn; an unreachable Ollama falls back in milliseconds', async () => {
  const f = await fakeOllama({ loaded: true });
  const llm = clients.ollama(deadCloud, { localUrl: f.url });
  const out = await llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 4000, earlyKey: 'next_question' });
  assert.strictEqual(JSON.parse(out).next_question, 'Who rocked the boat with you?');
  assert.strictEqual(f.st.ps, 1);
  await llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 4000, earlyKey: 'next_question' });
  assert.strictEqual(f.st.ps, 1, 'it is not asked again while the model is known to be loaded');
  f.close();
  const down = clients.ollama(deadCloud, { localUrl: 'http://127.0.0.1:1' });
  const t0 = Date.now();
  await assert.rejects(down.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 4000 }), /not reachable|ollama/);
  assert.ok(Date.now() - t0 < 300, `took ${Date.now() - t0} ms`);
});
