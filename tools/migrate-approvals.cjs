/* One-time, idempotent migration. Never changes roster, recovery, or game data.
   node tools/migrate-approvals.cjs --project simulation-platform-233cf
   Add --apply --backup <private path outside the repository> to commit.
   Uses the existing Firebase CLI login, never prints or stores its tokens. */
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve, join, relative, isAbsolute, sep } = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const Approval = require('../approvals.js');

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const project = option('--project'), apply = args.includes('--apply');
const root = resolve(__dirname, '..');
const config = { window: {} };
vm.runInNewContext(readFileSync(join(root, 'firebase-config.js'), 'utf8'), config);
if (project !== config.window.SIMP_FIREBASE_CONFIG.projectId) throw Error('Pass --project matching firebase-config.js.');
const backup = option('--backup');
const backupRelative = backup ? relative(root, resolve(backup)) : '';
if (apply && (!backup || !(backupRelative.startsWith('..' + sep) || isAbsolute(backupRelative)))) {
  throw Error('--apply requires a private --backup path outside the repository.');
}
const cli = process.env.FIREBASE_TOOLS_DIR || join(process.env.APPDATA || '', 'npm/node_modules/firebase-tools');
const auth = require(join(cli, 'lib/auth.js'));
const decode = v => {
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, decode(x)]));
  return null;
};
const encode = record => Object.fromEntries(Object.entries(record).map(([k, v]) => [k,
  typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v }]));

(async () => {
  const account = auth.getGlobalDefaultAccount();
  if (!account) throw Error('Sign into the Firebase CLI first.');
  const token = await auth.getAccessToken(account.tokens.refresh_token, ['https://www.googleapis.com/auth/cloud-platform']);
  const database = `projects/${project}/databases/(default)`;
  const url = `https://firestore.googleapis.com/v1/${database}/documents`;
  async function post(suffix, body) {
    const r = await fetch(url + suffix, { method: 'POST', headers: {
      Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json'
    }, body: JSON.stringify(body) });
    if (!r.ok) throw Error(`Firestore ${suffix}: ${r.status} ${(await r.json()).error?.message || ''}`);
    return r.json();
  }
  const { transaction } = await post(':beginTransaction', { options: { readWrite: {} } });
  try {
    const query = await post(':runQuery', { transaction, structuredQuery: { from: [{ collectionId: 'simPlatformStudents' }] } });
    const documents = query.filter(r => r.document).map(r => r.document);
    const rows = documents.map(d => Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, decode(v)])));
    const records = Approval.legacyRecords(rows);
    const names = records.map(r => `${database}/documents/simPlatformApprovals/${createHash('sha256').update(Approval.identity(r)).digest('hex')}`);
    const current = names.length ? await post(':batchGet', { transaction, documents: names }) : [];
    const existing = new Set(current.filter(r => r.found).map(r => r.found.name));
    const writes = records.flatMap((record, i) => existing.has(names[i]) ? [] : [{
      update: { name: names[i], fields: encode(record) }, currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
    }]);
    console.log(JSON.stringify({ project, rosterDocuments: rows.length, identities: records.length,
      preservedExistingDecisions: existing.size, newDecisions: writes.length, mode: apply ? 'apply' : 'dry-run' }));
    if (apply && writes.length) {
      writeFileSync(resolve(backup), JSON.stringify({ project, capturedAt: new Date().toISOString(), documents, current, writes }, null, 2), { flag: 'wx', mode: 0o600 });
      await post(':commit', { transaction, writes });
      console.log('Committed durable approvals. Roster, recovery, and simulation records were not modified.');
    } else await post(':rollback', { transaction });
  } catch (e) {
    await post(':rollback', { transaction }).catch(() => {});
    throw e;
  }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
