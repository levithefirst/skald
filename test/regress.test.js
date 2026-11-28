// Regressions seen live after 63d2bf0: (1) every follow-up was the built-in fallback and (2) memory was local only.
const { mocks, res } = require('./helpers');
process.env.SKALD_LOCAL_WARM = '0'; // tests that need warm-up turn it back on explicitly
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const store = require('../lib/store');
const iv = require('../lib/interview');
const clients = require('../lib/clients');
const gateway = require('../lib/gateway');
const guests = require('../lib/guest');
const { createMemory } = require('../lib/memory');
const { createSkald } = require('../lib/skald');
const { createServer, onListening } = require('../server');
const { seedPerson } = require('../scripts/seed-data');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ANSWER = 'We held the naming ceremony in Ibadan and my mother cooked the party jollof.';
const deadCloud = async () => { throw Object.assign(new Error('ollama: HTTP 402'), { status: 402 }); };
const until = async (fn, ms = 1500) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(15); } return false; };

// A real-socket Ollama: first byte after `delay` ms, then NDJSON tokens. Records every request.
function streamingOllama({ delay = 0 } = {}) {
  const seen = []; const st = { cancelled: 0 };
  const server = http.createServer((req, res2) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', async () => {
      if (req.url === '/api/ps') { res2.writeHead(200, { 'content-type': 'application/json' }); return res2.end('{}'); } // no model list: carry on
      seen.push({ url: req.url, body: JSON.parse(b || '{}') });
      res2.on('close', () => { if (!res2.writableFinished) st.cancelled++; });
      await sleep(delay); if (res2.destroyed) return;
      res2.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const full = '{"next_question":"What did the party jollof smell like?","title":"Naming day","who":["Ada"],"where":"Ibadan"}';
      for (let i = 0; i < full.length; i += 4) { if (res2.destroyed) return; res2.write(JSON.stringify({ message: { content: full.slice(i, i + 4) }, done: false }) + '\n'); await sleep(30); }
      res2.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ seen, st, url: 'http://127.0.0.1:' + server.address().port, close: () => { server.closeAllConnections?.(); server.close(); } })));
}

// ================= 1. the model gets its real budget, and an early stop is a success =================
test('the model stage is given the real remaining turn time (about 5 s of the 6 s cap), env can only lower it', async () => {
  const seenBudget = [];
  const m = mocks();
  m.deps.ollama = { chat: async (msgs, o) => { seenBudget.push(o.timeoutMs); return '{"next_question":"Who cooked it with you?"}'; } };
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
  assert.ok(seenBudget[0] > 4900 && seenBudget[0] <= 5600, 'default: ' + seenBudget[0]);
  process.env.SKALD_TURN_MODEL_MS = '3000';
  await sk.answer('grandma-ada', o.story.id, { text: 'My mother stirred it all night long.' });
  process.env.SKALD_TURN_MODEL_MS = '99999';
  await sk.answer('grandma-ada', o.story.id, { text: 'Uncle Tunde sang from the doorway.' });
  delete process.env.SKALD_TURN_MODEL_MS;
  assert.ok(seenBudget[1] <= 3000, 'env lowers it: ' + seenBudget[1]);
  assert.ok(seenBudget[2] <= 5600, 'env cannot raise it past the turn: ' + seenBudget[2]);
});

test('real socket, real fetch: a slow first byte (3.3 s) and the early stop on next_question are model hits, not timeouts', async () => {
  const f = await streamingOllama({ delay: 3300 });
  const m = mocks();
  m.deps.ollama = clients.ollama(deadCloud, { localUrl: f.url });
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  const t0 = Date.now();
  const a = await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
  const took = Date.now() - t0;
  assert.strictEqual(a.question, 'What did the party jollof smell like?', 'the model question, not the fallback');
  assert.notStrictEqual(a.engine, 'built-in interviewer');
  assert.ok(!a.warnings.some((w) => w.connector === 'ollama'), 'no ollama warning: ' + JSON.stringify(a.warnings));
  assert.ok(took > 3300 && took < 5500, `took ${took} ms`);
  await sleep(150);
  assert.strictEqual(f.st.cancelled, 1, 'the stream was cut short on purpose once next_question was complete');
  const body = f.seen[0].body;
  assert.deepStrictEqual({ stream: body.stream, keep_alive: body.keep_alive, ctx: body.options.num_ctx, predict: body.options.num_predict }, { stream: true, keep_alive: '5m', ctx: 1024, predict: 80 });
  f.close();
});

test('a model that answers inside the budget is never reported as an outage or aborted by the clamp/race', async () => {
  const f = await streamingOllama({ delay: 500 });
  const llm = clients.ollama(deadCloud, { localUrl: f.url });
  const warns = [];
  const st = { id: 's', mode: 'story', title: '', answers: [{ question: 'q', text: ANSWER }], map: { gaps: [] } };
  const t0 = Date.now();
  const r = await iv.updateStory(llm, seedPerson(), st, [], (e) => warns.push(e.message), { budgetMs: 5000 });
  assert.strictEqual(r.source, 'ollama');
  assert.strictEqual(r.fallback, false);
  assert.deepStrictEqual(warns, []);
  assert.ok(Date.now() - t0 < 1500);
  f.close();
});

// ================= warm-up: robust, single flight, never blocks open =================
test('warm-up is single-flight and retried until Ollama is up; the model is never queried while it loads', async () => {
  process.env.SKALD_LOCAL_WARM = '1'; process.env.SKALD_WARM_RETRY_MS = '20';
  const log = []; let up = false; let releaseLoad;
  const fetchImpl = async (url, o) => {
    log.push(url.replace(/^.*(\/api\/\w+)$/, '$1'));
    if (url.endsWith('/api/generate')) { if (!up) throw new TypeError('fetch failed'); await new Promise((r) => { releaseLoad = r; }); return res({ done: true }); }
    return res({ message: { content: '{"next_question":"Who was there?"}' }, done: true });
  };
  const llm = clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://x' });
  const [a, b] = [llm.warm({ force: true }), llm.warm({ force: true })];
  assert.strictEqual(a, b, 'two warm-ups at once are one request');
  assert.strictEqual(await a, false, 'Ollama not up yet');
  up = true; // the background retry keeps trying
  assert.ok(await until(() => llm.warmState() === 'loading' && releaseLoad), 'retried on its own');
  const t0 = Date.now();
  await assert.rejects(llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 4000 }), /still loading/);
  assert.ok(Date.now() - t0 < 200, 'fails fast instead of cancelling the load by waiting on it');
  assert.ok(!log.includes('/api/chat'), 'no chat request was sent mid-load');
  releaseLoad();
  assert.ok(await until(() => llm.warmState() === 'ready'));
  assert.strictEqual(JSON.parse(await llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 4000 })).next_question, 'Who was there?');
  process.env.SKALD_LOCAL_WARM = '0'; delete process.env.SKALD_WARM_RETRY_MS;
});

test('a turn that times out re-warms the model in the background instead of leaving it half loaded', async () => {
  process.env.SKALD_LOCAL_WARM = '1';
  const urls = [];
  const fetchImpl = (url, o) => {
    urls.push(url.replace(/^.*(\/api\/\w+)$/, '$1'));
    if (url.endsWith('/api/generate')) return Promise.resolve(res({ done: true }));
    return new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  };
  const llm = clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://x' });
  await assert.rejects(llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 1500, earlyKey: 'next_question' }), /ollama/);
  assert.ok(await until(() => urls.includes('/api/generate') && llm.warmState() === 'ready'), 'background warm-up ran: ' + urls.join(','));
  process.env.SKALD_LOCAL_WARM = '0';
});

test('start-up: the background task only looks up connectors, never loads the model, is bounded and never throws', async () => {
  const app = { warm: () => { throw new Error('the model must not be warmed at boot'); } };
  let release; const t0 = Date.now();
  const p = onListening(app, { gw: { discover: () => new Promise((r) => { release = () => r({ pinecone: 'x' }); }) }, hardMs: 5000 });
  assert.ok(Date.now() - t0 < 50, 'returns immediately');
  await sleep(20); release(); await p;
  // a lookup that hangs is cut off by the hard timeout; one that throws is swallowed
  const t1 = Date.now(); await onListening(app, { gw: { discover: () => new Promise(() => {}) }, hardMs: 150 });
  assert.ok(Date.now() - t1 < 800);
  await onListening(app, { gw: { discover: () => { throw new Error('gateway exploded'); } }, hardMs: 150 });
  await onListening(app, { gw: { discover: () => Promise.reject(new Error('nope')) }, hardMs: 150 });
});

test('open never waits for warm-up or for slow guest seeding (first open after a restart took 13.7 s)', async (t) => {
  process.env.SKALD_SEED_WAIT_MS = '300';
  const m = mocks();
  m.deps.ollama = { warm: () => new Promise(() => {}), chat: async () => '{"next_question":"Who was there?"}' }; // warm-up never finishes
  const skald = createSkald(m.deps);
  const server = createServer(skald);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); delete process.env.SKALD_SEED_WAIT_MS; });
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.SKALD_PASSCODE = 'pw';
  t.after(() => delete process.env.SKALD_PASSCODE);
  // Seeding that never finishes (e.g. Pinecone/gateway stalled while the model loads).
  const { person } = await guests.createGuest('7.7.7.7', { remember: () => new Promise(() => {}) });
  const cookie = `skaldg=${guests.cookieValue(person.id)}`;
  let t0 = Date.now();
  const trial = await fetch(base + '/try', { headers: { cookie }, redirect: 'manual' });
  assert.ok(Date.now() - t0 < 1500 && trial.status === 200, '/try returns at once');
  t0 = Date.now();
  const open = await fetch(`${base}/api/people/${person.id}/open`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ fresh: true }) }).then((r) => r.json());
  assert.ok(Date.now() - t0 < 2500, `open took ${Date.now() - t0} ms`);
  assert.ok(open.question && open.audioUrl);
});

// ================= 2. Pinecone is the primary memory again =================
// A gateway whose first /list fails (as it can right after a restart) and whose Pinecone connector then works.
function fakeGateway({ listFailures = 0 } = {}) {
  const st = { list: 0, embeds: 0, upserts: [], queries: 0 }; let fails = listFailures;
  const fetchImpl = async (url, o) => {
    if (url.endsWith('/list')) { st.list++; if (fails-- > 0) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); return res({ connections: [{ provider: 'pinecone', gateway_base_url: 'http://gw.test/pinecone/conn_1' }] }); }
    if (url.endsWith('/embed')) { st.embeds++; return res({ data: [{ values: [0.1, 0.2, 0.3] }] }); }
    if (url.endsWith('/vectors/upsert')) { const b = JSON.parse(o.body); st.upserts.push({ url, ns: b.namespace, ids: b.vectors.map((v) => v.id) }); return res({}); }
    if (url.endsWith('/query')) { st.queries++; const b = JSON.parse(o.body); return res({ matches: st.upserts.filter((u) => u.ns === b.namespace).flatMap((u) => u.ids).map((id) => ({ id, score: 0.9, metadata: { person: 'grandma-ada', text: 'x', title: 'Boat', storyId: 'seedboat' } })) }); }
    return res({});
  };
  return { st, fetchImpl, pinecone: () => clients.pinecone((c, p, o) => gateway.call(c, p, o, fetchImpl)) };
}

test('gateway: concurrent first calls share one /list lookup, and a failed lookup is retried, not cached forever', async () => {
  gateway.reset(); process.env.SKALD_GW_RETRY_MS = '0';
  const g = fakeGateway({ listFailures: 1 });
  const burst = await Promise.allSettled(Array.from({ length: 8 }, () => gateway.call('pinecone', '/embed', { method: 'POST', body: '{}' }, g.fetchImpl)));
  assert.strictEqual(g.st.list, 1, 'eight callers, one lookup');
  assert.ok(burst.every((r) => r.status === 'rejected'));
  assert.match(burst[0].reason.message, /gateway is not reachable yet/, 'says what is wrong, not "not set up"');
  const later = await gateway.call('pinecone', '/embed', { method: 'POST', body: '{}' }, g.fetchImpl);
  assert.strictEqual(later.status, 200, 'the next call looks again and succeeds');
  assert.strictEqual(g.st.list, 2);
  gateway.reset(); delete process.env.SKALD_GW_RETRY_MS;
});

test('Pinecone stays the primary memory: it works again as soon as the gateway does, local is only the fallback', async () => {
  gateway.reset(); process.env.SKALD_GW_RETRY_MS = '300'; // a failed lookup is not repeated for 300 ms
  const g = fakeGateway({ listFailures: 1 });
  const mem = createMemory(g.pinecone());
  const person = { id: 'grandma-ada', name: 'Ada', family: 'adeyemi-regress', stories: [], sessions: [] };
  const story = { id: 'seedboat', mode: 'story', title: 'Boat', map: {}, answers: [] };
  const mk = (n) => ({ id: 'a' + n, at: new Date().toISOString(), text: 'Answer ' + n + ' about the boat', origin: 'user' });
  await mem.remember(person, story, mk(1));      // gateway down: kept locally
  const down = await mem.recall(person, 'boat', 3);
  assert.strictEqual(down.source, 'local');
  assert.ok(down.items.some((i) => i.id === 'a1'), 'nothing is lost while it is down');
  await sleep(350);                              // the gateway has recovered and the pause is over
  await mem.remember(person, story, mk(2));      // goes to Pinecone
  assert.ok(g.st.upserts.some((u) => u.ns === 'adeyemi-regress' && u.ids.includes('a2') && u.url.endsWith('/indexes/skald-mem/vectors/upsert')));
  const up = await mem.recall(person, 'boat', 3);
  assert.strictEqual(up.source, 'pinecone', 'not stuck on local');
  assert.ok(up.items.some((i) => i.id === 'a2'));
  gateway.reset(); delete process.env.SKALD_GW_RETRY_MS;
});

test('answer: the budget and watchdog do not skip Pinecone: upsert and recall both run even when the model is stuck', async () => {
  process.env.SKALD_TURN_CAP_MS = '1500';
  const m = mocks();
  m.deps.ollama = { chat: () => new Promise(() => {}) };
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  m.calls.pinecone.length = 0;
  const a = await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
  await sleep(100);
  delete process.env.SKALD_TURN_CAP_MS;
  assert.strictEqual(a.engine, 'built-in interviewer');
  assert.strictEqual(a.memory, 'pinecone', 'recall came from Pinecone');
  assert.ok(m.calls.pinecone.some((c) => c[0] === 'query'), 'recall queried Pinecone');
  assert.ok(m.calls.pinecone.some((c) => c[0] === 'upsert' && c[1] === 'adeyemi'), 'the answer was upserted');
});

test('open: a slow Pinecone is bounded, falls back to the local copy, and is used again on the next open', async () => {
  process.env.SKALD_OPEN_RECALL_MS = '300';
  const m = mocks(); let slow = true;
  const q = m.deps.pinecone.query;
  m.deps.pinecone.query = (...a) => (slow ? new Promise(() => {}) : q(...a));
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const seed = createMemory(m.deps.pinecone);
  const p = seedPerson(); for (const s of p.stories) for (const a of s.answers) await seed.remember(p, s, a);
  let t0 = Date.now();
  const first = await sk.open('grandma-ada', 'story', { fresh: true });
  assert.ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
  assert.strictEqual(first.memory, 'local');
  slow = false;
  const second = await sk.open('grandma-ada', 'story', { fresh: true });
  assert.strictEqual(second.memory, 'pinecone', 'one slow lookup does not demote Pinecone');
  delete process.env.SKALD_OPEN_RECALL_MS;
});
