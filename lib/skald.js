// Skald service: ties the connectors, memory, interviewer and chapters together.
// All clients are injectable so tests can mock every connector.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const clients = require('./clients');
const { createMemory } = require('./memory');
const iv = require('./interview');
const chapters = require('./chapters');
const timing = require('./timing');
const { clampBudget } = require('./budget');

function createSkald(deps = {}) {
  const dg = deps.deepgram || clients.deepgram();
  const llm = deps.ollama || clients.ollama();
  const pc = deps.pinecone || clients.pinecone();
  const bx = deps.box || clients.box();
  const health = {}; // connector -> {ok, message, at}

  const mark = (name, ok, message = '') => { health[name] = { ok, message, at: new Date().toISOString() }; };
  function warner(list) {
    return (e) => {
      const connector = e.connector || String(e.message).split(':')[0] || 'skald';
      mark(connector, false, e.message);
      if (list.some((w) => w.connector === connector)) return;
      list.push({ connector, message: friendly(connector, e) });
    };
  }
  function friendly(c, e) {
    const what = { deepgram: 'Speech', ollama: 'The story model', pinecone: 'Memory (Pinecone)', box: 'Box' }[c] || c;
    const fb = { deepgram: 'you can type the answer instead', ollama: 'using the simple built-in interviewer', pinecone: 'using the memory on this Sprite', box: 'saved on the Sprite, retry later' }[c] || 'carrying on';
    return `${what} is unavailable (${String(e.message).replace(/^\w+: /, '').slice(0, 90)}). ${fb[0].toUpperCase() + fb.slice(1)}.`;
  }
  const memory = (warns) => createMemory(pc, { onWarn: warner(warns) });

  async function tts(text, warns = []) {
    const file = store.p('tts', store.sha1((process.env.SKALD_VOICE || '') + text) + '.mp3');
    if (!fs.existsSync(file)) {
      try {
        const buf = await dg.speak(text);
        store.ensureDir(path.dirname(file));
        fs.writeFileSync(file, buf);
        mark('deepgram', true);
      } catch (e) { warner(warns)(e); return null; }
    }
    return '/api/tts/' + path.basename(file);
  }

  // Deferred TTS: return the (deterministic) audio URL at once and synthesize in the background. The /api/tts
  // route waits for the in-flight job, so the browser starts playing as soon as Deepgram finishes.
  const inflight = new Map();
  const ttsName = (text) => store.sha1((process.env.SKALD_VOICE || '') + text) + '.mp3';
  function ttsUrl(text) {
    const name = ttsName(text), file = store.p('tts', name);
    if (!fs.existsSync(file) && !inflight.has(name)) {
      const job = (async () => {
        try {
          const buf = await dg.speak(text);
          store.ensureDir(path.dirname(file));
          fs.writeFileSync(file, buf);
          mark('deepgram', true);
        } catch (e) { mark('deepgram', false, e.message); }
      })();
      inflight.set(name, job);
      job.finally(() => inflight.delete(name));
    }
    return '/api/tts/' + name;
  }
  async function ttsFile(name) {
    if (inflight.has(name)) await inflight.get(name);
    const file = store.p('tts', name);
    return fs.existsSync(file) ? file : null;
  }
  // Sandbox guests never see "offline" notices for the model or memory: the fallbacks are written to be good.
  const forGuest = (person, warns) => (person.guest ? warns.filter((w) => w.connector !== 'ollama' && w.connector !== 'pinecone') : warns);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function getPerson(id) {
    const p = store.people.get(id);
    if (!p) { const e = new Error('No storyteller with that id'); e.status = 404; throw e; }
    return p;
  }
  function newStoryObj(mode) {
    return { id: store.rid(8), mode: mode === 'recipe' ? 'recipe' : 'story', title: '', answers: [], map: { gaps: iv.fieldsFor(mode).map(([field, label]) => ({ field, label, question: '' })) }, createdAt: new Date().toISOString() };
  }
  function currentStory(person, mode) {
    return person.stories.filter((s) => s.mode === mode && !s.chapterId).sort((a, b) => lastAt(b).localeCompare(lastAt(a)))[0];
  }
  const lastAt = (s) => s.answers[s.answers.length - 1]?.at || s.createdAt;
  function view(story) {
    return { id: story.id, mode: story.mode, title: story.title, answers: story.answers.map(({ id, question, text, at, clip }) => ({ id, question, text, at, demo: clip?.demo || false })), gaps: story.map?.gaps || [], fields: iv.fieldsFor(story.mode).map(([field, label]) => ({ field, label, filled: !(story.map?.gaps || []).some((g) => g.field === field) })), complete: !!story.map?.complete, chapterId: story.chapterId || null };
  }

  async function open(personId, mode = 'story', { fresh = false } = {}) {
    const warns = [];
    const person = getPerson(personId);
    mode = mode === 'recipe' ? 'recipe' : 'story';
    const today = new Date().toISOString().slice(0, 10);
    if (person.sessions[person.sessions.length - 1]?.date !== today) person.sessions.push({ id: store.rid(6), date: today, mode });
    let story = fresh ? null : currentStory(person, mode);
    let recalled = [], memorySource = 'none';
    const prior = person.stories.flatMap((s) => s.answers.map((a) => ({ id: a.id, text: a.text, title: s.title, storyId: s.id, at: a.at, origin: a.origin })));
    const byNewest = (xs) => xs.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const latest = byNewest(prior)[0];
    // A guest's own answers outrank the seeded ones, however old the seeds' timestamps look.
    const latestGuest = person.guest ? byNewest(prior.filter((x) => x.origin === 'guest'))[0] : null;
    const anchorAns = latestGuest || latest;
    const mem = memory(warns);
    await mem.flush(person.family, 2000); // an answer told seconds ago may still be on its way to Pinecone
    // The query is the newest answer itself, so it is its own nearest neighbour in the namespace.
    const q = (!fresh && story && story.answers.length
      ? `${story.title}. ${story.answers.map((a) => a.text).join(' ')}`
      : (anchorAns ? anchorAns.text : `${person.name} family stories`)).slice(0, 1500);
    // Bounded: if Pinecone (or the gateway) is slow, open with the local copy instead of making the visitor wait.
    const r = await mem.recall(person, q, 6, { expectId: latestGuest ? latestGuest.id : '', timeoutMs: Number(process.env.SKALD_OPEN_RECALL_MS || 2500) });
    recalled = r.items; memorySource = r.source;
    let hit = null;
    if (latestGuest) {
      const mine = recalled.filter((x) => x.origin === 'guest').sort((a, b) => (b.ts || 0) - (a.ts || 0));
      if (memorySource === 'pinecone' && mine.length) hit = mine[0];
      else {
        // Pinecone did not return it in time (or is down): still open with the guest's own answer, from local
        // notes, and say so. Never present a seeded memory as the guest's.
        hit = { id: latestGuest.id, title: latestGuest.title, text: latestGuest.text, sessionDate: latestGuest.at.slice(0, 10), storyId: latestGuest.storyId };
        recalled = [hit, ...recalled.filter((x) => x.id !== hit.id)];
        memorySource = 'local';
      }
    } else {
      let pool = recalled;
      if (!fresh && story && story.answers.length && recalled.some((x) => x.storyId === story.id)) {
        pool = recalled.filter((x) => x.storyId === story.id);
      } else if (latest && recalled.some((x) => x.id === latest.id || (x.text && String(x.text).includes(String(latest.text).slice(0, 24))))) {
        pool = recalled.filter((x) => x.id === latest.id || (x.text && String(x.text).includes(String(latest.text).slice(0, 24))));
      }
      hit = memorySource === 'pinecone' && pool.length ? pool.slice().sort((a, b) => (b.score || 0) - (a.score || 0))[0] : null;
    }
    // The "Remembering" line in the UI shows recalled[0], so the memory the opening quotes goes first.
    if (hit) recalled = [hit, ...recalled.filter((x) => x.id !== hit.id)];
    const question = iv.openingQuestion(person, story, new Date(), hit);
    if (!story) { story = newStoryObj(mode); person.stories.push(story); }
    story.pendingQuestion = question;
    store.people.save(person);
    return { person: personView(person), story: view(story), question, audioUrl: ttsUrl(question), recalled: recalled.map(recallView), memory: memorySource, warnings: forGuest(person, warns) };
  }

  async function answer(personId, storyId, input) {
    const tm = timing.start('answer', String(personId).slice(0, 14));
    const warns = [];
    const person = getPerson(personId);
    const story = person.stories.find((s) => s.id === storyId);
    if (!story) { const e = new Error('Story not found'); e.status = 404; throw e; }
    const a = { id: `${person.id}-${store.rid(8)}`, at: new Date().toISOString(), question: story.pendingQuestion || '', text: '', origin: person.guest ? 'guest' : 'user' };
    if (input.audio && input.audio.length) {
      const ext = /mp4|m4a|aac/.test(input.mime) ? '.m4a' : /ogg/.test(input.mime) ? '.ogg' : /mpeg|mp3/.test(input.mime) ? '.mp3' : /wav/.test(input.mime) ? '.wav' : '.webm';
      const rel = `audio/${person.id}/${a.id}${ext}`;
      store.ensureDir(path.dirname(store.p(rel)));
      fs.writeFileSync(store.p(rel), input.audio);
      a.clip = { path: rel, mime: input.mime || 'audio/webm', demo: input.demo || false };
      if (input.text) a.text = String(input.text).trim();
      else {
        try { a.text = await dg.transcribe(input.audio, input.mime); mark('deepgram', true); } catch (e) { warner(warns)(e); }
        tm.mark('stt');
      }
      if (!a.text) {
        store.people.save(person);
        return { needText: true, clipId: a.id, warnings: warns.length ? warns : [{ connector: 'deepgram', message: 'I could not hear any words in that. Try again, or type it.' }], pendingClip: a.clip };
      }
    } else if (input.text) {
      a.text = String(input.text).trim().slice(0, 5000);
      if (input.clipPath && /^audio\/[a-z0-9-]+\/[a-z0-9-]+\.\w+$/.test(input.clipPath)) a.clip = { path: input.clipPath, mime: input.clipMime || 'audio/webm', demo: false };
    } else {
      const e = new Error('Send audio or text'); e.status = 400; throw e;
    }
    tm.mark('input');
    story.answers.push(a);
    const mem = memory(warns);
    // The Pinecone upsert starts now, in parallel with the model, and is tracked so the next session waits for it.
    // It is not on the path of this response.
    const bg0 = timing.now();
    const writeP = mem.remember(person, story, a);
    writeP.then(() => timing.log('answer', `${String(personId).slice(0, 14)} bg upsert done ${Math.round(timing.now() - bg0)}ms after the answer arrived`));
    const recallP = mem.recall(person, a.text, 5);
    const none = { source: 'none', items: [] };
    // Earlier memories are only context for the model; do not let a slow lookup hold the turn.
    const rec = await Promise.race([recallP, sleep(Number(process.env.SKALD_RECALL_CAP_MS || 500)).then(() => none)]);
    tm.mark('recall');
    // Whole-turn cap (default 6 s, monotonic clock): the model gets what is left of it, and a watchdog answers with
    // the built-in follow-up if the model stage has not finished by then, whatever Ollama is doing.
    const cap = clampBudget(process.env.SKALD_TURN_CAP_MS, { max: 6000, dflt: 6000 });
    // The model gets the real remaining turn time (minus a margin for saving and replying). SKALD_TURN_MODEL_MS can
    // only lower that, never raise it.
    const envMs = Number(process.env.SKALD_TURN_MODEL_MS);
    const remaining = cap - tm.elapsed() - 450;
    const modelBudget = clampBudget(envMs > 0 ? Math.min(envMs, remaining) : remaining, { max: 6000 });
    let dog; const watchdog = new Promise((r) => { dog = setTimeout(() => r(null), Math.max(300, cap - tm.elapsed() - 100)); });
    let turn = await Promise.race([iv.updateStory(llm, person, story, rec.items, warner(warns), { budgetMs: modelBudget }), watchdog]);
    clearTimeout(dog);
    if (!turn) {
      warner(warns)(Object.assign(new Error('ollama: the story model did not answer in time'), { connector: 'ollama' }));
      const map = story.map || { gaps: [] };
      turn = { map, question: iv.followUpQuestion(story, map, iv.askedBefore(person, story)), source: 'local', fallback: true };
    }
    const { question, source, fallback } = turn;
    tm.mark('model');
    if (source === 'ollama') mark('ollama', true);
    story.pendingQuestion = question;
    store.people.save(person);
    tm.mark('save');
    const audioUrl = ttsUrl(question);
    tm.mark('tts_start');
    // Background: once the first upsert lands, rewrite it with the map's people/places/years.
    writeP.then(() => memory([]).remember(person, story, a)).catch(() => {});
    const engine = source === 'ollama' ? `${llm.model || 'story model'} ${llm.backend === 'local' ? '(on this Sprite)' : '(Ollama Cloud)'}` : 'built-in interviewer';
    tm.done(`question from ${fallback ? 'follow-up fallback' : 'model'}, recall=${rec.source}`);
    return { engine, transcript: a.text, story: view(story), question, audioUrl, recalled: rec.items.filter((r) => r.storyId !== story.id).slice(0, 3).map(recallView), memory: rec.source, warnings: forGuest(person, warns) };
  }

  // background=true returns as soon as the chapter exists on the Sprite (QR and listen page work at once);
  // the Box filing continues behind it and its result is read from chapterStatus().
  async function makeChapter(personId, storyId, { background = false } = {}) {
    const warns = [];
    const person = getPerson(personId);
    const story = person.stories.find((s) => s.id === storyId);
    if (!story || !story.answers.length) { const e = new Error('Tell Skald a story first'); e.status = 400; throw e; }
    const written = story.mode === 'recipe'
      ? { title: story.title || story.map?.title || 'A family recipe', body: '', pullQuote: iv.pullQuote(story), source: 'local' }
      : await iv.writeChapter(llm, person, story, warner(warns));
    const ch = await chapters.buildChapter(person, story, written);
    store.people.save(person);
    // Tag the stored memories with the chapter id (background).
    setImmediate(() => { const mem = memory([]); for (const a of story.answers) mem.remember(person, story, a).catch(() => {}); });
    // Public-sandbox guests never write into the real Box storybook.
    if (!person.guest) {
      const sync = async () => {
        const boxRes = await chapters.syncToBox(bx, ch);
        mark('box', boxRes.ok, boxRes.ok ? '' : boxRes.error);
        return boxRes;
      };
      if (background) {
        boxPending.add(ch.id);
        sync().finally(() => boxPending.delete(ch.id));
        return { chapter: chapterView({ ...ch, box: { pending: true } }), warnings: forGuest(person, warns) };
      }
      const boxRes = await sync();
      if (!boxRes.ok) warner(warns)({ connector: 'box', message: boxRes.error });
    }
    return { chapter: chapterView(ch), warnings: forGuest(person, warns) };
  }
  const boxPending = new Set();
  function chapterStatus(id) {
    const ch = store.chapters.get(id);
    if (!ch) { const e = new Error('Chapter not found'); e.status = 404; throw e; }
    return { chapter: chapterView(boxPending.has(id) ? { ...ch, box: { pending: true } } : ch) };
  }

  async function resync(chapterId) {
    const ch = store.chapters.get(chapterId);
    if (!ch) { const e = new Error('Chapter not found'); e.status = 404; throw e; }
    const r = await chapters.syncToBox(bx, ch);
    mark('box', r.ok, r.error || '');
    return { chapter: chapterView(ch), warnings: r.ok ? [] : [{ connector: 'box', message: friendly('box', { message: r.error }) }] };
  }

  function personView(p) {
    return { id: p.id, name: p.name, family: p.family, sessions: p.sessions.length, stories: p.stories.filter((s) => s.answers.length).length };
  }
  function recallView(r) { return { title: r.title, text: String(r.text).slice(0, 160), sessionDate: r.sessionDate, storyId: r.storyId }; }
  function chapterView(ch) {
    return { id: ch.id, title: ch.title, mode: ch.mode, number: ch.number, personName: ch.personName, date: ch.date, pullQuote: ch.pullQuote, listen: `/s/${ch.id}`, tag: `/s/${ch.id}/tag`, html: `/s/${ch.id}/page`, qr: `/s/${ch.id}/qr.png`, box: ch.box, clips: ch.clips.length, demo: ch.clips.some((c) => c.demo) };
  }

  // Load the Sprite model so the first real turn is not a cold start. No-op for mock/cloud-only clients.
  const warm = (opts) => (typeof llm.warm === 'function' ? llm.warm(opts).catch(() => false) : Promise.resolve(false));

  return { warm, open, answer, makeChapter, chapterStatus, ttsFile, ttsUrl, resync, tts, health, personView, chapterView, newStoryObj, getPerson, memoryFor: () => memory([]), engineLabel: () => (llm.backend === 'local' ? `${llm.model} (on this Sprite; Ollama Cloud needs credits)` : llm.model || 'story model') };
}

module.exports = { createSkald };
