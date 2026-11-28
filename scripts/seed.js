#!/usr/bin/env node
// npm run seed: Grandma Ada with two past sessions, one finished chapter with a QR.
// Audio: seed/audio/01..08.(webm|m4a|mp3|wav) if present (real, consenting recordings),
// otherwise Deepgram TTS clips labelled "demo voice", otherwise a soft placeholder tone.
const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const clients = require('../lib/clients');
const { createMemory } = require('../lib/memory');
const iv = require('../lib/interview');
const chapters = require('../lib/chapters');
const { seedPerson } = require('./seed-data');

function toneWav(seconds = 2, rate = 8000) {
  const n = seconds * rate, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.sin(Math.PI * i / n);
    buf.writeInt16LE(Math.round(3000 * env * Math.sin(2 * Math.PI * 330 * i / rate)), 44 + i * 2);
  }
  return buf;
}

async function main() {
  const dg = clients.deepgram(), pc = clients.pinecone(), llm = clients.ollama(), bx = clients.box();
  const warn = (e) => console.log('  ! ' + e.message);
  const person = seedPerson();
  const old = store.people.get(person.id);
  const real = fs.existsSync('seed/audio') ? fs.readdirSync('seed/audio').filter((f) => /\.(webm|m4a|mp3|wav|ogg)$/.test(f)).sort() : [];
  const answers = person.stories.flatMap((s) => s.answers);
  console.log(`Seeding ${person.name} (${answers.length} answers, ${real.length ? 'real recordings' : 'demo voice'})`);
  let n = 0, ttsOk = true;
  for (const a of answers) {
    const dir = store.ensureDir(store.p('audio', person.id));
    const src = real[n++];
    if (src) {
      const ext = path.extname(src);
      fs.copyFileSync(path.join('seed/audio', src), path.join(dir, a.id + ext));
      a.clip = { path: `audio/${person.id}/${a.id}${ext}`, mime: { '.webm': 'audio/webm', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg' }[ext], demo: false };
      continue;
    }
    let buf = null;
    if (ttsOk) {
      try { buf = await dg.speak(a.text, process.env.SKALD_DEMO_VOICE || 'aura-2-hera-en'); } catch (e) { ttsOk = false; warn(e); console.log('  Using a placeholder tone for the demo clips.'); }
    }
    const ext = buf ? '.mp3' : '.wav';
    fs.writeFileSync(path.join(dir, a.id + ext), buf || toneWav());
    a.clip = { path: `audio/${person.id}/${a.id}${ext}`, mime: buf ? 'audio/mpeg' : 'audio/wav', demo: buf ? 'tts' : 'placeholder' };
  }
  // Keep the finished chapter's id stable across re-seeds so printed QR tags keep working.
  const oldMarket = old?.stories?.find((s) => s.id === 'seedmkt1');
  if (oldMarket?.chapterId && store.chapters.get(oldMarket.chapterId)) person.stories[0].chapterId = oldMarket.chapterId;
  const oldJlf = old?.stories?.find((s) => s.id === 'seedjlf1');
  if (oldJlf?.chapterId && store.chapters.get(oldJlf.chapterId)) person.stories.find((s) => s.id === 'seedjlf1').chapterId = oldJlf.chapterId;
  store.people.save(person);

  console.log('Embedding answers into memory (Pinecone namespace "' + person.family + '")');
  const mem = createMemory(pc, { onWarn: (() => { let once = false; return (e) => { if (!once) { once = true; warn(e); console.log('  Memory kept on the Sprite (data/memory.json).'); } }; })() });
  for (const s of person.stories) for (const a of s.answers) await mem.remember(person, s, a, a.at.slice(0, 10));

  console.log('Writing the finished chapter');
  const story = person.stories[0];
  const written = await iv.writeChapter(llm, person, story, warn);
  const ch = await chapters.buildChapter(person, story, written);
  store.people.save(person);
  for (const a of story.answers) await mem.remember(person, story, a, a.at.slice(0, 10));
  const box = await chapters.syncToBox(bx, ch);
  console.log(box.ok ? `  Saved to Box ✓ ${box.url}` : `  ! ${box.error}\n  Chapter kept on the Sprite; retry from the app.`);
  // A second, different kind of chapter: the recipe card (no LLM needed, built from the story map).
  const rs = person.stories.find((s) => s.id === 'seedjlf1');
  if (rs) {
    const rch = await chapters.buildChapter(person, rs, { title: rs.title, body: '', pullQuote: iv.pullQuote(rs), source: 'local' });
    store.people.save(person);
    const rbox = await chapters.syncToBox(bx, rch);
    console.log(`Recipe chapter ${rch.listenUrl} ${rbox.ok ? '(filed in Box)' : '(' + rbox.error + ')'}`);
  }
  console.log(`\nDone. Chapter QR: ${ch.listenUrl}\nStart with: DEMO_MODE=1 npm start`);
}

main().catch((e) => { console.error(e); process.exit(1); });
