// Tiny JSON-on-disk store under data/. The Sprite's disk persists across sleep.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA = path.resolve(process.env.SKALD_DATA || path.join(__dirname, '..', 'data'));

function p(...parts) { return path.join(DATA, ...parts); }
function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); return d; }
function readJSON(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

// Random ids. 10 chars from an unambiguous alphabet for public /s/ links.
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
function rid(n = 10) {
  const b = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHA[b[i] % ALPHA.length];
  return s;
}
function slug(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || rid(6);
}
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

const people = {
  file: (id) => p('people', `${id}.json`),
  get(id) { return /^[a-z0-9-]+$/.test(id) ? readJSON(this.file(id)) : null; },
  save(person) { person.updatedAt = new Date().toISOString(); writeJSON(this.file(person.id), person); return person; },
  list() {
    try {
      return fs.readdirSync(p('people')).filter((f) => f.endsWith('.json'))
        .map((f) => readJSON(p('people', f))).filter(Boolean)
        .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    } catch { return []; }
  },
  create({ name, family }) {
    const base = slug(name);
    let id = base;
    while (fs.existsSync(this.file(id))) id = `${base}-${rid(4)}`;
    const person = {
      id, name: String(name).trim().slice(0, 60), family: slug(family || name),
      createdAt: new Date().toISOString(), sessions: [], stories: [],
    };
    return this.save(person);
  },
};

const chapters = {
  dir: () => p('chapters'),
  file: (id) => p('chapters', `${id}.json`),
  get(id) { return /^[a-z0-9]{10}$/.test(id) ? readJSON(this.file(id)) : null; },
  save(ch) { writeJSON(this.file(ch.id), ch); return ch; },
  list() {
    try {
      return fs.readdirSync(this.dir()).filter((f) => f.endsWith('.json'))
        .map((f) => readJSON(p('chapters', f))).filter(Boolean)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    } catch { return []; }
  },
};

module.exports = { DATA, p, ensureDir, readJSON, writeJSON, rid, slug, sha1, people, chapters };
