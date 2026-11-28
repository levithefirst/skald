// The public landing page ("/" for visitors without the family passcode). Server-rendered, no framework,
// self-hosted fonts, one small inline script for scroll reveals. Copy stays concrete: no invented numbers.
const QRCode = require('qrcode');
const { esc } = require('./chapters');

const DEMO_ID = 'bruhwudcm5'; // the published demo chapter on the live Sprite
const LIVE = 'https://skald-b63ei.sprites.app';

// A real, scannable QR as inline SVG (no image request, no layout shift).
const qrCache = new Map();
function qrSvg(text, cls = 'qr') {
  if (!qrCache.has(text)) {
    const m = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
    const n = m.size, q = 2; let d = '';
    for (let y = 0; y < n; y++) {
      let x = 0;
      while (x < n) {
        if (!m.get(y, x)) { x++; continue; }
        let run = 0; while (x + run < n && m.get(y, x + run)) run++;
        d += `M${x + q} ${y + q}h${run}v1h-${run}z`;
        x += run;
      }
    }
    qrCache.set(text, { d, size: n + 2 * q });
  }
  const { d, size } = qrCache.get(text);
  return `<svg class="${cls}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" aria-hidden="true"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#1E1915"/></svg>`;
}

// Deterministic waveform bars.
const bars = (n, seed = 1) => Array.from({ length: n }, (_, i) => {
  const h = 22 + 70 * Math.abs(Math.sin((i + seed) * 1.31) * Math.cos((i + seed) * 0.47));
  return `<i style="--h:${h.toFixed(0)}%;--d:${(-(i * 0.11)).toFixed(2)}s"></i>`;
}).join('');

// The Skald sprite: asleep on load, wakes when the QR is "scanned".
const SPRITE = `<svg class="sprite" viewBox="0 0 150 160" role="img" aria-label="The Skald sprite waking up">
<defs><radialGradient id="sg" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#E07040" stop-opacity=".5"/><stop offset=".6" stop-color="#E07040" stop-opacity=".12"/><stop offset="1" stop-color="#E07040" stop-opacity="0"/></radialGradient></defs>
<circle class="sp-glow" cx="72" cy="88" r="70" fill="url(#sg)"/>
<g class="sp-waves" fill="none" stroke="#B5441C" stroke-width="2" stroke-linecap="round"><path d="M22 70a40 40 0 0 0 0 36"/><path d="M12 62a54 54 0 0 0 0 52"/></g>
<g class="sp-body">
<path d="M72 30c-25 0-42 19-42 44v40c0 6 5 9 9 6l7-5 8 6c3 2 6 2 9 0l9-6 9 6c3 2 6 2 9 0l8-6 8 6c4 3 9 0 9-6V74c0-25-17-44-43-44z" fill="#FBF8F1" stroke="#1E1915" stroke-width="2.6" stroke-linejoin="round"/>
<path d="M72 30c2-9 7-14 14-16" fill="none" stroke="#1E1915" stroke-width="2.6" stroke-linecap="round"/><circle cx="88" cy="13" r="4" fill="#B5441C"/>
<circle cx="50" cy="86" r="5.5" fill="#E9A88A" opacity=".55"/><circle cx="96" cy="86" r="5.5" fill="#E9A88A" opacity=".55"/>
<g class="eyes-shut" fill="none" stroke="#1E1915" stroke-width="2.6" stroke-linecap="round"><path d="M53 73q6 5 12 0"/><path d="M80 73q6 5 12 0"/></g>
<g class="eyes-open"><ellipse cx="59" cy="72" rx="4.2" ry="5.6" fill="#1E1915"/><ellipse cx="86" cy="72" rx="4.2" ry="5.6" fill="#1E1915"/><circle cx="60.6" cy="69.8" r="1.4" fill="#fff"/><circle cx="87.6" cy="69.8" r="1.4" fill="#fff"/></g>
<path class="mouth" d="M67 88q5 4 10 0" fill="none" stroke="#1E1915" stroke-width="2.4" stroke-linecap="round"/>
</g>
<g class="zz" fill="#6B6157" font-family="'Instrument Serif',Georgia,serif" font-style="italic"><text class="z z1" x="112" y="44" font-size="16">z</text><text class="z z2" x="122" y="30" font-size="20">z</text><text class="z z3" x="133" y="14" font-size="24">z</text></g>
</svg>`;

const CSS = `
@font-face{font-family:'Instrument Serif';src:url(/fonts/instrument-serif.woff2) format('woff2');font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:'Instrument Serif';src:url(/fonts/instrument-serif-italic.woff2) format('woff2');font-weight:400;font-style:italic;font-display:swap}
@font-face{font-family:Inter;src:url(/fonts/inter-latin.woff2) format('woff2');font-weight:400 600;font-style:normal;font-display:swap}
@font-face{font-family:'Serif Fallback';src:local('Georgia'),local('Times New Roman');size-adjust:86%;ascent-override:96%}
@font-face{font-family:'Sans Fallback';src:local('Arial'),local('Helvetica');size-adjust:107%}
:root{--paper:#F3EEE4;--card:#FBF8F1;--ink:#1E1915;--muted:#6B6157;--rule:#DCD2C2;--ember:#B5441C;--ember-soft:#E9C2AE;
--serif:'Instrument Serif','Serif Fallback',Georgia,serif;--sans:Inter,'Sans Fallback',system-ui,-apple-system,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
--gut:24px;--max:1200px;color-scheme:light}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--paper);color:var(--ink);font:400 17px/1.6 var(--sans);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;overflow-x:hidden}
body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;opacity:.5;mix-blend-mode:multiply;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .45 0 0 0 0 .38 0 0 0 0 .3 0 0 0 .09 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E")}
a{color:inherit}a:focus-visible,button:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid var(--ember);outline-offset:3px;border-radius:4px}
.wrap{position:relative;z-index:1;max-width:var(--max);margin:0 auto;padding:0 var(--gut)}
.g{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));column-gap:var(--gut)}
.g>*{grid-column:1/-1}
.skip{position:absolute;left:-999px}.skip:focus{left:var(--gut);top:8px;background:var(--card);padding:.5rem .8rem;z-index:9}
/* type */
.eyebrow{font:500 12px/1.2 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin:0 0 1.25rem}
.eyebrow b{color:var(--ember);font-weight:500}
h1,h2,h3{font-family:var(--serif);font-weight:400;letter-spacing:-.015em;margin:0}
h1{font-size:clamp(3.2rem,8.2vw,7.4rem);line-height:.92;letter-spacing:-.025em}
h2{font-size:clamp(2.6rem,5.4vw,4.75rem);line-height:.98}
h1 em,h2 em{font-style:italic}
.lede{font-size:clamp(1.05rem,1.45vw,1.25rem);line-height:1.55;color:#3A322B;max-width:34rem;margin:1.75rem 0 2rem}
.body{font-size:1.06rem;color:#3A322B;max-width:31rem;margin:1.5rem 0 0}
.note{font-size:.88rem;color:var(--muted);margin:1rem 0 0;max-width:30rem}
/* nav */
.nav{display:flex;align-items:center;justify-content:space-between;height:76px}
.mark{display:flex;align-items:center;gap:.55rem;text-decoration:none;font:400 1.6rem/1 var(--serif);letter-spacing:-.01em}
.mark img{width:30px;height:30px;mix-blend-mode:multiply}
.nav ul{display:flex;align-items:center;gap:1.6rem;list-style:none;margin:0;padding:0;font-size:.95rem}
.nav ul a{text-decoration:none;color:#3A322B}.nav ul a:hover{color:var(--ink);text-decoration:underline;text-underline-offset:4px}
@media(max-width:640px){.nav .hide-s{display:none}}
/* buttons */
.btn{display:inline-flex;align-items:center;gap:.55rem;min-height:48px;padding:0 1.35rem;border-radius:999px;text-decoration:none;font:500 1rem/1 var(--sans);border:1px solid var(--ink);transition:transform .2s ease,background .2s ease,color .2s ease}
.btn.solid{background:var(--ink);color:var(--paper)}.btn.solid:hover{background:#000;transform:translateY(-1px)}
.btn.line{background:transparent;color:var(--ink)}.btn.line:hover{background:var(--card)}
.btn .ar{transition:transform .2s ease}.btn:hover .ar{transform:translateX(3px)}
.nav .btn{min-height:40px;padding:0 1rem;font-size:.92rem}
.ctas{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center}
.cap{font-size:.86rem;color:var(--muted);margin:1rem 0 0}
/* hero */
.hero{padding:clamp(2.5rem,7vw,6.5rem) 0 clamp(4rem,9vw,8rem);align-items:center;row-gap:3.5rem}
@media(min-width:960px){.hero .copy{grid-column:1/7}.hero .stage{grid-column:7/13}}
.stage{position:relative;min-height:520px;display:flex;align-items:center;justify-content:center}
/* chapter card */
.chap{position:relative;display:block;text-decoration:none;color:var(--ink);background:var(--card);width:100%;padding:36px 36px 30px;border-radius:3px 10px 10px 3px;
box-shadow:0 1px 0 rgba(30,25,21,.06),0 2px 4px rgba(30,25,21,.05),0 28px 60px -28px rgba(60,40,25,.45);transform:rotate(-2.2deg);transition:transform .5s cubic-bezier(.2,.7,.2,1),box-shadow .5s}
.chap::before{content:"";position:absolute;inset:0 auto 0 0;width:9px;background:linear-gradient(90deg,rgba(30,25,21,.10),rgba(30,25,21,0));border-radius:3px 0 0 3px}
.chap::after{content:"";position:absolute;inset:12px;border:1px solid var(--rule);pointer-events:none;border-radius:2px}
.chap:hover{transform:rotate(-.6deg) translateY(-6px);box-shadow:0 1px 0 rgba(30,25,21,.06),0 4px 8px rgba(30,25,21,.05),0 40px 80px -30px rgba(60,40,25,.5)}
.chap .meta{display:flex;justify-content:space-between;font:500 11px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.chap .t{font-family:var(--serif);font-weight:400;letter-spacing:-.015em;font-size:clamp(2.1rem,3.2vw,2.75rem);line-height:.98;margin:1.6rem 0 .55rem}
.chap .by{font-size:.86rem;color:var(--muted);margin:0}
.chap blockquote{margin:1.4rem 0 1rem;font:italic 400 1.4rem/1.25 var(--serif);color:#2C2520}
.chap .ex{font:400 1.02rem/1.55 var(--serif);color:#3A322B;margin:0 0 1.5rem;column-count:1}
.chap .ex::first-letter{font-size:3.1em;float:left;line-height:.78;margin:.1em .04em 0 -.02em;color:var(--ember)}
.chap .foot{display:flex;align-items:flex-end;justify-content:space-between;gap:1rem;border-top:1px solid var(--rule);padding-top:1rem}
.chap .wave{flex:1;height:34px}
.qrbox{position:relative;width:86px;height:86px;flex:none;overflow:hidden;border-radius:3px}
.qr{display:block;width:100%;height:100%}
.qrbox .scan{position:absolute;left:0;right:0;top:0;height:2px;background:var(--ember);box-shadow:0 0 10px 2px rgba(181,68,28,.45);opacity:0;animation:scan 1.1s cubic-bezier(.4,0,.2,1) .9s 1 both}
.chap .hint{font:500 10.5px/1.35 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);text-align:right;margin:.5rem 0 0}
@keyframes scan{0%{opacity:0;top:0}10%{opacity:1}90%{opacity:1}100%{opacity:0;top:100%}}
/* waveform */
.wave{display:flex;align-items:center;gap:3px}
.wave i{flex:1;height:var(--h);min-width:2px;background:var(--ink);opacity:.82;border-radius:2px}
.wave.live i{background:var(--ember);opacity:1;transform-origin:center;animation:wv 1.2s ease-in-out infinite alternate;animation-delay:var(--d)}
@keyframes wv{from{transform:scaleY(.35)}to{transform:scaleY(1)}}
/* sprite */
.perch{position:relative;width:min(100%,460px)}
.sprite{position:absolute;width:150px;height:160px;right:10px;top:-121px;overflow:visible;z-index:2;pointer-events:none}
.sp-body{transform-origin:72px 120px;animation:breathe 2.6s ease-in-out 0s 1,hop .55s cubic-bezier(.3,1.6,.5,1) 2.05s 1,bob 5s ease-in-out 2.6s infinite}
.eyes-open{opacity:0;transform-origin:72px 72px;animation:on .01s 2.05s forwards,blink 5.5s 3.4s infinite}
.eyes-shut{animation:off .01s 2.05s forwards}
.sp-glow{opacity:0;transform-origin:72px 88px;animation:on .9s ease 2.05s forwards,pulse 4s ease-in-out 3s infinite}
.sp-waves path{opacity:0;animation:ping 2.4s ease-out infinite}.sp-waves path:nth-child(1){animation-delay:2.4s}.sp-waves path:nth-child(2){animation-delay:2.7s}
.zz{animation:off .4s ease 1.8s forwards}.z{opacity:0;animation:zf 1.8s ease-out infinite}.z2{animation-delay:.6s}.z3{animation-delay:1.2s}
@keyframes breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.025,.975)}}
@keyframes hop{0%{transform:translateY(0)}45%{transform:translateY(-10px)}100%{transform:translateY(0)}}
@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}
@keyframes blink{0%,94%,100%{transform:scaleY(1)}96%{transform:scaleY(.1)}}
@keyframes on{to{opacity:1}}@keyframes off{to{opacity:0}}
@keyframes pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.08);opacity:.75}}
@keyframes ping{0%{opacity:0;transform:translateX(6px)}30%{opacity:.9}100%{opacity:0;transform:translateX(-10px)}}
@keyframes zf{0%{opacity:0;transform:translate(0,6px)}30%{opacity:1}100%{opacity:0;transform:translate(6px,-10px)}}
/* sections */
.sec{padding:clamp(5rem,11vw,9.5rem) 0;border-top:1px solid var(--rule)}
.sec .head{max-width:46rem}
.steps{list-style:none;padding:0;margin:clamp(3rem,6vw,4.5rem) 0 0;counter-reset:s;row-gap:2.5rem}
.steps li{counter-increment:s;border-top:1px solid var(--ink);padding-top:1.25rem}
.steps li::before{content:counter(s,lower-alpha) ".";font:italic 400 1.5rem/1 var(--serif);color:var(--ember)}
.steps h3{font-size:1.9rem;line-height:1.05;margin:.75rem 0 .6rem}
.steps p{margin:0;color:#3A322B;max-width:24rem}
@media(min-width:800px){.steps li{grid-column:span 4}}
/* memory */
.mem{row-gap:3rem;align-items:start}
@media(min-width:960px){.mem .copy{grid-column:1/6;position:sticky;top:6rem}.mem .talk{grid-column:7/13}}
.talk{background:var(--card);border-radius:12px;padding:clamp(1.25rem,3vw,2.25rem);box-shadow:0 1px 0 rgba(30,25,21,.05),0 24px 60px -34px rgba(60,40,25,.45)}
.recall{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;font:500 11px/1.4 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);padding-bottom:1rem;border-bottom:1px dashed var(--rule);margin:0 0 1.25rem}
.recall .dot{width:8px;height:8px;border-radius:50%;background:var(--ember);box-shadow:0 0 0 4px rgba(181,68,28,.15)}
.turn{display:grid;grid-template-columns:4.5rem 1fr;gap:.25rem 1rem;margin:0 0 1.25rem}
.turn .who{font:500 11px/2.1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.turn p{margin:0;font-size:1.06rem;line-height:1.5}
.turn.sk p{font:400 1.45rem/1.25 var(--serif)}
.turn.ask p{color:var(--ink)}
.turn mark{background:linear-gradient(transparent 62%,var(--ember-soft) 62%);color:inherit;padding:0 .1em}
.why{grid-column:2;font:500 11px/1.4 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--ember);margin-top:.5rem}
@media(max-width:520px){.turn{grid-template-columns:1fr}.why{grid-column:1}}
/* storybook */
.book{row-gap:3rem;align-items:center}
@media(min-width:960px){.book .copy{grid-column:1/6}.book .pair{grid-column:6/13}}
.pair{display:flex;align-items:center;justify-content:center;padding-top:40px;gap:clamp(1rem,3vw,2.5rem);flex-wrap:wrap}
.print{position:relative;background:var(--card);width:min(100%,250px);padding:46px 24px 24px;border-radius:14px 14px 6px 6px;box-shadow:0 30px 60px -30px rgba(60,40,25,.5),0 2px 6px rgba(30,25,21,.06);transform:rotate(-3deg);text-align:center}
.print::before{content:"";position:absolute;top:16px;left:50%;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:var(--paper);box-shadow:inset 0 1px 2px rgba(30,25,21,.35)}
.print::after{content:"";position:absolute;top:-58px;left:50%;width:1.5px;height:82px;background:#9C8E7E;transform:rotate(14deg);transform-origin:bottom}
.print .qr{width:150px;height:150px;margin:0 auto;border-radius:4px}
.print .k{display:block;font:500 10.5px/1.4 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin-bottom:.8rem}
.print p{margin:1rem 0 0;font:400 1.6rem/1.05 var(--serif);text-align:center}
.print small{display:block;text-align:center;font:500 10.5px/1.4 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-top:.35rem}
.arrow{font:italic 400 2rem/1 var(--serif);color:var(--ember)}
@media(max-width:700px){.pair{flex-direction:column;gap:1.5rem}.arrow{transform:rotate(90deg)}}
.phone{width:244px;aspect-ratio:9/17;background:var(--ink);border-radius:36px;padding:10px;box-shadow:0 40px 70px -35px rgba(30,25,21,.7)}
.screen{height:100%;background:var(--card);border-radius:28px;padding:30px 18px 18px;display:flex;flex-direction:column;gap:.8rem;overflow:hidden}
.screen .meta{font:500 9.5px/1.3 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.screen .t{font:400 1.7rem/1 var(--serif);letter-spacing:-.015em;margin:0}
.screen .play{display:flex;align-items:center;gap:.6rem;background:var(--ember);color:#fff;border-radius:999px;padding:.6rem .9rem;font:500 .8rem/1 var(--sans)}
.screen .play span{width:0;height:0;border-left:9px solid #fff;border-top:6px solid transparent;border-bottom:6px solid transparent}
.screen .wave{height:44px}
.screen .woke{margin-top:auto;font:500 9.5px/1.4 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);display:flex;gap:.45rem;align-items:center}
.screen .woke i{width:6px;height:6px;border-radius:50%;background:var(--ember)}
.screen .txt{font-size:.78rem;line-height:1.5;color:#3A322B;margin:0}
/* system diagram */
.sys{margin-top:clamp(3rem,6vw,4.5rem);row-gap:1.25rem;align-items:center}
.node{background:var(--card);border:1px solid var(--rule);border-radius:10px;padding:1rem 1.15rem}
.node b{display:block;font:400 1.35rem/1.1 var(--serif)}
.node span{display:block;font-size:.9rem;color:#3A322B;margin-top:.3rem}
.tag,.node .tag{display:inline-block;font:500 10px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:.55rem}
.col{display:grid;gap:1rem}
.box{position:relative;background:var(--ink);color:var(--paper);border-radius:16px;padding:1.5rem 1.4rem 1.3rem}
.box>span.tag{display:inline-block;font:500 10px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:#B7AC9F;margin:0 0 .8rem}
.box>b{display:block;font:400 1.9rem/1 var(--serif)}
.box>span{color:#D9D0C4;font-size:.92rem;display:block;margin:.4rem 0 1.1rem}
.box .node{background:rgba(243,238,228,.06);border-color:rgba(243,238,228,.16);margin-top:.6rem}
.box .node b{font-size:1.2rem}.box .node span{color:#D9D0C4}
.zzz{position:absolute;top:1.2rem;right:1.3rem;font:italic 400 1.1rem/1 var(--serif);color:#B7AC9F}
.link{position:relative;display:flex;align-items:center;justify-content:center;font:500 10px/1.3 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted);text-align:center}
@media(min-width:960px){
.sys .col.in{grid-column:1/4}.sys .l1{grid-column:4/5}.sys .box{grid-column:5/9}.sys .l2{grid-column:9/10}.sys .col.out{grid-column:10/13}
.link{flex-direction:column;gap:.5rem;height:100%}.link::before,.link::after{content:"";flex:1;width:1px;background:repeating-linear-gradient(var(--muted) 0 4px,transparent 4px 8px)}
.link span{writing-mode:vertical-rl;transform:rotate(180deg)}}
@media(max-width:959px){.link{padding:.25rem 0}.link::before{content:"";position:absolute;left:50%;top:-1rem;bottom:-1rem;width:1px;background:repeating-linear-gradient(var(--muted) 0 4px,transparent 4px 8px);z-index:-1}.link span{background:var(--paper);padding:.2rem .6rem}}
/* close + footer */
.close{text-align:center;padding:clamp(6rem,13vw,11rem) 0;border-top:1px solid var(--rule)}
.close h2{font-size:clamp(3rem,7vw,6rem)}
.close .ctas{justify-content:center;margin-top:2.25rem}
footer{border-top:1px solid var(--rule);padding:2.25rem 0 3rem;font-size:.9rem;color:var(--muted)}
footer .row{display:flex;flex-wrap:wrap;gap:1rem 2rem;justify-content:space-between;align-items:baseline}
footer a{color:#3A322B;text-underline-offset:3px}
footer ul{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;list-style:none;margin:0;padding:0}
details.pc{margin-top:1.5rem}details.pc summary{cursor:pointer;min-height:44px;display:inline-flex;align-items:center}
details.pc form{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;margin-top:.5rem;max-width:26rem}
details.pc label{flex-basis:100%}details.pc input{flex:1;min-width:12rem;min-height:44px;padding:0 .9rem;border:1px solid var(--rule);border-radius:999px;background:var(--card);font:inherit;color:var(--ink)}
details.pc .btn{min-height:44px}.err{color:#A3262A;flex-basis:100%;margin:0}
@media print{.js .rv{opacity:1!important;transform:none!important}body::before{display:none}}
/* reveal */
.js .rv{opacity:0;transform:translateY(14px);transition:opacity .9s cubic-bezier(.2,.7,.2,1),transform .9s cubic-bezier(.2,.7,.2,1)}
.js .rv.in{opacity:1;transform:none}
.js .rv.d1{transition-delay:.08s}.js .rv.d2{transition-delay:.16s}
.hero .copy>*{animation:rise .9s cubic-bezier(.2,.7,.2,1) both}.hero .copy>*:nth-child(2){animation-delay:.06s}.hero .copy>*:nth-child(3){animation-delay:.12s}.hero .copy>*:nth-child(4){animation-delay:.18s}.hero .copy>*:nth-child(5){animation-delay:.24s}
.hero .stage{animation:rise 1.1s cubic-bezier(.2,.7,.2,1) .15s both}
@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@media(max-width:959px){.hero{row-gap:1rem}.stage{min-height:0;padding-top:96px}.sprite{width:116px;height:124px;top:-93px;right:6px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}
.js .rv{opacity:1;transform:none}.eyes-open,.sp-glow{opacity:1}.eyes-shut,.zz,.sp-waves,.qrbox .scan{opacity:0}}
`;

const REVEAL = `(function(){var d=document.documentElement;var els=[].slice.call(document.querySelectorAll('.rv'));
if(!('IntersectionObserver' in window)||matchMedia('(prefers-reduced-motion: reduce)').matches){els.forEach(function(e){e.classList.add('in')});return}
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{rootMargin:'0px 0px -8% 0px',threshold:.08});
els.forEach(function(e){io.observe(e)})})();`;

function landingPage({ err = false, site = '', chapter = null, seedStory = null } = {}) {
  const base = (site || LIVE).replace(/\/$/, '');
  const listen = `${base}/s/${DEMO_ID}`;
  const title = chapter?.title || seedStory?.title || 'Selling akara at Itoku market';
  const quote = chapter?.pullQuote || 'By noon the tray was empty.';
  const num = String(chapter?.number || 1).padStart(2, '0');
  const clips = chapter?.clips?.length || seedStory?.answers?.length || 3;
  const second = (chapter?.clips?.[0]?.text || seedStory?.answers?.[0]?.text || '').split(/(?<=[.!?])\s/).slice(1).join(' ');
  const excerpt = (chapter?.clips?.[0]?.text || seedStory?.answers?.[0]?.text || 'When I was nine my mother woke me before the cock crowed and said, Ada, today you sell the akara alone.').split(/(?<=[.!?])\s/)[0];
  const pageTitle = 'Skald · their stories, in their own voice';
  const desc = 'Skald is a voice agent on a Fly.io Sprite. It talks with your elderly loved ones, remembers what they said last week, and turns each conversation into a storybook chapter with a QR code that plays their voice.';
  const ogImage = `${base}/og.png`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(base)}/">
<meta name="theme-color" content="#F3EEE4">
<meta property="og:type" content="website"><meta property="og:site_name" content="Skald"><meta property="og:url" content="${esc(base)}/">
<meta property="og:title" content="${esc(pageTitle)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(ogImage)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="A Skald storybook chapter with a QR code, and the Skald sprite waking up beside it">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(pageTitle)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(ogImage)}">
<link rel="icon" href="/logo-192.png"><link rel="apple-touch-icon" href="/logo-192.png">
<link rel="preload" href="/fonts/instrument-serif.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<script>document.documentElement.className='js'</script>
<style>${CSS}</style></head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="wrap">
<header class="nav">
<a class="mark" href="/" aria-label="Skald home"><img src="/logo-192.png" alt="" width="30" height="30">skald</a>
<nav aria-label="Main"><ul><li class="hide-s"><a href="/demo">How it works</a></li><li class="hide-s"><a href="https://github.com/levithefirst/skald">Code</a></li><li><a class="btn solid" href="/try">Try it live</a></li></ul></nav>
</header>

<main id="main">
<section class="hero g" aria-labelledby="h1">
<div class="copy">
<p class="eyebrow">A voice agent on a <b>Fly.io Sprite</b></p>
<h1 id="h1">Hand them the phone. Keep the <em>stories.</em></h1>
<p class="lede">Skald talks with your elderly loved ones about the people and places they grew up with, remembers what they said last week, and turns each conversation into a storybook chapter you can scan to hear in their own voice.</p>
<div class="ctas"><a class="btn solid" href="/try">Try it live <span class="ar" aria-hidden="true">→</span></a><a class="btn line" href="/demo">How it works</a></div>
<p class="cap">Try it live: interview Grandma Ada, our demo storyteller. No login, and the sandbox is deleted after a day.</p>
</div>
<div class="stage"><div class="perch">
<a class="chap" href="/s/${DEMO_ID}">
<div class="meta"><span>Chapter ${esc(num)} · Ada</span></div>
<p class="t">${esc(title)}</p>
<p class="by">Told in her own words · ${clips} recordings</p>
<blockquote>“${esc(quote)}”</blockquote>
<p class="ex">${esc(excerpt)}</p>
<div class="foot"><div class="wave" aria-hidden="true">${bars(28, 3)}</div><div><div class="qrbox">${qrSvg(listen)}<span class="scan" aria-hidden="true"></span></div><p class="hint">Scan to hear<br>her tell it</p></div></div>
</a>
${SPRITE}
</div></div>
</section>

<section class="sec" aria-labelledby="s1">
<div class="head rv"><p class="eyebrow"><b>01</b> · From a conversation to a chapter</p><h2 id="s1">It listens. It asks. <em>It writes it down.</em></h2></div>
<ol class="steps g">
<li class="rv"><h3>Hand them the phone</h3><p>One big button: hold to talk. Deepgram turns their voice into text, and Skald asks the next question out loud.</p></li>
<li class="rv d1"><h3>It asks about the gaps</h3><p>Skald keeps a map of who was there, where, when and how it ended, and asks about whatever is still missing.</p></li>
<li class="rv d2"><h3>A chapter, in their words</h3><p>When the gaps are filled it writes a chapter from their own sentences. Nothing is invented; anything unknown becomes a question for next time.</p></li>
</ol>
</section>

<section class="sec" aria-labelledby="s2">
<div class="mem g">
<div class="copy rv"><p class="eyebrow"><b>02</b> · Memory</p><h2 id="s2">It remembers <em>last week.</em></h2>
<p class="body">Every answer is stored in Pinecone, one namespace per family. The next conversation opens with something they told you before, and the follow-up goes after the detail they skipped.</p>
<p class="note">An example turn with the demo storyteller. The wording changes from run to run.</p></div>
<div class="talk rv d1" role="group" aria-label="Example conversation">
<p class="recall"><span class="dot" aria-hidden="true"></span>Recalled from Pinecone · last week · “Uncle Tunde’s boat”</p>
<div class="turn sk"><span class="who">Skald</span><p>Last week you told me about Uncle Tunde’s boat, Iya Mi. What happened to it in the end?</p></div>
<div class="turn"><span class="who">Ada</span><p>A storm broke it against the jetty. Tunde cried, then he sold the wood and bought my first <mark>sewing machine</mark>.</p></div>
<div class="turn sk ask"><span class="who">Skald</span><p>You hadn’t mentioned the sewing machine. What was the first thing you made on it?</p><span class="why">Follow-up · the detail she skipped</span></div>
</div>
</div>
</section>

<section class="sec" aria-labelledby="s3">
<div class="book g">
<div class="copy rv"><p class="eyebrow"><b>03</b> · The storybook</p><h2 id="s3">Scan the page. Hear <em>their voice.</em></h2>
<p class="body">Every chapter gets a QR card. Print it and keep it with the photo album or the recipe tin. A scan wakes the sprite and plays the original recording, with the chapter text underneath.</p>
<p class="note">The demo chapters use a clearly labelled stand-in voice. Families hear their own recordings.</p></div>
<div class="pair rv d1">
<figure class="print" style="margin:0"><span class="k">Chapter ${esc(num)} · Heirloom tag</span>${qrSvg(listen)}<p>${esc(title)}</p><small>Scan to hear Ada tell it</small></figure>
<span class="arrow" aria-hidden="true">→</span>
<div class="phone" aria-hidden="true"><div class="screen">
<span class="meta">Chapter ${esc(num)} · Ada</span><p class="t">${esc(title)}</p>
<span class="play"><span></span>Hear Ada tell it</span>
<div class="wave live">${bars(22, 7)}</div>
<span class="meta">Clip 1 of ${clips} · her own words</span>
<p class="txt">${esc(excerpt)} ${esc(second)}</p>
<span class="woke"><i></i>The sprite woke up for this</span>
</div></div>
</div>
</div>
</section>

<section class="sec" aria-labelledby="s4">
<div class="head rv"><p class="eyebrow"><b>04</b> · How it runs</p><h2 id="s4">One small machine <em>that sleeps.</em></h2>
<p class="body">Skald is a single Node server on a Fly.io Sprite: a small VM with a persistent disk that sleeps when nobody is using it and wakes on the next request. Outside services are reached through Sprites connectors, so no API key lives on the machine.</p></div>
<div class="sys g rv d1">
<div class="col in">
<div class="node"><span class="tag">In</span><b>A phone</b><span>Hold to talk, in the browser. No app to install.</span></div>
<div class="node"><span class="tag">In</span><b>A QR scan</b><span>Opens the chapter and wakes the Sprite.</span></div>
</div>
<div class="link l1"><span>https</span></div>
<div class="box"><span class="zzz" aria-hidden="true">z z</span><span class="tag">Fly.io Sprite</span><b>skald</b><span>One Node server. Sleeps when idle, wakes on the next request.</span>
<div class="node"><b>Ollama · llama3.2:3b</b><span>Runs on the Sprite. Asks the follow-ups and writes the chapters.</span></div>
<div class="node"><b>Persistent disk</b><span>Chapters, voice clips and QR codes.</span></div>
</div>
<div class="link l2"><span>Sprites connectors</span></div>
<div class="col out">
<div class="node"><span class="tag">Speech</span><b>Deepgram</b><span>Their voice to text, and Skald’s questions read aloud.</span></div>
<div class="node"><span class="tag">Memory</span><b>Pinecone</b><span>Every answer, one namespace per family.</span></div>
<div class="node"><span class="tag">Files</span><b>Box</b><span>Files each chapter in the family storybook folder.</span></div>
</div>
</div>
</section>

<section class="close" aria-labelledby="s5">
<h2 id="s5" class="rv">Hand them <em>the phone.</em></h2>
<div class="ctas rv d1"><a class="btn solid" href="/try">Try it live <span class="ar" aria-hidden="true">→</span></a><a class="btn line" href="/s/${DEMO_ID}">Hear the demo chapter</a></div>
</section>
</main>

<footer>
<div class="row">
<a class="mark" href="/" aria-label="Skald home"><img src="/logo-192.png" alt="" width="30" height="30">skald</a>
<ul><li><a href="https://github.com/levithefirst/skald">github.com/levithefirst/skald</a></li><li>Built for <a href="https://x.com/flydotio">@flydotio</a> Hacksgiving</li><li><a href="/demo">How it works</a></li></ul>
</div>
<details class="pc"${err ? ' open' : ''}><summary>Family passcode</summary>
<form method="post" action="/login"><label for="pc">Families with a passcode open their storybook here.</label><input type="text" name="username" value="family" autocomplete="username" hidden><input id="pc" name="passcode" type="password" autocomplete="current-password" required><button class="btn solid" type="submit">Open</button>
${err ? '<p class="err" role="alert">That passcode did not match.</p>' : ''}</form></details>
</footer>
</div>
<script>${REVEAL}</script>
</body></html>`;
}

module.exports = { landingPage, qrSvg, DEMO_ID };
