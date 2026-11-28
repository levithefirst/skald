const { mocks, res } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const store = require('../lib/store');
const iv = require('../lib/interview');
const clients = require('../lib/clients');
const guests = require('../lib/guest');
const chapters = require('../lib/chapters');
const { createMemory } = require('../lib/memory');
const { createSkald } = require('../lib/skald');
const { createServer } = require('../server');
const { seedPerson } = require('../scripts/seed-data');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CANNED = ['How did it end?', 'Who else was there with you?', 'Where were you when this happened?', 'Tell me more about that.', 'Is there anything else you remember about that?', 'About what year was this, or how old were you?'];
const ANSWER = 'In the end a storm in 1967 broke it against the jetty. Uncle Tunde cried, then he sold the wood and bought my first sewing machine.';
const newStory = () => ({ id: 's1', mode: 'story', title: '', answers: [{ question: 'q', text: ANSWER }], map: { gaps: [] } });
const scripted = (replies) => { const calls = []; return { calls, chat: async (m, o) => { calls.push({ m, o }); const r = replies[Math.min(calls.length - 1, replies.length - 1)]; if (r instanceof Error) throw r; return r; } }; };

// ---------- 1. story model returns junk ----------
test('prompt is short, strict, has one example, and asks for a JSON schema', async () => {
  const llm = scripted(['{"next_question":"What happened to the jetty?"}']);
  await iv.updateStory(llm, seedPerson(), newStory(), []);
  const { m, o } = llm.calls[0];
  assert.ok(o.json && o.schema && o.schema.properties.next_question, 'schema passed as format');
  assert.ok(o.maxTokens <= 80);
  assert.ok(m[1].content.length < 1100, 'prompt stays small for a CPU model: ' + m[1].content.length);
  assert.strictEqual((m[1].content.match(/Example:/g) || []).length, 1);
});

test('junk reply is retried once with a one-field prompt before falling back', async () => {
  const llm = scripted(['Sure, here you go! not json at all', '{"next_question":"What happened to the jetty?"}']);
  const warns = [];
  const r = await iv.updateStory(llm, seedPerson(), newStory(), [], (e) => warns.push(e));
  assert.strictEqual(llm.calls.length, 2);
  assert.notStrictEqual(llm.calls[0].m[1].content, llm.calls[1].m[1].content, 'retry uses the stricter tiny prompt');
  assert.strictEqual(r.source, 'ollama');
  assert.strictEqual(r.question, 'What happened to the jetty?');
  assert.strictEqual(warns.length, 0, 'a recovered retry is not reported as an outage');
});

test('extra text around the JSON is tolerated; a cut-off object is repaired', async () => {
  const wrapped = scripted(['Here is the map:\n```json\n{"title":"The jetty","next_question":"Where was the jetty?"}\n``` hope that helps']);
  const r1 = await iv.updateStory(wrapped, seedPerson(), newStory(), []);
  assert.strictEqual(wrapped.calls.length, 1);
  assert.strictEqual(r1.question, 'Where was the jetty?');
  const cut = scripted(['{"title":"Uncle Tunde\'s boat","who":["Uncle Tunde"],"where":"Lagos lag']);
  const r2 = await iv.updateStory(cut, seedPerson(), newStory(), []);
  assert.strictEqual(cut.calls.length, 1);
  assert.strictEqual(r2.source, 'ollama');
  assert.ok(r2.map.who.includes('Uncle Tunde'));
  assert.match(r2.question, /Uncle Tunde/, 'no next_question in the cut-off reply: follow-up still uses her words');
  assert.deepStrictEqual(iv.parseJSON('{"a":"x","b":['), { a: 'x', b: [] });
  assert.strictEqual(iv.parseJSON('{"broken": '), null);
});

test('after two junk replies the follow-up comes from her last answer, never a canned question', async () => {
  const llm = scripted(['junk one', 'junk two']);
  const warns = [];
  const r = await iv.updateStory(llm, seedPerson(), newStory(), [], (e) => warns.push(e.message));
  assert.strictEqual(r.source, 'local');
  assert.match(warns[0], /junk/);
  assert.match(r.question, /Uncle Tunde|jetty|storm|wood/, 'mentions a name, place or object from the answer: ' + r.question);
  assert.ok(!CANNED.includes(r.question));
});

test('a model that is down or too slow is not retried and still gets an answer-aware follow-up', async () => {
  const llm = scripted([Object.assign(new Error('ollama: the Sprite model was slow'), { connector: 'ollama' })]);
  const r = await iv.updateStory(llm, seedPerson(), newStory(), [], () => {});
  assert.strictEqual(llm.calls.length, 1);
  assert.match(r.question, /Uncle Tunde|jetty|storm|wood/);
});

test('follow-ups name a person, place or thing for story and recipe gaps', () => {
  assert.strictEqual(iv.pickAnchor('My Uncle Tunde had a boat.'), 'Uncle Tunde');
  assert.strictEqual(iv.pickAnchor('It broke against the jetty.'), 'the jetty');
  const rec = { id: 'r', mode: 'recipe', title: 'Party jollof', answers: [{ text: 'I fry the base for forty minutes.' }] };
  assert.match(iv.followUpQuestion(rec, { gaps: [{ field: 'doneness' }] }), /Party jollof/);
  assert.strictEqual(iv.followUpQuestion({ id: 'x', mode: 'story', answers: [{ text: 'Yes.' }] }, { gaps: [{ field: 'ending' }] }), 'What happened after that?', 'nothing to anchor on: the event question');
});

test('ollama client: schema goes in `format`, older servers fall back to plain json, per-turn timeout', async () => {
  const bodies = [];
  const call = async () => { throw Object.assign(new Error('ollama: HTTP 402'), { status: 402 }); };
  const fetchImpl = async (url, opts) => { bodies.push(JSON.parse(opts.body)); return bodies.length === 1 ? new Response('bad', { status: 400 }) : res({ message: { content: '{"a":1}' } }); };
  const schema = iv.SCHEMAS.tiny;
  const out = await clients.ollama(call, { fetchImpl, localUrl: 'http://x' }).chat([{ role: 'user', content: 'x' }], { schema, json: true, maxTokens: 5000, timeoutMs: 3000 });
  assert.strictEqual(out, '{"a":1}');
  assert.deepStrictEqual(bodies[0].format, schema);
  assert.strictEqual(bodies[1].format, 'json');
  assert.ok(bodies[0].options.num_predict <= 160);
});

// ---------- helpers for guest + Pinecone tests ----------
// Eventually consistent Pinecone: the newest guest answer is invisible for the first `lag` queries, and three seeded
// memories outscore it, so only "prefer the guest's newest answer" can pick it.
function pcMock({ lag = 0, never = false, upsertDelay = 0 } = {}) {
  const items = []; let q = 0; const log = { upserts: [], queries: [] };
  return {
    log,
    async embed(texts) { return texts.map((t) => Array.from({ length: 4 }, (_, i) => t.length % (i + 3))); },
    async upsert(ns, vs) { if (upsertDelay) await sleep(upsertDelay); for (const v of vs) { const i = items.findIndex((x) => x.id === v.id && x.ns === ns); if (i >= 0) items.splice(i, 1); items.push({ ns, ...v, at: q }); log.upserts.push({ ns, id: v.id, metadata: v.metadata }); } },
    async query(ns, vec, { topK }) {
      q++; log.queries.push(ns);
      return items.filter((x) => x.ns === ns && !(x.metadata.origin === 'guest' && (never || q - x.at <= lag)))
        .map((x) => ({ id: x.id, score: x.metadata.origin === 'guest' ? 0.9 : /-[123]$/.test(x.id) ? 0.95 : 0.3, metadata: x.metadata }))
        .sort((a, b) => b.score - a.score).slice(0, topK);
    },
    async deleteNamespace() {},
  };
}
async function guestWorld(pcOpts, extra = {}) {
  const m = mocks();
  const pc = pcMock(pcOpts);
  const llm = extra.ollama || { chat: async () => '{"next_question":"What did the honey taste like?"}' };
  const deps = { ...m.deps, pinecone: pc, ollama: llm, ...(extra.deps || {}) };
  const { person } = await guests.createGuest('10.0.0.' + Math.floor(Math.random() * 250), null);
  const seed = createMemory(pc);
  for (const s of person.stories) for (const a of s.answers) await seed.remember(person, s, a);
  return { skald: createSkald(deps), person, pc, m };
}
const GUEST_TEXT = 'My father kept bees behind the mosque in Ilorin and sold the honey every Christmas.';

// ---------- 2. guest recall ----------
test('guest: a new session opens by recalling THAT answer from the guest namespace, not seed data', async () => {
  const { skald, person, pc } = await guestWorld({ lag: 2 });
  const o = await skald.open(person.id, 'story', { fresh: true });
  const ans = await skald.answer(person.id, o.story.id, { text: GUEST_TEXT });
  assert.ok(!ans.warnings.some((w) => w.connector === 'ollama' || w.connector === 'pinecone'));
  const again = await skald.open(person.id, 'story', { fresh: true });
  assert.match(again.question, /My father kept bees behind the mosque/);
  assert.doesNotMatch(again.question, /Tunde|akara|jollof/);
  assert.strictEqual(again.memory, 'pinecone', 'label stays "recalled from Pinecone" when Pinecone really returned it');
  assert.strictEqual(again.recalled[0].text.startsWith('My father kept bees'), true);
  const up = pc.log.upserts.filter((u) => u.metadata.origin === 'guest').pop();
  assert.strictEqual(up.ns, person.id, 'namespace is keyed by the guest session');
  assert.ok(up.metadata.ts > Date.now() - 60000 && typeof up.metadata.ts === 'number', 'upserted with a timestamp');
  assert.match(String(up.metadata.sessionDate), /^\d{4}-\d\d-\d\d$/);
  assert.match(again.question, /^Earlier today/, 'same-day recall is not "yesterday"');
});

test('guest: if Pinecone has not caught up, open still uses the guest answer and says it came from local notes', async () => {
  const { skald, person } = await guestWorld({ never: true });
  const o = await skald.open(person.id, 'story', { fresh: true });
  await skald.answer(person.id, o.story.id, { text: GUEST_TEXT });
  const again = await skald.open(person.id, 'story', { fresh: true });
  assert.match(again.question, /My father kept bees/);
  assert.strictEqual(again.memory, 'local', 'never claims Pinecone returned something it did not');
});

// ---------- 4. speed: the answer request does not wait for Pinecone or TTS ----------
test('answer returns once the model replies; upsert and TTS finish in the background, and the next open waits for them', async () => {
  const slow = { upsertDelay: 2500 };
  const { skald, person, pc, m } = await guestWorld(slow, { deps: {} });
  const speak = m.deps.deepgram.speak;
  let spoken = 0;
  m.deps.deepgram.speak = async (t) => { await sleep(1200); spoken++; return speak(t); };
  const sk = createSkald({ ...m.deps, pinecone: pc, ollama: { chat: async () => '{"next_question":"And what did the bees sound like?"}' } });
  const o = await sk.open(person.id, 'story', { fresh: true });
  const spokenBefore = spoken;
  const t0 = Date.now();
  const ans = await sk.answer(person.id, o.story.id, { text: GUEST_TEXT });
  const took = Date.now() - t0;
  assert.ok(took < 1800, `answer took ${took} ms, it must not wait for the 2.5 s upsert or 1.2 s TTS`);
  assert.strictEqual(ans.question, 'And what did the bees sound like?');
  assert.match(ans.audioUrl, /^\/api\/tts\/[a-f0-9]{40}\.mp3$/);
  assert.strictEqual(pc.log.upserts.filter((u) => u.metadata.origin === 'guest').length, 0, 'upsert still in flight');
  const file = await sk.ttsFile(ans.audioUrl.split('/').pop()); // the audio route waits for synthesis
  assert.ok(file && fs.existsSync(file) && spoken === spokenBefore + 1, 'audio exists once synthesis finished');
  const again = await sk.open(person.id, 'story', { fresh: true }); // flushes the pending upsert first
  assert.ok(pc.log.upserts.some((u) => u.metadata.origin === 'guest' && u.id.startsWith(person.id)));
  assert.match(again.question, /My father kept bees/);
  assert.strictEqual(again.memory, 'pinecone');
});

test('chapter: returns right after the files exist; Box filing finishes in the background', async () => {
  const m = mocks();
  const person = seedPerson(); store.people.save(person);
  m.deps.box.ensurePath = async (parts) => { await sleep(700); return 'f123'; };
  const sk = createSkald(m.deps);
  const t0 = Date.now();
  const r = await sk.makeChapter('grandma-ada', 'seedboat', { background: true });
  assert.ok(Date.now() - t0 < 500, 'did not wait for Box');
  assert.deepStrictEqual(r.chapter.box, { pending: true });
  assert.match(r.chapter.listen, /^\/s\/[a-z0-9]{10}$/);
  assert.strictEqual(sk.chapterStatus(r.chapter.id).chapter.box.pending, true);
  for (let i = 0; i < 40 && sk.chapterStatus(r.chapter.id).chapter.box?.pending; i++) await sleep(100);
  const done = sk.chapterStatus(r.chapter.id).chapter;
  assert.strictEqual(done.box.ok, true);
});

test('sandbox guests never see a Box status and are never filed in Box', async () => {
  const { skald, person, m } = await guestWorld({});
  const o = await skald.open(person.id, 'story', { fresh: true });
  await skald.answer(person.id, o.story.id, { text: GUEST_TEXT });
  const r = await skald.makeChapter(person.id, o.story.id, { background: true });
  assert.strictEqual(r.chapter.box, null);
  assert.strictEqual(m.calls.box.length, 0);
});

// ---------- 3. public chapter polish ----------
test('placeholders become a soft "Still to ask" line (or vanish) in every rendered form', () => {
  const body = 'I sold akara.\n\n[ask Grandma]: how it ended\n\nWe lived near [ask Grandma: which road] the market.\n\n[ask Grandma]';
  const html = chapters.mdToHtml(body);
  assert.doesNotMatch(html, /ask Grandma|\[|\]/);
  assert.match(html, /<p class="still">Still to ask: how it ended\.<\/p>/);
  assert.match(html, /We lived near the market\./);
  assert.strictEqual((html.match(/<p/g) || []).length, 3, 'a bare marker with no label is dropped');
  assert.doesNotMatch(chapters.softMarkdown(body), /ask Grandma/);
  assert.strictEqual(chapters.softAsk('[ask Grandma]'), 'still to ask');
  assert.strictEqual(chapters.softAsk('1 handful [ask Grandma]'), '1 handful (still to ask)');
  assert.strictEqual(chapters.softAsk('4 cups'), '4 cups');
  assert.ok(chapters.textChunks('Ended [ask Grandma]: how')[0].startsWith('Ended Still to ask'));
});

test('public pages, printable page and ZIP show no raw [ask Grandma]; the raw chapter data keeps the marker', async (t) => {
  const m = mocks();
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const server = createServer(sk);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const story = (await sk.makeChapter('grandma-ada', 'seedboat')).chapter;
  const recipe = (await sk.makeChapter('grandma-ada', 'seedjlf1')).chapter;
  assert.match(store.chapters.get(story.id).body, /\[ask Grandma\]: how it ended/, 'stored text keeps the marker for the family');
  for (const c of [story, recipe]) {
    for (const route of ['', '/page']) {
      const html = await fetch(base + c.listen + route).then((r) => r.text());
      assert.doesNotMatch(html, /\[ask Grandma|ask Grandma\]/, c.listen + route);
      assert.doesNotMatch(html, /Box is not connected/i);
    }
    const zip = Buffer.from(await (await fetch(base + c.listen + '/export.zip')).arrayBuffer());
    assert.ok(!zip.includes('[ask Grandma'), 'ZIP chapter.md and chapter.html are softened too');
  }
  assert.match(await fetch(base + story.listen).then((r) => r.text()), /Still to ask: how it ended\./);
  assert.match(await fetch(base + recipe.listen).then((r) => r.text()), /still to ask/);
});

test('GET /api/chapters/<id> reports Box status and the TTS route 404s cleanly when synthesis failed', async (t) => {
  const m = mocks();
  m.deps.deepgram.speak = async () => { throw Object.assign(new Error('deepgram: HTTP 500'), { connector: 'deepgram' }); };
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const server = createServer(sk);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }).then((r) => r.json());
  const o = await post('/api/people/grandma-ada/open', { fresh: true });
  const a = await post(`/api/people/grandma-ada/stories/${o.story.id}/answer`, { text: ANSWER });
  assert.strictEqual((await fetch(base + a.audioUrl)).status, 404);
  const { chapter } = await post('/api/people/grandma-ada/stories/seedboat/chapter', { background: true });
  for (let i = 0; i < 30; i++) { const s = await fetch(base + '/api/chapters/' + chapter.id).then((r) => r.json()); if (!s.chapter.box.pending) { assert.strictEqual(s.chapter.box.ok, true); return; } await sleep(100); }
  assert.fail('Box status never settled');
});
