#!/usr/bin/env node
// npm run smoke: hit each connector once through the Sprites gateway; print OK/FAIL.
// Never prints credentials (the app never has any).
const gateway = require('../lib/gateway');
const clients = require('../lib/clients');

const checks = {
  async deepgram() {
    const dg = clients.deepgram();
    const mp3 = await dg.speak('Skald smoke test.');
    const text = await dg.transcribe(mp3, 'audio/mpeg');
    return `TTS ${mp3.length} bytes, STT heard "${text}"`;
  },
  async ollama() {
    const llm = clients.ollama();
    try {
      const out = await llm.chat([{ role: 'user', content: 'Reply with the single word OK.' }], { maxTokens: 50 });
      return `${llm.backend === 'local' ? 'FALLBACK: Ollama Cloud needs credits (402), so the model running on this Sprite answered: ' : 'Ollama Cloud: '}${llm.model} said "${out.slice(0, 40)}"`;
    } catch (e) {
      if (e.status === 402) return 'FALLBACK: Ollama Cloud needs paid credits (HTTP 402) and no local model is running; Skald uses its built-in interviewer, quoting only her own words';
      throw e;
    }
  },
  async pinecone() {
    const pc = clients.pinecone();
    const [v] = await pc.embed(['akara at Itoku market'], 'passage');
    await pc.upsert('smoke', [{ id: 'smoke-1', values: v, metadata: { text: 'akara at Itoku market' } }]);
    let m = [];
    for (let i = 0; i < 6 && !m.length; i++) { await new Promise((r) => setTimeout(r, 1500)); m = await pc.query('smoke', v, { topK: 1 }); }
    await pc.deleteNamespace('smoke');
    return `embed dim ${v.length}, upsert + query on index "${pc.index}" ok (${m.length} match, score ${m[0]?.score?.toFixed(2)}), namespace cleaned up`;
  },
  async box() {
    const bx = clients.box();
    const id = await bx.ensureFolder('Skald – Family Storybook');
    const sub = await bx.ensureFolder('Smoke test', id);
    let mode = 'files';
    try { await bx.upload(sub, 'smoke.txt', Buffer.from('smoke'), 'text/plain'); }
    catch (e) { if (e.status !== 403) throw e; mode = 'folders only (connector blocks file uploads)'; await bx.writeIndex(sub, ['Smoke ok']); }
    return `folder ${id}, wrote ${mode}`;
  },
};

(async () => {
  const found = await gateway.discover();
  console.log(`Gateway ${gateway.GATEWAY}: found ${Object.keys(found).join(', ') || 'no connectors'}\n`);
  let fails = 0;
  for (const [name, fn] of Object.entries(checks)) {
    try { console.log(`OK    ${name.padEnd(9)} ${await fn()}`); }
    catch (e) { fails++; console.log(`FAIL  ${name.padEnd(9)} ${e.message.replace(/^\w+: /, '')}`); }
  }
  if (fails) console.log(`\n${fails} connector(s) need setup: add them in the Fly dashboard (Sprites → Connectors, access prefix "skald"), then run this from inside the Sprite. See docs/connectors.md.`);
  process.exit(fails ? 1 : 0);
})();
