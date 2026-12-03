'use strict';
// Herald watches Skald's door in LOG-ONLY mode, using Herald's own package (herald-door) and its example
// (packages/door/examples/express-outside.ts): remoteCheckEngine() + mode "log-only", pointed at HERALD_URL.
//
// What this does, and nothing else: for each /api/ request it asks the door "what would you have done?" and adds ONE
// response header, x-herald-would: free | fast | refuse. It never blocks, never charges, and never changes a status,
// a body or any other header. The door's own response (which in log-only mode would be a copy of whatever the
// resource produces) is thrown away; Skald's real handler still answers every request.
//
// Herald's free checks only run for a request that carries an X-Agent-Badge. Skald's own users never send one, so for
// them x-herald-would is "free" and nothing leaves this server. When a badge is present, ONE value is sent to Herald:
// the badge string, in GET <HERALD_URL>/api/check?badge=... . Never a cookie, a header, a body, story text, a person's
// name, an id, an IP address or a secret. The route name handed to the door has its ids stripped.
//
// If Herald is slow or down, it is skipped after 300 ms and the request carries on with no x-herald-would header.
// Testnet only: Herald's door is on Concordium testnet and log-only mode takes no payment.

const BUDGET_MS = 300;
// A badge is a short or CAIP-19 token address. Anything that does not look like one is treated as "no badge" and
// is never sent anywhere, so a caller cannot make Skald forward arbitrary text.
const BADGE_RE = /^[A-Za-z0-9:/_.-]{8,120}$/;

let doorModule; // herald-door is ESM and Skald is CommonJS: load it lazily with import()
const loadDoorModule = () => (doorModule ||= import('herald-door'));

/** The generic route family: ids of people, stories and audio never leave Skald. */
function routeName(pathname) {
  return 'skald:' + String(pathname).replace(/\/(people|stories)\/[^/]+/g, '/$1/:id').replace(/\/tts\/[^/]+/, '/tts/:id');
}

function heraldBase(env) {
  const raw = String(env.HERALD_URL || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

function createHerald(opts = {}) {
  const env = opts.env || process.env;
  const budget = Number(opts.budgetMs ?? BUDGET_MS);
  const log = opts.log || ((line) => console.log(line));
  const engines = new Map(); // base -> remoteCheckEngine (stateless)
  let announced = false;

  async function engineFor(base) {
    if (!engines.has(base)) {
      const { remoteCheckEngine } = await loadDoorModule();
      // timeoutMs also aborts the fetch itself at the budget, so a slow Herald does not leave work running.
      engines.set(base, remoteCheckEngine({ base, timeoutMs: budget, fetch: opts.fetch }));
    }
    return engines.get(base);
  }

  /**
   * Adds x-herald-would to `res` when Herald answered in time. Never throws, never waits longer than the budget,
   * never touches the status, the body or any other header.
   */
  async function annotate(req, res, pathname) {
    const base = heraldBase(env);
    if (!base) return;
    let timer;
    try {
      const { heraldDoor } = await loadDoorModule();
      const inner = await engineFor(base);
      if (!announced) {
        announced = true;
        log(`[herald] watching /api/ in log-only mode via ${base} (skips after ${budget} ms; never blocks)`);
      }
      const raw = req.headers['x-agent-badge'];
      const badge = typeof raw === 'string' && BADGE_RE.test(raw.trim()) ? raw.trim() : null;
      const name = routeName(pathname);

      // A per-request door, so a failure of THIS check can be told apart from "no badge" (the package reports both as "free").
      let unavailable = false;
      const engine = {
        knock: inner.knock,
        check: async (h, t) => {
          try {
            return await inner.check(h, t);
          } catch (e) {
            unavailable = true;
            throw e;
          }
        },
      };
      const door = heraldDoor({
        engine,
        priceMicroCcd: 0, // log-only never charges; these two are required by the package and unused in this mode
        payTo: 'log-only-no-payments',
        mode: 'log-only',
        onDecision: (d) => {
          if (d.badge) log(`[herald] ${d.resource} badge=${d.badge} valid=${d.badgeValid}`);
        },
      });
      const SKIP = Symbol('skip');
      const out = await Promise.race([
        // Only the badge goes in the headers; the url is the generic route name; the ip is a constant.
        door.handle({ url: name, headers: badge ? { 'x-agent-badge': badge } : {}, ip: '-' }, { name, description: 'a Skald API route', produce: async () => ({}) }).catch(() => SKIP),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(SKIP), budget);
        }),
      ]);
      if (out === SKIP || unavailable) {
        if (badge) log(`[herald] ${name} skipped (Herald did not answer within ${budget} ms)`);
        return;
      }
      const would = out.headers && out.headers['x-herald-would'];
      if (would && !res.headersSent) res.setHeader('x-herald-would', would);
    } catch {
      /* Herald is optional: nothing here may ever affect the request */
    } finally {
      clearTimeout(timer);
    }
  }

  return { annotate, enabled: () => !!heraldBase(env) };
}

module.exports = { createHerald, routeName, BADGE_RE, BUDGET_MS };
