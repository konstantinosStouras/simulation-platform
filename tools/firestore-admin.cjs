// Explicit-project maintenance utilities. Credentials stay in the Firebase CLI login.
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const decode = v => 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue
  : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue
  : 'timestampValue' in v ? v.timestampValue : 'mapValue' in v
    ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, decode(x)]))
    : 'arrayValue' in v ? (v.arrayValue.values || []).map(decode) : null;
const encode = v => v == null ? { nullValue: null } : typeof v === 'string' ? { stringValue: v }
  : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number'
    ? Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
    : Array.isArray(v) ? { arrayValue: { values: v.map(encode) } }
      : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) } };
const data = doc => Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) => [k, decode(v)]));
async function connect(project) {
  const c = { window: {} };
  vm.runInNewContext(fs.readFileSync(__dirname + '/../firebase-config.js', 'utf8'), c);
  if (project !== c.window.SIMP_FIREBASE_CONFIG.projectId) throw Error('Pass the project configured in firebase-config.js.');
  const cli = process.env.FIREBASE_TOOLS_DIR || path.join(process.env.APPDATA || '', 'npm/node_modules/firebase-tools');
  const auth = require(path.join(cli, 'lib/auth.js')), account = auth.getGlobalDefaultAccount();
  if (!account) throw Error('Sign into the Firebase CLI first.');
  const token = await auth.getAccessToken(account.tokens.refresh_token, ['https://www.googleapis.com/auth/cloud-platform']);
  const prefix = `projects/${project}/databases/(default)/documents`;
  async function post(suffix, body) {
    const r = await fetch('https://firestore.googleapis.com/v1/' + prefix + suffix, { method: 'POST',
      headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw Error(`Firestore ${suffix}: ${r.status} ${(await r.json()).error?.message || ''}`);
    return r.json();
  }
  async function snapshot(collections, transaction) {
    return Object.fromEntries(await Promise.all(collections.map(async collectionId => [collectionId,
      (await post(':runQuery', { ...(transaction ? { transaction } : {}), structuredQuery: { from: [{ collectionId }] } }))
        .filter(row => row.document).map(row => row.document)])));
  }
  return { prefix, post, snapshot };
}
module.exports = { connect, encode, decode, data };
