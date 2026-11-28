// Memory: every answer is embedded with Pinecone hosted inference and upserted
// into the family's namespace. A local copy (sparse hashed vectors) is always
// kept so recall still works when Pinecone is unreachable.
const store = require('./store');
const { localEmbed } = require('./clients');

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
  let embCache = null;

  const sparse = (v) => { const o = {}; v.forEach((x, i) => { if (x) o[i] = +x.toFixed(4); }); return o; };
  const dot = (a, b) => { let s = 0; for (const k in a) if (b[k]) s += a[k] * b[k]; return s; };

  async function embed(text, inputType) {
    embCache = embCache || store.readJSON(cacheFile(), {});
    const key = store.sha1(inputType + '|' + text);
    if (embCache[key]) return embCache[key];
    const [v] = await pc.embed([text], inputType);
    if (!v) throw new Error('pinecone: empty embedding');
    embCache[key] = v;
    store.writeJSON(cacheFile(), embCache);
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
    const local = store.readJSON(localFile(), {});
    local[ns] = (local[ns] || []).filter((e) => e.id !== answer.id);
    local[ns].push({ id: answer.id, local: sparse(localEmbed(answer.text + ' ' + metadata.title)), metadata });
    store.writeJSON(localFile(), local);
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
  async function recall(person, text, k = 5, { expectId = '' } = {}) {
    try {
      const vector = await embed(text, 'query');
      const q = () => pc.query(person.family, vector, { topK: k, filter: { person: { $eq: person.id } } });
      let matches = await q();
      const localHas = (store.readJSON(localFile(), {})[person.family] || []).some((e) => e.metadata.person === person.id);
      const missing = () => (expectId ? !matches.some((m) => m.id === expectId) : !matches.length) && localHas;
      for (let i = 0; i < (expectId ? 4 : 3) && missing(); i++) {
        await wait(expectId ? 450 : 400);
        matches = await q();
      }
      return { source: 'pinecone', items: matches.map((m) => ({ id: m.id, score: m.score, ...m.metadata })) };
    } catch (e) {
      onWarn(e);
      const q = sparse(localEmbed(text));
      const items = (store.readJSON(localFile(), {})[person.family] || [])
        .filter((e2) => e2.metadata.person === person.id)
        .map((e2) => ({ id: e2.id, score: dot(q, e2.local), ...e2.metadata }))
        .sort((a, b) => b.score - a.score).slice(0, k);
      return { source: 'local', items };
    }
  }

  async function forgetFamily(ns) {
    const local = store.readJSON(localFile(), {});
    delete local[ns];
    store.writeJSON(localFile(), local);
    await pc.deleteNamespace(ns);
  }

  return { remember, recall, forgetFamily, flush };
}

module.exports = { createMemory };
