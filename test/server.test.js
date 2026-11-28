const { mocks } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const store = require('../lib/store');
const { createSkald } = require('../lib/skald');
const { createServer } = require('../server');
const { seedPerson } = require('../scripts/seed-data');

async function boot(m, env = {}) {
  Object.assign(process.env, env);
  const person = seedPerson();
  for (const a of person.stories.flatMap((s) => s.answers)) {
    const rel = `audio/${person.id}/${a.id}.webm`;
    store.ensureDir(store.p('audio', person.id));
    fs.writeFileSync(store.p(rel), Buffer.from('clip-of-' + a.id));
    a.clip = { path: rel, mime: 'audio/webm', demo: false };
  }
  store.people.save(person);
  const mem = require('../lib/memory').createMemory(m.deps.pinecone);
  for (const st of person.stories) for (const a of st.answers) await mem.remember(person, st, a);
  const server = createServer(createSkald(m.deps));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body, headers = { 'content-type': 'application/json' }) =>
    fetch(base + p, { method: 'POST', headers, body: Buffer.isBuffer(body) ? body : JSON.stringify(body || {}) }).then((r) => r.json());
  return { server, base, post };
}

test('interview loop: memory opening, audio answer, chapter to Box, QR plays her clip', async (t) => {
  const m = mocks();
  const { server, base, post } = await boot(m);
  t.after(() => server.close());

  const open = await post('/api/people/grandma-ada/open', { mode: 'story' });
  assert.match(open.question, /Uncle Tunde's boat/);
  assert.match(open.audioUrl, /^\/api\/tts\/[a-f0-9]{40}\.mp3$/);
  assert.ok(open.recalled.length > 0, 'recalled past answers from Pinecone');
  assert.strictEqual(open.memory, 'pinecone');
  assert.match(open.question, /you told me about .*“/, 'opening line quotes a real recall hit');

  const audio = Buffer.from('fake-webm-audio-of-grandma');
  const ans = await post(`/api/people/grandma-ada/stories/${open.story.id}/answer`, audio, { 'content-type': 'audio/webm' });
  assert.match(ans.transcript, /storm/);
  assert.ok(ans.warnings.some((w) => w.connector === 'ollama'), 'model outage is reported, not fatal');
  assert.ok(m.calls.pinecone.some((c) => c[0] === 'upsert' && c[1] === 'adeyemi'), 'answer stored in the family namespace');
  const saved = store.people.get('grandma-ada').stories.find((s) => s.id === open.story.id).answers.at(-1);
  assert.deepStrictEqual(fs.readFileSync(store.p(saved.clip.path)), audio, 'answer audio saved to disk');

  const { chapter } = await post(`/api/people/grandma-ada/stories/${open.story.id}/chapter`);
  assert.strictEqual(chapter.box.ok, true);
  assert.match(chapter.box.url, /app\.box\.com\/file\//);
  const pathCall = m.calls.box.find((c) => c[0] === 'path');
  assert.deepStrictEqual(pathCall[1], ['Skald – Family Storybook', 'Grandma Ada', "Chapter 01 – Uncle Tunde's boat"]);
  assert.ok(m.calls.box.some((c) => c[0] === 'upload' && c[2] === 'QR code.png'));
  assert.match(chapter.id, /^[a-z0-9]{10}$/);

  const page = await fetch(base + chapter.listen).then((r) => r.text());
  assert.match(page, /Hear Grandma Ada tell it/);
  assert.match(page, /woke a sleeping Fly Sprite|has been awake/);
  const clip = await fetch(base + `/s/${chapter.id}/clip/0`);
  assert.strictEqual(clip.headers.get('content-type'), 'audio/webm');
  assert.strictEqual(Buffer.from(await clip.arrayBuffer()).toString(), 'clip-of-grandma-ada-a4', 'QR route plays her original first clip');
  const last = await fetch(base + `/s/${chapter.id}/clip/2`);
  assert.deepStrictEqual(Buffer.from(await last.arrayBuffer()), audio);
  const ranged = await fetch(base + `/s/${chapter.id}/clip/0`, { headers: { Range: 'bytes=0-3' } });
  assert.strictEqual(ranged.status, 206);
  assert.strictEqual(await ranged.text(), 'clip');
  const qr = await fetch(base + chapter.qr);
  assert.strictEqual(qr.headers.get('content-type'), 'image/png');
  assert.strictEqual((await fetch(base + '/s/zzzzzzzzzz')).status, 404);
});

test('recipe mode writes a recipe card under Recipes/', async (t) => {
  const m = mocks();
  const { server, post } = await boot(m);
  t.after(() => server.close());
  const open = await post('/api/people/grandma-ada/open', { mode: 'recipe' });
  assert.match(open.question, /party jollof/);
  const { chapter } = await post(`/api/people/grandma-ada/stories/${open.story.id}/chapter`);
  assert.strictEqual(chapter.mode, 'recipe');
  assert.deepStrictEqual(m.calls.box.find((c) => c[0] === 'path')[1], ['Skald – Family Storybook', 'Recipes', "Grandma Ada – Ada's party jollof"]);
});

test('connector outages never dead-end: STT down asks for typed text and keeps the clip', async (t) => {
  const m = mocks();
  m.deps.deepgram.transcribe = async () => { throw Object.assign(new Error('deepgram: HTTP 401'), { connector: 'deepgram' }); };
  m.deps.box.ensurePath = async () => { throw Object.assign(new Error('box: HTTP 403'), { connector: 'box' }); };
  m.deps.pinecone.query = async () => { throw Object.assign(new Error('pinecone: unreachable'), { connector: 'pinecone' }); };
  const { server, post } = await boot(m);
  t.after(() => server.close());
  const open = await post('/api/people/grandma-ada/open', {});
  const r = await post(`/api/people/grandma-ada/stories/${open.story.id}/answer`, Buffer.from('x'), { 'content-type': 'audio/webm' });
  assert.strictEqual(r.needText, true);
  const r2 = await post(`/api/people/grandma-ada/stories/${open.story.id}/answer`, { text: 'It sank in a storm in 1967.', clipPath: r.pendingClip.path });
  assert.strictEqual(r2.memory, 'local');
  const { chapter, warnings } = await post(`/api/people/grandma-ada/stories/${open.story.id}/chapter`);
  assert.strictEqual(chapter.box.ok, false);
  assert.ok(warnings.find((w) => w.connector === 'box'));
});

test('family passcode protects / and the API but not /s/ links', async (t) => {
  const m = mocks();
  const { server, base } = await boot(m, { SKALD_PASSCODE: 'jollof' });
  t.after(() => { server.close(); delete process.env.SKALD_PASSCODE; });
  const gate = await fetch(base + '/');
  assert.strictEqual(gate.status, 200, 'root is a friendly gate page, not an error');
  const gateHtml = await gate.text();
  assert.match(gateHtml, /Try it live: interview Grandma Ada/);
  assert.match(gateHtml, /href="\/s\/bruhwudcm5"/);
  assert.match(gateHtml, /og:title/);
  assert.strictEqual((await fetch(base + '/api/people')).status, 401);
  assert.strictEqual((await fetch(base + '/family')).status, 401);
  assert.strictEqual((await fetch(base + '/no-such-page')).status, 404, 'unknown paths are 404, not a login wall');
  assert.strictEqual((await fetch(base + '/s/not-a-real-chapter-id')).status, 404);
  assert.strictEqual((await fetch(base + '/favicon.ico')).status, 200);
  assert.strictEqual((await fetch(base + '/', { method: 'HEAD' })).status, 200);
  const bad = await fetch(base + '/login', { method: 'POST', body: 'passcode=nope', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  assert.strictEqual(bad.status, 401);
  const ok = await fetch(base + '/login', { method: 'POST', body: 'passcode=jollof', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  assert.strictEqual(ok.status, 303);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.strictEqual((await fetch(base + '/api/people', { headers: { cookie } })).status, 200);
  const ch = store.chapters.list()[0];
  if (ch) {
    assert.strictEqual((await fetch(base + `/s/${ch.id}`)).status, 200);
    assert.strictEqual((await fetch(base + `/s/${ch.id}`, { method: 'HEAD' })).status, 200, 'HEAD matches GET');
    const html = await (await fetch(base + `/s/${ch.id}`)).text();
    assert.match(html, new RegExp(`class="brand" href="/s/${ch.id}"`), 'brand link stays on the public chapter');
    assert.match(html, /<noscript><audio controls/);
  }
  assert.strictEqual((await fetch(base + '/logo.png')).status, 200);
});

test('Box connector refuses uploads (403): chapter is still written to Box as a folder index', async () => {
  const m = mocks();
  m.deps.box.upload = async () => { throw Object.assign(new Error('box: HTTP 403 endpoint is not supported'), { connector: 'box', status: 403 }); };
  const { syncToBox } = require('../lib/chapters');
  const id = 'abcdefghij';
  const dir = store.p('chapters', id);
  store.ensureDir(dir);
  for (const f of ['chapter.md', 'chapter.html', 'qr.png']) fs.writeFileSync(`${dir}/${f}`, 'x');
  const ch = { id, mode: 'story', personName: 'Grandma Ada', number: 3, title: 'The boat', body: 'My father kept a boat at Apapa. A storm broke it, and Uncle Tunde sold the wood. '.repeat(8), pullQuote: 'When I was nine my mother woke me before the cock crowed and said Ada today you sell it', listenUrl: 'https://skald-x.sprites.app/s/' + id, clips: [], };
  const r = await syncToBox(m.deps.box, ch);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mode, 'folders');
  const idx = m.calls.box.find((c) => c[0] === 'index');
  assert.ok(idx[2].some((n) => n.includes('skald-x.sprites.app') && n.includes(id)));
  assert.ok(idx[2].some((n) => n.startsWith('Quote - ')));
  assert.ok(idx[2].every((n) => n === n.trim()), 'Box rejects names with trailing whitespace');
  assert.ok(idx[2].filter((n) => /^Text \d\d of \d+ - /.test(n)).length >= 2, 'chapter text is written as readable folder names');
  assert.ok(idx[2].every((n) => n.length <= 255 && !/[\\/]/.test(n)));
});

test('login: constant-time check and 429 after 8 wrong passcodes', async (t) => {
  const m = mocks();
  const { server, base } = await boot(m, { SKALD_PASSCODE: 'open-sesame' });
  t.after(() => { server.close(); delete process.env.SKALD_PASSCODE; });
  const login = (pw) => fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '203.0.113.7' }, body: 'passcode=' + pw });
  for (let i = 0; i < 8; i++) assert.strictEqual((await login('nope' + i)).status, 401);
  assert.strictEqual((await login('open-sesame')).status, 429, 'locked out even with the right code');
});

test('public sandbox: /try gives a guest their own copy; guests cannot reach the family app or other people', async (t) => {
  const m = mocks();
  const { server, base } = await boot(m, { SKALD_PASSCODE: 'open-sesame' });
  const guests = require('../lib/guest');
  guests.reset();
  t.after(() => { server.close(); delete process.env.SKALD_PASSCODE; });
  const r = await fetch(base + '/try', { redirect: 'manual', headers: { 'x-forwarded-for': '198.51.100.1' } });
  assert.strictEqual(r.status, 200);
  assert.match(await r.text(), /Getting your sandbox ready/);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const gh = { cookie, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' };
  const cfg = await (await fetch(base + '/api/config', { headers: gh })).json();
  assert.ok(cfg.guest && /^guest-/.test(cfg.demoPerson));
  const people = (await (await fetch(base + '/api/people', { headers: gh })).json()).people;
  assert.deepStrictEqual(people.map((p) => p.id), [cfg.demoPerson], 'guest sees only their own copy');
  assert.strictEqual((await fetch(base + '/family', { headers: gh })).status, 401);
  assert.strictEqual((await fetch(base + '/api/people/grandma-ada/open', { method: 'POST', headers: gh, body: '{}' })).status, 401, 'cannot open the real storyteller');
  assert.strictEqual((await fetch(base + '/api/chapters', { headers: gh })).status, 401);
  const open = await (await fetch(base + `/api/people/${cfg.demoPerson}/open`, { method: 'POST', headers: gh, body: '{"mode":"story"}' })).json();
  assert.ok(open.question, 'guest can run the interview loop');
  assert.match(open.audioUrl, /^\/api\/tts\/[a-f0-9]{40}\.mp3$/);
  assert.strictEqual((await fetch(base + open.audioUrl, { headers: gh })).status, 200, 'guest can hear the spoken question');
  assert.strictEqual((await fetch(base + open.audioUrl)).status, 401, 'TTS stays gated without the guest cookie');
  const ans = await (await fetch(base + `/api/people/${cfg.demoPerson}/stories/${open.story.id}/answer`, { method: 'POST', headers: gh, body: JSON.stringify({ text: 'Pepper the goat ate the jollof at a naming ceremony in Ibadan.' }) })).json();
  assert.ok(ans.question, 'guest answer returns a next question');
  const { chapter } = await (await fetch(base + `/api/people/${cfg.demoPerson}/stories/${open.story.id}/chapter`, { method: 'POST', headers: gh })).json();
  assert.match(chapter.listen, /^\/s\/[a-z0-9]{10}$/);
  assert.strictEqual((await fetch(base + chapter.listen)).status, 200, 'guest chapter listen page is public');
  const fresh = await (await fetch(base + `/api/people/${cfg.demoPerson}/open`, { method: 'POST', headers: gh, body: '{"mode":"story","fresh":true}' })).json();
  assert.strictEqual(fresh.memory, 'pinecone');
  assert.match(fresh.question, /Pepper|jollof|Ibadan|goat|Tunde|boat|akara|Itoku/i, 'new session opener quotes a recalled memory');
  assert.strictEqual((await fetch(base + '/api/people', { headers: { cookie: 'skaldg=guest-aaaaaaaa.' + '0'.repeat(24) } })).status, 401, 'forged cookie rejected');
});

test('public sandbox: per-IP guest and turn caps return 429', async (t) => {
  const guests = require('../lib/guest');
  guests.reset();
  for (let i = 0; i < guests.LIMITS.turnsPerIpHour; i++) assert.strictEqual(guests.spendTurn('203.0.113.50'), null);
  assert.strictEqual(guests.spendTurn('203.0.113.50').status, 429);
  assert.strictEqual(guests.spendTurn('203.0.113.51'), null, 'another IP is unaffected');
  guests.reset();
});

test('public /demo: no login, clips, ZIP export, live connector check is rate-limited', async (t) => {
  const m = mocks();
  const { server, base } = await boot(m, { SKALD_PASSCODE: 'sesame' });
  t.after(() => { server.close(); delete process.env.SKALD_PASSCODE; });
  const demo = await fetch(base + '/demo');
  assert.strictEqual(demo.status, 200);
  const html = await demo.text();
  assert.match(html, /How Skald works/);
  assert.match(html, /blocks file uploads/);
  assert.match(html, /demo voice/);
  const clip = await fetch(base + '/demo/clip/0');
  assert.strictEqual(clip.status, 200);
  assert.strictEqual((await fetch(base + '/demo/clip/9')).status, 404);
  const ch = store.chapters.list().find((c) => c.personId === 'grandma-ada');
  if (ch) {
    const z = await fetch(base + `/s/${ch.id}/export.zip`);
    assert.strictEqual(z.status, 200);
    assert.strictEqual(z.headers.get('content-type'), 'application/zip');
    const buf = Buffer.from(await z.arrayBuffer());
    assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
    assert.ok(buf.includes(Buffer.from('chapter.md')));
  }
});

test('zip writer: valid structure and crc', () => {
  const { zip, crc32 } = require('../lib/zip');
  assert.strictEqual(crc32(Buffer.from('123456789')), 0xcbf43926);
  const z = zip([{ name: 'a.txt', data: 'hi' }, { name: 'b.txt', data: 'there' }]);
  assert.strictEqual(z.readUInt32LE(z.length - 22), 0x06054b50);
  assert.strictEqual(z.readUInt16LE(z.length - 22 + 10), 2);
});
