// Build chapter files (Markdown, styled HTML, QR PNG) and sync them to Box.
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const store = require('./store');
const { recipeCard } = require('./interview');

const ROOT = 'Skald – Family Storybook';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// "[ask Grandma]" is a working marker for the family, not something a reader should see.
// A paragraph that is only a marker becomes a soft "Still to ask" line; a marker inside a sentence is dropped.
const ASK_RE = /\[ask Grandma[^\]]*\]/gi;
const ASK_PARA = /^\[ask Grandma(?::\s*([^\]]*))?\]\s*:?\s*(.*)$/i;
function softParas(md) {
  return String(md).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((t) => {
    const m = ASK_PARA.exec(t);
    if (m) {
      const label = (m[1] || m[2] || '').trim().replace(/[.\s]+$/, '');
      return label ? { still: label } : null;
    }
    return { text: t.replace(ASK_RE, '').replace(/\s{2,}/g, ' ').replace(/\s+([.,;!?])/g, '$1').trim() };
  }).filter((x) => x && (x.still || x.text));
}
const inlineMd = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
const mdToHtml = (md) => softParas(md).map((x) => (x.still ? `<p class="still">Still to ask: ${esc(x.still)}.</p>` : `<p>${inlineMd(x.text)}</p>`)).join('\n');
const softMarkdown = (md) => softParas(md).map((x) => (x.still ? `*Still to ask: ${x.still}.*` : x.text)).join('\n\n');
// Recipe fields: an unknown amount reads "still to ask", never the raw marker.
const softAsk = (v) => {
  const t = String(v ?? '');
  if (/^\s*\[ask Grandma[^\]]*\]\s*$/i.test(t)) return 'still to ask';
  return t.replace(ASK_RE, '(still to ask)').trim();
};
const safeName = (s) => String(s).replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80).trim();

function publicBase() {
  return (process.env.SKALD_PUBLIC_URL || `http://localhost:${process.env.PORT || 8080}`).replace(/\/$/, '');
}

function toMarkdown(ch) {
  const lines = [`# ${ch.title}`, '', `*${ch.personName} · ${ch.date}*`, ''];
  if (ch.pullQuote) lines.push(`> “${ch.pullQuote}”`, '');
  if (ch.mode === 'recipe') {
    const r = ch.recipe;
    lines.push('## Ingredients', ...r.ingredients.map((i) => `- ${softAsk(i.quantity)} ${i.item}`), '', '## Method', ...r.steps.map((s, n) => `${n + 1}. ${s}`), '',
      `**Times:** ${softAsk(r.times)}  `, `**Heat:** ${softAsk(r.heat)}  `, `**Done when:** ${softAsk(r.doneness)}`, '', `## ${ch.personName.split(' ')[0]}'s note`, softAsk(r.note), '');
  } else {
    lines.push(softMarkdown(ch.body), '');
  }
  lines.push(`Listen to ${ch.personName} tell it: ${ch.listenUrl}`, '');
  return lines.join('\n');
}

function toHtml(ch, qrDataUrl) {
  const r = ch.recipe;
  const content = ch.mode === 'recipe'
    ? `<h2>Ingredients</h2><ul>${r.ingredients.map((i) => `<li><b>${esc(softAsk(i.quantity))}</b> ${esc(i.item)}</li>`).join('')}</ul>
       <h2>Method</h2><ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
       <p><b>Times:</b> ${esc(softAsk(r.times))}<br><b>Heat:</b> ${esc(softAsk(r.heat))}<br><b>Done when:</b> ${esc(softAsk(r.doneness))}</p>
       <h2>${esc(ch.personName)}'s note</h2><p class="note">${esc(softAsk(r.note))}</p>`
    : mdToHtml(ch.body);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(ch.title)} · ${esc(ch.personName)}</title><link rel="icon" href="/logo-192.png">

<style>
*{box-sizing:border-box}body{margin:0;background:#FBF6EE;color:#2B1E16;font:18px/1.6 'Atkinson Hyperlegible',system-ui,sans-serif}
main{max-width:40rem;width:100%;margin:0 auto;padding:2rem 1.25rem;background:#fff;border:1px solid #E3D5C1;border-radius:12px;margin-top:1.5rem;margin-bottom:1.5rem}
h1,h2{font-family:Fraunces,Georgia,serif;color:#2B1E16;line-height:1.2}h1{font-size:2rem;margin:.2rem 0}
.meta{color:#6B5B4E}blockquote{margin:1.5rem 0;padding:.5rem 1rem;border-left:4px solid #A84B24;font-family:Fraunces,Georgia,serif;font-size:1.3rem}
mark{background:#F4E4CF;color:#2B1E16;padding:0 .2em;border-radius:3px}.note,.still{font-style:italic;color:#6B5B4E}
.qr{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;overflow-wrap:anywhere;margin-top:2rem;border-top:1px solid #E3D5C1;padding-top:1rem}.qr img{width:120px;height:120px}
a{color:#A84B24}@media print{main{border:0;margin:0}}
</style></head><body><main>
<p class="meta">${ch.mode === 'recipe' ? 'Recipe card' : `Chapter ${ch.number}`} · ${esc(ch.personName)} · ${esc(ch.date)}</p>
<h1>${esc(ch.title)}</h1>
${ch.pullQuote ? `<blockquote>“${esc(ch.pullQuote)}”</blockquote>` : ''}
${content}
<div class="qr"><img src="${qrDataUrl}" alt="QR code to hear ${esc(ch.personName)} tell this story"><div>Scan to hear ${esc(ch.personName)} tell it.<br><a href="${esc(ch.listenUrl)}">${esc(ch.listenUrl)}</a></div></div>
</main></body></html>`;
}

async function buildChapter(person, story, written) {
  const existing = story.chapterId && store.chapters.get(story.chapterId);
  const id = existing ? existing.id : store.rid(10);
  const all = store.chapters.list().filter((c) => c.personId === person.id && c.mode !== 'recipe');
  const number = existing?.number || (story.mode === 'recipe' ? 0 : all.length + 1);
  const listenUrl = `${publicBase()}/s/${id}`;
  const ch = {
    id, personId: person.id, personName: person.name, storyId: story.id, mode: story.mode || 'story',
    number, title: written.title, body: written.body, pullQuote: written.pullQuote, source: written.source,
    date: new Date().toISOString().slice(0, 10), createdAt: existing?.createdAt || new Date().toISOString(),
    clips: story.answers.filter((a) => a.clip?.path).map((a) => ({ path: a.clip.path, mime: a.clip.mime, demo: a.clip.demo || false, text: a.text })),
    listenUrl, box: existing?.box || null,
  };
  if (ch.mode === 'recipe') ch.recipe = recipeCard(story);
  const dir = store.ensureDir(store.p('chapters', id));
  const png = await QRCode.toBuffer(listenUrl, { width: 600, margin: 2, color: { dark: '#2B1E16', light: '#FFFFFF' } });
  fs.writeFileSync(path.join(dir, 'qr.png'), png);
  fs.writeFileSync(path.join(dir, 'chapter.md'), toMarkdown(ch));
  fs.writeFileSync(path.join(dir, 'chapter.html'), toHtml(ch, 'data:image/png;base64,' + png.toString('base64')));
  store.chapters.save(ch);
  story.chapterId = id;
  return ch;
}

// Box folder names allow up to 255 printable BMP characters and no / or \ or edge whitespace.
const boxName = (s) => String(s).replace(/[\u0000-\u001f\u007f\\/]/g, ' ').replace(/[\ud800-\udfff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240).trim();
// Split text into readable pieces that each fit in one folder name.
function textChunks(text, max = 200, limit = 12) {
  const words = String(text || '').replace(/\[ask Grandma[^\]]*\]:?\s*/g, 'Still to ask: ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = []; let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) out.push(cur);
  return out.slice(0, limit);
}

function folderParts(ch) {
  if (ch.mode === 'recipe') return [ROOT, 'Recipes', safeName(`${ch.personName} – ${ch.title}`)];
  return [ROOT, safeName(ch.personName), safeName(`Chapter ${String(ch.number).padStart(2, '0')} – ${ch.title}`)];
}

async function syncToBox(boxClient, ch) {
  const dir = store.p('chapters', ch.id);
  try {
    const folderId = await boxClient.ensurePath(folderParts(ch));
    const base = ch.mode === 'recipe' ? 'Recipe card' : 'Chapter';
    const files = [
      [`${base}.md`, fs.readFileSync(path.join(dir, 'chapter.md')), 'text/markdown'],
      [`${base}.html`, fs.readFileSync(path.join(dir, 'chapter.html')), 'text/html'],
      ['QR code.png', fs.readFileSync(path.join(dir, 'qr.png')), 'image/png'],
    ];
    ch.clips.forEach((c, i) => {
      const abs = store.p(c.path);
      if (fs.existsSync(abs)) files.push([`Clip ${i + 1}${path.extname(c.path)}`, fs.readFileSync(abs), c.mime]);
    });
    let mainId;
    let mode = 'files';
    try {
      for (const [name, buf, mime] of files) {
        const r = await boxClient.upload(folderId, name, buf, mime);
        if (name.endsWith('.html')) mainId = r.id;
      }
    } catch (e) {
      // Connector refuses uploads (403): fall back to an honest folders-only index in Box.
      if (e.status !== 403 || !boxClient.writeIndex) throw e;
      mode = 'folders';
      const host = (ch.listenUrl || '').replace(/^https?:\/\//, '').replace(/\/.*/, '');
      const names = [safeName(`Listen at ${host} - chapter code ${ch.id}`)];
      if (ch.pullQuote) names.push(safeName(`Quote - ${ch.pullQuote}`));
      names.push(safeName(`${ch.clips.length} voice clip(s) on the Sprite`));
      // The connector blocks files, so the chapter text itself is written as numbered, readable folder names.
      const chunks = textChunks(ch.body);
      chunks.forEach((c, i) => names.push(boxName(`Text ${String(i + 1).padStart(2, '0')} of ${chunks.length} - ${c}`)));
      await boxClient.writeIndex(folderId, names.filter(Boolean));
    }
    ch.box = { ok: true, mode, folderId, fileId: mainId, url: mainId ? boxClient.fileUrl(mainId) : boxClient.folderUrl(folderId), folderUrl: boxClient.folderUrl(folderId), at: new Date().toISOString() };
  } catch (e) {
    ch.box = { ok: false, error: e.message, at: new Date().toISOString() };
  }
  store.chapters.save(ch);
  return ch.box;
}

module.exports = { softAsk, softMarkdown, softParas, textChunks, boxName, buildChapter, syncToBox, toMarkdown, toHtml, folderParts, publicBase, esc, mdToHtml, ROOT };
