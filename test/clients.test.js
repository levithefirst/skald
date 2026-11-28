const { res } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const clients = require('../lib/clients');
const gateway = require('../lib/gateway');

function recorder(reply) {
  const calls = [];
  const call = async (connector, path, opts = {}) => { calls.push({ connector, path, opts }); return reply(connector, path, opts); };
  return { calls, call };
}

test('deepgram client: prerecorded STT and TTS paths', async () => {
  const r = recorder((c, p) => (p.startsWith('/v1/listen') ? res({ results: { channels: [{ alternatives: [{ transcript: ' Hello Skald ' }] }] } }) : res(Buffer.from('mp3'), 200, 'audio/mpeg')));
  const dg = clients.deepgram(r.call);
  assert.strictEqual(await dg.transcribe(Buffer.from('a'), 'audio/webm'), 'Hello Skald');
  assert.strictEqual((await dg.speak('Hi')).toString(), 'mp3');
  assert.strictEqual(r.calls[0].connector, 'deepgram');
  assert.match(r.calls[0].path, /^\/v1\/listen\?model=nova-3/);
  assert.strictEqual(r.calls[0].opts.headers['Content-Type'], 'audio/webm');
  assert.match(r.calls[1].path, /^\/v1\/speak\?model=/);
});

test('ollama client caps tokens at 800 and asks for JSON', async () => {
  const r = recorder(() => res({ message: { content: '{"ok":true}' } }));
  const out = await clients.ollama(r.call).chat([{ role: 'user', content: 'x' }], { json: true, maxTokens: 5000 });
  assert.strictEqual(out, '{"ok":true}');
  const body = JSON.parse(r.calls[0].opts.body);
  assert.strictEqual(r.calls[0].path, '/api/chat');
  assert.strictEqual(body.options.num_predict, 800);
  assert.strictEqual(body.format, 'json');
  assert.strictEqual(body.stream, false);
});

test('pinecone client: hosted embed, upsert and query in a namespace', async () => {
  const r = recorder((c, p) => p === '/embed' ? res({ data: [{ values: [0.1, 0.2] }] }) : p.endsWith('/query') ? res({ matches: [{ id: 'a', score: 0.9, metadata: { text: 'boat' } }] }) : res({}));
  const pc = clients.pinecone(r.call);
  assert.deepStrictEqual(await pc.embed(['hi']), [[0.1, 0.2]]);
  await pc.upsert('adeyemi', [{ id: 'a', values: [1], metadata: {} }]);
  const m = await pc.query('adeyemi', [1], { topK: 3, filter: { person: { $eq: 'grandma-ada' } } });
  assert.strictEqual(m[0].metadata.text, 'boat');
  assert.strictEqual(JSON.parse(r.calls[0].opts.body).model, 'multilingual-e5-large');
  assert.strictEqual(r.calls[1].path, '/indexes/skald-mem/vectors/upsert');
  assert.strictEqual(JSON.parse(r.calls[2].opts.body).namespace, 'adeyemi');
});

test('box client: reuses an existing folder on 409 and uploads multipart', async () => {
  const r = recorder((c, p, o) => {
    if (p === '/2.0/folders') return res({ type: 'error', context_info: { conflicts: [{ id: '777' }] } }, 409);
    return res({ entries: [{ id: '42' }] }, 201);
  });
  const bx = clients.box(r.call);
  assert.strictEqual(await bx.ensurePath(['Skald – Family Storybook', 'Grandma Ada']), '777');
  const up = await bx.upload('777', 'Chapter.md', Buffer.from('# hi'), 'text/markdown');
  assert.strictEqual(up.id, '42');
  assert.ok(r.calls.at(-1).opts.body instanceof FormData);
  assert.strictEqual(bx.fileUrl('42'), 'https://app.box.com/file/42');
});

test('gateway discovers base URLs from /v1/gateway/list and never sends auth headers', async () => {
  gateway.reset();
  const seen = [];
  const fake = async (url, opts) => {
    seen.push({ url, headers: opts?.headers || {} });
    if (url.endsWith('/list')) return res({ connections: [
      { provider: 'deepgram', gateway_base_url: 'https://api.sprites.dev/v1/gateway/deepgram/conn_1' },
      { provider: 'ollama-cloud', id: 'conn_2' },
      { provider: 'pinecone', gateway_base_url: 'https://api.sprites.dev/v1/gateway/pinecone/conn_3/' },
    ] });
    return res({ ok: true });
  };
  const found = await gateway.discover(fake);
  assert.strictEqual(found.deepgram, 'https://api.sprites.dev/v1/gateway/deepgram/conn_1');
  assert.match(found.ollama, /\/ollama-cloud\/conn_2$/);
  assert.strictEqual(found.pinecone, 'https://api.sprites.dev/v1/gateway/pinecone/conn_3');
  await assert.rejects(gateway.call('box', '/2.0/folders', {}, fake), /not set up/);
  await gateway.call('deepgram', '/v1/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, fake);
  assert.ok(seen.every((s) => !Object.keys(s.headers).some((h) => /authorization|api-key/i.test(h))));
  gateway.reset();
});

test('pinecone client uses the classic dense index skald-mem, not the document-schema index', () => {
  assert.strictEqual(clients.pinecone(async () => res({})).index, 'skald-mem');
});

test('box client: upload 403 from the connector surfaces status 403; writeIndex makes folders', async () => {
  const r = recorder((c, p, o) => {
    if (p.includes('files/content')) { const e = new Error('box: HTTP 403 endpoint is not supported by the Box connector'); e.status = 403; throw e; }
    return res({ id: 'sub' + r.calls.length }, 201);
  });
  const bx = clients.box(r.call);
  await assert.rejects(bx.upload('1', 'a.md', Buffer.from('x')), (e) => e.status === 403);
  await bx.writeIndex('9', ['Listen at x - chapter code abc', 'Quote - hi']);
  const folderCalls = r.calls.filter((c) => c.path === '/2.0/folders');
  assert.strictEqual(folderCalls.length, 2);
  assert.strictEqual(JSON.parse(folderCalls[0].opts.body).parent.id, '9');
});

test('ollama client: cloud 402 falls back to the model on the Sprite, then stops hammering the paywall', async () => {
  let cloud = 0;
  const call = async () => { cloud++; const e = new Error('ollama: HTTP 402'); e.status = 402; throw e; };
  const urls = [];
  const fetchImpl = async (u, o) => { urls.push([u, JSON.parse(o.body).model]); return res({ message: { content: ' hi from the sprite ' } }); };
  const llm = clients.ollama(call, { fetchImpl, localUrl: 'http://127.0.0.1:11434' });
  assert.strictEqual(await llm.chat([{ role: 'user', content: 'x' }]), 'hi from the sprite');
  assert.strictEqual(llm.backend, 'local');
  await llm.chat([{ role: 'user', content: 'y' }]);
  assert.strictEqual(cloud, 1, 'cloud is skipped for a while after a 402');
  assert.strictEqual(urls[0][0], 'http://127.0.0.1:11434/api/chat');
});

test('ollama client: both cloud and local down rethrows the cloud error', async () => {
  const call = async () => { const e = new Error('ollama: HTTP 402'); e.status = 402; throw e; };
  const llm = clients.ollama(call, { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(llm.chat([{ role: 'user', content: 'x' }]), /402/);
});
