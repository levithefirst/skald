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

const { mono, clampBudget } = require('./budget');
const SYSTEM_INTERVIEW = () => 'You are Skald, a warm interviewer. Reply with ONE JSON object and nothing else. Use only facts the storyteller said.';

const clip = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1).trimEnd() + '…' : x; };
const lean = (m) => {
  const o = {};
  for (const k of ['title', 'who', 'where', 'when', 'ending', 'ingredients', 'times', 'heat', 'doneness', 'secret']) {
    const v = m?.[k];
    if (Array.isArray(v) ? v.length : v && !empty(v)) o[k] = v;
  }
  return o;
};

// Short, strict prompt with one example: a 3B model on a CPU stays on-format when it has little to say.
// Context is the last two turns plus one remembered detail from an earlier story, nothing more.
function mapPrompt(person, story, recalled) {
  const turns = story.answers.slice(-2).map((a) => `Q: ${clip(a.question, 110)}\nA: ${clip(a.text, 260)}`).join('\n');
  const mem = (recalled || []).find((r) => r && r.storyId !== story.id && r.text);
  const earlier = mem ? `Earlier story (${clip(mem.title || 'untitled', 40)}): ${clip(mem.text, 150)}\n` : '';
  const known = JSON.stringify(lean(story.map));
  if (story.mode === 'recipe') {
    return `Cook: ${person.name}.
${turns}
${earlier}Known: ${known}
Fill the JSON from the last answer. Use "" or [] when not said. next_question: one short question (max 18 words) that names an ingredient or step from the answer and asks for the most important missing detail (exact amount, time, heat, how to tell it is done, the secret).
Example: {"next_question":"How long does the pepper base fry for?","title":"Party jollof","ingredients":[{"item":"rice","quantity":"4 cups"}],"times":"","heat":"medium","doneness":"","secret":""}
JSON:`;
  }
  return `Storyteller: ${person.name}.
${turns}
${earlier}Known: ${known}
Fill the JSON from the last answer. Use "" or [] when not said. next_question: one short question (max 18 words) that names a person, place or thing from the answer and asks about the most interesting missing piece (who, where, when, how it ended).
Example: {"next_question":"What happened to Iya Mi in the end?","title":"Uncle Tunde's boat","who":["Uncle Tunde"],"where":"Lagos lagoon","when":"1962","ending":""}
JSON:`;
}
// Last-chance prompt: one field only, so there is almost nothing to get wrong.
function tinyPrompt(story) {
  const last = story.answers[story.answers.length - 1]?.text || '';
  return `Answer: "${clip(last, 400)}"
Reply with JSON only: {"next_question":"<one short question that names a person, place or thing from the answer>"}
JSON:`;
}
// JSON schemas for Ollama's structured output (`format`). next_question comes first on purpose: with a tight token
// cap the reply may be cut off, and the question is the part we cannot do without.
const STR = { type: 'string' }, STRS = { type: 'array', items: { type: 'string' } };
const SCHEMAS = {
  story: { type: 'object', properties: { next_question: STR, title: STR, who: STRS, where: STR, when: STR, ending: STR }, required: ['next_question'] },
  recipe: { type: 'object', properties: { next_question: STR, title: STR, ingredients: { type: 'array', items: { type: 'object', properties: { item: STR, quantity: STR }, required: ['item'] } }, times: STR, heat: STR, doneness: STR, secret: STR }, required: ['next_question'] },
  tiny: { type: 'object', properties: { next_question: STR }, required: ['next_question'] },
};
const KNOWN_KEYS = ['title', 'who', 'where', 'when', 'what', 'ending', 'ingredients', 'times', 'heat', 'doneness', 'secret', 'next_question'];
const usable = (o) => o && typeof o === 'object' && KNOWN_KEYS.some((k) => o[k] != null && o[k] !== '');
function stripMap(m) { const { gaps, next_question, complete, ...rest } = m; return rest; }

// ---------- follow-ups built from what she just said (used when the model cannot help) ----------
// Classify what the follow-up anchors on, so a place never lands in a person template ("How did it end with Ibadan?").
const CITIES = ['port harcourt', 'benin city', 'new york', 'cape town', 'port of spain', 'ile-ife', 'ijebu-ode', 'ado-ekiti',
  'lagos', 'ibadan', 'abuja', 'kano', 'abeokuta', 'enugu', 'benin', 'kaduna', 'jos', 'ilorin', 'owerri', 'onitsha', 'calabar', 'warri', 'ogbomosho', 'oyo', 'akure',
  'sokoto', 'maiduguri', 'osogbo', 'ife', 'ikeja', 'lekki', 'yaba', 'surulere', 'aba', 'uyo', 'asaba', 'makurdi', 'minna', 'lokoja', 'abakaliki', 'awka', 'nsukka', 'ijebu',
  'sagamu', 'badagry', 'epe', 'ikorodu', 'ekiti', 'ondo', 'ilesa', 'iwo', 'ede', 'ogun', 'kwara', 'zaria', 'bauchi', 'gombe', 'yola', 'jalingo', 'lafia', 'ikot ekpene',
  'accra', 'kumasi', 'dakar', 'nairobi', 'cairo', 'johannesburg', 'london', 'manchester', 'birmingham', 'liverpool', 'paris', 'berlin', 'rome', 'brooklyn', 'harlem',
  'houston', 'atlanta', 'chicago', 'dallas', 'washington', 'boston', 'toronto', 'montreal', 'dubai', 'mumbai', 'delhi', 'kingston', 'nigeria', 'ghana', 'kenya', 'africa', 'america', 'england'];
const CITY_RE = new RegExp(`\\b(${CITIES.slice().sort((x, y) => y.length - x.length).map((c) => c.replace(/[-\s]/g, '[-\\s]')).join('|')})\\b`, 'gi');
const HONORIFIC = '(?:Uncle|Aunt|Auntie|Aunty|Mama|Mummy|Baba|Papa|Daddy|Grandpa|Grandma|Granny|Nana|Brother|Sister|Mr|Mrs|Miss|Chief|Pa|Madam|Oga|Dr|Pastor|Alhaji|Alhaja)';
const RELATION = 'mother|mum|mummy|mom|father|dad|daddy|brother|sister|husband|wife|grandmother|grandfather|grandma|grandpa|aunt|auntie|uncle|cousin|friend|teacher|neighbou?r|son|daughter|boss|master|mistress|mentor';
const CALENDAR = /^(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Christmas|Easter|Ramadan|Eid|Harmattan)$/;
const EVENTS = new Set('ceremony wedding funeral festival party harvest storm war flood fire journey trip birthday christening graduation christmas easter ramadan eid accident fight race match exam competition burial celebration dance procession strike election famine drought voyage'.split(' '));
const PLACE_NOUNS = new Set('market village town city house school church mosque farm shop river lagoon street compound hospital shrine road'.split(' '));
const FOODS = new Set('jollof stew soup rice akara moimoi egusi amala pap ogi beans yam plantain bread cake pie sauce pepper fish chicken goat meat porridge eba fufu suya chinchin pudding tea coffee cassava garri'.split(' '));
const HEADS = new Set([...FOODS, ...EVENTS, ...PLACE_NOUNS, ...'machine boat car bicycle bike dress cloth wrapper gele shoes radio piano drum guitar bed table chair lamp clock book letter photo picture ring necklace garden tree dog cat horse cow goat bag box pot spoon knife shirt hat'.split(' ')]);
const MODIFIERS = new Set('first last old new big little small good bad whole same other next only very great long short young best favourite favorite special lovely beautiful nice'.split(' '));
const FUNCTION_WORDS = new Set('was were is are of in on at and that which for with to from by but then when while as it he she they we i you my his her our their this these those there here so if or not no yes had has have did do does'.split(' '));
const cap = (w) => w.replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

// Candidates in the order they appear; each {type: person|place|object|event, x, food?}.
function anchors(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const out = []; const seen = new Set();
  const add = (type, x, extra = {}) => { const k = type + ':' + x.toLowerCase(); if (x && !seen.has(k)) { seen.add(k); out.push({ type, x, ...extra }); } };
  const taken = []; // character ranges already used, so a word is classified once
  const used = (i) => taken.some(([a, b]) => i >= a && i < b);
  const claim = (m) => taken.push([m.index, m.index + m[0].length]);

  // people: "Uncle Tunde", "Mama Ngozi", "my mother"
  for (const m of t.matchAll(new RegExp(`\\b(${HONORIFIC} [A-Z][a-z]+)`, 'g'))) { claim(m); add('person', m[1]); }
  for (const m of t.matchAll(new RegExp(`\\bmy (${RELATION})\\b`, 'gi'))) { claim(m); add('person', 'your ' + m[1].toLowerCase()); }
  // places: known cities anywhere, then "in/at/from/to Capitalised"
  for (const m of t.matchAll(CITY_RE)) { claim(m); add('place', cap(m[1].toLowerCase().replace(/\s+/g, ' '))); }
  for (const m of t.matchAll(/\b(?:in|at|from|to|near|into|around|outside)\s+(?:the\s+)?([A-Z][a-z'-]+(?:\s[A-Z][a-z'-]+)?)/g)) {
    const w = m[1];
    if (new RegExp(`^${HONORIFIC}\\b`).test(w) || STOP.has(w.split(' ')[0]) || CALENDAR.test(w)) continue;
    claim(m); add('place', w);
  }
  // other capitalised words in mid-sentence are names of people (never at the start of a sentence)
  for (const m of t.matchAll(/(?<![.!?]["”]?\s)(?<!^)\b([A-Z][a-z]{2,})\b/g)) {
    if (used(m.index) || STOP.has(m[1]) || CALENDAR.test(m[1])) continue;
    if (new RegExp(`^${HONORIFIC}$`).test(m[1])) continue;
    add('person', m[1]);
  }
  // things: "Tunde's boat", "the party jollof", "my first sewing machine"
  for (const m of t.matchAll(/\b([A-Z][a-z]+)'s\s+([a-z]{3,})\b/g)) { if (!FUNCTION_WORDS.has(m[2])) add(EVENTS.has(m[2]) ? 'event' : 'object', m[2], { food: FOODS.has(m[2]) }); }
  for (const m of t.matchAll(/\b(?:the|a|an|my|his|her|our|their|this|that)\s+((?:[a-z][a-z'-]+\s+){0,2}[a-z][a-z'-]+)/gi)) {
    let words = m[1].toLowerCase().split(' ');
    while (words.length && MODIFIERS.has(words[0])) words.shift();
    const cut = words.findIndex((w) => FUNCTION_WORDS.has(w));
    if (cut === 0) continue;
    if (cut > 0) words = words.slice(0, cut);
    if (!words.length) continue;
    if (words.length > 1 && !HEADS.has(words[words.length - 1])) words = [words[0]];
    words = words.slice(0, 2);
    const head = words[words.length - 1];
    if (GENERIC.has(head) || STOP.has(head) || (words.length === 1 && /(ly|ed)$/.test(head)) || new RegExp(`^(${RELATION})$`).test(head)) continue;
    const x = words.join(' ');
    if (EVENTS.has(head) && !FOODS.has(head)) add('event', x);
    else if (PLACE_NOUNS.has(head) && words.length === 1) add('place', 'the ' + x);
    else add('object', x, { food: words.some((w) => FOODS.has(w)) });
  }
  // events named without an article ("the storm" is caught above; "at Christmas", "during the war")
  for (const m of t.matchAll(/\b([a-z]+|Christmas|Easter|Ramadan|Eid)\b/gi)) {
    const w = m[1].toLowerCase();
    if (EVENTS.has(w) && !out.some((c) => c.x.split(' ').includes(w))) add('event', w);
  }
  return out;
}
const GENERIC = new Set('time day way thing things lot bit end one ones part kind sort moment year years week weeks morning night evening people someone something anything everything first last next same other whole only very little big good small old new table floor door wall window room corner side top back front middle edge ground roof air sky water sun moon dust rain hand hands head eyes face voice song bed'.split(' '));

// Several templates per type; a session walks through them and never asks the same question twice.
const TEMPLATES = {
  person: ['What was {X} like back then?', 'What is the first thing you remember about {X}?', 'What would {X} say about all this today?', 'What did {X} teach you?'],
  place: ['What was life like in {X}?', 'What did {X} look and sound like back then?', 'Who did you know in {X}?', 'What do you miss most about {X}?'],
  object: ['Tell me more about the {X}.', 'Where did the {X} come from?', 'What was special about the {X}?', 'Who looked after the {X}?'],
  food: ['Tell me more about the {X}.', 'Who first made the {X} for you?', 'What did the {X} smell like when it was ready?', 'When did you make the {X} for others?'],
  event: ['What happened after that?', 'How did that day end?', 'What do you remember most about it?', 'Who was there with you?'],
};
const CLOSERS = ['Is there anything else you remember about that time?', 'What else would you like the family to know about this?', 'Who should hear this story first?', 'What is a small detail you have never told anyone?', 'If you could go back there for one hour, what would you do?', 'What did you learn from all this?'];
const norm = (q) => String(q || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const TYPE_ORDER = ['person', 'place', 'object', 'event'];

// asked: every question already put to her this session. Returns { question, type } and never repeats one.
function followUp(story, map, asked = []) {
  const mode = story.mode;
  const last = story.answers[story.answers.length - 1]?.text || '';
  const g = (map.gaps || [])[0];
  const used = new Set((asked || []).map(norm));
  // Recipes: cooking gaps are more useful than a generic template, and they are anchored on the dish.
  if (mode === 'recipe' && g && g.field !== 'ingredients') {
    const dish = story.title || map.title || 'it';
    const q = { quantities: gapQuestion(map, mode), times: `How long does the ${dish} cook for?`, heat: `How hot should the fire be for the ${dish}?`, doneness: `How do you know the ${dish} is ready?`, secret: `What is the secret to the ${dish}?` }[g.field];
    if (q && !used.has(norm(q))) return { question: q, type: 'recipe' };
  }
  const cands = anchors(last);
  // Rotate: try a different kind of anchor than last turn, in the person, place, thing, event order.
  cands.sort((a, b) => ((a.type === story.lastAnchor) - (b.type === story.lastAnchor)) || (TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)));
  const fill = (tpl, x) => tpl.replace('{X}', x);
  for (const c of cands) {
    const list = TEMPLATES[c.type === 'object' && c.food ? 'food' : c.type];
    // Rotate through the type's templates: start after as many as this session has already asked of this type.
    const rxs = list.map((t) => new RegExp('^' + norm(t.replace('{X}', 'xxslot')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('xxslot', '.+') + '$'));
    const offset = [...used].filter((u) => rxs.some((r) => r.test(u))).length;
    for (let i = 0; i < list.length; i++) {
      const q = fill(list[(offset + i) % list.length], c.x);
      if (!used.has(norm(q))) return { question: q, type: c.type };
    }
  }
  for (const t of TEMPLATES.event) if (!used.has(norm(t))) return { question: t, type: 'event' };
  for (const q of CLOSERS) if (!used.has(norm(q))) return { question: q, type: 'closer' };
  return { question: `Tell me one more thing you remember about “${clip(last.split(/[.!?]/)[0], 40)}”.`, type: 'closer' };
}
function followUpQuestion(story, map, asked = []) {
  const r = followUp(story, map, asked);
  story.lastAnchor = r.type;
  return r.question;
}
// First thing a follow-up would anchor on, as text ("Uncle Tunde", "the jetty").
function pickAnchor(text) {
  const c = anchors(text)[0];
  if (!c) return '';
  return c.type === 'object' ? 'the ' + c.x : c.x;
}

// A hard deadline: whatever the model client does, the turn never waits longer than the budget.
const withDeadline = (p, ms) => new Promise((resolve, reject) => {
  if (!Number.isFinite(ms)) ms = 1500;
  const t = setTimeout(() => reject(Object.assign(new Error('ollama: the story model missed its time budget'), { connector: 'ollama', timeout: true })), Math.max(1, ms));
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});
const askedBefore = (person, story) => [...person.stories.flatMap((s) => s.answers.map((a) => a.question)), ...person.stories.map((s) => s.pendingQuestion), story.pendingQuestion].filter(Boolean);

// One model call per answer: update the map and pick the next question.
// Strict JSON; a junk reply gets one retry with a one-field prompt, but only while the budget lasts and never after
// a timeout. When the model cannot help, the follow-up is built from her last answer (never a canned question).
async function updateStory(llm, person, story, recalled, onWarn = () => {}, { budgetMs } = {}) {
  // Floor 1.5 s, ceiling 6 s; NaN or negative values fall back to the default. Monotonic clock.
  const budget = clampBudget(budgetMs ?? process.env.SKALD_TURN_MODEL_MS, { max: 6000, dflt: 4500 });
  const deadline = mono() + budget;
  const attempts = [
    { prompt: mapPrompt(person, story, recalled), schema: SCHEMAS[story.mode === 'recipe' ? 'recipe' : 'story'], tokens: 80 },
    { prompt: tinyPrompt(story), schema: SCHEMAS.tiny, tokens: 40 },
  ];
  let map = null, source = 'local', err = null, nextQ = '';
  for (let i = 0; i < attempts.length; i++) {
    const left = deadline - mono();
    if (left < (i === 0 ? 1 : 1200)) { if (i === 0) err = Object.assign(new Error('ollama: no time budget left for the story model'), { connector: 'ollama' }); break; }
    let out;
    try {
      out = await withDeadline(llm.chat([
        { role: 'system', content: SYSTEM_INTERVIEW() },
        { role: 'user', content: attempts[i].prompt },
      ], { json: true, schema: attempts[i].schema, maxTokens: attempts[i].tokens, timeoutMs: left, earlyKey: 'next_question' }), left);
    } catch (e) { err = e; break; } // down or too slow: retrying would only burn more of the turn
    const o = parseJSON(out);
    if (!usable(o)) { err = new Error('ollama: returned junk instead of JSON'); err.connector = 'ollama'; continue; }
    err = null; source = 'ollama';
    if (i === 0) {
      // "what happened" is the story she just told; the small model is not asked to restate it.
      if (empty(o.what) && empty(story.map?.what)) {
        const all = story.answers.map((a) => a.text).join(' ');
        if (all.split(/\s+/).length >= 12) o.what = clip(all, 200);
      }
      // The model may be cut off right after next_question: fill what it did not say from her own words.
      const base = stripMap(heuristicMap(story.answers, story.mode, story.map || {}));
      const raw = { ...base };
      for (const k of Object.keys(o)) if (!empty(o[k]) && !(Array.isArray(o[k]) && !o[k].length)) raw[k] = o[k];
      raw.gaps = o.gaps;
      map = normalizeMap(raw, story.mode, story.map || {});
    } else { map = heuristicMap(story.answers, story.mode, story.map || {}); nextQ = str(o.next_question); }
    break;
  }
  if (err) onWarn(err);
  if (!map) map = heuristicMap(story.answers, story.mode, story.map || {});
  if (!nextQ) nextQ = map.next_question;
  if (!story.title && map.title) story.title = map.title;
  if (!map.title) map.title = story.title || guessTitle(story);
  if (!story.title) story.title = map.title;
  story.map = map;
  const asked = askedBefore(person, story);
  const good = nextQ && nextQ.length < 220 && nextQ.length > 8 && !map.complete && !asked.some((q) => norm(q) === norm(nextQ));
  const question = good ? nextQ : followUpQuestion(story, map, asked);
  return { map, question, source, fallback: !good };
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
    // A hard budget, like an interview turn: a slow small model must not hold the page for 15+ seconds. On timeout
    // the chapter is assembled from her own words, which is what a 160-token local model would have produced anyway.
    const budget = clampBudget(process.env.SKALD_CHAPTER_MODEL_MS, { max: 9000, dflt: 9000 });
    const out = await withDeadline(llm.chat([
      { role: 'system', content: 'You turn an elder\'s spoken answers into a chapter of a family storybook. Return ONLY JSON.' },
      { role: 'user', content: `Write a warm first-person chapter in ${person.name}'s own voice from these answers.
Rules: use her words and quote her phrases; keep her sentences where you can; do NOT add any name, place, date, number or event she did not say.
Anything unknown (${unknown}) must appear as "${ASK}". 150 to 350 words, 2 to 5 short paragraphs, Markdown paragraphs only, no headings.
Answers:\n${qa}\n
JSON: {"title":"short title in her words","chapter":"markdown","pull_quote":"one exact sentence she said"}` },
    ], { json: true, timeoutMs: budget }), budget);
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
  followUpQuestion, pickAnchor, anchors, SCHEMAS, askedBefore,
  STORY_FIELDS, RECIPE_FIELDS, fieldsFor, ASK, parseJSON, normalizeMap, heuristicMap, filledFields,
  gapQuestion, openingQuestion, relativeWhen, updateStory, writeChapter, localChapter, findInventedFacts,
  recipeCard, pullQuote, firstName,
};
