// Memory: every answer is embedded with Pinecone hosted inference and upserted
// into the family's namespace. A local copy (sparse hashed vectors) is always
// kept so recall still works when Pinecone is unreachable.
const store = require('./store');
const { localEmbed } = require('./clients');

function createMemory(pc, { onWarn = () => {} } = {}) {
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
      people: list(m.people), places: list(m.places), years: list(m.years).map(String),
      text: String(answer.text).slice(0, 1000),
    };
  }

  async function remember(person, story, answer, sessionDate) {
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

  async function recall(person, text, k = 5) {
    try {
      const vector = await embed(text, 'query');
      let matches = await pc.query(person.family, vector, { topK: k, filter: { person: { $eq: person.id } } });
      const localHas = (store.readJSON(localFile(), {})[person.family] || []).some((e) => e.metadata.person === person.id);
      for (let i = 0; i < 3 && !matches.length && localHas; i++) {
        await new Promise((r) => setTimeout(r, 400));
        matches = await pc.query(person.family, vector, { topK: k, filter: { person: { $eq: person.id } } });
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

  return { remember, recall, forgetFamily };
}

module.exports = { createMemory };
