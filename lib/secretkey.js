// Per-Sprite random signing key, created on first use and kept in data/.secret (never committed).
const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
module.exports = function secret() {
  const f = store.p('.secret');
  let s = fs.existsSync(f) && fs.readFileSync(f, 'utf8');
  if (!s) { s = crypto.randomBytes(32).toString('hex'); store.ensureDir(store.DATA); fs.writeFileSync(f, s, { mode: 0o600 }); }
  return s;
};
