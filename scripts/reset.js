#!/usr/bin/env node
// npm run reset: wipe data/ and each family's Pinecone namespace. Asks first (or pass --yes).
const fs = require('fs');
const readline = require('readline');
const store = require('../lib/store');
const clients = require('../lib/clients');

async function main() {
  const families = [...new Set(store.people.list().map((p) => p.family))];
  if (!process.argv.includes('--yes')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = await new Promise((r) => rl.question(`This deletes ${store.DATA} and the Pinecone namespaces [${families.join(', ') || 'none'}]. Type "reset" to confirm: `, r));
    rl.close();
    if (a.trim() !== 'reset') { console.log('Cancelled. Nothing deleted.'); return; }
  }
  const pc = clients.pinecone();
  for (const f of families) {
    try { await pc.deleteNamespace(f); console.log(`Pinecone namespace "${f}" deleted`); } catch (e) { console.log(`! Pinecone (${f}): ${e.message}`); }
  }
  fs.rmSync(store.DATA, { recursive: true, force: true });
  console.log(`Deleted ${store.DATA}. Files already in Box are left alone; delete them there if you want.`);
}
main();
