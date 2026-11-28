// A live run wedged: "ollama local timed out after -3273ms" (the wall clock stepped back) and an answer hung 45 s+.
// Budgets are now monotonic, clamped, and every handler has a watchdog.
const { mocks } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const store = require('../lib/store');
const iv = require('../lib/interview');
const clients = require('../lib/clients');
const { clampBudget } = require('../lib/budget');
const { createSkald } = require('../lib/skald');
const { seedPerson } = require('../scripts/seed-data');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ANSWER = 'We held the naming ceremony in Ibadan and my mother cooked the party jollof.';
const deadCloud = async () => { throw Object.assign(new Error('ollama: HTTP 402'), { status: 402 }); };
const story = () => ({ id: 's1', mode: 'story', title: '', answers: [{ question: 'q', text: ANSWER }], map: { gaps: [] } });
const hangs = () => ({ calls: [], chat(m, o) { this.calls.push(o); return new Promise(() => {}); } });

// These tests assert that nothing stays open, so background warm-up (tested in regress.test.js) is off.
process.env.SKALD_LOCAL_WARM = '0';

// A fake Ollama on a real socket. mode: 'stuck' never replies; 'serial' queues requests like a single runner, where
// the first request never replies and only frees the runner when its client hangs up; later ones answer at once.
function fakeOllama(mode) {
  const st = { n: 0, closed: 0, open: 0 };
  let chain = Promise.resolve();
  const server = http.createServer((req, res) => {
    const my = req.url === '/api/chat' ? ++st.n : 0; st.open++;
    res.on('close', () => { st.closed++; st.open--; });
    req.on('data', () => {});
    req.on('end', () => {
      if (mode === 'stuck') return;
      if (!my) { res.end('{}'); return; } // /api/ps and friends answer at once; only chat queues
      chain = chain.then(() => new Promise((done) => {
        res.on('close', done);
        if (my === 1) return; // never replies; released when the client aborts
        if (res.destroyed) return done();
        res.end(JSON.stringify({ message: { content: '{"next_question":"Who rocked the boat with you?"}' }, done: true }) + '\n'); done();
      }));
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ st, url: 'http://127.0.0.1:' + server.address().port, close: () => { server.closeAllConnections?.(); server.close(); } })));
}

test('clampBudget: negative, zero, NaN, undefined and huge values all land in [floor, ceiling]', () => {
  assert.strictEqual(clampBudget(-3273, { max: 6000 }), 1500);
  assert.strictEqual(clampBudget(0, { max: 6000 }), 1500);
  assert.strictEqual(clampBudget(400, { max: 6000 }), 1500);
  assert.strictEqual(clampBudget(NaN, { max: 6000, dflt: 4500 }), 4500);
  assert.strictEqual(clampBudget(undefined, { max: 6000, dflt: 4500 }), 4500);
  assert.strictEqual(clampBudget('abc', { max: 9000 }), 9000);
  assert.strictEqual(clampBudget(1e9, { max: 6000 }), 6000);
  assert.strictEqual(clampBudget(Infinity, { max: 9000 }), 9000);
  assert.strictEqual(clampBudget(3000, { max: 6000 }), 3000);
});

test('a negative or zero turn budget is clamped to 1.5 s: the hung model is abandoned, not waited for', async () => {
  for (const b of [-3273, 0]) {
    const llm = hangs(); const t0 = Date.now();
    const r = await iv.updateStory(llm, seedPerson(), story(), [], () => {}, { budgetMs: b });
    assert.ok(Date.now() - t0 < 2500, `budget ${b}: took ${Date.now() - t0} ms`);
    assert.ok(llm.calls[0].timeoutMs >= 1400, 'the budget handed to the model is the clamped 1.5 s, never negative: ' + llm.calls[0].timeoutMs);
    assert.strictEqual(r.source, 'local');
    assert.match(r.question, /Ibadan|your mother|party jollof|naming ceremony/);
  }
});

test('budgets handed to the model never exceed the ceilings (turn 6 s, chapter 9 s)', async () => {
  const llm = { calls: [], chat(m, o) { this.calls.push(o.timeoutMs); return Promise.resolve('{"next_question":"Who was there with you?"}'); } };
  await iv.updateStory(llm, seedPerson(), story(), [], () => {}, { budgetMs: 1e9 });
  assert.ok(llm.calls[0] <= 6000, 'turn ceiling: ' + llm.calls[0]);
  process.env.SKALD_CHAPTER_MODEL_MS = '1e9';
  const ch = { calls: [], chat(m, o) { this.calls.push(o.timeoutMs); return Promise.resolve('{"title":"t","chapter":"I sold akara.","pull_quote":"x"}'); } };
  await iv.writeChapter(ch, seedPerson(), seedPerson().stories[0]);
  process.env.SKALD_CHAPTER_MODEL_MS = '-5';
  await iv.writeChapter(ch, seedPerson(), seedPerson().stories[0]);
  delete process.env.SKALD_CHAPTER_MODEL_MS;
  assert.strictEqual(ch.calls[0], 9000, 'chapter ceiling');
  assert.strictEqual(ch.calls[1], 1500, 'chapter floor');
});

test('the wall clock jumping (back 60 s, forward an hour) cannot stretch or kill a budget, even if fetch ignores the abort', async (t) => {
  const realNow = Date.now.bind(Date); let skew = 0;
  t.mock.method(Date, 'now', () => realNow() + skew);
  const fetchImpl = () => new Promise(() => {}); // never settles and ignores the signal
  for (const jump of [-60000, 3600000]) {
    const llm = clients.ollama(deadCloud, { fetchImpl, localUrl: 'http://x' });
    const t0 = performance.now();
    const p = llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 1500, earlyKey: 'next_question' });
    skew = jump; // the clock steps while the call is in flight
    await assert.rejects(p, /ollama/);
    assert.ok(performance.now() - t0 < 2500, `jump ${jump}: took ${Math.round(performance.now() - t0)} ms`);
    skew = 0;
  }
});

test('Ollama that never responds: chat gives up at its budget and the socket is really closed', async () => {
  const f = await fakeOllama('stuck');
  const llm = clients.ollama(deadCloud, { localUrl: f.url });
  const t0 = Date.now();
  await assert.rejects(llm.chat([{ role: 'user', content: 'x' }], { json: true, timeoutMs: 1500, earlyKey: 'next_question' }), /ollama/);
  assert.ok(Date.now() - t0 < 2500);
  await sleep(100);
  assert.strictEqual(f.st.open, 0, 'the abort closed the connection, so a real Ollama would stop and free its runner');
  f.close();
});

test('answer: Ollama stuck forever, default settings: responds with the built-in follow-up inside 6 s', async () => {
  const f = await fakeOllama('stuck');
  const m = mocks();
  m.deps.ollama = clients.ollama(deadCloud, { localUrl: f.url });
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  const t0 = Date.now();
  const a = await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
  const took = Date.now() - t0;
  assert.ok(took < 6000, `answer took ${took} ms`);
  assert.strictEqual(a.engine, 'built-in interviewer');
  assert.match(a.question, /Ibadan|your mother|party jollof|naming ceremony/);
  assert.ok(a.warnings.some((w) => w.connector === 'ollama'));
  f.close();
});

test('the whole-turn watchdog answers even if the model stage itself never returns', async () => {
  process.env.SKALD_TURN_CAP_MS = '1500';
  const m = mocks();
  m.deps.ollama = hangs();
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const o = await sk.open('grandma-ada', 'story', { fresh: true });
  const iv2 = require('../lib/interview'); const orig = iv2.updateStory;
  iv2.updateStory = () => new Promise(() => {}); // the stage itself is stuck, not just the model
  try {
    const t0 = Date.now();
    const a = await sk.answer('grandma-ada', o.story.id, { text: ANSWER });
    assert.ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
    assert.match(a.question, /Ibadan|your mother|party jollof|naming ceremony/);
  } finally { iv2.updateStory = orig; delete process.env.SKALD_TURN_CAP_MS; }
});

test('two concurrent answers while one Ollama call is stuck: both return inside the cap and the next turn is not blocked', async () => {
  process.env.SKALD_TURN_MODEL_MS = '1500';
  const f = await fakeOllama('serial');
  const m = mocks();
  m.deps.ollama = clients.ollama(deadCloud, { localUrl: f.url });
  const ada = seedPerson(); const two = { ...seedPerson(), id: 'ada-two', family: 'adeyemi-two' };
  store.people.save(ada); store.people.save(two);
  const sk = createSkald(m.deps);
  const t0 = Date.now(); const took = [];
  const run = (id, text) => sk.answer(id, 'seedboat', { text }).then((r) => { took.push(Date.now() - t0); return r; });
  const [r1, r2] = await Promise.all([run('grandma-ada', ANSWER), run('ada-two', 'Uncle Tunde sang while the boat rocked on the Lagos lagoon.')]);
  assert.ok(Math.max(...took) < 6000, 'both inside the cap: ' + took.join(', '));
  assert.ok(r1.question && r2.question, 'both got a question');
  await sleep(300);
  assert.strictEqual(f.st.open, 0, 'the stuck call was aborted and released, nothing left hanging');
  // The runner is free again: a later turn gets a real model reply.
  const t1 = Date.now();
  const r3 = await sk.answer('grandma-ada', 'seedboat', { text: 'The boat was named Iya Mi after his mother.' });
  assert.ok(Date.now() - t1 < 4000, `later turn took ${Date.now() - t1} ms`);
  assert.strictEqual(r3.question, 'Who rocked the boat with you?');
  assert.notStrictEqual(r3.engine, 'built-in interviewer');
  delete process.env.SKALD_TURN_MODEL_MS; f.close();
});

test('chapter writing with Ollama stuck: capped, then her own words, nothing left hanging', async () => {
  process.env.SKALD_CHAPTER_MODEL_MS = '1500';
  const f = await fakeOllama('stuck');
  const m = mocks();
  m.deps.ollama = clients.ollama(deadCloud, { localUrl: f.url });
  store.people.save(seedPerson());
  const sk = createSkald(m.deps);
  const t0 = Date.now();
  const r = await sk.makeChapter('grandma-ada', 'seedmkt1');
  assert.ok(Date.now() - t0 < 3500, `took ${Date.now() - t0} ms`);
  assert.match(store.chapters.get(r.chapter.id).body, /akara/);
  assert.strictEqual(store.chapters.get(r.chapter.id).source, 'local');
  await sleep(100);
  assert.strictEqual(f.st.open, 0);
  delete process.env.SKALD_CHAPTER_MODEL_MS; f.close();
});
