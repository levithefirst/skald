// Skald service: ties the connectors, memory, interviewer and chapters together.
// All clients are injectable so tests can mock every connector.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const clients = require('./clients');
const { createMemory } = require('./memory');
const iv = require('./interview');
const chapters = require('./chapters');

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
    const prior = person.stories.flatMap((s) => s.answers.map((a) => ({ id: a.id, text: a.text, title: s.title, storyId: s.id, at: a.at })));
    const latest = prior.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    // A fresh session queries the most recent answers so a just-told detail outranks older seed memories.
    const q = (!fresh && story && story.answers.length
      ? `${story.title}. ${story.answers.map((a) => a.text).join(' ')}`
      : (latest ? prior.slice(-3).map((a) => a.text).join(' ') : `${person.name} family stories`)).slice(0, 1500);
    const r = await memory(warns).recall(person, q, 6);
    recalled = r.items; memorySource = r.source;
    let pool = recalled;
    if (!fresh && story && story.answers.length && recalled.some((x) => x.storyId === story.id)) {
      pool = recalled.filter((x) => x.storyId === story.id);
    } else if (latest && recalled.some((x) => x.id === latest.id || (x.text && String(x.text).includes(String(latest.text).slice(0, 24))))) {
      pool = recalled.filter((x) => x.id === latest.id || (x.text && String(x.text).includes(String(latest.text).slice(0, 24))));
    }
    const hit = memorySource === 'pinecone' && pool.length ? pool.slice().sort((a, b) => (b.score || 0) - (a.score || 0))[0] : null;
    const question = iv.openingQuestion(person, story, new Date(), hit);
    if (!story) { story = newStoryObj(mode); person.stories.push(story); }
    story.pendingQuestion = question;
    store.people.save(person);
    return { person: personView(person), story: view(story), question, audioUrl: await tts(question, warns), recalled: recalled.map(recallView), memory: memorySource, warnings: warns };
  }

  async function answer(personId, storyId, input) {
    const warns = [];
    const person = getPerson(personId);
    const story = person.stories.find((s) => s.id === storyId);
    if (!story) { const e = new Error('Story not found'); e.status = 404; throw e; }
    const a = { id: `${person.id}-${store.rid(8)}`, at: new Date().toISOString(), question: story.pendingQuestion || '', text: '' };
    if (input.audio && input.audio.length) {
      const ext = /mp4|m4a|aac/.test(input.mime) ? '.m4a' : /ogg/.test(input.mime) ? '.ogg' : /mpeg|mp3/.test(input.mime) ? '.mp3' : /wav/.test(input.mime) ? '.wav' : '.webm';
      const rel = `audio/${person.id}/${a.id}${ext}`;
      store.ensureDir(path.dirname(store.p(rel)));
      fs.writeFileSync(store.p(rel), input.audio);
      a.clip = { path: rel, mime: input.mime || 'audio/webm', demo: input.demo || false };
      if (input.text) a.text = String(input.text).trim();
      else {
        try { a.text = await dg.transcribe(input.audio, input.mime); mark('deepgram', true); } catch (e) { warner(warns)(e); }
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
    story.answers.push(a);
    const mem = memory(warns);
    await mem.remember(person, story, a); // upsert first so a later "new story" open can recall this turn
    const rec = await mem.recall(person, a.text, 5);
    const { question, source } = await iv.updateStory(llm, person, story, rec.items, warner(warns));
    if (source === 'ollama') mark('ollama', true);
    mem.remember(person, story, a).catch(() => {});
    story.pendingQuestion = question;
    store.people.save(person);
    const engine = source === 'ollama' ? `${llm.model || 'story model'} ${llm.backend === 'local' ? '(on this Sprite)' : '(Ollama Cloud)'}` : 'built-in interviewer';
    return { engine, transcript: a.text, story: view(story), question, audioUrl: await tts(question, warns), recalled: rec.items.filter((r) => r.storyId !== story.id).slice(0, 3).map(recallView), memory: rec.source, warnings: warns };
  }

  async function makeChapter(personId, storyId) {
    const warns = [];
    const person = getPerson(personId);
    const story = person.stories.find((s) => s.id === storyId);
    if (!story || !story.answers.length) { const e = new Error('Tell Skald a story first'); e.status = 400; throw e; }
    const written = story.mode === 'recipe'
      ? { title: story.title || story.map?.title || 'A family recipe', body: '', pullQuote: iv.pullQuote(story), source: 'local' }
      : await iv.writeChapter(llm, person, story, warner(warns));
    const ch = await chapters.buildChapter(person, story, written);
    store.people.save(person);
    // Public-sandbox guests never write into the real Box storybook.
    if (!person.guest) {
      const boxRes = await chapters.syncToBox(bx, ch);
      if (boxRes.ok) mark('box', true); else warner(warns)({ connector: 'box', message: boxRes.error });
    }
    // Tag the stored memories with the chapter id.
    const mem = memory([]);
    for (const a of story.answers) mem.remember(person, story, a).catch(() => {});
    return { chapter: chapterView(ch), warnings: warns };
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

  return { open, answer, makeChapter, resync, tts, health, personView, chapterView, newStoryObj, getPerson, memoryFor: () => memory([]), engineLabel: () => (llm.backend === 'local' ? `${llm.model} (on this Sprite; Ollama Cloud needs credits)` : llm.model || 'story model') };
}

module.exports = { createSkald };
