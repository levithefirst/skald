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
    const out = await clients.ollama().chat([{ role: 'user', content: 'Reply with the single word OK.' }], { maxTokens: 50 });
    return `${clients.MODEL} said "${out.slice(0, 40)}"`;
  },
  async pinecone() {
    const pc = clients.pinecone();
    const [v] = await pc.embed(['smoke test'], 'query');
    const m = await pc.query('smoke', v, { topK: 1 });
    return `embedding dim ${v.length}, query on index "${pc.index}" ok (${m.length} match)`;
  },
  async box() {
    const id = await clients.box().ensureFolder('Skald – Family Storybook');
    return `folder id ${id}`;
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
