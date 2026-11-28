// Thin clients for the four connectors. Each takes a `call(connector, path, opts)`
// so tests can inject a mock. None of them ever sees a key.
const gateway = require('./gateway');

const MODEL = process.env.SKALD_MODEL || 'gpt-oss:20b';
const MAX_TOKENS = Math.min(Number(process.env.SKALD_MAX_TOKENS || 800), 800);
// `skald-mem` is a classic dense index (1024, cosine). The original `skald` index was created with
// Pinecone's newer *document schema*, whose /documents/* endpoints the Sprites Pinecone connector blocks.
const INDEX = process.env.SKALD_PINECONE_INDEX || 'skald-mem';
const EMBED_MODEL = 'multilingual-e5-large';
const DIM = 1024;
const PC_HEADERS = { 'Content-Type': 'application/json', 'X-Pinecone-API-Version': '2025-04' };

function deepgram(call = gateway.call) {
  return {
    async transcribe(buf, mime = 'audio/webm') {
      const r = await call('deepgram', '/v1/listen?model=nova-3&smart_format=true&punctuate=true', {
        method: 'POST', headers: { 'Content-Type': mime }, body: buf, timeout: 120000,
      });
      const j = await r.json();
      return j?.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || '';
    },
    async speak(text, voice = process.env.SKALD_VOICE || 'aura-2-thalia-en') {
      const r = await call('deepgram', `/v1/speak?model=${encodeURIComponent(voice)}&encoding=mp3`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      });
      return Buffer.from(await r.arrayBuffer());
    },
  };
}

// Ollama: the Ollama Cloud connector first. If the connector is out of credits (402), retired (410) or
// down, Skald uses an Ollama server running on the Sprite itself (SKALD_LOCAL_OLLAMA, default
// http://127.0.0.1:11434, model SKALD_LOCAL_MODEL). Both speak the same /api/chat protocol.
const LOCAL_URL = (process.env.SKALD_LOCAL_OLLAMA || 'http://127.0.0.1:11434').replace(/\/$/, '');
const LOCAL_MODEL = process.env.SKALD_LOCAL_MODEL || 'llama3.2:3b';

function ollama(call = gateway.call, { fetchImpl = fetch, localUrl = LOCAL_URL } = {}) {
  let cloudBlockedUntil = 0;
  const api = {
    model: MODEL,
    backend: 'cloud',
    // `schema` (a JSON schema) makes Ollama constrain the reply to that shape; plain `json` is the looser mode.
    // `timeoutMs` lets an interview turn use a tighter budget than the chapter writer.
    async chat(messages, { json = false, schema = null, maxTokens = MAX_TOKENS, timeoutMs = 0 } = {}) {
      const body = (model, fmt) => {
        // The Sprite-local model runs on CPU: keep replies short so a turn stays near 10 s.
        const cap = model === LOCAL_MODEL && model !== MODEL ? Math.min(MAX_TOKENS, Number(process.env.SKALD_LOCAL_MAX_TOKENS || 160)) : MAX_TOKENS;
        const b = { model, messages, stream: false, keep_alive: process.env.SKALD_LOCAL_KEEP_ALIVE || '3m', options: { num_predict: Math.min(maxTokens, cap), temperature: fmt ? 0.2 : 0.4 } };
        if (fmt) b.format = fmt;
        if (/^gpt-oss/.test(model)) b.think = 'low';
        return JSON.stringify(b);
      };
      const fmt = schema || (json ? 'json' : undefined);
      let cloudErr;
      if (Date.now() >= cloudBlockedUntil) {
        try {
          const r = await call('ollama', '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(MODEL, fmt), timeout: Math.min(4000, timeoutMs || 4000) });
          const j = await r.json();
          api.backend = 'cloud'; api.model = MODEL;
          return (j?.message?.content || '').trim();
        } catch (e) {
          cloudErr = e;
          if ([402, 410, 429].includes(e.status)) cloudBlockedUntil = Date.now() + 10 * 60 * 1000; // stop hammering a paywall
        }
      }
      try {
        const post = (f) => fetchImpl(localUrl + '/api/chat', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(LOCAL_MODEL, f), signal: AbortSignal.timeout(timeoutMs || Number(process.env.SKALD_LOCAL_TIMEOUT_MS || 12000)),
        });
        let r = await post(fmt);
        // An older Ollama rejects a schema in `format`: ask for plain JSON mode instead.
        if (r.status === 400 && schema) r = await post('json');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        api.backend = 'local'; api.model = LOCAL_MODEL;
        return (j?.message?.content || '').trim();
      } catch (e) {
        const why = (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) ? 'the Sprite model was slow' : 'unreachable (cloud and the Sprite-local model)';
        throw cloudErr || Object.assign(new Error('ollama: ' + why), { connector: 'ollama' });
      }
    },
  };
  return api;
}

// Deterministic local embedding (hashed bag of words) used when Pinecone inference is down.
function localEmbed(text) {
  const v = new Float32Array(DIM);
  const words = String(text).toLowerCase().match(/[a-z0-9']+/g) || [];
  for (const w of words) {
    if (w.length < 3) continue;
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    v[Math.abs(h) % DIM] += 1;
  }
  let n = Math.hypot(...v) || 1;
  return Array.from(v, (x) => x / n);
}

function pinecone(call = gateway.call) {
  const post = async (path, body) =>
    (await call('pinecone', path, { method: 'POST', headers: PC_HEADERS, body: JSON.stringify(body) })).json();
  return {
    index: INDEX,
    async embed(texts, inputType = 'passage') {
      const j = await post('/embed', {
        model: EMBED_MODEL, parameters: { input_type: inputType, truncate: 'END' },
        inputs: texts.map((text) => ({ text })),
      });
      return (j.data || []).map((d) => d.values);
    },
    async upsert(namespace, vectors) {
      return post(`/indexes/${INDEX}/vectors/upsert`, { namespace, vectors });
    },
    async query(namespace, vector, { topK = 5, filter } = {}) {
      const j = await post(`/indexes/${INDEX}/query`, { namespace, vector, topK, includeMetadata: true, filter });
      return j.matches || [];
    },
    async deleteNamespace(namespace) {
      return post(`/indexes/${INDEX}/vectors/delete`, { namespace, deleteAll: true });
    },
  };
}

function box(call = gateway.call) {
  const json = async (path, method = 'GET', body, allow) => {
    const r = await call('box', path, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), allow,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return {
    async ensureFolder(name, parentId = '0') {
      const r = await json('/2.0/folders', 'POST', { name, parent: { id: parentId } }, [409]);
      if (r.status === 409) return r.body?.context_info?.conflicts?.[0]?.id;
      return r.body.id;
    },
    async ensurePath(parts) {
      let id = '0';
      for (const p of parts) id = await this.ensureFolder(p, id);
      return id;
    },
    async upload(folderId, name, buf, mime = 'application/octet-stream') {
      const form = () => {
        const f = new FormData();
        f.append('attributes', JSON.stringify({ name, parent: { id: folderId } }));
        f.append('file', new Blob([buf], { type: mime }), name);
        return f;
      };
      let lastErr;
      for (const path of ['/api/2.0/files/content', '/2.0/files/content']) {
        try {
          const r = await call('box', path, { method: 'POST', body: form(), allow: [409] });
          const j = await r.json().catch(() => ({}));
          if (r.status === 409) {
            const id = j?.context_info?.conflicts?.id || j?.context_info?.conflicts?.[0]?.id;
            const v = await call('box', path.replace('/files/content', `/files/${id}/content`), { method: 'POST', body: form() });
            const vj = await v.json().catch(() => ({}));
            return { id: vj?.entries?.[0]?.id || id };
          }
          return { id: j?.entries?.[0]?.id };
        } catch (e) {
          lastErr = e;
          if (e.status !== 404) throw e;
        }
      }
      throw lastErr;
    },
    // The Sprites Box connector blocks every file-upload endpoint (403 "endpoint is not supported"),
    // but allows folder creation. When uploads are refused we write the chapter's index as folders.
    async writeIndex(chapterFolderId, names) {
      for (const n of names) await this.ensureFolder(n, chapterFolderId);
    },
    fileUrl: (id) => `https://app.box.com/file/${id}`,
    folderUrl: (id) => `https://app.box.com/folder/${id}`,
  };
}

module.exports = { deepgram, ollama, pinecone, box, localEmbed, DIM, MODEL };
