// Sprites connector gateway. No keys here: the gateway injects credentials.
const GATEWAY = process.env.SKALD_GATEWAY || 'https://api.sprites.dev/v1/gateway';
const NAMES = ['deepgram', 'ollama', 'pinecone', 'box'];

let cache = null;

async function discover(fetchImpl = fetch) {
  if (cache) return cache;
  const out = {};
  for (const n of NAMES) {
    const env = process.env['SKALD_GW_' + n.toUpperCase()];
    if (env) out[n] = env.replace(/\/$/, '');
  }
  if (NAMES.every((n) => out[n])) return (cache = out);
  try {
    const r = await fetchImpl(GATEWAY + '/list', { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const j = await r.json();
      const list = Array.isArray(j) ? j : j.connections || j.providers || j.connectors || [];
      for (const c of list) {
        const key = String(c.provider || c.name || '').toLowerCase();
        const base = c.gateway_base_url || (c.id ? `${GATEWAY}/${key}/${c.id}` : null);
        if (!base) continue;
        for (const n of NAMES) if (!out[n] && key.includes(n)) out[n] = base.replace(/\/$/, '');
      }
    }
  } catch { /* offline or not on a Sprite */ }
  cache = out;
  return out;
}

class ConnectorError extends Error {
  constructor(connector, msg, status) {
    super(`${connector}: ${msg}`);
    this.connector = connector;
    this.status = status;
  }
}

// call('deepgram', '/v1/listen?..', {method, headers, body})
async function call(connector, path, opts = {}, fetchImpl = fetch) {
  const bases = await discover(fetchImpl);
  const base = bases[connector];
  if (!base) throw new ConnectorError(connector, 'connector not set up (add it in the Fly dashboard)', 0);
  let r;
  try {
    r = await fetchImpl(base + path, { ...opts, signal: AbortSignal.timeout(opts.timeout || 60000) });
  } catch (e) {
    throw new ConnectorError(connector, 'unreachable (' + (e.cause?.code || e.name) + ')', 0);
  }
  if (!r.ok && !(opts.allow || []).includes(r.status)) {
    let detail = '';
    try { detail = (await r.text()).slice(0, 200); } catch {}
    throw new ConnectorError(connector, `HTTP ${r.status} ${detail}`.trim(), r.status);
  }
  return r;
}

function reset() { cache = null; }

module.exports = { discover, call, reset, ConnectorError, GATEWAY };
