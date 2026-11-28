// Sprites connector gateway. No keys here: the gateway injects credentials.
const GATEWAY = process.env.SKALD_GATEWAY || 'https://api.sprites.dev/v1/gateway';
const NAMES = ['deepgram', 'ollama', 'pinecone', 'box'];

// Discovery results. A failed lookup is never kept: the old code cached `{}` after one slow or failed /list (easy to
// hit right after a restart, while a model loads and starves the CPU) and every connector stayed "not set up" until
// the next restart. Now one lookup is shared by concurrent callers, failures are retried after a short pause, and a
// healthy answer is refreshed every few minutes.
const timing = require('./timing');
const now = () => performance.now();
let cache = null;       // { bases, at }
let inflight = null;    // the one lookup in progress
let retryAt = 0;        // after a failure, wait until here before asking again
let lastError = '';
const RETRY_MS = () => Number(process.env.SKALD_GW_RETRY_MS ?? 3000);
const LIST_TIMEOUT_MS = () => Number(process.env.SKALD_GW_LIST_TIMEOUT_MS || 4000);
const TTL_ALL = 10 * 60 * 1000, TTL_PARTIAL = 30 * 1000; // all four connectors found / some missing (maybe being added)

function envBases() {
  const out = {};
  for (const n of NAMES) {
    const env = process.env['SKALD_GW_' + n.toUpperCase()];
    if (env) out[n] = env.replace(/\/$/, '');
  }
  return out;
}

async function lookup(fetchImpl) {
  const t0 = now();
  try {
    const r = await fetchImpl(GATEWAY + '/list', { signal: AbortSignal.timeout(LIST_TIMEOUT_MS()) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const list = Array.isArray(j) ? j : j.connections || j.providers || j.connectors || [];
    const bases = {};
    for (const c of list) {
      const key = String(c.provider || c.name || '').toLowerCase();
      const base = c.gateway_base_url || (c.id ? `${GATEWAY}/${key}/${c.id}` : null);
      if (!base) continue;
      for (const n of NAMES) if (!bases[n] && key.includes(n)) bases[n] = base.replace(/\/$/, '');
    }
    cache = { bases, at: now() }; retryAt = 0; lastError = '';
    timing.log('gateway', `connectors found: ${Object.keys(bases).join(', ') || 'none'} (${Math.round(now() - t0)}ms)`);
  } catch (e) {
    lastError = e.name === 'TimeoutError' ? 'timed out' : e.message;
    retryAt = now() + RETRY_MS();
    timing.log('gateway', `connector list failed after ${Math.round(now() - t0)}ms (${lastError}); will retry in ${RETRY_MS()}ms`);
  }
}

async function discover(fetchImpl = fetch) {
  const env = envBases();
  if (NAMES.every((n) => env[n])) return env;
  const merged = () => ({ ...(cache ? cache.bases : {}), ...env });
  const ttl = cache && NAMES.every((n) => cache.bases[n]) ? TTL_ALL : TTL_PARTIAL;
  if (cache && now() - cache.at < ttl) return merged();
  if (inflight) return cache ? merged() : inflight;              // concurrent callers share one lookup
  if (!cache && now() < retryAt) return merged();                // failed a moment ago: fail fast, try again soon
  inflight = lookup(fetchImpl).then(merged).finally(() => { inflight = null; });
  return cache ? merged() : inflight;                            // stale but usable data is served while it refreshes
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
  if (!base) throw new ConnectorError(connector, lastError ? `the Sprites gateway is not reachable yet (${lastError}); retrying` : 'connector not set up (add it in the Fly dashboard)', 0);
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

function reset() { cache = null; inflight = null; retryAt = 0; lastError = ''; }

module.exports = { discover, call, reset, ConnectorError, GATEWAY };
