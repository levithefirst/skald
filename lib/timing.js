// Per-stage timing logs, off unless SKALD_DEBUG_TIMING is set. Lines look like:
//   [timing] answer guest-ab12cd34 total=4730ms recall=412 model=4130 save=6 | model: local 4120ms load=0ms prompt=212tok eval=61tok
// Nothing here logs request bodies, answers or credentials: only stage names and milliseconds.
const on = () => /^(1|true|on|yes)$/i.test(process.env.SKALD_DEBUG_TIMING || '');
const now = () => performance.now();

function start(label, who = '') {
  const t0 = now();
  let last = t0;
  const stages = [];
  return {
    // Time since the previous mark (or the start) is attributed to `name`.
    mark(name) { const n = now(); stages.push([name, Math.round(n - last)]); last = n; },
    set(name, ms) { stages.push([name, Math.round(ms)]); },
    elapsed: () => Math.round(now() - t0),
    done(extra = '') {
      if (!on()) return;
      console.log(`[timing] ${label}${who ? ' ' + who : ''} total=${Math.round(now() - t0)}ms ${stages.map(([k, v]) => `${k}=${v}`).join(' ')}${extra ? ' | ' + extra : ''}`);
    },
  };
}
// One-off line for work that finishes after the response (background upsert, TTS, Box).
function log(label, text) { if (on()) console.log(`[timing] ${label} ${text}`); }

module.exports = { start, log, on, now };
