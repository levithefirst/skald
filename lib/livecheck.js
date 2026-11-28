// "What did Skald do this run?": one real call through each Sprites connector, with timings.
// Used by the public /demo page. Rate-limited by the caller; touches only a scratch namespace.
const clients = require('./clients');

async function timed(name, fn) {
  const t = Date.now();
  try { const detail = await fn(); return { connector: name, ok: true, ms: Date.now() - t, detail }; }
  catch (e) { return { connector: name, ok: false, ms: Date.now() - t, detail: String(e.message).replace(/^\w+: /, '').slice(0, 140) }; }
}

async function run(deps = {}) {
  const dg = deps.deepgram || clients.deepgram(), pc = deps.pinecone || clients.pinecone(), llm = deps.ollama || clients.ollama(), bx = deps.box || clients.box();
  const res = await Promise.all([
    timed('Deepgram', async () => { const mp3 = await dg.speak('Skald is awake.'); return `spoke a question (${mp3.length} bytes of audio)`; }),
    timed('Pinecone', async () => {
      const [v] = await pc.embed(['Uncle Tunde sold the wood from the boat'], 'passage');
      await pc.upsert('demo-check', [{ id: 'check-1', values: v, metadata: { text: 'Uncle Tunde sold the wood from the boat' } }]);
      let m = [];
      for (let i = 0; i < 5 && !m.length; i++) { await new Promise((r) => setTimeout(r, 1200)); m = await pc.query('demo-check', v, { topK: 1 }); }
      await pc.deleteNamespace('demo-check');
      return `embedded, stored and recalled a memory (match score ${m[0]?.score?.toFixed(2) ?? 'none'}) in index "${pc.index}"`;
    }),
    timed('Box', async () => { const id = await bx.ensureFolder('Skald – Family Storybook'); return `opened the storybook folder (id ${id}); the connector allows folders but blocks file uploads`; }),
    timed('Ollama', async () => {
      const out = await llm.chat([{ role: 'user', content: 'Reply with the single word OK.' }], { maxTokens: 12 });
      return `${llm.backend === 'local' ? 'Ollama Cloud needs credits (HTTP 402); the model on this Sprite answered' : 'Ollama Cloud answered'}: ${llm.model} said "${out.slice(0, 20)}"`;
    }),
  ]);
  return { at: new Date().toISOString(), results: res };
}
module.exports = { run };
