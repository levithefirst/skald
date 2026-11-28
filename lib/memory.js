// Memory: every answer is embedded with Pinecone hosted inference and upserted
// into the family's namespace. A local copy (sparse hashed vectors) is always
// kept so recall still works when Pinecone is unreachable.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { localEmbed } = require('./clients');
const timing = require('./timing');

// The two memory files used to be re-read, pretty-printed and rewritten (synchronously) on every answer, and they
// only ever grew, so each answer froze the event loop for longer as the sandbox filled up. Now each file is loaded
// once per process, kept in memory, and written back compactly and off the hot path (debounced, atomic rename).
const files = new Map(); // file -> { data, timer, dirty }
function entry(file, fallback) {
  let e = files.get(file);
  if (!e) { e = { data: store.readJSON(file, fallback), timer: null, dirty: false }; files.set(file, e); }
  return e;
}
function writeNow(file, e) {
  e.dirty = false; clearTimeout(e.timer); e.timer = null;
  store.ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(e.data));
  fs.renameSync(tmp, file);
}
function touch(file, e) {
  e.dirty = true;
  if (e.timer) return;
  e.timer = setTimeout(() => {
    e.timer = null;
    const t0 = timing.now();
    fs.promises.writeFile(file + '.tmp', JSON.stringify(e.data)).then(() => fs.promises.rename(file + '.tmp', file))
      .then(() => timing.log('memory', `persisted ${path.basename(file)} in ${Math.round(timing.now() - t0)}ms`))
      .catch(() => { e.dirty = true; });
    e.dirty = false;
  }, 1500);
  e.timer.unref?.();
}
// For scripts and shutdown: write whatever is still waiting.
function flushAll() { for (const [file, e] of files) if (e.dirty) writeNow(file, e); }
process.on('exit', flushAll);

const EMB_MAX = Number(process.env.SKALD_EMB_CACHE_MAX || 500);
const round = (v) => v.map((x) => +x.toFixed(5));

// Upserts still in flight, per namespace. A new session waits for them (flush) so it can recall an answer
// that was only just told, even though the answer request itself did not wait for Pinecone.
const pending = new Map();
function track(ns, p) {
  const set = pending.get(ns) || new Set();
  pending.set(ns, set);
  set.add(p);
  p.finally(() => { set.delete(p); if (!set.size) pending.delete(ns); }).catch(() => {});
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function createMemory(pc, { onWarn = () => {} } = {}) {
  async function flush(ns, ms = 4000) {
    const set = pending.get(ns);
    if (set && set.size) await Promise.race([Promise.allSettled([...set]), wait(ms)]);
  }

  const localFile = () => store.p('memory.json');
  const cacheFile = () => store.p('embcache.json');
  // Local copy of every memory, by namespace. Guest namespaces whose guest has expired are dropped when it loads.
  const local = () => {
    const e = entry(localFile(), {});
    if (!e.pruned) {
      e.pruned = true;
      for (const ns of Object.keys(e.data)) if (ns.startsWith('guest-') && !fs.existsSync(store.people.file(ns))) { delete e.data[ns]; touch(localFile(), e); }
    }
    return e.data;
  };

  const sparse = (v) => { const o = {}; v.forEach((x, i) => { if (x) o[i] = +x.toFixed(4); }); return o; };
  const dot = (a, b) => { let s = 0; for (const k in a) if (b[k]) s += a[k] * b[k]; return s; };

  async function embed(text, inputType) {
    const e = entry(cacheFile(), {});
    const key = store.sha1(inputType + '|' + text);
    if (e.data[key]) return e.data[key];
    const [v] = await pc.embed([text], inputType);
    if (!v) throw new Error('pinecone: empty embedding');
    e.data[key] = round(v);
    const keys = Object.keys(e.data); // oldest first: keep the cache a fixed size
    for (let i = 0; i < keys.length - EMB_MAX; i++) delete e.data[keys[i]];
    touch(cacheFile(), e);
    return v;
  }

  function meta(person, story, answer, sessionDate) {
    const m = story.map || {};
    const list = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(String).filter(Boolean).slice(0, 20);
    return {
      person: person.id, personName: person.name, sessionDate: sessionDate || answer.at.slice(0, 10),
      chapterId: story.chapterId || '', storyId: story.id, title: story.title || m.title || '',
      mode: story.mode || 'story', clipPath: answer.clip?.path || '',
      ts: Date.parse(answer.at) || Date.now(), origin: answer.origin || 'seed',
      people: list(m.people), places: list(m.places), years: list(m.years).map(String),
      text: String(answer.text).slice(0, 1000),
    };
  }

  function remember(person, story, answer, sessionDate) {
    const p = rememberNow(person, story, answer, sessionDate);
    track(person.family, p);
    return p;
  }
  async function rememberNow(person, story, answer, sessionDate) {
    const ns = person.family;
    const metadata = meta(person, story, answer, sessionDate);
    const all = local();
    all[ns] = (all[ns] || []).filter((e) => e.id !== answer.id);
    all[ns].push({ id: answer.id, local: sparse(localEmbed(answer.text + ' ' + metadata.title)), metadata });
    touch(localFile(), entry(localFile(), {}));
    try {
      const values = await embed(answer.text, 'passage');
      await pc.upsert(ns, [{ id: answer.id, values, metadata }]);
      return { pinecone: true };
    } catch (e) {
      onWarn(e);
      return { pinecone: false, error: e.message };
    }
  }

  // expectId: an answer id we know was upserted. Pinecone serverless is eventually consistent, so keep asking
  // for a moment until that answer shows up (it is the one a returning guest should be reminded of).
  async function recall(person, text, k = 5, { expectId = '', timeoutMs = 0 } = {}) {
    try {
      const viaPinecone = async () => {
        const vector = await embed(text, 'query');
        const q = () => pc.query(person.family, vector, { topK: k, filter: { person: { $eq: person.id } } });
        let matches = await q();
        const localHas = (local()[person.family] || []).some((e) => e.metadata.person === person.id);
        const missing = () => (expectId ? !matches.some((m) => m.id === expectId) : !matches.length) && localHas;
        for (let i = 0; i < (expectId ? 4 : 3) && missing(); i++) {
          await wait(expectId ? 450 : 400);
          matches = await q();
        }
        return { source: 'pinecone', items: matches.map((m) => ({ id: m.id, score: m.score, ...m.metadata })) };
      };
      if (!timeoutMs) return await viaPinecone();
      let t; const slow = new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('pinecone: too slow, using the local copy'), { connector: 'pinecone' })), timeoutMs); });
      return await Promise.race([viaPinecone(), slow]).finally(() => clearTimeout(t));
    } catch (e) {
      onWarn(e);
      const q = sparse(localEmbed(text));
      const items = (local()[person.family] || [])
        .filter((e2) => e2.metadata.person === person.id)
        .map((e2) => ({ id: e2.id, score: dot(q, e2.local), ...e2.metadata }))
        .sort((a, b) => b.score - a.score).slice(0, k);
      return { source: 'local', items };
    }
  }

  async function forgetFamily(ns) {
    delete local()[ns];
    touch(localFile(), entry(localFile(), {}));
    await pc.deleteNamespace(ns);
  }

  return { remember, recall, forgetFamily, flush, persist: async () => flushAll() };
}

// Drop a namespace's local copy (an expired sandbox guest) without touching Pinecone.
function forgetLocal(ns) {
  const e = entry(store.p('memory.json'), {});
  if (e.data[ns]) { delete e.data[ns]; touch(store.p('memory.json'), e); }
}

module.exports = { createMemory, flushAll, forgetLocal };
