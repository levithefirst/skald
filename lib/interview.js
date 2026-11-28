// The interviewer brain: story maps, gap-spotting, questions and chapters.
// Every model call has a deterministic fallback so the demo never dead-ends.

const STORY_FIELDS = [
  ['who', 'Who was there'], ['where', 'Where it happened'], ['when', 'When'],
  ['what', 'What happened'], ['ending', 'How it ended'],
];
const RECIPE_FIELDS = [
  ['ingredients', 'Ingredients'], ['quantities', 'Exact quantities'], ['times', 'Cooking times'],
  ['heat', 'Heat'], ['doneness', 'How to tell it is done'], ['secret', 'The secret'],
];
const fieldsFor = (mode) => (mode === 'recipe' ? RECIPE_FIELDS : STORY_FIELDS);
const VAGUE = /\b(handful|some|a little|a bit|enough|small amount|as much as|a few|pinch)\b/i;
const ASK = '[ask Grandma]';

// ---------- JSON parsing with fallback for junk ----------
function parseJSON(text) {
  if (text && typeof text === 'object') return text;
  if (typeof text !== 'string') return null;
  let s = text.replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(s); } catch {}
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

const str = (x) => (x == null ? '' : Array.isArray(x) ? x.filter(Boolean).join(', ') : typeof x === 'object' ? JSON.stringify(x) : String(x)).trim();
const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []).map((v) => str(v)).filter(Boolean);
const empty = (v) => !v || /^(unknown|n\/a|none|not (yet )?(mentioned|stated|known)|\?|null)$/i.test(str(v));

function filledFields(map, mode) {
  if (mode === 'recipe') {
    const ing = map.ingredients || [];
    return {
      ingredients: ing.length > 0,
      quantities: ing.length > 0 && ing.every((i) => !empty(i.quantity) && !VAGUE.test(i.quantity)),
      times: !empty(map.times), heat: !empty(map.heat), doneness: !empty(map.doneness), secret: !empty(map.secret),
    };
  }
  return {
    who: arr(map.who).length > 0, where: !empty(map.where), when: !empty(map.when),
    what: !empty(map.what), ending: !empty(map.ending),
  };
}

// Normalise whatever the model returned into a strict map with a gap list.
function normalizeMap(raw, mode = 'story', prev = {}) {
  const o = parseJSON(raw) || {};
  const pick = (k) => (empty(o[k]) ? prev[k] : o[k]);
  let map;
  if (mode === 'recipe') {
    const ingRaw = Array.isArray(o.ingredients) && o.ingredients.length ? o.ingredients : prev.ingredients || [];
    map = {
      title: str(pick('title') || pick('dish')),
      ingredients: ingRaw.map((i) => (typeof i === 'string' ? { item: i, quantity: '' } : { item: str(i.item || i.name), quantity: str(i.quantity || i.amount) })).filter((i) => i.item),
      steps: arr(o.steps).length ? arr(o.steps) : prev.steps || [],
      times: str(pick('times')), heat: str(pick('heat')), doneness: str(pick('doneness')), secret: str(pick('secret')),
    };
  } else {
    map = {
      title: str(pick('title')), who: arr(pick('who')), where: str(pick('where')), when: str(pick('when')),
      what: str(pick('what') || o.what_happened), ending: str(pick('ending') || o.how_it_ended),
    };
  }
  map.people = [...new Set([...arr(prev.people), ...arr(o.people), ...(mode === 'story' ? map.who : [])])];
  map.places = [...new Set([...arr(prev.places), ...arr(o.places)])];
  map.years = [...new Set([...arr(prev.years), ...arr(o.years)])];
  const filled = filledFields(map, mode);
  const modelQs = {};
  for (const g of Array.isArray(o.gaps) ? o.gaps : []) if (g && g.field) modelQs[g.field] = str(g.question);
  map.gaps = fieldsFor(mode).filter(([k]) => !filled[k]).map(([field, label]) => ({
    field, label, question: modelQs[field] || (prev.gaps || []).find((g) => g.field === field)?.question || '',
  }));
  map.next_question = str(o.next_question);
  map.complete = map.gaps.length === 0;
  return map;
}

// ---------- heuristic extraction when the model is down ----------
const STOP = new Set('I The A An And But So Then When We My Our He She They It In On At To From Of Yes No Oh Well That This There Mama Papa'.split(' '));
function heuristicMap(answers, mode, prev = {}) {
  const text = answers.map((a) => a.text).join(' ');
  const names = [...text.matchAll(/\b((?:Uncle|Aunt|Auntie|Mama|Baba|Grandpa|Grandma|Mr|Mrs|Brother|Sister) [A-Z][a-z]+|[A-Z][a-z]{2,})\b/g)]
    .map((m) => m[1]).filter((w) => !STOP.has(w));
  const places = [...text.matchAll(/\b(?:in|at|to|from|near) ([A-Z][a-z]+(?: [A-Z][a-z]+)?)/g)].map((m) => m[1]);
  const years = [...text.matchAll(/\b(1[89]\d\d|20[0-2]\d)\b/g)].map((m) => m[1]);
  const raw = { title: prev.title, people: names, places, years };
  if (mode === 'recipe') {
    const qty = /(\d+|one|two|three|four|five|half|a cup|cups?|spoons?|tablespoons?|teaspoons?|kg|grams?|g)\b/i;
    const ing = [...text.matchAll(/\b(\d+\s*\w+|one|two|three|four|five|half a \w+|a handful|a cup)\s+(?:of\s+)?([a-z]+(?: [a-z]+)?)/gi)]
      .map((m) => ({ item: m[2], quantity: m[1] }));
    raw.ingredients = ing.length ? ing : prev.ingredients;
    if (/\bminutes?|hours?\b/i.test(text)) raw.times = (text.match(/[^.]*\b(?:minutes?|hours?)\b[^.]*\./i) || [''])[0];
    if (/\b(low|medium|high) (heat|fire)|simmer|boil\b/i.test(text)) raw.heat = (text.match(/[^.]*\b(?:heat|fire|simmer|boil)\b[^.]*\./i) || [''])[0];
    if (/\b(until|when it|ready when|done when)\b/i.test(text)) raw.doneness = (text.match(/[^.]*\b(?:until|ready when|done when)\b[^.]*\./i) || [''])[0];
    if (/\bsecret|never tell|always add\b/i.test(text)) raw.secret = (text.match(/[^.]*\b(?:secret|never tell|always add)\b[^.]*\./i) || [''])[0];
    void qty;
  } else {
    raw.who = names;
    raw.where = places[0];
    raw.when = years[0] || (text.match(/\bwhen I was (?:a )?\w+/i) || [])[0];
    if (text.split(/\s+/).length > 25) raw.what = text.slice(0, 200);
    const end = text.match(/[^.]*\b(in the end|finally|until|after that|never again|still|sold|died|ended|broke|sank|lost|gone|burn(?:ed|t)|moved away)\b[^.]*\./i);
    if (end) raw.ending = end[0];
  }
  return normalizeMap(raw, mode, prev);
}

// ---------- questions ----------
const GAP_TEMPLATES = {
  who: 'Who else was there with you?',
  where: 'Where were you when this happened?',
  when: 'About what year was this, or how old were you?',
  what: 'Tell me more. What happened next?',
  ending: 'How did it end?',
  ingredients: 'What goes into it? Name everything, even the small things.',
  quantities: 'How much of each exactly? If you say a handful, how big a hand?',
  times: 'How long does each step cook for?',
  heat: 'How hot should the fire be: low, medium or high?',
  doneness: 'How do you know when it is ready? What do you look or smell for?',
  secret: 'And the secret, the thing nobody else does. What is it?',
};

function gapQuestion(map, mode) {
  const g = (map.gaps || [])[0];
  if (!g) return mode === 'recipe' ? 'Is there anything else someone needs to know to cook it like you?' : 'Is there anything else you remember about that?';
  if (g.question) return g.question;
  if (mode === 'recipe' && g.field === 'quantities') {
    const vague = (map.ingredients || []).find((i) => empty(i.quantity) || VAGUE.test(i.quantity));
    if (vague) return empty(vague.quantity) ? `How much ${vague.item} do you use, exactly?` : `You said ${vague.quantity} of ${vague.item}. How much is that in cups or spoons?`;
  }
  return GAP_TEMPLATES[g.field] || 'Tell me more about that.';
}

function relativeWhen(dateStr, now = new Date()) {
  const days = Math.round((now - new Date(dateStr)) / 86400000);
  if (days <= 1) return 'Yesterday';
  if (days < 7) return 'A few days ago';
  if (days < 15) return 'Last week';
  return 'Last time';
}

// Opening line that references a past detail by name.
function openingQuestion(person, story, now = new Date(), recall = null) {
  const title = (recall && recall.title) || story?.title || story?.map?.title || 'that';
  if (recall && recall.text) {
    const words = String(recall.text).replace(/\s+/g, ' ').trim().split(' ');
    const snip = words.slice(0, 16).join(' ') + (words.length > 16 ? '…' : '');
    const when2 = recall.sessionDate ? relativeWhen(`${recall.sessionDate}T12:00:00Z`, now) : (story?.answers?.length ? relativeWhen(story.answers[story.answers.length - 1].at, now) : 'Last time');
    const follow = story?.answers?.length ? gapQuestion(story.map || {}, story.mode) : (story?.mode === 'recipe' ? 'What should we cook next?' : 'Tell me another day you have not told me about yet.');
    return `${when2} you told me about ${title}: “${snip}” ${follow}`;
  }
  if (!story || !story.answers?.length) {
    return story?.mode === 'recipe'
      ? `Hello ${firstName(person)}. Which dish should we write down today, the one everyone asks you for?`
      : `Hello ${firstName(person)}. Tell me about a day you will never forget.`;
  }
  const when = relativeWhen(story.answers[story.answers.length - 1].at, now);
  const verb = story.mode === 'recipe' ? 'you were teaching me' : 'you mentioned';
  return `${when} ${verb} ${story.title || story.map?.title || 'that story'}. ${gapQuestion(story.map || {}, story.mode)}`;
}
function firstName(person) { return String(person.name).replace(/^(grandma|grandpa|nana|granny|mama|papa)\s+/i, '').split(' ')[0] || person.name; }

const SYSTEM_INTERVIEW = (mode) => `You are Skald, a warm, patient interviewer recording a family elder's ${mode === 'recipe' ? 'recipe so anyone can cook it' : 'life story'}.
Return ONLY JSON. Never invent facts: only use what the storyteller said.`;

function mapPrompt(person, story, recalled) {
  const fields = mode2schema(story.mode);
  const qa = story.answers.slice(-6).map((a) => `Q: ${a.question}\nA: ${a.text}`).join('\n');
  const mem = (recalled || []).filter((r) => r.storyId !== story.id).slice(0, 3).map((r) => `- (${r.title || 'earlier story'}) ${r.text.slice(0, 200)}`).join('\n');
  return `Storyteller: ${person.name}.
Conversation so far:
${qa}
${mem ? `Things they told you in earlier sessions:\n${mem}\n` : ''}
Previous story map: ${JSON.stringify(stripMap(story.map || {}))}
Update the story map from what they said. Use empty strings or [] for anything not yet said.
Then list the missing pieces as gaps, each with one short, warm question in plain words that uses their own words.
Pick the single most interesting gap and put its question in next_question (max 25 words, one question only, no preamble).
${story.mode === 'recipe' ? 'Cross-examine like a careful cook: pin vague amounts ("a handful": how big a hand?), times, heat, how to tell it is done, and the secret.' : ''}
JSON schema: ${fields}`;
}
function mode2schema(mode) {
  return mode === 'recipe'
    ? '{"title":"dish name","ingredients":[{"item":"","quantity":""}],"steps":[""],"times":"","heat":"","doneness":"","secret":"","people":[],"places":[],"years":[],"gaps":[{"field":"ingredients|quantities|times|heat|doneness|secret","question":""}],"next_question":""}'
    : '{"title":"short title in their words, e.g. Uncle Tunde\'s boat","who":[""],"where":"","when":"","what":"","ending":"","people":[],"places":[],"years":[],"gaps":[{"field":"who|where|when|what|ending","question":""}],"next_question":""}';
}
function stripMap(m) { const { gaps, next_question, complete, ...rest } = m; return rest; }

// One model call per answer: update the map and pick the next question.
async function updateStory(llm, person, story, recalled, onWarn = () => {}) {
  let map, source = 'ollama';
  try {
    const out = await llm.chat([
      { role: 'system', content: SYSTEM_INTERVIEW(story.mode) },
      { role: 'user', content: mapPrompt(person, story, recalled) },
    ], { json: true, maxTokens: 180 });
    if (!parseJSON(out)) throw new Error('ollama: returned junk instead of JSON');
    map = normalizeMap(out, story.mode, story.map || {});
  } catch (e) {
    onWarn(e);
    source = 'local';
    map = heuristicMap(story.answers, story.mode, story.map || {});
  }
  if (!story.title && map.title) story.title = map.title;
  if (!map.title) map.title = story.title || guessTitle(story);
  if (!story.title) story.title = map.title;
  story.map = map;
  const question = (map.next_question && !map.complete && map.next_question.length < 220) ? map.next_question : gapQuestion(map, story.mode);
  return { map, question, source };
}
function guessTitle(story) {
  const t = story.answers.map((a) => a.text).join(' ');
  const n = t.match(/\b(?:Uncle|Aunt|Auntie|Mama|Baba) [A-Z][a-z]+(?:'s \w+)?/);
  if (n) return n[0];
  return story.mode === 'recipe' ? 'A family recipe' : t.split(/\s+/).slice(0, 5).join(' ').replace(/[.,!?;:]+$/, '') || 'A story';
}

// ---------- chapters ----------
const sentences = (t) => String(t).replace(/\s+/g, ' ').match(/[^.!?]+[.!?]?/g)?.map((s) => s.trim()).filter(Boolean) || [];

function pullQuote(story) {
  const all = story.answers.flatMap((a) => sentences(a.text));
  const scored = all.map((s) => ({ s, n: s.split(' ').length })).filter((x) => x.n >= 6 && x.n <= 28);
  scored.sort((a, b) => b.n - a.n);
  return (scored[0] || { s: all[0] || '' }).s;
}

// Deterministic chapter: her own sentences, in order, nothing added.
function localChapter(person, story) {
  const map = story.map || {};
  const title = story.title || map.title || 'A story';
  const paras = story.answers.map((a) => a.text.trim()).filter(Boolean);
  const missing = (map.gaps || []).map((g) => `${ASK}: ${g.label.toLowerCase()}`);
  let body = paras.join('\n\n');
  if (missing.length) body += `\n\n${missing.join('\n\n')}`;
  return { title, body, pullQuote: pullQuote(story), source: 'local' };
}

// Words the model may use freely; anything else capitalised or numeric must appear in her answers.
const ALLOWED = new Set(('I Me My We Our The A An And But So Then When While After Before That This There It He She They His Her Their ' +
  'In On At To From Of With For As If Or Yes No Oh One Every Some Later Years Day Days Night Morning Evening Sometimes Grandma Grandpa ' +
  'Ask Chapter Mama Papa Of Not What Who How Where Why Still Even Now Back Long Ago Once Ingredients Steps Method Note Grandma\'s').split(' '));

function findInventedFacts(text, sources) {
  const src = sources.join(' ').toLowerCase();
  const clean = String(text).replace(/\[ask Grandma[^\]]*\]/gi, ' ');
  // Sentence-initial words are just capitalised grammar ("Changed everything."), so they are not checked
  // as names; names and places that matter also appear mid-sentence. Numbers are always checked.
  // Contractions of I ("I'll", "I'd") are grammar too.
  const tokens = [...clean.matchAll(/\b([A-Z][a-z']+|\d+(?:[.,]\d+)?)\b/g)]
    .filter((m) => {
      const initial = m.index === 0 || /([.!?]["”)]?\s+|\n\s*)$/.test(clean.slice(0, m.index));
      return !(initial && /^[A-Z]/.test(m[1])) && !/^I'(ll|d|m|ve)$/.test(m[1]);
    })
    .map((m) => m[1].replace(/'s$/, ''));
  const bad = new Set();
  for (const t of tokens) {
    if (ALLOWED.has(t) || t.length < 2) continue;
    if (!src.includes(t.toLowerCase())) bad.add(t);
  }
  return [...bad];
}

async function writeChapter(llm, person, story, onWarn = () => {}) {
  const sources = story.answers.map((a) => a.text);
  try {
    const qa = story.answers.map((a) => `Q: ${a.question}\nA: ${a.text}`).join('\n');
    const unknown = (story.map?.gaps || []).map((g) => g.label).join(', ') || 'none';
    const out = await llm.chat([
      { role: 'system', content: 'You turn an elder\'s spoken answers into a chapter of a family storybook. Return ONLY JSON.' },
      { role: 'user', content: `Write a warm first-person chapter in ${person.name}'s own voice from these answers.
Rules: use her words and quote her phrases; keep her sentences where you can; do NOT add any name, place, date, number or event she did not say.
Anything unknown (${unknown}) must appear as "${ASK}". 150 to 350 words, 2 to 5 short paragraphs, Markdown paragraphs only, no headings.
Answers:\n${qa}\n
JSON: {"title":"short title in her words","chapter":"markdown","pull_quote":"one exact sentence she said"}` },
    ], { json: true });
    const j = parseJSON(out);
    if (!j || !str(j.chapter)) throw new Error('ollama: no chapter in reply');
    const invented = findInventedFacts(j.chapter + ' ' + str(j.title).split(' ').slice(1).join(' '), sources);
    if (invented.length) throw new Error(`ollama: chapter added facts she never said (${invented.slice(0, 4).join(', ')}); using her own words instead`);
    let pq = str(j.pull_quote);
    if (!sources.join(' ').includes(pq.replace(/^["“]|["”]$/g, ''))) pq = pullQuote(story);
    return { title: story.title || str(j.title), body: str(j.chapter), pullQuote: pq, source: 'ollama' };
  } catch (e) {
    onWarn(e);
    return localChapter(person, story);
  }
}

function recipeCard(story) {
  const m = story.map || {};
  const q = (v) => (empty(v) || VAGUE.test(v) ? `${v ? v + ' ' : ''}${ASK}` : v);
  return {
    dish: story.title || m.title || 'A family recipe',
    ingredients: (m.ingredients || []).map((i) => ({ item: i.item, quantity: q(i.quantity) })),
    steps: (m.steps || []).length ? m.steps : story.answers.map((a) => a.text),
    times: empty(m.times) ? ASK : m.times,
    heat: empty(m.heat) ? ASK : m.heat,
    doneness: empty(m.doneness) ? ASK : m.doneness,
    note: empty(m.secret) ? ASK : m.secret,
  };
}

module.exports = {
  STORY_FIELDS, RECIPE_FIELDS, fieldsFor, ASK, parseJSON, normalizeMap, heuristicMap, filledFields,
  gapQuestion, openingQuestion, relativeWhen, updateStory, writeChapter, localChapter, findInventedFacts,
  recipeCard, pullQuote, firstName,
};
