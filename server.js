// Skald: one plain Node http server. Binds to 8080 (the Sprite URL proxy target).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/store');
const { createSkald } = require('./lib/skald');
const { esc, mdToHtml, softAsk } = require('./lib/chapters');
const gateway = require('./lib/gateway');
const guests = require('./lib/guest');
const timing = require('./lib/timing');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(__dirname, 'public');
const BOOT_MS = Math.round(process.uptime() * 1000);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const secret = require('./lib/signingkey');
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const loginFails = new Map(); // ip -> failed-login timestamps (8 per 10 minutes, then 429)
const passcode = () => process.env.SKALD_PASSCODE || '';
const token = () => crypto.createHmac('sha256', secret()).update(passcode()).digest('hex').slice(0, 32);
function authed(req) {
  if (!passcode()) return true;
  const m = /(?:^|;\s*)skald=([a-f0-9]+)/.exec(req.headers.cookie || '');
  return !!m && crypto.timingSafeEqual(Buffer.from(m[1].padEnd(32, '0').slice(0, 32)), Buffer.from(token()));
}

function send(res, status, body, type = 'application/json', extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(buf);
}
const json = (res, obj, status = 200) => send(res, status, obj);
function readBody(req, limit = 9 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('Recording too long (max ~8 MB)'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJSONBody(req) { const b = await readBody(req, 1024 * 1024); try { return b.length ? JSON.parse(b) : {}; } catch { return {}; } }

// Static or data file with Range support (iOS Safari needs it for <audio>).
function sendFile(req, res, file, cache = 'public, max-age=300') {
  let st;
  try { st = fs.statSync(file); } catch { return send(res, 404, 'Not found', 'text/plain'); }
  const type = MIME[path.extname(file)] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? +range[1] : st.size - +range[2];
    const end = range[1] && range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
    if (start >= st.size || start < 0) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': cache });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': cache });
  fs.createReadStream(file).pipe(res);
}

// Time from process start to the first request it served: on a Sprite that is the cold start.
let FIRST_HIT_MS = null;
function wakeNote() {
  const up = process.uptime();
  if (FIRST_HIT_MS != null && up < 120) return `This page woke a sleeping Fly Sprite: the server was up in ${FIRST_HIT_MS} ms (the VM's own resume time is on top of that).`;
  const m = Math.round(up / 60);
  return `Served by a Fly Sprite that has been awake ${m < 60 ? m + ' min' : Math.round(m / 60) + ' h'}. It sleeps when nobody is using it and wakes on a QR scan.`;
}

const PAGE_CSS = `:root{--bg:#FBF6EE;--surface:#FFFFFF;--text:#2B1E16;--muted:#6B5B4E;--primary:#A84B24;--on-primary:#FFFFFF;--accent:#46624A;--danger:#A3262A;--border:#E3D5C1}
@media (prefers-color-scheme:dark){:root{--bg:#17120E;--surface:#221A15;--text:#F3EADF;--muted:#B8A897;--primary:#E8915F;--on-primary:#1A0F0A;--accent:#93B596;--danger:#F08A84;--border:#3D3029}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:18px/1.6 'Atkinson Hyperlegible',system-ui,sans-serif}
main{max-width:38rem;margin:0 auto;padding:1.25rem 1rem 3rem}h1,h2{font-family:Fraunces,Georgia,serif;line-height:1.2}h1{font-size:2rem;margin:.25rem 0 1rem}
.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:1.1rem 1.2rem;margin:1rem 0}
.muted{color:var(--muted)}a{color:var(--primary)}mark{background:transparent;color:var(--primary);font-weight:700}.still{color:var(--muted);font-style:italic}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;min-height:56px;padding:.8rem 1.4rem;border-radius:999px;border:0;background:var(--primary);color:var(--on-primary);font:700 1.1rem inherit;font-family:inherit;cursor:pointer;text-decoration:none}
.btn:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
blockquote{margin:1rem 0;padding:.25rem 1rem;border-left:4px solid var(--primary);font-family:Fraunces,Georgia,serif;font-size:1.25rem}
.brand{display:flex;align-items:center;gap:.6rem;font-family:Fraunces,Georgia,serif;font-weight:600;font-size:1.25rem;color:var(--text);text-decoration:none}.brand img{width:40px;height:40px;border-radius:8px}
.tiny{font-size:.85rem}.badge{display:inline-block;border:1px solid var(--border);border-radius:999px;padding:0 .6rem;font-size:.85rem;color:var(--muted)}
input{width:100%;min-height:56px;font:inherit;padding:.6rem 1rem;border-radius:12px;border:1px solid var(--border);background:var(--surface);color:var(--text)}
a.brand{min-height:48px}.foot a{display:inline-block;padding:.75rem .3rem}
ul.list{list-style:none;padding:0}ul.list li{display:flex;gap:.75rem;align-items:center;justify-content:space-between;border-top:1px solid var(--border);padding:.8rem 0}`;
const FONTS = ``;
const SITE = () => (process.env.SKALD_PUBLIC_URL || '').replace(/\/$/, '');
const metaTags = (title, desc) => `<meta name="description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:image" content="${SITE()}/logo.png"><meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${SITE()}/logo.png">`;
const DESC = 'Skald interviews a grandparent by voice, remembers last week, asks about the gaps, and files each story as a chapter with a QR that wakes a sleeping Fly Sprite to play her own recording.';
const page = (title, body, head = '', desc = DESC) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${metaTags(title, desc)}<link rel="icon" href="/logo-192.png">${FONTS}<style>${PAGE_CSS}</style>${head}</head><body><main>${body}</main></body></html>`;

function listenPage(ch) {
  const clips = ch.clips.map((c, i) => `/s/${ch.id}/clip/${i}`);
  const body = ch.mode === 'recipe'
    ? `<h2>Ingredients</h2><ul>${ch.recipe.ingredients.map((i) => `<li><b>${esc(softAsk(i.quantity))}</b> ${esc(i.item)}</li>`).join('')}</ul><h2>Method</h2><ol>${ch.recipe.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol><p><b>Times:</b> ${esc(softAsk(ch.recipe.times))}<br><b>Heat:</b> ${esc(softAsk(ch.recipe.heat))}<br><b>Done when:</b> ${esc(softAsk(ch.recipe.doneness))}</p><h2>${esc(ch.personName)}'s note</h2><p><em>${esc(softAsk(ch.recipe.note))}</em></p>`
    : mdToHtml(ch.body);
  const demo = ch.clips.some((c) => c.demo);
  return page(`${ch.title} · Skald`, `
<a class="brand" href="/s/${ch.id}"><img src="/logo-192.png" alt="Skald logo">Skald</a>
<p class="muted" style="margin:.75rem 0 0">${ch.mode === 'recipe' ? 'Recipe card' : `Chapter ${ch.number}`} · ${esc(ch.personName)} · ${esc(ch.date)}</p>
<h1>${esc(ch.title)}</h1>
<div class="card">
${clips.length ? `<button class="btn" id="play" type="button" aria-label="Play ${esc(ch.personName)} telling this story">▶ Hear ${esc(ch.personName)} tell it</button>
<audio id="a" preload="auto" src="${clips[0]}"></audio><noscript><audio controls src="${clips[0]}"></audio></noscript>
<p class="tiny muted" id="np" aria-live="polite">${clips.length} clip${clips.length > 1 ? 's' : ''} in ${esc(ch.personName.split(' ')[0])}${demo ? ' demo voice: a synthetic stand-in for her, clearly labelled <span class="badge">demo voice</span>. Real families hear their own recordings.' : '\'s own recorded voice.'}</p>` : '<p class="muted">No recording for this one yet.</p>'}
</div>
${ch.pullQuote ? `<blockquote>“${esc(ch.pullQuote)}”</blockquote>` : ''}
<article>${body}</article>
<p class="tiny muted" id="wake">${esc(wakeNote())}</p>
<p class="foot"><a href="/s/${ch.id}/tag">Print heirloom tag</a> · <a href="/s/${ch.id}/page">Printable page</a> · <a href="/s/${ch.id}/export.zip">Download as ZIP</a> · <a href="/try">Try Skald yourself</a> · <a href="/demo">How it works</a></p>
<script>(()=>{const c=${JSON.stringify(clips)};let i=0;const a=document.getElementById('a'),b=document.getElementById('play'),np=document.getElementById('np');if(!a)return;
b.onclick=()=>{if(a.paused){a.play();b.textContent='❚❚ Pause';}else{a.pause();b.textContent='▶ Keep listening';}};
a.onended=()=>{if(++i<c.length){a.src=c[i];a.play();np.textContent='Clip '+(i+1)+' of '+c.length;}else{i=0;a.src=c[0];b.textContent='▶ Hear it again';}};})();</script>`);
}

function tagPage(ch, qrUrl) {
  return page(`Heirloom tag · ${ch.title}`, `
<style>main{max-width:none}.tags{display:flex;flex-wrap:wrap;gap:1rem}.tag{width:2.75in;border:2px dashed var(--border);border-radius:14px;padding:.75rem;text-align:center;background:#fff;color:#2B1E16}.tag img{width:100%;height:auto}.tag h2{font-size:1.05rem;margin:.25rem 0}.tag p{margin:0;font-size:.8rem;color:#6B5B4E}@media print{.noprint{display:none}body{background:#fff}}</style>
<div class="noprint"><a class="brand" href="/s/${ch.id}"><img src="/logo-192.png" alt="">Skald</a><p>Print, cut out, and tie it to the ${ch.mode === 'recipe' ? 'recipe box' : 'object this story belongs to'}.</p><button class="btn" type="button" onclick="print()">Print tags</button></div>
<div class="tags">${[1, 2, 3, 4].map(() => `<div class="tag"><img src="${qrUrl}" alt="QR code linking to ${esc(ch.title)}"><h2>${esc(ch.title)}</h2><p>Scan to hear ${esc(ch.personName)} tell it</p></div>`).join('')}</div>`);
}

const LAND_CSS = `.land{max-width:72rem}.land .brand{margin-bottom:1rem}
.hero{display:grid;gap:1.5rem;align-items:center}
@media(min-width:900px){.land{padding:2rem 2rem 4rem}.hero{grid-template-columns:1.15fr .85fr;gap:3rem;min-height:72vh}}
.kick{font-size:.8rem;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);font-weight:700;margin:0}
.big{font-family:Fraunces,'Iowan Old Style','Palatino Linotype',Georgia,serif;font-weight:600;font-size:clamp(2.6rem,9vw,5.4rem);line-height:.98;letter-spacing:-.02em;margin:.4rem 0 1rem}
.big em{font-style:italic;color:var(--primary);position:relative;white-space:nowrap}
.big em::after{content:"";position:absolute;left:0;right:0;bottom:.02em;height:.07em;background:var(--primary);transform-origin:left;animation:ink 1.4s .3s cubic-bezier(.2,.7,.2,1) both}
@keyframes ink{from{transform:scaleX(0)}to{transform:scaleX(1)}}
.lede{font-size:1.1rem;max-width:34rem;margin:0 0 1.25rem}
.ctas{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center}.btn.alt{background:transparent;color:var(--text);border:2px solid var(--border)}
.page{background:var(--surface);border:1px solid var(--border);border-radius:6px 18px 18px 6px;padding:1.4rem 1.3rem 1.2rem;box-shadow:0 1px 0 var(--border),0 18px 40px -18px rgba(43,30,22,.35);position:relative}
.page::before{content:"";position:absolute;left:0;top:0;bottom:0;width:6px;background:var(--primary);border-radius:6px 0 0 6px}
.page .ch{font-size:.8rem;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin:0}
.page h2{font-size:1.6rem;margin:.3rem 0 .6rem}
.page blockquote{border:0;padding:0;margin:.5rem 0 1rem;font-style:italic;font-size:1.15rem}
.wave{display:flex;align-items:center;gap:3px;height:56px;margin:.75rem 0}
.wave i{flex:1;background:var(--primary);border-radius:3px;height:var(--h);transform-origin:center;animation:br 1.3s ease-in-out infinite alternate;animation-delay:var(--d)}
@keyframes br{from{transform:scaleY(.35)}to{transform:scaleY(1)}}
.page .row{display:flex;gap:1rem;align-items:center;justify-content:space-between;flex-wrap:wrap}
.qr{display:flex;gap:.75rem;align-items:center;text-decoration:none;color:var(--text)}.qr img{width:84px;height:84px;border-radius:8px;background:#fff;padding:4px;border:1px solid var(--border)}
.proof{display:grid;gap:1rem;margin:3rem 0 1.5rem}@media(min-width:700px){.proof{grid-template-columns:repeat(3,1fr)}}
.step{border-top:2px solid var(--text);padding-top:.75rem}.step b{font-family:Fraunces,Georgia,serif;font-size:1.3rem;display:block;margin-bottom:.25rem}
.chips{display:flex;flex-wrap:wrap;gap:.5rem;margin:.5rem 0 1.5rem;padding:0;list-style:none}.chips li{border:1px solid var(--border);border-radius:999px;padding:.25rem .8rem;font-size:.9rem;background:var(--surface)}
details.pc{margin-top:2rem;border-top:1px solid var(--border);padding-top:1rem}details.pc summary{cursor:pointer;color:var(--muted);font-size:.9rem;min-height:44px;display:flex;align-items:center}
details.pc form{max-width:24rem}details.pc .btn{width:100%;margin-top:.75rem}
@media (prefers-reduced-motion:reduce){.wave i,.big em::after{animation:none}}`;

function loginPage(err) {
  const chs = demoChapters();
  const story = chs.find((c) => c.id === 'bruhwudcm5') || chs.find((c) => c.mode !== 'recipe') || { id: 'bruhwudcm5', title: 'Demo chapter' };
  const bars = Array.from({ length: 36 }, (_, i) => `<i style="--h:${Math.round(18 + 38 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * .45)))}px;--d:-${(i * 0.09).toFixed(2)}s"></i>`).join('');
  return page('Skald · a family storybook that wakes on a QR scan', `<a class="brand" href="/"><img src="/logo-192.png" alt="Skald logo">Skald</a>
<section class="hero"><div>
<p class="kick">An agent on a Fly.io Sprite</p>
<h1 class="big">Grandma talks.<br>Skald writes the <em>storybook</em>.</h1>
<p class="lede">I built Skald to interview a grandparent by voice. It remembers what she said last week, asks about the gaps, and files each story as a chapter with a QR code that wakes the sleeping Sprite to play her own recording.</p>
<div class="ctas"><a class="btn" href="/try">Try it live: interview Grandma Ada</a><a class="btn alt" href="/demo">How it works</a></div>
<p class="tiny muted">No login. The sandbox is your own throwaway, rate-limited copy of Grandma Ada.</p>
</div>
<article class="page" aria-label="Demo chapter preview">
<p class="ch">${esc(story.personName || 'Grandma Ada')} · Chapter${story.number ? ' ' + esc(String(story.number).padStart(2, '0')) : ''}</p>
<h2>${esc(story.title)}</h2>
${story.pullQuote ? `<blockquote>“${esc(story.pullQuote)}”</blockquote>` : ''}
<div class="wave" aria-hidden="true">${bars}</div>
<div class="row"><a class="btn" href="/s/bruhwudcm5">▶ Hear the demo chapter</a>
<a class="qr" href="/s/${esc(story.id)}/tag"><img src="/s/${esc(story.id)}/qr.png" alt="QR code for this chapter" width="84" height="84" loading="lazy"><span class="tiny">Print the QR card.<br>A scan wakes the Sprite.</span></a></div>
<p class="tiny muted">Demo chapters use a clearly labelled synthetic voice.</p>
</article></section>
<section class="proof" aria-label="How Skald works">
<div class="step"><b>1 · She talks</b>Hold to talk. Deepgram turns her voice into text and speaks Skald's next question back.</div>
<div class="step"><b>2 · Skald remembers</b>Pinecone keeps last week's stories, so the next question chases what is missing.</div>
<div class="step"><b>3 · A chapter is filed</b>The chapter gets a QR card, and Box gets the family folders.</div>
</section>
<p class="kick">Fly Sprites connectors it uses</p>
<ul class="chips"><li>Deepgram · voice</li><li>Ollama · the writer, with a model on the Sprite as fallback</li><li>Pinecone · memory</li><li>Box · folders only</li></ul>
<p class="tiny muted">More demos: ${chs.map((c) => `<a href="/s/${esc(c.id)}">${esc(c.mode === 'recipe' ? 'Recipe: ' : 'Chapter: ')}${esc(c.title)}</a>`).join(' · ')}</p>
<details class="pc"${err ? ' open' : ''}><summary>Family passcode (real families only)</summary>
<form method="post" action="/login"><label for="pc">Family passcode</label><input type="text" name="username" value="family" autocomplete="username" hidden><input id="pc" name="passcode" type="password" autocomplete="current-password" required>
${err ? `<p role="alert" style="color:var(--danger)">That passcode did not match.</p>` : ''}<button class="btn" type="submit">Open the storybook</button></form></details>`, `<style>${LAND_CSS}</style>`).replace('<main>', '<main class="land">');
}


function familyPage() {
  const chs = store.chapters.list();
  const people = store.people.list();
  const row = (c) => `<li><div><strong>${esc(c.title)}</strong><br><span class="tiny muted">${c.mode === 'recipe' ? 'Recipe' : 'Chapter ' + c.number} · ${esc(c.personName)} · ${esc(c.date)}${c.box?.ok ? ` · <a href="${esc(c.box.url)}">Box ✓</a>` : ''}</span></div><a class="btn" href="/s/${c.id}" aria-label="Play ${esc(c.title)}">▶ Play</a></li>`;
  const stories = chs.filter((c) => c.mode !== 'recipe'), recipes = chs.filter((c) => c.mode === 'recipe');
  return page('Family storybook · Skald', `<a class="brand" href="/"><img src="/logo-192.png" alt="">Skald</a><h1>Family storybook</h1>
<p class="muted">${people.length} storyteller${people.length === 1 ? '' : 's'} · ${stories.length} chapter${stories.length === 1 ? '' : 's'} · ${recipes.length} recipe${recipes.length === 1 ? '' : 's'}</p>
<section class="card"><h2>Chapters</h2>${stories.length ? `<ul class="list">${stories.map(row).join('')}</ul>` : '<p class="muted">No chapters yet. Hand the phone to someone and press Hold to talk.</p>'}</section>
<section class="card"><h2>Recipes</h2>${recipes.length ? `<ul class="list">${recipes.map(row).join('')}</ul>` : '<p class="muted">No recipes yet. Try “Tell me a recipe”.</p>'}</section>
<p><a href="/">← Back to the interview</a></p>`);
}


let lastCheck = null;
const demoPerson = () => store.people.get('grandma-ada');
const demoStory = () => demoPerson()?.stories.find((s) => s.id === 'seedmkt1');
const demoChapters = () => store.chapters.list().filter((c) => c.personId === 'grandma-ada').sort((a, b) => (a.mode === 'recipe') - (b.mode === 'recipe'));

function demoPage() {
  const st = demoStory();
  const chs = demoChapters();
  const ch1 = chs.find((c) => c.mode !== 'recipe'), ch2 = chs.find((c) => c.mode === 'recipe');
  lastCheck = lastCheck || store.readJSON(store.p('lastcheck.json'), null);
  const loop = st ? st.answers.map((a, i) => `<div class="card"><p class="tiny muted">Skald asks</p><p><strong>${esc(a.question)}</strong></p><p class="tiny muted">Grandma Ada answers <span class="badge">demo voice</span></p><p>${esc(a.text)}</p>${a.clip?.path ? `<audio controls preload="none" src="/demo/clip/${i}"></audio>` : ''}</div>`).join('') : '<p class="muted">The demo session has not been seeded yet.</p>';
  const mapRows = st?.map ? [['Who', [].concat(st.map.who || []).join(', ')], ['Where', st.map.where], ['When', st.map.when], ['What happened', st.map.what], ['How it ended', st.map.ending]].filter((r) => r[1]).map((r) => `<tr><th>${esc(r[0])}</th><td>${esc(r[1])}</td></tr>`).join('') : '';
  const checkRows = (lastCheck?.results || []).map((r) => `<tr><th>${esc(r.connector)}</th><td>${r.ok ? '✓' : '✗'} ${esc(r.detail)} <span class="tiny muted">(${r.ms} ms)</span></td></tr>`).join('');
  return page('How Skald works · Skald', `<a class="brand" href="/"><img src="/logo-192.png" alt="Skald logo">Skald</a>
<h1>How Skald works</h1>
<p>Skald is an agent that lives on a Fly.io Sprite and interviews a grandparent. This page needs no login. Everything below is a <strong>labelled, consented demo session</strong> with a fictional storyteller, Grandma Ada, in a clearly labelled synthetic voice. Real families use the passcode-protected app and their own recordings.</p>
<p><a class="btn" href="/try">Try it live: interview Grandma Ada</a></p>
<h2>1. The loop, recorded from a real run</h2>
<p class="muted">Each turn: she answers, Skald transcribes it (Deepgram), remembers it (Pinecone), updates its story map and picks the next question.</p>
${loop}
${mapRows ? `<div class="card"><h3>What Skald understood (its story map)</h3><table>${mapRows}</table><p class="tiny muted">Next time it opens with something like: “Last week you told me about Uncle Tunde's boat…”, found by a real Pinecone recall in the live sandbox.</p></div>` : ''}
<h2>2. The finished chapters</h2>
<ul>${ch1 ? `<li><a href="/s/${ch1.id}">Chapter: ${esc(ch1.title)}</a> (story, with a QR that wakes the Sprite)</li>` : ''}${ch2 ? `<li><a href="/s/${ch2.id}">Recipe card: ${esc(ch2.title)}</a> (a second kind of chapter, cross-examined until it can be cooked)</li>` : ''}</ul>
<h2>3. What runs where</h2>
<div class="card"><table>
<tr><th>On the Sprite</th><td>The Node server, her saved recordings and chapters on persistent disk, and an Ollama model (llama3.2:3b). It sleeps for free and wakes when someone scans a QR.</td></tr>
<tr><th>Deepgram</th><td>Working: speech to text for her answers, text to speech for Skald's questions.</td></tr>
<tr><th>Pinecone</th><td>Working: every answer is embedded and stored; the next session's opening line comes from a recall hit.</td></tr>
<tr><th>Ollama</th><td>The Cloud connector answers HTTP 402 on the free plan, so the story model runs on the Sprite itself. If that is down too, a built-in interviewer takes over. The app says which one answered.</td></tr>
<tr><th>Box</th><td><strong>Honest note:</strong> the Sprites Box connector blocks file uploads. Skald files each chapter in Box as a folder tree (listen link, quote, the chapter text in readable folder names). The full chapter leaves the Sprite as a ZIP: <a href="/s/${ch1 ? ch1.id : 'bruhwudcm5'}/export.zip">download the demo chapter</a>.</td></tr>
</table></div>
<h2>4. What it did, run it yourself</h2>
<div class="card"><p>One real call through each connector, with timings. Rate-limited.</p><p><button class="btn" id="chk" type="button">Run a live check</button></p>
<table id="chk-out">${checkRows || '<tr><td class="muted">No check has been run since the last restart.</td></tr>'}</table>${lastCheck ? `<p class="tiny muted" id="chk-at">Last run ${esc(lastCheck.at)}</p>` : '<p class="tiny muted" id="chk-at"></p>'}</div>
<script>document.getElementById('chk').onclick=async function(){var b=this,o=document.getElementById('chk-out');b.disabled=true;b.textContent='Checking…';try{var r=await fetch('/demo/check',{method:'POST'});var j=await r.json();if(!r.ok)throw new Error(j.error||'failed');o.innerHTML=j.results.map(function(x){return '<tr><th>'+x.connector+'</th><td>'+(x.ok?'✓ ':'✗ ')+x.detail.replace(/[<>&]/g,'')+' <span class="tiny muted">('+x.ms+' ms)</span></td></tr>'}).join('');document.getElementById('chk-at').textContent='Last run '+j.at}catch(e){o.innerHTML='<tr><td>'+String(e.message).replace(/[<>&]/g,'')+'</td></tr>'}b.disabled=false;b.textContent='Run it again'};</script>
<p class="tiny muted">${esc(wakeNote())}</p>`, '<style>table{width:100%;border-collapse:collapse}th{text-align:left;vertical-align:top;padding:.4rem .6rem .4rem 0;white-space:nowrap}td{padding:.4rem 0;overflow-wrap:anywhere}audio{width:100%}</style>');
}

function createServer(skald = createSkald()) {
  return http.createServer(async (req, res) => {
    if (FIRST_HIT_MS == null) FIRST_HIT_MS = Math.round(process.uptime() * 1000);
    if (timing.on() && req.url.startsWith('/api/') && req.method === 'POST') {
      const t0 = timing.now();
      res.on('finish', () => timing.log('http', `${req.method} ${req.url.replace(/\/(people|stories)\/[a-z0-9-]+/g, '/$1/…')} ${Math.round(timing.now() - t0)}ms (until the last byte was sent)`));
    }
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (p === '/healthz') return json(res, { ok: true, uptime: process.uptime() });

      // ----- public listen routes (QR targets) -----
      let m = /^\/s\/([a-z0-9]{10})(?:\/(clip\/(\d+)|qr\.png|tag|page|export\.zip))?$/.exec(p);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        const ch = store.chapters.get(m[1]);
        if (!ch) return send(res, 404, page('Not found', '<h1>That tag is not in the storybook.</h1><p><a href="/try">Try Skald in the public sandbox</a></p>'), 'text/html; charset=utf-8');
        if (!m[2]) return send(res, 200, listenPage(ch), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
        if (m[3] !== undefined) {
          const clip = ch.clips[+m[3]];
          if (!clip) return send(res, 404, 'No such clip', 'text/plain');
          return sendFile(req, res, store.p(clip.path), 'public, max-age=86400');
        }
        if (m[2] === 'qr.png') return sendFile(req, res, store.p('chapters', ch.id, 'qr.png'));
        if (m[2] === 'tag') return send(res, 200, tagPage(ch, `/s/${ch.id}/qr.png`), 'text/html; charset=utf-8');
        if (m[2] === 'export.zip') {
          const dir = store.p('chapters', ch.id);
          const files = [{ name: 'README.txt', data: `Skald chapter export: ${ch.title}\nStoryteller: ${ch.personName}\nListen: ${ch.listenUrl}\nThe Sprites Box connector blocks file uploads, so this ZIP is how the full chapter leaves the Sprite.\n` }, { name: 'chapter.md', data: require('./lib/chapters').toMarkdown(ch) }, { name: 'qr.png', data: fs.readFileSync(path.join(dir, 'qr.png')) }];
          const qr = fs.readFileSync(path.join(dir, 'qr.png'));
          files.push({ name: 'chapter.html', data: require('./lib/chapters').toHtml(ch, 'data:image/png;base64,' + qr.toString('base64')) });
          ch.clips.forEach((c, i) => { const abs = store.p(c.path); if (fs.existsSync(abs)) files.push({ name: `clip-${i + 1}${path.extname(c.path)}`, data: fs.readFileSync(abs) }); });
          const zbuf = require('./lib/zip').zip(files);
          return send(res, 200, zbuf, 'application/zip', { 'Content-Disposition': `attachment; filename="skald-${ch.id}.zip"`, 'Cache-Control': 'no-store' });
        }
        if (m[2] === 'page') {
          const qr = fs.readFileSync(store.p('chapters', ch.id, 'qr.png'));
          return send(res, 200, require('./lib/chapters').toHtml(ch, 'data:image/png;base64,' + qr.toString('base64')), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
        }
      }

      // ----- passcode -----
      if (p === '/login' && req.method === 'POST') {
        const body = new URLSearchParams((await readBody(req, 4096)).toString());
        const ip = clientIp(req);
        const rec = (loginFails.get(ip) || []).filter((t) => Date.now() - t < 10 * 60 * 1000);
        if (rec.length >= 8) return send(res, 429, loginPage(true), 'text/html; charset=utf-8', { 'Retry-After': '600' });
        const given = Buffer.from(body.get('passcode') || '');
        const want = Buffer.from(passcode());
        if (passcode() && given.length === want.length && require('crypto').timingSafeEqual(given, want)) {
          res.writeHead(303, { Location: '/', 'Set-Cookie': `skald=${token()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
          return res.end();
        }
        rec.push(Date.now()); loginFails.set(ip, rec);
        return send(res, 401, loginPage(true), 'text/html; charset=utf-8');
      }

      if (p === '/favicon.ico' && (req.method === 'GET' || req.method === 'HEAD')) return sendFile(req, res, path.join(PUBLIC, 'logo-192.png'), 'public, max-age=86400');
      if (p === '/robots.txt') return send(res, 200, 'User-agent: *\nAllow: /s/\nDisallow: /api/\n', 'text/plain');

      // ----- static assets (no secrets in public/) -----
      if ((req.method === 'GET' || req.method === 'HEAD') && p !== '/' && !p.startsWith('/api/') && p !== '/family') {
        const f = path.normalize(path.join(PUBLIC, p));
        if (f.startsWith(PUBLIC + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) return sendFile(req, res, f, 'public, max-age=3600');
      }


      // ----- public /demo: the agent loop, recorded from a real run, plus how Skald works -----
      if (p === '/demo' && req.method === 'GET') return send(res, 200, demoPage(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
      if ((m = /^\/demo\/clip\/(\d)$/.exec(p)) && (req.method === 'GET' || req.method === 'HEAD')) {
        const a = demoStory()?.answers[+m[1]];
        if (!a?.clip?.path) return send(res, 404, 'No such clip', 'text/plain');
        return sendFile(req, res, store.p(a.clip.path), 'public, max-age=86400');
      }
      if (p === '/demo/check' && req.method === 'POST') {
        const over = guests.spendCheck(clientIp(req));
        if (over) return json(res, { error: over.error }, over.status);
        lastCheck = await require('./lib/livecheck').run();
        store.writeJSON(store.p('lastcheck.json'), lastCheck);
        return json(res, lastCheck);
      }

      // ----- public sandbox: /try gives a visitor their own throwaway copy of Grandma Ada -----
      if (p === '/try' && (req.method === 'GET' || req.method === 'HEAD')) {
        let g = guests.fromCookie(req.headers.cookie);
        if (!g) {
          const r = await guests.createGuest(clientIp(req), skald.memoryFor());
          if (r.error) return send(res, r.status, page('Sandbox full', `<a class="brand" href="/"><img src="/logo-192.png" alt="">Skald</a><h1>${esc(r.error)}</h1><p>The listen page for the demo chapter is always open: <a href="/s/bruhwudcm5">Selling akara at Itoku market</a>.</p>`), 'text/html; charset=utf-8');
          g = r.person;
        }
        skald.warm(); // a visitor is about to talk: have the Sprite model loaded (throttled to once a minute)
        const cookie = `skaldg=${guests.cookieValue(g.id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
        // Lightweight wake page first (no Pinecone wait). Browser then loads the interview at /.
        const wake = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=/"><title>Getting your sandbox ready · Skald</title><style>body{margin:0;background:#FBF6EE;color:#2B1E16;font:18px/1.5 system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:1.5rem;text-align:center}p{max-width:24rem}</style></head><body><p>Getting your sandbox ready… Skald is waking the Sprite and setting up your throwaway copy of Grandma Ada.</p><script>location.replace('/')</script></body></html>`;
        return send(res, 200, wake, 'text/html; charset=utf-8', { 'Set-Cookie': cookie, 'Cache-Control': 'no-store' });
      }
      let guest = null;
      if (!authed(req)) {
        guest = guests.fromCookie(req.headers.cookie);
        const own = guest && new RegExp(`^/api/people/${guest.id}/(open|stories/[a-z0-9]+/(answer|chapter))$`).test(p);
        const ttsOk = guest && /^\/api\/tts\/[a-f0-9]{40}\.mp3$/.test(p) && (req.method === 'GET' || req.method === 'HEAD');
        const gm = guest && ((p === '/' && req.method === 'GET') || p === '/api/config' || (p === '/api/people' && req.method === 'GET') || p === '/api/status' || ttsOk || (own && req.method === 'POST'));
        if (!gm) guest = null;
        else if (/\/(open|answer|chapter)$/.test(p)) {
          const over = guests.spendTurn(clientIp(req));
          if (over) return json(res, { error: over.error }, over.status);
        }
      }
      if (!authed(req) && !guest) {
        if (p.startsWith('/api/')) return json(res, { error: 'Family passcode needed', login: true }, 401);
        if (p === '/') return send(res, 200, loginPage(false), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
        if (p === '/family') return send(res, 401, loginPage(false), 'text/html; charset=utf-8');
        return send(res, 404, page('Not found · Skald', `<a class="brand" href="/"><img src="/logo-192.png" alt="Skald logo">Skald</a><h1>That page is not here.</h1><p>Check the link. You can <a href="/s/bruhwudcm5">hear the demo chapter</a> or <a href="/try">try the sandbox</a>.</p>`), 'text/html; charset=utf-8');
      }

      if (p === '/' && req.method === 'GET') return sendFile(req, res, path.join(PUBLIC, 'index.html'), 'no-store');
      if (p === '/family' && req.method === 'GET') return send(res, 200, familyPage(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });

      // ----- API -----
      if (p === '/api/config') return json(res, { guest: !!guest, demoMode: !!guest || process.env.DEMO_MODE === '1', demoPerson: guest ? guest.id : process.env.DEMO_MODE === '1' ? 'grandma-ada' : null, passcode: !!passcode(), model: skald.engineLabel(), uptime: process.uptime() });
      if (p === '/api/status') return json(res, { connectors: Object.fromEntries(Object.entries(await gateway.discover()).map(([k]) => [k, true])), health: skald.health, uptime: process.uptime() });
      if (p === '/api/people' && req.method === 'GET') return json(res, { people: store.people.list().filter((x) => !guest || x.id === guest.id).map(skald.personView) });
      if (p === '/api/people' && req.method === 'POST') {
        const b = await readJSONBody(req);
        if (!b.name || !String(b.name).trim()) return json(res, { error: 'Give the storyteller a name' }, 400);
        return json(res, { person: skald.personView(store.people.create({ name: b.name, family: b.family })) });
      }
      if ((m = /^\/api\/people\/([a-z0-9-]+)\/open$/.exec(p)) && req.method === 'POST') {
        const b = await readJSONBody(req);
        // Seeding the guest's memory in Pinecone must not hold the first screen: wait briefly, then open on the local copy.
        if (guest) await Promise.race([guests.whenSeeded(guest.id), new Promise((r) => setTimeout(r, Number(process.env.SKALD_SEED_WAIT_MS || 2500)).unref?.())]);
        return json(res, await skald.open(m[1], b.mode, { fresh: !!b.fresh }));
      }
      if ((m = /^\/api\/people\/([a-z0-9-]+)\/stories\/([a-z0-9]+)\/answer$/.exec(p)) && req.method === 'POST') {
        const type = String(req.headers['content-type'] || '');
        if (type.startsWith('application/json')) return json(res, await skald.answer(m[1], m[2], await readJSONBody(req)));
        const audio = await readBody(req);
        return json(res, await skald.answer(m[1], m[2], { audio, mime: type.split(';')[0] || 'audio/webm' }));
      }
      if ((m = /^\/api\/people\/([a-z0-9-]+)\/stories\/([a-z0-9]+)\/chapter$/.exec(p)) && req.method === 'POST') {
        const b = await readJSONBody(req);
        return json(res, await skald.makeChapter(m[1], m[2], { background: !!b.background }));
      }
      if ((m = /^\/api\/chapters\/([a-z0-9]{10})$/.exec(p)) && req.method === 'GET') return json(res, skald.chapterStatus(m[1]));
      if ((m = /^\/api\/chapters\/([a-z0-9]{10})\/sync$/.exec(p)) && req.method === 'POST') return json(res, await skald.resync(m[1]));
      if (p === '/api/chapters') return json(res, { chapters: store.chapters.list().map(skald.chapterView) });
      if ((m = /^\/api\/tts\/([a-f0-9]{40}\.mp3)$/.exec(p))) {
        const f = await skald.ttsFile(m[1]); // waits for a synthesis that is still running
        return f ? sendFile(req, res, f, 'public, max-age=86400') : send(res, 404, 'No audio for that question', 'text/plain');
      }

      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[skald]', e.message);
      return json(res, { error: status >= 500 ? 'Skald tripped over something: ' + e.message.slice(0, 120) : e.message }, status);
    }
  });
}

// After the server is listening. Nothing here is awaited by a request: find the connectors first (so the first visitor
// does not pay for it, and so the model load below does not starve that lookup), then load the Sprite model.
function onListening(app, { gw = gateway, waitMs = 2000 } = {}) {
  const found = Promise.resolve().then(() => gw.discover()).then((b) => console.log(`gateway connectors: ${Object.keys(b || {}).join(', ') || 'none found yet (will keep retrying)'}`)).catch(() => {});
  let t; const pause = new Promise((r) => { t = setTimeout(r, waitMs); });
  return Promise.race([found, pause]).then(() => { clearTimeout(t); return app.warm({ force: true }); }).catch(() => false);
}

if (require.main === module) {
  store.ensureDir(store.DATA);
  const app = createSkald();
  const srv = createServer(app);
  // The Sprites edge proxy reuses upstream connections; Node's 5 s default closes them first and the proxy stalls ~11 s on the race.
  srv.keepAliveTimeout = 65000; srv.headersTimeout = 66000;
  srv.listen(PORT, '0.0.0.0', () => {
    console.log(`Skald listening on :${PORT} (boot ${BOOT_MS} ms)${process.env.DEMO_MODE === '1' ? ' · DEMO_MODE' : ''}${passcode() ? '' : ' · no SKALD_PASSCODE set, / is open'}`);
    onListening(app);
  });
}

module.exports = { createServer, wakeNote, onListening };
