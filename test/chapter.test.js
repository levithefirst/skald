require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const iv = require('../lib/interview');
const { seedPerson } = require('../scripts/seed-data');

const SNAP = path.join(__dirname, 'fixtures', 'market-chapter.snap.md');

test('local chapter on seeded input matches the snapshot (her words only)', () => {
  const p = seedPerson();
  const ch = iv.localChapter(p, p.stories[0]);
  const out = `# ${ch.title}\n\n> ${ch.pullQuote}\n\n${ch.body}\n`;
  if (!fs.existsSync(SNAP) || process.env.UPDATE_SNAPSHOTS) fs.writeFileSync(SNAP, out);
  assert.strictEqual(out, fs.readFileSync(SNAP, 'utf8'));
  assert.deepStrictEqual(iv.findInventedFacts(ch.body, p.stories[0].answers.map((a) => a.text)), []);
});

test('unknown pieces become [ask Grandma]', () => {
  const p = seedPerson();
  const ch = iv.localChapter(p, p.stories[1]);
  assert.match(ch.body, /\[ask Grandma\]: how it ended/);
});

test('findInventedFacts flags names and numbers she never said', () => {
  const src = ['My Uncle Tunde had a boat on the Lagos lagoon in 1962.'];
  assert.deepStrictEqual(iv.findInventedFacts('Uncle Tunde loved his boat on the Lagos lagoon.', src), []);
  assert.deepStrictEqual(iv.findInventedFacts('In 1958 Uncle Bayo sailed to Accra.', src).sort(), ['1958', 'Accra', 'Bayo'].sort());
  assert.deepStrictEqual(iv.findInventedFacts('It ended [ask Grandma: how it ended].', src), []);
});

test('writeChapter rejects a model chapter that invents facts', async () => {
  const p = seedPerson();
  const warns = [];
  const llm = { chat: async () => JSON.stringify({ title: 'Market day', chapter: 'In 1955 my aunt Folake took me to Ibadan.', pull_quote: 'x' }) };
  const ch = await iv.writeChapter(llm, p, p.stories[0], (e) => warns.push(e.message));
  assert.strictEqual(ch.source, 'local');
  assert.match(warns[0], /added facts/);
  assert.ok(!/Folake|Ibadan|1955/.test(ch.body));
});

test('writeChapter accepts a faithful model chapter', async () => {
  const p = seedPerson();
  const body = 'When I was nine my mother woke me before the cock crowed. "Ada, today you sell the akara alone."\n\nBy noon the tray was empty, and my mother laughed.';
  const llm = { chat: async () => JSON.stringify({ title: 'Market woman', chapter: body, pull_quote: 'By noon the tray was empty.' }) };
  const ch = await iv.writeChapter(llm, p, p.stories[0]);
  assert.strictEqual(ch.source, 'ollama');
  assert.strictEqual(ch.body, body);
  assert.strictEqual(ch.pullQuote, 'By noon the tray was empty.');
});

test('recipe card marks the missing quantity', () => {
  const p = seedPerson();
  const card = iv.recipeCard(p.stories[2]);
  assert.strictEqual(card.ingredients.find((i) => i.item === 'scotch bonnet').quantity, '[ask Grandma]');
  assert.match(card.note, /burn just a little/);
});

test('findInventedFacts ignores sentence-initial grammar words and I-contractions but still flags names and numbers', () => {
  const src = ['My father and Uncle Tunde kept a small boat at Apapa in 1962. A storm broke it.'];
  assert.deepStrictEqual(iv.findInventedFacts("Changed everything. I'll never forget the storm at Apapa.", src), []);
  assert.deepStrictEqual(iv.findInventedFacts('It broke at Apapa. Then Uncle Bayo came in 1970.', src).sort(), ['1970', 'Bayo'].sort());
});
