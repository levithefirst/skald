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
// The model is loaded lazily, by the first conversation turn, and unloads after 5 idle minutes so it is not
// holding memory when the Sprite sleeps or wakes. Unloaded models cost several seconds to load. num_ctx must be the same on
// every call: Ollama reloads the model when it changes, which would undo the warm-up.
const KEEP_ALIVE = () => process.env.SKALD_LOCAL_KEEP_ALIVE || '5m'; // matches OLLAMA_KEEP_ALIVE on the Sprite: unload before it sleeps
const LOCAL_CTX = () => Number(process.env.SKALD_LOCAL_NUM_CTX || 1024);
const timing = require('./timing');
const { mono, clampBudget } = require('./budget');

// Read Ollama's NDJSON stream. As soon as `"<key>": "..."` is complete in the text so far, stop generating (abort
// the request, which frees the model for the next turn) and return just that field.
async function readStream(r, key, ctl) {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const reader = r.body.getReader(); const dec = new TextDecoder();
  let buf = '', text = '', final = null;
  const take = (line) => {
    let j; try { j = JSON.parse(line); } catch { return; }
    if (j.message?.content) text += j.message.content;
    if (j.done) final = j;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (line) take(line); }
    const m = re.exec(text);
    if (m) { ctl.abort(); reader.cancel().catch(() => {}); return { text: `{"${key}":"${m[1]}"}`, early: true, final }; }
  }
  if (buf.trim()) take(buf.trim());
  return { text, early: false, final };
}

function ollama(call = gateway.call, { fetchImpl = fetch, localUrl = LOCAL_URL } = {}) {
  let cloudBlockedUntil = 0;
  let warmAt = 0;
  // Sprite-model state. An aborted request cancels a model load in progress, so a turn that times out while the
  // model is still loading only restarts the load: never query the model while it loads, finish the load first.
  let state = 'unknown';          // unknown | loading | ready
  let readyUntil = 0, warmP = null, warmFails = 0, retryTimer = null;
  const keepMs = () => { const m = /^(\d+)([smh])$/.exec(KEEP_ALIVE()); return m ? +m[1] * { s: 1000, m: 60000, h: 3600000 }[m[2]] : 30 * 60000; };
  const isReady = () => state === 'ready' && mono() < readyUntil;
  // yes = loaded, no = not loaded, down = Ollama unreachable, unknown = an answer without a model list (older
  // servers, test doubles): carry on as before.
  const probeLoaded = async (maxMs) => {
    const ms = Math.min(Number(process.env.SKALD_PS_TIMEOUT_MS || 800), maxMs);
    if (!(ms >= 100)) return 'unknown'; // no budget left to ask
    let t;
    const slow = new Promise((r) => { t = setTimeout(() => r('unknown'), ms); });
    const ask = (async () => {
      try {
        const r = await fetchImpl(localUrl + '/api/ps', { signal: AbortSignal.timeout(ms) });
        if (!r.ok) return 'unknown';
        const j = await r.json();
        if (!Array.isArray(j.models)) return 'unknown';
        return j.models.some((m) => (m.name || m.model) === LOCAL_MODEL) ? 'yes' : 'no';
      } catch (e) {
        const code = e && e.cause && e.cause.code;
        return ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'ENETUNREACH'].includes(code) ? 'down' : 'unknown';
      }
    })();
    return Promise.race([ask, slow]).finally(() => clearTimeout(t));
  };

  const cloudOff = () => /^(0|off|false|no)$/i.test(process.env.SKALD_OLLAMA_CLOUD || '');
  const api = {
    model: MODEL,
    backend: 'cloud',
    // `schema` (a JSON schema) makes Ollama constrain the reply to that shape; plain `json` is the looser mode.
    // `timeoutMs` is ONE budget for the whole call (cloud probe and local model together): chat() never takes longer.
    async chat(messages, { json = false, schema = null, maxTokens = MAX_TOKENS, timeoutMs = 0, earlyKey = '' } = {}) {
      const t0 = mono();
      const budget = timeoutMs ? clampBudget(timeoutMs, { max: 20000 }) : 0; // floor 1.5 s, ceiling 20 s
      const left = () => (budget ? Math.max(0, budget - (mono() - t0)) : Infinity);
      const body = (model, fmt) => {
        const isLocal = model === LOCAL_MODEL && model !== MODEL;
        // The Sprite-local model runs on CPU: keep replies short.
        const cap = isLocal ? Math.min(MAX_TOKENS, Number(process.env.SKALD_LOCAL_MAX_TOKENS || 160)) : MAX_TOKENS;
        const options = { num_predict: Math.min(maxTokens, cap), temperature: fmt ? 0.2 : 0.4 };
        if (isLocal) options.num_ctx = LOCAL_CTX();
        // earlyKey: stream the reply so it can be cut short as soon as that JSON field is complete (local model only).
        const b = { model, messages, stream: !!(earlyKey && isLocal), keep_alive: KEEP_ALIVE(), options };
        if (fmt) b.format = fmt;
        if (/^gpt-oss/.test(model)) b.think = 'low';
        return JSON.stringify(b);
      };
      const fmt = schema || (json ? 'json' : undefined);
      let cloudErr;
      if (!cloudOff() && mono() >= cloudBlockedUntil) {
        const c0 = mono();
        try {
          // The cloud connector answers a paywall in ~300 ms; never let the probe eat the turn.
          // Raced against a timer: the probe includes gateway discovery, which the call's own timeout does not cover.
          const cap = Math.min(1500, left() || 1500);
          let t; const slow = new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('ollama: cloud probe timed out'), { connector: 'ollama' })), cap); });
          const r = await Promise.race([call('ollama', '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(MODEL, fmt), timeout: cap }), slow]).finally(() => clearTimeout(t));
          const j = await r.json();
          api.backend = 'cloud'; api.model = MODEL;
          timing.log('ollama', `cloud ok ${Math.round(mono() - c0)}ms`);
          return (j?.message?.content || '').trim();
        } catch (e) {
          cloudErr = e;
          // Any failure parks the cloud route for a while (a paywall for longer), so later turns skip straight to the Sprite model.
          cloudBlockedUntil = mono() + ([402, 410, 429].includes(e.status) ? 10 * 60 * 1000 : 2 * 60 * 1000);
          timing.log('ollama', `cloud failed ${Math.round(mono() - c0)}ms (${e.status || e.message}); skipping it for a while`);
        }
      }
      if (state === 'loading') throw Object.assign(new Error('ollama: the Sprite model is still loading'), { connector: 'ollama', loading: true });
      // Lazy load. Do not send a turn to a model that is not in memory: it would sit through the load until the
      // budget runs out, and cancelling it would restart the load. Ask Ollama what is loaded (a few ms), start the
      // load in the background if needed, and let this turn use the fallback reply.
      if (!isReady()) {
        const seen = await probeLoaded(budget ? left() : 800);
        if (seen === 'yes') { state = 'ready'; readyUntil = mono() + keepMs(); }
        else if (seen === 'no') { api.warm({ force: true }); throw Object.assign(new Error('ollama: the Sprite model is still loading'), { connector: 'ollama', loading: true }); }
        else if (seen === 'down') throw cloudErr || Object.assign(new Error('ollama: the Sprite model server is not reachable yet'), { connector: 'ollama' });
      }
      if (budget && left() <= 0) throw cloudErr || Object.assign(new Error('ollama: no time left for the Sprite model'), { connector: 'ollama' });
      const l0 = mono();
      const ctl = new AbortController();
      // The timer aborts the request AND rejects the race below, so a client that ignores the abort signal (or a
      // stalled stream) can never hold this call past its budget.
      let giveUp; const gone = new Promise((_, rej) => { giveUp = rej; }); gone.catch(() => {});
      const ms0 = budget ? clampBudget(left(), { min: 250, max: 20000 }) : clampBudget(process.env.SKALD_LOCAL_TIMEOUT_MS, { max: 60000, dflt: 12000 });
      const timer = setTimeout(() => { ctl.abort(); giveUp(Object.assign(new Error('timed out'), { name: 'TimeoutError' })); }, ms0);
      try {
        const post = (f) => fetchImpl(localUrl + '/api/chat', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(LOCAL_MODEL, f), signal: ctl.signal,
        });
        const run = async () => {
          let r = await post(fmt);
          // An older Ollama rejects a schema in `format`: ask for plain JSON mode instead.
          if (r.status === 400 && schema) r = await post('json');
          if (!r.ok) throw new Error('HTTP ' + r.status);
          api.backend = 'local'; api.model = LOCAL_MODEL;
          const ms = (ns) => Math.round((ns || 0) / 1e6);
          const stats = (j) => `load=${ms(j.load_duration)}ms prompt=${j.prompt_eval_count ?? '?'}tok (${ms(j.prompt_eval_duration)}ms) eval=${j.eval_count ?? '?'}tok (${ms(j.eval_duration)}ms)`;
          if (earlyKey) {
            const got = await readStream(r, earlyKey, ctl);
            timing.log('ollama', `local ${Math.round(mono() - l0)}ms ${got.early ? `stopped early once ${earlyKey} was complete` : 'finished'} ${got.final ? stats(got.final) : ''}`);
            return got.text.trim();
          }
          const j = await r.json();
          timing.log('ollama', `local ${Math.round(mono() - l0)}ms ${stats(j)}`);
          return (j?.message?.content || '').trim();
        };
        const text = await Promise.race([run(), gone]);
        state = 'ready'; readyUntil = mono() + keepMs();
        return text;
      } catch (e) {
        const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
        timing.log('ollama', `local ${timedOut ? 'timed out' : 'failed'} after ${Math.round(mono() - l0)}ms`);
        // A timeout may mean the model was unloaded (idle, or Ollama restarted): finish loading it in the background,
        // in a request that is not cut short, so the next turns can get model answers again.
        if (timedOut && state !== 'loading') { state = 'unknown'; api.warm({ force: true }); }
        const why = timedOut ? 'the Sprite model was slow' : 'unreachable (cloud and the Sprite-local model)';
        throw cloudErr || Object.assign(new Error('ollama: ' + why), { connector: 'ollama' });
      } finally { clearTimeout(timer); }
    },
    // Load the Sprite model into memory with the same num_ctx and keep_alive the interview uses. Never awaited by
    // a request. Single-flight; if Ollama is not up yet or the load fails it retries with a growing pause.
    warm({ force = false } = {}) {
      if (/^(0|off|false|no)$/i.test(process.env.SKALD_LOCAL_WARM || '')) return Promise.resolve(false); // opted out
      if (warmP) return warmP;
      if (!force && mono() - warmAt < 60000) return Promise.resolve(false);
      warmAt = mono();
      state = 'loading';
      const t0 = mono();
      warmP = (async () => {
        try {
          const r = await fetchImpl(localUrl + '/api/generate', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: LOCAL_MODEL, prompt: 'Hi', stream: false, keep_alive: KEEP_ALIVE(), options: { num_predict: 1, num_ctx: LOCAL_CTX() } }),
            signal: AbortSignal.timeout(Number(process.env.SKALD_WARM_TIMEOUT_MS || 90000)),
          });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          state = 'ready'; readyUntil = mono() + keepMs(); warmFails = 0;
          timing.log('ollama', `warm-up ok ${Math.round(mono() - t0)}ms`);
          return true;
        } catch (e) {
          state = 'unknown'; warmFails++;
          timing.log('ollama', `warm-up failed after ${Math.round(mono() - t0)}ms (${e.name}); attempt ${warmFails}`);
          if (warmFails <= 8) {
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => { retryTimer = null; if (!isReady()) api.warm({ force: true }); }, Math.min(30000, Number(process.env.SKALD_WARM_RETRY_MS || 2000) * 2 ** (warmFails - 1)));
            retryTimer.unref?.();
          }
          return false;
        } finally { warmP = null; }
      })();
      return warmP;
    },
    warmState: () => (state === 'ready' && !isReady() ? 'unknown' : state),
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
