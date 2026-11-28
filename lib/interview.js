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
  return repairJSON(s.slice(start)); // the small model hit its token cap mid-object
}

// Close a truncated object ({"who":["Tunde"],"where":"Lag) so a cut-off reply still yields what was said.
function repairJSON(s) {
  let out = '', stack = [], inStr = false, esc = false;
  for (const c of s) {
    out += c;
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') stack.pop();
  }
  if (inStr) out += '"';
  const close = (t) => t + stack.slice().reverse().map((b) => (b === '{' ? '}' : ']')).join('');
  out = out.replace(/[,:\s]+$/, '');
  for (const cand of [out, out.replace(/,?\s*"[^"]*"$/, '')]) {
    try { const j = JSON.parse(close(cand)); if (j && typeof j === 'object' && Object.keys(j).length) return j; } catch {}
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
  if (String(dateStr).slice(0, 10) === now.toISOString().slice(0, 10)) return 'Earlier today';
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

const SYSTEM_INTERVIEW = () => 'You are Skald, a warm interviewer. Reply with ONE JSON object and nothing else. Use only facts the storyteller said.';

const lean = (m) => {
  const o = {};
  for (const k of ['title', 'who', 'where', 'when', 'what', 'ending', 'ingredients', 'times', 'heat', 'doneness', 'secret']) {
    const v = m?.[k];
    if (Array.isArray(v) ? v.length : v && !empty(v)) o[k] = v;
  }
  return o;
};

// Short, strict prompt with one example: a 3B model on a CPU stays on-format when it has little to say.
function mapPrompt(person, story) {
  const last = story.answers[story.answers.length - 1]?.text || '';
  const known = JSON.stringify(lean(story.map));
  if (story.mode === 'recipe') {
    return `Cook: ${person.name}.
Answer: "${last.slice(0, 500)}"
Known: ${known}
Fill the JSON from the answer. Use "" or [] when not said. next_question: one short question (max 18 words) that names an ingredient or step from the answer and asks for the most important missing detail (exact amount, time, heat, how to tell it is done, the secret).
Example: {"title":"Party jollof","ingredients":[{"item":"rice","quantity":"4 cups"}],"times":"","heat":"medium","doneness":"","secret":"","next_question":"How long does the pepper base fry for?"}
JSON:`;
  }
  return `Storyteller: ${person.name}.
Answer: "${last.slice(0, 500)}"
Known: ${known}
Fill the JSON from the answer. Use "" or [] when not said. next_question: one short question (max 18 words) that names a person, place or thing from the answer and asks about the most interesting missing piece (who, where, when, what happened, how it ended).
Example: {"title":"Uncle Tunde's boat","who":["Uncle Tunde"],"where":"Lagos lagoon","when":"1962","what":"took the children fishing","ending":"","next_question":"What happened to Iya Mi in the end?"}
JSON:`;
}
// Last-chance prompt: one field only, so there is almost nothing to get wrong.
function tinyPrompt(story) {
  const last = story.answers[story.answers.length - 1]?.text || '';
  return `Answer: "${last.slice(0, 400)}"
Reply with JSON only: {"next_question":"<one short question that names a person, place or thing from the answer>"}
JSON:`;
}
// JSON schemas for Ollama's structured output (`format`).
const STR = { type: 'string' }, STRS = { type: 'array', items: { type: 'string' } };
const SCHEMAS = {
  story: { type: 'object', properties: { title: STR, who: STRS, where: STR, when: STR, what: STR, ending: STR, next_question: STR }, required: ['next_question'] },
  recipe: { type: 'object', properties: { title: STR, ingredients: { type: 'array', items: { type: 'object', properties: { item: STR, quantity: STR }, required: ['item'] } }, times: STR, heat: STR, doneness: STR, secret: STR, next_question: STR }, required: ['next_question'] },
  tiny: { type: 'object', properties: { next_question: STR }, required: ['next_question'] },
};
const KNOWN_KEYS = ['title', 'who', 'where', 'when', 'what', 'ending', 'ingredients', 'times', 'heat', 'doneness', 'secret', 'next_question'];
const usable = (o) => o && typeof o === 'object' && KNOWN_KEYS.some((k) => o[k] != null && o[k] !== '');
function stripMap(m) { const { gaps, next_question, complete, ...rest } = m; return rest; }

// ---------- follow-ups built from what she just said (used when the model cannot help) ----------
const GENERIC = new Set('time day way thing things lot bit end one ones part kind sort moment year years week weeks morning night evening house people someone something anything everything first last next same other whole only very little big good small old new'.split(' '));
function pickAnchor(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const honorific = t.match(/\b((?:Uncle|Aunt|Auntie|Mama|Baba|Papa|Grandpa|Grandma|Brother|Sister|Mr|Mrs) [A-Z][a-z]+)\b/);
  if (honorific) return honorific[1];
  const name = [...t.matchAll(/(?<![.!?]\s)(?<!^)\b([A-Z][a-z]{2,})\b/g)].map((m) => m[1]).find((w) => !STOP.has(w) && !/^(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/.test(w));
  if (name) return name;
  for (const m of t.matchAll(/\b(?:my|his|her|our|their|the|a|an)\s+([a-z]{3,})\b/gi)) {
    const w = m[1].toLowerCase();
    if (!GENERIC.has(w) && !STOP.has(m[1]) && !/(ly|ed)$/.test(w)) return m[0].toLowerCase();
  }
  const place = t.match(/\b(?:in|at|to|from|near|into)\s+(?:the\s+)?([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)/);
  if (place) return place[1];
  return '';
}
function followUpQuestion(story, map) {
  const mode = story.mode;
  const last = story.answers[story.answers.length - 1]?.text || '';
  const g = (map.gaps || [])[0];
  const dish = mode === 'recipe' ? (story.title || map.title || '') : '';
  const anchor = (g && g.field === 'quantities') ? '' : (dish && g && g.field !== 'ingredients' ? dish : pickAnchor(last));
  const snippet = last.split(/\s+/).slice(0, 7).join(' ').replace(/[.,!?;:]+$/, '');
  const a = anchor || (snippet ? `“${snippet}…”` : 'that');
  if (!g) return `Is there anything else you remember about ${a}?`;
  const by = {
    ending: `How did it all end with ${a}?`,
    when: `When was this, with ${a}? About what year, or how old were you?`,
    where: `You mentioned ${a}. Where did all of this take place?`,
    who: `You mentioned ${a}. Who else was there?`,
    what: `Tell me more about ${a}. What happened next?`,
    ingredients: `You mentioned ${a}. What else goes into it?`,
    times: `How long does ${a} cook for?`,
    heat: `How hot should the fire be for ${a}?`,
    doneness: `How do you know ${a} is ready?`,
    secret: `What is the secret to ${a}?`,
  };
  if (g.field === 'quantities') return gapQuestion(map, mode);
  return by[g.field] || `Tell me more about ${a}.`;
}

// One model call per answer: update the map and pick the next question.
// Asks for strict JSON, retries once with a one-field prompt if the reply is junk, and only then falls back
// to a follow-up built from her last answer (never a canned question).
async function updateStory(llm, person, story, recalled, onWarn = () => {}, { budgetMs } = {}) {
  const budget = budgetMs ?? Number(process.env.SKALD_TURN_MODEL_MS || 4500);
  const deadline = Date.now() + budget;
  const attempts = [
    { prompt: mapPrompt(person, story), schema: SCHEMAS[story.mode === 'recipe' ? 'recipe' : 'story'], tokens: 160 },
    { prompt: tinyPrompt(story), schema: SCHEMAS.tiny, tokens: 60 },
  ];
  let map = null, source = 'local', err = null, nextQ = '';
  for (let i = 0; i < attempts.length; i++) {
    const left = deadline - Date.now();
    if (i > 0 && left < 1200) break; // out of time budget: go to the follow-up fallback
    let out;
    try {
      out = await llm.chat([
        { role: 'system', content: SYSTEM_INTERVIEW() },
        { role: 'user', content: attempts[i].prompt },
      ], { json: true, schema: attempts[i].schema, maxTokens: attempts[i].tokens, timeoutMs: Math.max(1500, left) });
    } catch (e) { err = e; break; } // down or too slow: retrying would only burn the budget
    const o = parseJSON(out);
    if (!usable(o)) { err = new Error('ollama: returned junk instead of JSON'); err.connector = 'ollama'; continue; }
    err = null; source = 'ollama';
    if (i === 0) map = normalizeMap(o, story.mode, story.map || {});
    else { map = heuristicMap(story.answers, story.mode, story.map || {}); nextQ = str(o.next_question); }
    break;
  }
  if (err) onWarn(err);
  if (!map) map = heuristicMap(story.answers, story.mode, story.map || {});
  if (!nextQ) nextQ = map.next_question;
  if (!story.title && map.title) story.title = map.title;
  if (!map.title) map.title = story.title || guessTitle(story);
  if (!story.title) story.title = map.title;
  story.map = map;
  const good = nextQ && nextQ.length < 220 && nextQ.length > 8 && !map.complete;
  const question = good ? nextQ : followUpQuestion(story, map);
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
  followUpQuestion, pickAnchor, SCHEMAS,
  STORY_FIELDS, RECIPE_FIELDS, fieldsFor, ASK, parseJSON, normalizeMap, heuristicMap, filledFields,
  gapQuestion, openingQuestion, relativeWhen, updateStory, writeChapter, localChapter, findInventedFacts,
  recipeCard, pullQuote, firstName,
};
