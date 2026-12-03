// Herald watches the door in log-only mode: it may add x-herald-would and must change nothing else.
const { mocks } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createSkald } = require('../lib/skald');
const { createServer } = require('../server');
const { routeName, BADGE_RE } = require('../lib/herald');

const BADGE = 'JyP9YVUwEXJHHMVD1FZNJ';

/** A stand-in for https://useherald.vercel.app: records every request it gets and answers /api/check as told. */
async function fakeHerald(behave) {
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push({ method: req.method, url: req.url, headers: req.headers });
    behave(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
const verdict = (v) => (req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));

async function skald() {
  const server = createServer(createSkald(mocks().deps));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

async function get(base, path, headers = {}, init = {}) {
  const r = await fetch(base + path, { headers, ...init });
  const body = await r.text();
  return { status: r.status, headers: r.headers, body, would: r.headers.get('x-herald-would') };
}

test.beforeEach(() => { delete process.env.HERALD_URL; });
test.afterEach(() => { delete process.env.HERALD_URL; });

// The answer Skald gives with Herald switched off: the thing Herald must never change.
async function baseline(path, headers, init) {
  const s = await skald();
  try { return await get(s.base, path, headers, init); } finally { await s.close(); }
}
const same = (a, b, why) => { assert.strictEqual(a.status, b.status, `${why}: status`); assert.strictEqual(a.body, b.body, `${why}: body`); };

test('Herald says refuse: the request still passes, unchanged, and only x-herald-would is added', async (t) => {
  const h = await fakeHerald(verdict({ verdict: 'refused', badge: BADGE, reasons: ['This agent was revoked by its owner.'], checks: [{ step: 3, status: 'fail' }] }));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  const base = await baseline('/api/people', { 'x-agent-badge': BADGE });
  process.env.HERALD_URL = h.url;
  for (let i = 0; i < 3; i++) {
    const r = await get(s.base, '/api/people', { 'x-agent-badge': BADGE });
    assert.strictEqual(r.would, 'refuse');
    same(r, base, 'refused badge');
    assert.strictEqual(r.status, 200, 'not blocked');
  }
  assert.strictEqual(h.calls.length, 3, 'one free check per request');
});

test('Herald says pass: header is fast, response unchanged', async (t) => {
  const h = await fakeHerald(verdict({ verdict: 'pass', badge: BADGE, reasons: [], checks: [] }));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  const base = await baseline('/api/chapters', { 'x-agent-badge': BADGE });
  process.env.HERALD_URL = h.url;
  const r = await get(s.base, '/api/chapters', { 'x-agent-badge': BADGE });
  assert.strictEqual(r.would, 'fast');
  same(r, base, 'passing badge');
});

test('Herald unreachable: the request passes unchanged, with no header, and without waiting', async (t) => {
  const s = await skald();
  t.after(() => s.close());
  const base = await baseline('/api/people', { 'x-agent-badge': BADGE });
  process.env.HERALD_URL = 'http://127.0.0.1:1'; // nothing listens here
  const t0 = Date.now();
  const r = await get(s.base, '/api/people', { 'x-agent-badge': BADGE });
  assert.ok(Date.now() - t0 < 1500, 'did not hang');
  assert.strictEqual(r.would, null, 'no header when Herald cannot be asked');
  same(r, base, 'unreachable');
});

test('Herald slow: skipped after 300 ms, so Skald never waits for it', async (t) => {
  const h = await fakeHerald((req, res) => setTimeout(() => { try { verdict({ verdict: 'refused', badge: BADGE, reasons: ['late'], checks: [] })(req, res); } catch {} }, 3000));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  const base = await baseline('/api/people', { 'x-agent-badge': BADGE });
  process.env.HERALD_URL = h.url;
  const t0 = Date.now();
  const r = await get(s.base, '/api/people', { 'x-agent-badge': BADGE });
  const took = Date.now() - t0;
  assert.ok(took < 1000, `answered in ${took} ms, not after Herald's 3 s`);
  assert.strictEqual(r.would, null);
  same(r, base, 'slow Herald');
});

test('Herald answers nonsense or an error: skipped, request unchanged', async (t) => {
  const s = await skald();
  const base = await baseline('/api/people', { 'x-agent-badge': BADGE });
  t.after(() => s.close());
  for (const behave of [(q, r) => r.writeHead(500).end('boom'), (q, r) => r.writeHead(200, { 'content-type': 'application/json' }).end('not json'), verdict({ verdict: 'warn', reasons: [] })]) {
    const h = await fakeHerald(behave);
    process.env.HERALD_URL = h.url;
    const r = await get(s.base, '/api/people', { 'x-agent-badge': BADGE });
    assert.strictEqual(r.would, null);
    same(r, base, 'bad answer');
    await h.close();
  }
});

test('no badge (every real Skald user): header is free and nothing is sent to Herald', async (t) => {
  const h = await fakeHerald(verdict({ verdict: 'pass', badge: BADGE, reasons: [], checks: [] }));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  process.env.HERALD_URL = h.url;
  const r = await get(s.base, '/api/people');
  assert.strictEqual(r.would, 'free');
  assert.strictEqual(h.calls.length, 0, 'no request left Skald');
});

test('what Herald is told: the badge and nothing else (no cookie, no body, no ids, no text)', async (t) => {
  const h = await fakeHerald(verdict({ verdict: 'pass', badge: BADGE, reasons: [], checks: [] }));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  process.env.HERALD_URL = h.url;
  const story = 'Uncle Tunde sold the wood from the boat in 1967, at Itoku market.';
  await get(s.base, '/api/people/grandma-ada/stories/abc123def4/answer', {
    'x-agent-badge': BADGE, cookie: 'skald=secretsecretsecretsecretsecret00', authorization: 'Bearer top-secret', referer: 'https://skald.example/family', 'x-forwarded-for': '203.0.113.9', 'content-type': 'application/json',
  }, { method: 'POST', body: JSON.stringify({ text: story }) });
  assert.strictEqual(h.calls.length, 1);
  const c = h.calls[0];
  assert.strictEqual(c.method, 'GET');
  assert.strictEqual(c.url, `/api/check?badge=${BADGE}`, 'only the badge, on Herald\'s own check endpoint');
  const sent = JSON.stringify(c.headers).toLowerCase();
  for (const leak of ['cookie', 'authorization', 'x-forwarded-for', 'referer', 'secret', 'tunde', '203.0.113', 'grandma', 'abc123']) assert.ok(!sent.includes(leak) && !c.url.toLowerCase().includes(leak), `${leak} must not reach Herald`);
});

test('a header that is not a badge is never forwarded', async (t) => {
  const h = await fakeHerald(verdict({ verdict: 'pass', badge: BADGE, reasons: [], checks: [] }));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  process.env.HERALD_URL = h.url;
  for (const junk of ['Uncle Tunde sold the wood from the boat', 'x'.repeat(500), 'a b', '<script>', 'short']) {
    const r = await get(s.base, '/api/people', { 'x-agent-badge': junk });
    assert.strictEqual(r.would, 'free', `"${junk.slice(0, 20)}" is treated as no badge`);
  }
  assert.strictEqual(h.calls.length, 0);
  assert.ok(BADGE_RE.test(BADGE) && BADGE_RE.test(`ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:${BADGE}`));
});

test('only /api/ is watched; other routes are untouched', async (t) => {
  const h = await fakeHerald(verdict({ verdict: 'pass', badge: BADGE, reasons: [], checks: [] }));
  const s = await skald();
  t.after(async () => { await s.close(); await h.close(); });
  process.env.HERALD_URL = h.url;
  for (const p of ['/healthz', '/robots.txt']) {
    const r = await get(s.base, p, { 'x-agent-badge': BADGE });
    assert.strictEqual(r.would, null, p);
  }
  assert.strictEqual(h.calls.length, 0);
});

test('HERALD_URL unset or not an http(s) URL: Herald is off, nothing changes', async (t) => {
  const s = await skald();
  t.after(() => s.close());
  const base = await get(s.base, '/api/people', { 'x-agent-badge': BADGE });
  assert.strictEqual(base.would, null, 'unset');
  for (const v of ['', 'not a url', 'ftp://example.com', 'javascript:alert(1)']) {
    process.env.HERALD_URL = v;
    const r = await get(s.base, '/api/people', { 'x-agent-badge': BADGE });
    assert.strictEqual(r.would, null, `"${v}"`);
    same(r, base, `"${v}"`);
  }
});

test('route names handed to the door carry no ids', () => {
  assert.strictEqual(routeName('/api/people'), 'skald:/api/people');
  assert.strictEqual(routeName('/api/people/grandma-ada/stories/ab12cd34ef/answer'), 'skald:/api/people/:id/stories/:id/answer');
  assert.strictEqual(routeName('/api/tts/0123456789abcdef.mp3'), 'skald:/api/tts/:id');
});

test('the log-only door is configured to take no payment and never to enforce', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../lib/herald.js'), 'utf8');
  assert.match(src, /mode: 'log-only'/);
  assert.match(src, /priceMicroCcd: 0/);
  assert.doesNotMatch(src, /mode: 'enforce'|\.knock\(|express\(|\.next\(/, 'the door is never used to serve or charge');
});
