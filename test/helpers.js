// Shared test setup: isolated data dir and mock connectors.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.SKALD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'skald-test-'));
process.env.SKALD_GATEWAY = 'http://127.0.0.1:9/never'; // no real gateway in tests

const res = (body, status = 200, type = 'application/json') =>
  new Response(Buffer.isBuffer(body) ? body : typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });

function mocks(over = {}) {
  const calls = { deepgram: [], ollama: [], pinecone: [], box: [] };
  const dg = {
    async transcribe(buf) { calls.deepgram.push(['listen', buf.length]); return over.transcript ?? 'A storm broke it against the jetty in 1967 and Uncle Tunde sold the wood.'; },
    async speak(text) { calls.deepgram.push(['speak', text]); return Buffer.from('ID3fake-mp3'); },
  };
  const llm = {
    async chat(messages, opts) { calls.ollama.push({ messages, opts }); if (over.ollama) return over.ollama(messages, opts); throw Object.assign(new Error('ollama: down'), { connector: 'ollama' }); },
  };
  const vec = (t) => Array.from({ length: 8 }, (_, i) => (t.length * (i + 1)) % 7);
  const store = [];
  const pc = {
    async embed(texts) { calls.pinecone.push(['embed', texts.length]); return texts.map(vec); },
    async upsert(ns, vectors) { calls.pinecone.push(['upsert', ns, vectors.length]); store.push(...vectors.map((v) => ({ ns, ...v }))); },
    async query(ns, vector, { topK }) { calls.pinecone.push(['query', ns]); return store.filter((v) => v.ns === ns).slice(-topK).map((v) => ({ id: v.id, score: 0.9, metadata: v.metadata })); },
    async deleteNamespace(ns) { calls.pinecone.push(['delete', ns]); },
  };
  const folders = [];
  const bx = {
    async ensurePath(parts) { calls.box.push(['path', parts]); folders.push(parts); return 'f123'; },
    async upload(folderId, name, buf) { calls.box.push(['upload', folderId, name, buf.length]); return { id: 'file-' + name.length }; },
    async writeIndex(folderId, names) { calls.box.push(['index', folderId, names]); },
    fileUrl: (id) => `https://app.box.com/file/${id}`, folderUrl: (id) => `https://app.box.com/folder/${id}`,
  };
  return { calls, deps: { deepgram: dg, ollama: llm, pinecone: pc, box: bx }, res };
}

module.exports = { mocks, res };
