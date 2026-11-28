// Run before anything else loads lib/memory: the embedding cache cap is read at load time.
process.env.SKALD_EMB_CACHE_MAX = '4';
const { mocks, res } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const store = require('../lib/store');
// A guest namespace left behind by an expired sandbox, present before memory is first used in this process.
store.writeJSON(store.p('memory.json'), { 'guest-gone': [{ id: 'x', local: {}, metadata: { person: 'guest-gone', text: 'old' } }], keeper: [{ id: 'y', local: {}, metadata: { person: 'p', text: 'k' } }] });
const iv = require('../lib/interview');
const clients = require('../lib/clients');
const { createMemory, flushAll } = require('../lib/memory');
const { createSkald } = require('../lib/skald');
const { seedPerson } = require('../scripts/seed-data');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const story = (text) => ({ id: 's1', mode: 'story', title: '', answers: [{ question: 'q', text }], map: { gaps: [] } });
const ANSWER = 'We held the naming ceremony in Ibadan and my mother cooked the party jollof.';

// ---------- Ollama client ----------
function streamResponse(lines, { gapMs = 40 } = {}) {
  const enc = new TextEncoder();
  const state = { emitted: 0, aborted: false, signal: null };
  const body = new ReadableStream({
    async start(c) {
      for (const l of lines) {
        if (state.aborted) return c.close();
        await sleep(gapMs); if (state.aborted) return;
        try { c.enqueue(enc.encode(JSON.stringify(l) + '\n')); state.emitted++; } catch { return; }
      }
      try { c.close(); } catch {}
    },
  });
  return { state, response: new Response(body, { headers: { 'content-type': 'application/x-ndjson' } }) };
}
const tok = (t, done = false) => ({ message: { content: t }, done, ...(done ? { load_duration: 0, eval_count: 40 } : {}) });
const deadCloud = async () => { throw Object.assign(new Error('ollama: HTTP 402'), { status: 402 }); };

test('every Ollama call asks to stay loaded for 5 minutes (so it unloads before the Sprite sleeps); local calls pin num_ctx 1024 and cap tokens', async () => {
  const bodies = [];
  const cloud = async (c, p, o) => { bodies.push(JSON.parse(o.body)); return res({ message: { content: '{"a":1}' } }); };
  await clients.ollama(cloud).chat([{ role: 'user', content: 'x' }], { json: true });
  const local = [];
  const fetchImpl = async (u, o) => { local.push(JSON.parse(o.body)); return res({ message: { content: '{"a":1}' } }); };
  await clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://x' }).chat([{ role: 'user', content: 'x' }], { json: true, maxTokens: 80 });
  assert.strictEqual(bodies[0].keep_alive, '5m', 'cloud call');
  assert.strictEqual(local[0].keep_alive, '5m', 'local call');
  assert.strictEqual(local[0].options.num_ctx, 1024);
  assert.strictEqual(local[0].options.num_predict, 80);
  assert.strictEqual(bodies[0].options.num_ctx, undefined, 'cloud models manage their own context');
});

test('warm-up: a tiny generate with the same num_ctx and keep_alive; throttled to once a minute', async () => {
  const seen = [];
  const fetchImpl = async (u, o) => { seen.push({ u, b: JSON.parse(o.body) }); return res({ done: true }); };
  const llm = clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://ollama:11434' });
  assert.strictEqual(await llm.warm({ force: true }), true);
  assert.strictEqual(await llm.warm(), false, 'second warm-up inside a minute is skipped');
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].u, 'http://ollama:11434/api/generate');
  assert.deepStrictEqual({ m: seen[0].b.model, k: seen[0].b.keep_alive, c: seen[0].b.options.num_ctx, n: seen[0].b.options.num_predict, s: seen[0].b.stream }, { m: 'llama3.2:3b', k: '5m', c: 1024, n: 1, s: false });
  assert.strictEqual(await clients.ollama(deadCloud, { fetchImpl: async () => { throw new Error('down'); }, localUrl: 'http://x' }).warm({ force: true }), false, 'a dead model never throws');
});

test('streaming: stops generating as soon as next_question is complete', async () => {
  const s = streamResponse([tok('{"next_'), tok('question":"What was life like in '), tok('Ibadan?"'), tok(',"title":"Naming day"'), tok(',"who":["Ada"]'), tok('}', true)], { gapMs: 60 });
  const bodies = [];
  const fetchImpl = async (u, o) => { bodies.push(JSON.parse(o.body)); o.signal.addEventListener('abort', () => { s.state.aborted = true; }); return s.response; };
  const t0 = Date.now();
  const out = await clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://x' }).chat([{ role: 'user', content: 'x' }], { json: true, schema: iv.SCHEMAS.story, maxTokens: 80, timeoutMs: 4000, earlyKey: 'next_question' });
  assert.deepStrictEqual(JSON.parse(out), { next_question: 'What was life like in Ibadan?' });
  assert.strictEqual(bodies[0].stream, true);
  assert.ok(Date.now() - t0 < 400, 'did not wait for the rest of the reply');
  assert.strictEqual(s.state.aborted, true, 'the request was cancelled so the model is free for the next turn');
  assert.ok(s.state.emitted <= 4);
});

test('streaming: a plain single-JSON reply (older server or mock) still works', async () => {
  const fetchImpl = async () => res({ message: { content: '{"next_question":"Where was the jetty?","title":"T"}' }, done: true });
  const out = await clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://x' }).chat([{ role: 'user', content: 'x' }], { json: true, earlyKey: 'next_question', timeoutMs: 3000 });
  assert.strictEqual(JSON.parse(out).next_question, 'Where was the jetty?');
});

test('one budget covers cloud and local: a hung cloud call plus a slow model still ends on time', async () => {
  process.env.SKALD_OLLAMA_CLOUD = 'on';
  const hung = (c, p, o) => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('ollama: unreachable (TimeoutError)'), { connector: 'ollama' })), o.timeout));
  const fetchImpl = (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const t0 = Date.now();
  await assert.rejects(clients.ollama(hung, { fetchImpl, localUrl: 'http://x' }).chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 1800 }), /ollama/);
  assert.ok(Date.now() - t0 < 2300, `took ${Date.now() - t0} ms for a 1800 ms budget`);
  delete process.env.SKALD_OLLAMA_CLOUD;
});

// ---------- the turn budget ----------
test('a model that never answers: the turn returns at the budget with an answer-aware follow-up, one call, no retry', async () => {
  let calls = 0;
  const llm = { chat: () => { calls++; return new Promise(() => {}); } }; // ignores timeoutMs on purpose
  const warns = [];
  const t0 = Date.now();
  const r = await iv.updateStory(llm, seedPerson(), story(ANSWER), [], (e) => warns.push(e.message), { budgetMs: 400 }); // floor: 1.5 s
  assert.ok(Date.now() - t0 < 2300, `waited ${Date.now() - t0} ms past a 1.5 s budget`);
  assert.strictEqual(calls, 1, 'never chains a retry after a timeout');
  assert.strictEqual(r.source, 'local');
  assert.match(warns[0], /time budget/);
  assert.match(r.question, /Ibadan|your mother|party jollof|naming ceremony/);
  assert.doesNotMatch(r.question, /(?:end|like) with Ibadan|What was Ibadan/);
});

test('the prompt carries the last two turns and one remembered detail, not the whole history', async () => {
  const st = { id: 's', mode: 'story', title: 'T', map: {}, answers: [1, 2, 3, 4].map((n) => ({ question: `Question number ${n}?`, text: `Answer number ${n} about Uncle Tunde.` })) };
  let prompt = '';
  const recalled = [{ storyId: 'other', title: 'Market day', text: 'I sold akara at Itoku market when I was nine years old.' }, { storyId: 'other2', title: 'Second', text: 'SECOND MEMORY' }];
  await iv.updateStory({ chat: async (m) => { prompt = m[1].content; return '{"next_question":"What did Tunde teach you?"}'; } }, seedPerson(), st, recalled, () => {});
  assert.match(prompt, /Question number 3\?/); assert.match(prompt, /Answer number 4/);
  assert.doesNotMatch(prompt, /Question number 2\?|Question number 1\?/);
  assert.match(prompt, /Market day/); assert.doesNotMatch(prompt, /SECOND MEMORY/);
  assert.ok(prompt.length < 1100, 'prompt is ' + prompt.length + ' chars');
});

test('a reply cut off after next_question still updates the story map from her own words', async () => {
  const st = story('Every Saturday in 1962 Uncle Tunde took us fishing on the Lagos lagoon and he sang the whole time.');
  const r = await iv.updateStory({ chat: async () => '{"next_question":"What happened to his boat in the end?"}' }, seedPerson(), st, [], () => {});
  assert.strictEqual(r.source, 'ollama');
  assert.strictEqual(r.question, 'What happened to his boat in the end?');
  assert.strictEqual(r.map.when, '1962');
  assert.ok(r.map.who.includes('Uncle Tunde'));
  assert.ok(r.map.gaps.some((g) => g.field === 'ending'));
  assert.ok(!r.map.gaps.some((g) => g.field === 'when'), 'the "when" gap ticks off');
});

// ---------- /answer does not wait for TTS, Pinecone or the disk ----------
test('open and answer both return before slow TTS finishes; audio is served once it is ready', async () => {
  const m = mocks();
  const speak = m.deps.deepgram.speak;
  m.deps.deepgram.speak = async (t) => { await sleep(1500); return speak(t); };
  m.deps.ollama = { chat: async () => '{"next_question":"Who cooked it with you?"}' };
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  let t0 = Date.now();
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  assert.ok(Date.now() - t0 < 1200, `open took ${Date.now() - t0} ms; TTS must not block it`);
  t0 = Date.now();
  const a = await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
  assert.ok(Date.now() - t0 < 1200, `answer took ${Date.now() - t0} ms`);
  assert.match(a.audioUrl, /^\/api\/tts\/[a-f0-9]{40}\.mp3$/);
  assert.ok(await sk.ttsFile(a.audioUrl.split('/').pop()));
});

// ---------- timing logs ----------
test('SKALD_DEBUG_TIMING logs one line per answer with stage times, and never the answer text', async () => {
  const m = mocks();
  m.deps.ollama = { chat: async () => { await sleep(120); return '{"next_question":"Who else came to the naming ceremony?"}'; } };
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  const lines = []; const orig = console.log; console.log = (...a) => lines.push(a.join(' '));
  try {
    delete process.env.SKALD_DEBUG_TIMING;
    await sk.answer('grandma-ada', o.story.id, { text: 'First answer is quiet, with no logging at all.' });
    assert.strictEqual(lines.length, 0, 'silent unless asked');
    process.env.SKALD_DEBUG_TIMING = '1';
    await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
    await sleep(50);
  } finally { console.log = orig; delete process.env.SKALD_DEBUG_TIMING; }
  const line = lines.find((l) => /\[timing\] answer grandma-ada total=\d+ms/.test(l));
  assert.ok(line, lines.join('\n'));
  for (const stage of ['input', 'recall', 'model', 'save', 'tts_start']) assert.match(line, new RegExp(`${stage}=\\d+`), stage);
  assert.match(line, /model=1\d\d\b/, 'the model stage reflects the 120 ms call');
  assert.ok(!lines.join('\n').includes('naming ceremony in Ibadan'), 'no answer text in logs');
  assert.ok(lines.some((l) => /bg upsert done \d+ms/.test(l)), 'background upsert is logged when it finishes');
});

// ---------- memory persistence ----------
test('memory files: loaded once, written compactly off the hot path, capped, and expired guests dropped', async () => {
  const pc = mocks().deps.pinecone;
  const embed = pc.embed;
  let embeds = 0;
  pc.embed = async (ts, kind) => { embeds++; return (await embed(ts, kind)).map((v) => v.map((x) => x + 0.123456789)); };
  const mem = createMemory(pc);
  const person = { id: 'p', name: 'P', family: 'keeper', stories: [], sessions: [] };
  const st = { id: 's', mode: 'story', title: 'T', map: {}, answers: [] };
  const t0 = Date.now();
  for (let i = 0; i < 8; i++) await mem.remember(person, st, { id: 'a' + i, at: new Date().toISOString(), text: 'Distinct answer number ' + i });
  await mem.recall(person, 'Distinct answer number 3', 3);
  await mem.recall(person, 'Distinct answer number 3', 3);
  assert.ok(Date.now() - t0 < 1500);
  assert.ok(!fs.readFileSync(store.p('memory.json'), 'utf8').includes('Distinct answer number 7'), 'remember did not rewrite memory.json synchronously');
  flushAll();
  const memFile = fs.readFileSync(store.p('memory.json'), 'utf8');
  const cacheFile = fs.readFileSync(store.p('embcache.json'), 'utf8');
  assert.ok(!/\n\s/.test(memFile) && !/\n\s/.test(cacheFile), 'compact JSON, not one number per line');
  const mj = JSON.parse(memFile);
  assert.ok(mj.keeper.some((e) => e.id === 'a7'));
  assert.ok(!('guest-gone' in mj), 'an expired guest namespace is dropped');
  assert.ok(Object.keys(JSON.parse(cacheFile)).length <= 4, 'embedding cache is capped');
  assert.ok(embeds >= 8);
  const n = embeds; await mem.recall(person, 'Distinct answer number 3', 3);
  assert.strictEqual(embeds, n, 'a repeated query is served from the cache');
});

test('chapter writing has a budget too: a model that hangs falls back to her own words on time', async () => {
  process.env.SKALD_CHAPTER_MODEL_MS = '400';
  const warns = [];
  const t0 = Date.now();
  const ch = await iv.writeChapter({ chat: () => new Promise(() => {}) }, seedPerson(), seedPerson().stories[0], (e) => warns.push(e.message));
  delete process.env.SKALD_CHAPTER_MODEL_MS;
  assert.ok(Date.now() - t0 < 2300, `took ${Date.now() - t0} ms`); // 400 ms is clamped up to the 1.5 s floor
  assert.strictEqual(ch.source, 'local');
  assert.match(warns[0], /time budget/);
  assert.match(ch.body, /akara/);
});
