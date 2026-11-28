/* Skald client. Plain JS, no build step. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var state = { person: null, story: null, mode: 'story', busy: false, rec: null, chunks: [], pendingClip: null, audio: null, lastQuestion: '', lastAudio: null };

  // ---------- theme ----------
  function setThemeButton() {
    var dark = document.documentElement.classList.contains('dark');
    $('theme').textContent = dark ? '☀' : '☾';
    $('theme').setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    document.querySelector('meta[name=theme-color]').setAttribute('content', dark ? '#17120E' : '#FBF6EE');
  }
  $('theme').onclick = function () {
    var dark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('skald-theme', dark ? 'dark' : 'light'); } catch (e) {}
    setThemeButton();
  };
  setThemeButton();

  // ---------- toasts ----------
  var seen = {};
  function toast(msg, err) {
    if (seen[msg] && Date.now() - seen[msg] < 20000) return;
    seen[msg] = Date.now();
    var t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    var s = document.createElement('span'); s.textContent = msg; t.appendChild(s);
    var b = document.createElement('button'); b.type = 'button'; b.textContent = '✕'; b.setAttribute('aria-label', 'Dismiss'); b.onclick = function () { t.remove(); };
    t.appendChild(b);
    $('toasts').appendChild(t);
    setTimeout(function () { t.remove(); }, err ? 9000 : 4500);
  }
  // Each degraded connector toasts once, then lives in a quiet status line.
  var degraded = {};
  var NAMES = { deepgram: 'speech', ollama: 'story model', pinecone: 'Pinecone memory', box: 'Box' };
  function warn(list) {
    // The public sandbox never shows the "working offline" banner: the fallbacks are written to be good.
    if (state.guest) { $('fallbacks').hidden = true; (list || []).forEach(function (w) { if (w.connector === 'deepgram' && !degraded.deepgram) { degraded.deepgram = true; toast(w.message, true); } }); return; }
    (list || []).forEach(function (w) {
      if (!degraded[w.connector]) toast(w.message, true);
      degraded[w.connector] = true;
    });
    var keys = Object.keys(degraded);
    $('fallbacks').hidden = !keys.length;
    if (keys.length) $('fallbacks').innerHTML = '<strong>Working offline for:</strong> ' + keys.map(function (k) { return NAMES[k] || k; }).join(', ') + '. Skald keeps going with local fallbacks.';
  }

  // ---------- API with cold-start retry ----------
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fail(msg, retry) {
    thinking(false);
    $('waking').hidden = true;
    var box = $('errbox');
    if (box) {
      box.hidden = false; box.innerHTML = '';
      var p = document.createElement('p'); p.textContent = msg; box.appendChild(p);
      if (retry) {
        var b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.textContent = 'Retry';
        b.onclick = function () { box.hidden = true; retry(); };
        box.appendChild(b);
      }
    }
    toast(msg, true);
  }
  function clearErr() { if ($('errbox')) $('errbox').hidden = true; }
  async function api(path, opts) {
    opts = opts || {};
    var started = Date.now(), attempt = 0;
    var isPost = (opts.method || 'GET').toUpperCase() === 'POST';
    while (true) {
      var timer;
      try {
        var ctrl = new AbortController();
        timer = setTimeout(function () { ctrl.abort(); }, isPost ? 20000 : 30000);
        var r = await fetch(path, Object.assign({}, opts, { signal: ctrl.signal }));
        clearTimeout(timer);
        if ([502, 503, 504].indexOf(r.status) >= 0) {
          if (isPost && attempt >= 1) throw Object.assign(new Error('Skald did not finish that turn. You can retry — your words are still here.'), { fatal: true });
          throw new Error('waking');
        }
        $('waking').hidden = true;
        var j = await r.json().catch(function () { return {}; });
        if (r.status === 401 && j.login) { location.href = '/'; throw new Error('Passcode needed'); }
        if (!r.ok) throw Object.assign(new Error(j.error || ('HTTP ' + r.status)), { fatal: true });
        return j;
      } catch (e) {
        if (timer) clearTimeout(timer);
        if (e && e.name === 'AbortError') throw Object.assign(new Error('That turn took too long. Retry, and Skald will use the simple interviewer if the model is slow.'), { fatal: true });
        if (e.fatal || Date.now() - started > (isPost ? 22000 : 35000)) { $('waking').hidden = true; throw e; }
        $('waking').hidden = false;
        await sleep(Math.min(1000 * Math.pow(1.6, attempt++), 5000));
      }
    }
  }
  var postJSON = function (path, body) { return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); };

  // ---------- speaking ----------
  function speak(text, url) {
    state.lastQuestion = text; state.lastAudio = url;
    if (state.audio) { state.audio.pause(); state.audio = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (url) {
      var a = new Audio(url); state.audio = a;
      $('replay').textContent = '🔊 Hear it again'; $('replay').classList.remove('pulse');
      a.play().catch(function () { $('replay').textContent = '▶ Tap to hear Skald’s question'; $('replay').classList.add('pulse'); });
      a.onplaying = function () { $('replay').classList.remove('pulse'); };
      // Audio is synthesized after the question is sent; if that fails, the browser's own voice reads it.
      a.onerror = function () { if (window.speechSynthesis && text) { var u = new SpeechSynthesisUtterance(text); u.rate = 0.92; speechSynthesis.speak(u); } };
    } else if (window.speechSynthesis && text) {
      var u = new SpeechSynthesisUtterance(text); u.rate = 0.92; speechSynthesis.speak(u);
    }
  }
  $('replay').onclick = function () { speak(state.lastQuestion, state.lastAudio); };

  // ---------- rendering ----------
  function thinking(on) {
    state.busy = on;
    $('shimmer').hidden = !on; $('thinking').hidden = !on; $('question').hidden = on;
    $('qcard').setAttribute('aria-busy', on ? 'true' : 'false');
    $('talk').disabled = on; $('make').disabled = on || !(state.story && state.story.answers.length);
    $('talk-label').textContent = on ? 'Skald is thinking…' : 'Hold to talk';
  }
  function renderQuestion(q, recalled, memory) {
    $('question').textContent = q;
    var r = (recalled || [])[0];
    if (r && r.title) { $('recalled').hidden = false; $('recalled').textContent = 'Remembering: “' + r.title + '”' + (r.sessionDate ? ' (' + r.sessionDate + ')' : '') + (memory === 'pinecone' ? ' · recalled from Pinecone' : ' · from local notes (Pinecone unavailable)'); }
    else $('recalled').hidden = true;
  }
  function renderStory(s) {
    state.story = s;
    var ul = $('gaps'); ul.innerHTML = '';
    var open = 0;
    s.fields.forEach(function (f) {
      var li = document.createElement('li'); li.className = f.filled ? 'done' : '';
      if (!f.filled) open++;
      li.innerHTML = '<span class="tick" aria-hidden="true">' + (f.filled ? '✓' : '') + '</span><span class="gl"></span>';
      li.querySelector('.gl').textContent = f.label;
      var sr = document.createElement('span'); sr.className = 'sr'; sr.textContent = f.filled ? ' (known)' : ' (still missing)'; li.appendChild(sr);
      ul.appendChild(li);
    });
    $('gap-count').textContent = open ? open + ' to go' : 'complete';
    $('gaps-h').firstChild.textContent = (s.mode === 'recipe' ? 'Recipe gaps ' : 'Story gaps ');
    $('make').textContent = s.mode === 'recipe' ? 'Make the recipe card' : 'Make it a chapter';
    $('make').disabled = state.busy || !s.answers.length;
    var last = s.answers[s.answers.length - 1];
    $('said').hidden = !last;
    if (last) $('said-text').textContent = last.text;
    setMode(s.mode, true);
  }
  function setMode(mode, silent) {
    state.mode = mode;
    document.querySelectorAll('.mode').forEach(function (b) { b.setAttribute('aria-checked', b.dataset.mode === mode ? 'true' : 'false'); });
    if (!silent) openSession(false);
  }
  document.querySelectorAll('.mode').forEach(function (b) {
    b.onclick = function () { if (!state.busy && state.mode !== b.dataset.mode) setMode(b.dataset.mode); };
    b.onkeydown = function (e) { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); var o = document.querySelector('.mode:not([data-mode="' + b.dataset.mode + '"])'); o.focus(); o.click(); } };
  });

  function show(view) {
    $('picker').hidden = view !== 'picker'; $('interview').hidden = view !== 'interview';
    $('who').hidden = view !== 'interview';
  }

  // ---------- storytellers ----------
  async function loadPicker() {
    show('picker');
    var j = await api('/api/people');
    var ul = $('people'); ul.innerHTML = '';
    if (!j.people.length) {
      var li = document.createElement('li'); li.className = 'muted';
      li.textContent = 'No storytellers yet. Add one below, or run npm run seed for the Grandma Ada demo.';
      ul.appendChild(li);
    }
    j.people.forEach(function (p) {
      var li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.className = 'btn';
      b.innerHTML = '<span></span><span class="badge"></span>';
      b.firstChild.textContent = p.name; b.lastChild.textContent = p.stories + ' stor' + (p.stories === 1 ? 'y' : 'ies');
      b.onclick = function () { choose(p); };
      li.appendChild(b); ul.appendChild(li);
    });
  }
  $('new-person').onsubmit = async function (e) {
    e.preventDefault();
    try {
      var j = await postJSON('/api/people', { name: $('np-name').value, family: $('np-family').value });
      $('np-name').value = ''; $('np-family').value = '';
      choose(j.person);
    } catch (err) { toast(err.message, true); }
  };
  function choose(p) {
    state.person = p;
    try { localStorage.setItem('skald-person', p.id); } catch (e) {}
    $('who').textContent = p.name; $('who').hidden = false;
    show('interview');
    $('result').hidden = true;
    openSession(false);
  }
  $('who').onclick = $('switch').onclick = function () { state.person = null; try { localStorage.removeItem('skald-person'); } catch (e) {} loadPicker(); };

  async function openSession(fresh) {
    thinking(true);
    try {
      var j = await postJSON('/api/people/' + state.person.id + '/open', { mode: state.mode, fresh: fresh });
      thinking(false);
      renderStory(j.story); renderQuestion(j.question, j.recalled, j.memory);
      speak(j.question, j.audioUrl); warn(j.warnings);
      $('main').focus({ preventScroll: true });
    } catch (e) { fail(e.message, function () { openSession(fresh); }); }
  }
  $('new-story').onclick = function () { $('result').hidden = true; openSession(true); };

  // ---------- push to talk ----------
  function pickMime() {
    var c = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (var i = 0; i < c.length; i++) if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c[i])) return c[i];
    return '';
  }
  var stream = null, startedAt = 0, timer = null;
  async function startRec() {
    if (state.busy || state.rec) return;
    if (state.audio) state.audio.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (!navigator.mediaDevices || !window.MediaRecorder) { toast('This browser cannot record. Type the answer instead.', true); openType(); return; }
    try {
      stream = stream || await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) { toast('Microphone permission is needed to record. You can type instead.', true); openType(); return; }
    var mime = pickMime();
    state.chunks = [];
    var rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    rec.ondataavailable = function (e) { if (e.data && e.data.size) state.chunks.push(e.data); };
    rec.onstop = function () { sendAudio(new Blob(state.chunks, { type: rec.mimeType || mime || 'audio/webm' })); };
    rec.start(250);
    state.rec = rec; startedAt = Date.now();
    $('talk').classList.add('rec');
    $('talk').setAttribute('aria-pressed', 'true');
    timer = setInterval(function () { $('talk-label').textContent = 'Listening… ' + Math.round((Date.now() - startedAt) / 1000) + 's'; }, 250);
    $('talk-label').textContent = 'Listening…';
  }
  function stopRec() {
    if (!state.rec) return;
    clearInterval(timer);
    var rec = state.rec; state.rec = null;
    $('talk').classList.remove('rec'); $('talk').removeAttribute('aria-pressed');
    if (Date.now() - startedAt < 700) { rec.onstop = null; rec.stop(); $('talk-label').textContent = 'Hold to talk'; toast('Keep holding the button while you talk.'); return; }
    rec.stop();
  }
  var talk = $('talk');
  talk.addEventListener('pointerdown', function (e) { e.preventDefault(); talk.setPointerCapture && talk.setPointerCapture(e.pointerId); startRec(); });
  talk.addEventListener('pointerup', stopRec);
  talk.addEventListener('pointercancel', stopRec);
  talk.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  talk.addEventListener('keydown', function (e) { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); startRec(); } });
  talk.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); stopRec(); } });

  async function sendAudio(blob) {
    thinking(true);
    try {
      var j = await api('/api/people/' + state.person.id + '/stories/' + state.story.id + '/answer', { method: 'POST', headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0] }, body: blob });
      handleAnswer(j);
    } catch (e) { thinking(false); toast(e.message, true); }
  }
  async function sendText(text) {
    thinking(true); clearErr();
    try {
      var body = { text: text };
      if (state.pendingClip) { body.clipPath = state.pendingClip.path; body.clipMime = state.pendingClip.mime; }
      var j = await postJSON('/api/people/' + state.person.id + '/stories/' + state.story.id + '/answer', body);
      state.pendingClip = null;
      handleAnswer(j);
    } catch (e) { fail(e.message, function () { sendText(text); }); }
  }
  function handleAnswer(j) {
    thinking(false); clearErr();
    warn(j.warnings);
    if (j.needText) { state.pendingClip = j.pendingClip; openType('I kept the recording. Type what she said and it will be saved with her voice.'); return; }
    $('type-form').hidden = true; $('type-toggle').setAttribute('aria-expanded', 'false');
    renderStory(j.story); renderQuestion(j.question, j.recalled, j.memory);
    if (j.engine) { var e = $('engine'); e.textContent = 'Next question by: ' + j.engine; e.hidden = false; }
    speak(j.question, j.audioUrl);
    if (j.story.complete && !j.story.chapterId) { toast(j.story.mode === 'recipe' ? 'That recipe is cookable now. Making the card…' : 'That story feels complete. Writing the chapter…'); makeChapter(); }
  }

  function openType(msg) {
    $('type-form').hidden = false; $('type-toggle').setAttribute('aria-expanded', 'true');
    if (msg) toast(msg);
    $('type-text').focus();
  }
  $('type-toggle').onclick = function () { if ($('type-form').hidden) openType(); else { $('type-form').hidden = true; $('type-toggle').setAttribute('aria-expanded', 'false'); } };
  $('type-form').onsubmit = function (e) { e.preventDefault(); var t = $('type-text').value.trim(); if (!t) return; $('type-text').value = ''; sendText(t); };

  // ---------- chapters ----------
  async function makeChapter() {
    if (!state.story || !state.story.answers.length) return;
    thinking(true); clearErr();
    $('question').hidden = true;
    try {
      var j = await postJSON('/api/people/' + state.person.id + '/stories/' + state.story.id + '/chapter', { background: true });
      thinking(false);
      warn(j.warnings);
      renderResult(j.chapter);
      // Leave the chapter (and its /s/ link) on screen; do not start a new story automatically.
    } catch (e) { fail(e.message, makeChapter); }
  }
  $('make').onclick = makeChapter;

  var polling = null;
  function pollBox(id) {
    clearTimeout(polling);
    var tries = 0;
    (function tick() {
      polling = setTimeout(async function () {
        try {
          var j = await api('/api/chapters/' + id);
          if (j.chapter.box && j.chapter.box.pending && ++tries < 25) return tick();
          renderResult(j.chapter);
        } catch (e) { /* leave the "Filing in Box…" line; the chapter itself is safe */ }
      }, 1500);
    })();
  }
  function renderResult(ch) {
    var r = $('result'); r.hidden = false; r.innerHTML = '';
    var img = document.createElement('img'); img.src = ch.qr; img.alt = 'QR code for ' + ch.title; r.appendChild(img);
    var p = document.createElement('p'); p.className = 'eyebrow'; p.textContent = ch.mode === 'recipe' ? 'Recipe card saved' : 'Chapter ' + ch.number + ' saved'; r.appendChild(p);
    var h = document.createElement('h3'); h.textContent = ch.title; r.appendChild(h);
    // Box status only where it is honest and useful: never for sandbox guests (they are never filed in Box),
    // and the connector only accepts folders, so say "filed", not "uploaded".
    if (ch.box) {
      var s = document.createElement('p');
      if (ch.box.pending) { s.className = 'muted'; s.textContent = 'Filing in Box…'; pollBox(ch.id); }
      else if (ch.box.ok) { s.className = 'ok'; s.textContent = ch.box.mode === 'folders' ? 'Filed in Box ✓ (folder tree; the connector does not accept file uploads) ' : 'Saved to Box ✓ '; var a = document.createElement('a'); a.href = ch.box.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open in Box'; s.appendChild(a); }
      else { s.className = 'warn'; s.textContent = 'Saved on the Sprite. Box did not take it this time. '; var b = document.createElement('button'); b.className = 'linkish'; b.type = 'button'; b.textContent = 'Retry Box'; b.onclick = async function () { try { var j = await postJSON('/api/chapters/' + ch.id + '/sync'); warn(j.warnings); renderResult(j.chapter); } catch (e) { toast(e.message, true); } }; s.appendChild(b); }
      r.appendChild(s);
    }
    var links = document.createElement('div'); links.className = 'links';
    [['▶ Listen page', ch.listen], ['Heirloom tag', ch.tag], ['Printable page', ch.html]].forEach(function (l) { var a = document.createElement('a'); a.className = 'btn ghost small'; a.href = l[1]; a.textContent = l[0]; a.target = '_blank'; links.appendChild(a); });
    r.appendChild(links);
    r.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- boot ----------
  (async function boot() {
    try {
      var cfg = await api('/api/config');
      state.guest = !!cfg.guest;
      if (cfg.guest) $('sandbox').hidden = false;
      var saved = null; try { saved = localStorage.getItem('skald-person'); } catch (e) {}
      var want = cfg.demoPerson || saved;
      if (want) {
        var j = await api('/api/people');
        var p = j.people.filter(function (x) { return x.id === want; })[0];
        if (p) return choose(p);
      }
      loadPicker();
    } catch (e) { toast(e.message, true); loadPicker().catch(function () {}); }
  })();
})();
