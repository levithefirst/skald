require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const iv = require('../lib/interview');
const { seedPerson } = require('../scripts/seed-data');

test('parseJSON handles fences, prose and junk', () => {
  assert.deepStrictEqual(iv.parseJSON('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(iv.parseJSON('Sure! Here is the map: {"who":["Tunde"],"x":"a } b"} hope it helps'), { who: ['Tunde'], x: 'a } b' });
  assert.strictEqual(iv.parseJSON('I cannot do that.'), null);
  assert.strictEqual(iv.parseJSON('{"broken": '), null);
  assert.strictEqual(iv.parseJSON(undefined), null);
});

test('normalizeMap falls back to an all-gaps map for junk', () => {
  const m = iv.normalizeMap('total junk <<<', 'story');
  assert.deepStrictEqual(m.gaps.map((g) => g.field), ['who', 'where', 'when', 'what', 'ending']);
  assert.strictEqual(m.complete, false);
});

test('normalizeMap keeps previous facts and lists missing pieces', () => {
  const prev = seedPerson().stories[1].map;
  const m = iv.normalizeMap('{"ending":"A storm broke it in 1967","gaps":[]}', 'story', prev);
  assert.strictEqual(m.where, 'Lagos lagoon');
  assert.strictEqual(m.ending, 'A storm broke it in 1967');
  assert.strictEqual(m.complete, true);
  const m2 = iv.normalizeMap('{"where":"unknown","who":[]}', 'story', {});
  assert.ok(m2.gaps.find((g) => g.field === 'where'));
});

test('recipe gaps catch vague and missing quantities', () => {
  const m = iv.normalizeMap({ title: 'Stew', ingredients: [{ item: 'crayfish', quantity: 'a handful' }], times: '1 hour', heat: 'low', doneness: 'oil floats', secret: 'nutmeg' }, 'recipe');
  assert.deepStrictEqual(m.gaps.map((g) => g.field), ['quantities']);
  assert.match(iv.gapQuestion(m, 'recipe'), /handful of crayfish/);
});

test('opening question references the past detail by name', () => {
  const p = seedPerson(Date.parse('2026-11-27T12:00:00Z'));
  const q = iv.openingQuestion(p, p.stories[1], new Date('2026-11-27T12:00:00Z'));
  assert.strictEqual(q, "Last week you mentioned Uncle Tunde's boat. What happened to the boat in the end?");
});

test('heuristic map works with no model', () => {
  const m = iv.heuristicMap([{ text: 'My Uncle Tunde had a boat on the Lagos lagoon in 1962. In the end a storm broke it.' }], 'story');
  assert.ok(m.who.includes('Uncle Tunde'));
  assert.strictEqual(m.when, '1962');
  assert.ok(m.ending);
});

test('updateStory uses the model JSON and its next question', async () => {
  const p = seedPerson();
  const story = p.stories[1];
  const llm = { chat: async () => '{"ending":"","gaps":[{"field":"ending","question":"Where did Iya Mi end up?"}],"next_question":"Where did Iya Mi end up?"}' };
  const r = await iv.updateStory(llm, p, story, []);
  assert.strictEqual(r.question, 'Where did Iya Mi end up?');
  assert.strictEqual(r.source, 'ollama');
});

test('updateStory falls back when the model returns junk', async () => {
  const p = seedPerson();
  const warns = [];
  const r = await iv.updateStory({ chat: async () => 'lol no json' }, p, p.stories[1], [], (e) => warns.push(e.message));
  assert.strictEqual(r.source, 'local');
  assert.match(warns[0], /junk/);
  assert.ok(r.question.length > 5);
});
