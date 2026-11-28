require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const iv = require('../lib/interview');

const story = (text, extra = {}) => ({ id: 's', mode: 'story', title: '', answers: [{ question: 'q', text }], pendingQuestion: '', ...extra });
const GAPS = { gaps: [{ field: 'ending' }] };
const ask = (text, n = 1, st = story(text)) => {
  const asked = []; const out = [];
  for (let i = 0; i < n; i++) { const q = iv.followUpQuestion(st, GAPS, asked); asked.push(q); out.push(q); }
  return out;
};
const types = (text) => iv.anchors(text).map((c) => `${c.type}:${c.x}`);

test('"naming ceremony in Ibadan": Ibadan is a place, the ceremony an event, nobody is a person', () => {
  const t = 'We held the naming ceremony in Ibadan.';
  assert.deepStrictEqual(types(t), ['place:Ibadan', 'event:naming ceremony']);
  const qs = ask(t, 6);
  assert.strictEqual(qs[0], 'What was life like in Ibadan?');
  assert.strictEqual(qs[1], 'What happened after that?');
  for (const q of qs) assert.doesNotMatch(q, /What was Ibadan like|end with Ibadan|Ibadan say|Ibadan teach|first thing you remember about Ibadan/, 'a place never goes in a person template: ' + q);
});

test('"Uncle Tunde\'s boat": the person and the thing are both found, each in its own template', () => {
  const t = "Uncle Tunde's boat was green and yellow.";
  assert.deepStrictEqual(types(t), ['person:Uncle Tunde', 'object:boat']);
  const [q1, q2] = ask(t, 2);
  assert.strictEqual(q1, 'What was Uncle Tunde like back then?');
  assert.strictEqual(q2, 'Tell me more about the boat.');
});

test('"the party jollof" is food: object template, and "party" is not mistaken for the event', () => {
  const t = 'Everybody asked for the party jollof.';
  assert.deepStrictEqual(types(t), ['object:party jollof']);
  assert.strictEqual(ask(t, 1)[0], 'Tell me more about the party jollof.');
  assert.match(ask(t, 2)[1], /party jollof/);
});

test('places are recognised by preposition, by the city list (Nigerian cities included) and as "the village"', () => {
  assert.deepStrictEqual(types('We travelled from Kano to Port Harcourt by train.').slice(0, 2).sort(), ['place:Kano', 'place:Port Harcourt']);
  assert.ok(types('I grew up in Abeokuta.').includes('place:Abeokuta'));
  assert.ok(types('My cousin lived in Benin City.').includes('place:Benin City'));
  assert.ok(types('I was born in a small place called Ogbomosho.').includes('place:Ogbomosho'), 'known city even without a preposition');
  assert.ok(types('I walked to the village every day.').includes('place:the village'));
  assert.ok(types('It was in Houston.').includes('place:Houston'));
});

test('people: honorific names, "my mother" and mid-sentence names; sentence-initial words are not names', () => {
  assert.ok(types('My mother woke me early.').includes('person:your mother'));
  assert.strictEqual(ask('My mother woke me early.')[0], 'What was your mother like back then?');
  assert.ok(types('Then my friend Bisi came over.').includes('person:Bisi'));
  assert.ok(!types('Yesterday we went home. Changed everything.').some((t) => t.startsWith('person:')));
  assert.ok(!types('We went to Lagos on Monday.').some((t) => t.startsWith('person:')), 'weekday and city are not people');
});

test('rotation: several templates per type, never the same question twice in a session', () => {
  const t = "Uncle Tunde's boat sailed from Lagos to Ibadan for the wedding.";
  const st = story(t);
  const asked = [];
  for (let i = 0; i < 24; i++) {
    const q = iv.followUpQuestion(st, GAPS, asked);
    assert.ok(!asked.includes(q), 'repeated: ' + q);
    asked.push(q);
  }
  assert.ok(new Set(asked.map((q) => q.split(' ').slice(0, 3).join(' '))).size >= 6, 'plenty of variety');
  const second = iv.followUpQuestion(story('Uncle Tunde laughed.'), GAPS, ['What was Uncle Tunde like back then?']);
  assert.strictEqual(second, 'What is the first thing you remember about Uncle Tunde?', 'a repeated anchor moves on to the next template');
});

test('asked questions from earlier answers count: updateStory never repeats one this session', async () => {
  const p = { name: 'Ada', stories: [] };
  const st = story('We held the naming ceremony in Ibadan.', { pendingQuestion: 'What was life like in Ibadan?' });
  st.answers[0].question = 'What happened after that?';
  p.stories.push(st);
  const r = await iv.updateStory({ chat: async () => 'junk' }, p, st, [], () => {});
  assert.notStrictEqual(r.question, 'What was life like in Ibadan?');
  assert.notStrictEqual(r.question, 'What happened after that?');
});

test('recipes keep cooking questions anchored on the dish', () => {
  const st = { id: 'r', mode: 'recipe', title: 'party jollof', answers: [{ text: 'I fry the base.' }] };
  assert.strictEqual(iv.followUpQuestion(st, { gaps: [{ field: 'doneness' }] }), 'How do you know the party jollof is ready?');
});
