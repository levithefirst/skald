// Public sandbox ("/try"): lets a judge or visitor use Skald without the family passcode, safely.
// Each guest gets their own throwaway copy of Grandma Ada (her saved answers and memory), so nothing
// real is touched. Connector use is capped per IP and per day so nobody can burn the free quotas.
const crypto = require('crypto');
const store = require('./store');

const LIMITS = {
  guestsPerIpHour: Number(process.env.SKALD_GUESTS_PER_IP_HOUR || 3),
  guestsPerDay: Number(process.env.SKALD_GUESTS_PER_DAY || 150),
  turnsPerIpHour: Number(process.env.SKALD_TURNS_PER_IP_HOUR || 40),
  turnsPerDay: Number(process.env.SKALD_TURNS_PER_DAY || 400),
  ttlMs: 24 * 3600 * 1000,
};
const hits = { guests: [], turns: [], ipGuests: new Map(), ipTurns: new Map() };
const seedJobs = new Map();
const whenSeeded = (id) => seedJobs.get(id) || Promise.resolve();
const HOUR = 3600 * 1000;
const prune = (a, ms) => { const t = Date.now(); while (a.length && t - a[0] > ms) a.shift(); return a; };
const bucket = (m, ip) => { const a = prune(m.get(ip) || [], HOUR); m.set(ip, a); return a; };

function sign(id) { return crypto.createHmac('sha256', require('./signingkey')()).update('guest:' + id).digest('hex').slice(0, 24); }
function cookieValue(id) { return `${id}.${sign(id)}`; }
function fromCookie(header) {
  const m = /(?:^|;\s*)skaldg=(guest-[a-z0-9]{8})\.([a-f0-9]{24})/.exec(header || '');
  if (!m) return null;
  const a = Buffer.from(m[2]); const b = Buffer.from(sign(m[1]));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const person = store.people.get(m[1]);
  return person && person.guest ? person : null;
}

function purgeOld() {
  try {
    const fs = require('fs');
    for (const p of store.people.list()) {
      if (p.guest && Date.now() - new Date(p.createdAt).getTime() > LIMITS.ttlMs) {
        fs.rmSync(store.people.file(p.id), { force: true });
        require('./memory').forgetLocal(p.id);
      }
    }
  } catch { /* best effort */ }
}

// Start copying the guest's seeded answers into memory (Pinecone), once, in the background.
function seed(person, memory) {
  if (!memory || person.seeded || seedJobs.has(person.id)) return seedJobs.get(person.id) || Promise.resolve();
  const jobs = [];
  for (const s of person.stories) for (const a of s.answers) jobs.push(Promise.resolve().then(() => memory.remember(person, s, a)).catch(() => {}));
  const job = Promise.all(jobs).finally(() => seedJobs.delete(person.id));
  seedJobs.set(person.id, job);
  person.seeded = true; store.people.save(person); // once per guest, not once per request
  return job;
}

// Returns { person } or { error, status }.
async function createGuest(ip, memory, { base } = {}) {
  purgeOld();
  if (prune(hits.guests, 24 * HOUR).length >= LIMITS.guestsPerDay) return { error: 'The public sandbox is full for today. Try again tomorrow.', status: 429 };
  if (bucket(hits.ipGuests, ip).length >= LIMITS.guestsPerIpHour) return { error: 'Too many sandboxes from this connection. Try again in an hour.', status: 429 };
  hits.guests.push(Date.now()); bucket(hits.ipGuests, ip).push(Date.now());

  const src = JSON.parse(JSON.stringify(base || store.people.get('grandma-ada') || require('../scripts/seed-data').seedPerson()));
  const id = 'guest-' + store.rid(8);
  const person = { ...src, id, family: id, name: src.name, guest: true, createdAt: new Date().toISOString() };
  let n = 0;
  for (const s of person.stories) for (const a of s.answers) a.id = `${id}-${++n}`;
  store.people.save(person);
  // Seeding Pinecone is a connector call, so it is not done here: /try must never touch a connector. It starts on
  // the guest's first conversation request (seed()), or now if a memory handle is passed in.
  if (memory) seed(person, memory);
  return { person };
}

// Count a model/connector-using turn. Returns an error object when over the caps.
function spendTurn(ip) {
  if (prune(hits.turns, 24 * HOUR).length >= LIMITS.turnsPerDay) return { error: 'The public sandbox has used its daily quota. Try again tomorrow.', status: 429 };
  if (bucket(hits.ipTurns, ip).length >= LIMITS.turnsPerIpHour) return { error: 'That is a lot of questions for one hour. Take a break and come back.', status: 429 };
  hits.turns.push(Date.now()); bucket(hits.ipTurns, ip).push(Date.now());
  return null;
}

// /demo/check: 4 live connector calls per run, so keep it small (5 per IP per hour, 60 per day).
const checks = { all: [], ip: new Map() };
function spendCheck(ip) {
  if (prune(checks.all, 24 * HOUR).length >= 60) return { error: 'The live check has run enough today. The last result is shown.', status: 429 };
  if (bucket(checks.ip, ip).length >= 5) return { error: 'Five live checks per hour per connection. Try again later.', status: 429 };
  checks.all.push(Date.now()); bucket(checks.ip, ip).push(Date.now());
  return null;
}

function reset() {
  checks.all.length = 0; checks.ip.clear(); hits.guests.length = 0; hits.turns.length = 0; hits.ipGuests.clear(); hits.ipTurns.clear(); seedJobs.clear(); }

module.exports = { createGuest, seed, spendTurn, spendCheck, whenSeeded, fromCookie, cookieValue, reset, LIMITS };
