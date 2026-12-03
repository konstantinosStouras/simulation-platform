/* Real Firestore transactions/rules, fixed isolated demo project, loopback only.
   Start Firestore on 127.0.0.1:8787, then node tools/integration-emulator-guard.cjs.
   No Firebase credentials or external service are used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8787';
if (!/^(127\.0\.0\.1|localhost):[0-9]+$/.test(host)) throw Error('A loopback Firestore emulator is required.');
const project = 'demo-sdk-attachment';
const base = `http://${host}`;
const database = `projects/${project}/databases/(default)`;
const documents = base + '/v1/' + database + '/documents';
let checks = 0;
const rules = `rules_version = '2';
service cloud.firestore { match /databases/{database}/documents {
  function member(session, uid) {
    return get(/databases/$(database)/documents/sessions/$(session)/members/$(uid)).data;
  }
  match /sessions/{session}/participants/{uid} {
    allow get: if request.auth != null && request.auth.uid == uid && resource.data.uid == uid;
    allow list, create, delete: if false;
    allow update: if request.auth != null && request.auth.uid == uid && resource.data.uid == uid
      && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['platform'])
      && request.resource.data.platform.email == member(session, uid).email
      && request.resource.data.platform.studentId == member(session, uid).studentId
      && request.resource.data.platform.profile.email == member(session, uid).email
      && request.resource.data.platform.profile.studentId == member(session, uid).studentId
      && (!('platform' in resource.data) || resource.data.platform == request.resource.data.platform);
  }
  match /{all=**} { allow read, write: if false; }
}}`;
function token(uid) {
  const enc = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  return enc({alg: 'none', typ: 'JWT'}) + '.' + enc({
    iss: 'https://securetoken.google.com/' + project, aud: project, sub: uid, user_id: uid,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
    firebase: {sign_in_provider: 'anonymous', identities: {}}
  }) + '.';
}
function value(v) {
  if (v === null) return {nullValue: null};
  if (typeof v === 'string') return {stringValue: v};
  if (typeof v === 'boolean') return {booleanValue: v};
  if (typeof v === 'number') return Number.isInteger(v) ? {integerValue: String(v)} : {doubleValue: v};
  if (Array.isArray(v)) return {arrayValue: {values: v.map(value)}};
  return {mapValue: {fields: fields(v)}};
}
const fields = object => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, value(v)]));
function decode(v) {
  if ('nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  return Object.fromEntries(Object.entries(v.mapValue?.fields || {}).map(([k, x]) => [k, decode(x)]));
}
async function request(url, method = 'GET', body, who) {
  if (process.env.TRACE_SDK_EMULATOR) console.log(method + ' ' + url.replace(base, ''));
  const response = await fetch(url, {method, signal: AbortSignal.timeout(25000), headers: {'Content-Type': 'application/json', ...(who ? {Authorization: 'Bearer ' + who} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});
  if (process.env.TRACE_SDK_EMULATOR) console.log('HTTP ' + response.status);
  const text = await response.text();
  return {status: response.status, data: text ? JSON.parse(text) : null};
}
async function ok(url, method, body, who) {
  const result = await request(url, method, body, who);
  assert.ok(result.status >= 200 && result.status < 300, JSON.stringify(result));
  return result.data;
}
async function denied(url, method, body, who) {
  assert.equal((await request(url, method, body, who)).status, 403); checks++;
}
function sdkContext(uid, profile) {
  const handoff = {v: 2, sim: 'sdk-test', session: 'ClassA', uid: 'platform-' + uid,
    ts: Date.now(), launchId: 'launch-0123456789-' + uid, profile};
  const context = {window: {SIMP_HANDOFF: handoff, simpReadHandoff: () => JSON.parse(JSON.stringify(handoff)), simpMarkCompleted: () => {throw Error('Adapter must never mark completion');}},
    document: {currentScript: {src: 'http://localhost/simulation/integration.js'}},
    location: new URL('http://localhost/simulation/?simpLaunch=' + handoff.launchId), URL, URLSearchParams,
    crypto: webcrypto, TextEncoder, Uint8Array};
  vm.runInNewContext(fs.readFileSync(__dirname + '/../integration.js', 'utf8'), context);
  return context.window.SimpIntegration.connect({simulation: 'sdk-test', session: 'ClassA'});
}

// Small injected driver for Firestore's actual begin/get/commit transaction API.
// It deliberately has no create method, mirroring the attachment-only contract.
function client(uid) {
  const who = token(uid), db = {}, auth = {currentUser: {uid}};
  const state = {commits: 0, failBeforeCommit: false};
  const ref = id => ({path: 'sessions/ClassA/participants/' + id, id, firestore: db});
  const firestore = {async runTransaction(_db, callback) {
    assert.equal(_db, db);
    const begun = await ok(documents + ':beginTransaction', 'POST', {options: {readWrite: {}}}, who);
    const writes = [];
    try {
      const result = await callback({
        get: async reference => {
          // The emulator cannot decode BYTE_STRING transaction query params
          // on getDocument; batchGet carries the same transaction in JSON.
          const response = await request(documents + ':batchGet', 'POST', {
            documents: [database + '/documents/' + reference.path], transaction: begun.transaction
          }, who);
          assert.equal(response.status, 200, JSON.stringify(response));
          const row = Array.isArray(response.data) ? response.data[0] : response.data;
          if (row.missing) return {exists: () => false};
          const data = decode({mapValue: {fields: row.found.fields}});
          return {exists: () => true, data: () => data};
        },
        update: (reference, patch) => writes.push({
          update: {name: database + '/documents/' + reference.path, fields: fields(patch)},
          updateMask: {fieldPaths: Object.keys(patch)}, currentDocument: {exists: true}
        })
      });
      if (state.failBeforeCommit) throw Error('simulated-disconnected-before-commit');
      await ok(documents + ':commit', 'POST', {transaction: begun.transaction, writes}, who);
      if (writes.length) state.commits++;
      return result;
    } catch (error) {
      await request(documents + ':rollback', 'POST', {transaction: begun.transaction}, who);
      throw error;
    }
  }};
  return {who, db, auth, firestore, ref, state};
}

(async () => {
  console.log('Checking attachment rules and transactions on ' + host + ', isolated project ' + project + '.');
  await ok(base + '/emulator/v1/projects/' + project + ':securityRules', 'PUT', {rules: {files: [{name: 'sdk-fixture.rules', content: rules}]}});
  await ok(base + '/emulator/v1/projects/' + project + '/databases/(default)/documents', 'DELETE');
  const {attachPlatformRegistration} = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(__dirname + '/../integration-firestore.js', 'utf8')).toString('base64'));
  const profiles = {}, clients = {}, initial = {};
  for (const uid of ['owner-a', 'owner-b']) {
    console.log('Verifying ' + uid + ' attachment and retry.');
    profiles[uid] = {name: 'Synthetic ' + uid, email: uid + '@example.test', studentId: uid,
      futureAnswer: {value: [1, 'kept', false], nested: {nullable: null}}, workExperience: '0'};
    initial[uid] = {uid, score: 97, rounds: [{answer: 42, nested: {kept: true}}], session: 'ClassA'};
    await ok(documents + '/sessions/ClassA/members/' + uid, 'PATCH', {fields: fields(profiles[uid])}, 'owner');
    await ok(documents + '/sessions/ClassA/participants/' + uid, 'PATCH', {fields: fields(initial[uid])}, 'owner');
    const c = clients[uid] = client(uid);
    c.context = await sdkContext(uid, profiles[uid]);
    c.options = {context: c.context, db: c.db, participantRef: c.ref(uid), auth: c.auth, firestore: c.firestore};
    if (uid === 'owner-a') {
      c.state.failBeforeCommit = true;
      await assert.rejects(() => attachPlatformRegistration(c.options), /simulated-disconnected/); checks++;
      console.log('Verified failed transaction leaves registration unchanged.');
      const untouched = await ok(documents + '/' + c.ref(uid).path, 'GET', null, c.who);
      assert.deepEqual(decode({mapValue: {fields: untouched.fields}}), initial[uid]); checks++;
      c.state.failBeforeCommit = false;
    }
    assert.equal((await attachPlatformRegistration(c.options)).updated, true); checks++;
    console.log('Verified ' + uid + ' initial attachment.');
    assert.equal((await attachPlatformRegistration(c.options)).updated, false); checks++;
    assert.equal(c.state.commits, 1); checks++;
    const stored = decode({mapValue: {fields: (await ok(documents + '/' + c.ref(uid).path, 'GET', null, c.who)).fields}});
    const {platform, ...gameplay} = stored;
    assert.deepEqual(gameplay, initial[uid]); checks++;
    assert.deepEqual(platform.profile, profiles[uid]); checks++;
  }
  const a = clients['owner-a'], b = clients['owner-b'];
  await denied(documents + '/' + a.ref('owner-a').path, 'GET', null, b.who);
  await denied(documents + '/' + b.ref('owner-b').path, 'GET', null, a.who);
  await denied(documents + '/' + a.ref('owner-a').path, 'GET', null);
  await denied(documents + '/sessions/ClassA/participants', 'GET', null, a.who);
  await denied(documents + '/' + a.ref('owner-a').path + '?updateMask.fieldPaths=platform', 'PATCH', {fields: fields({platform: b.context.registration()})}, b.who);
  await denied(documents + '/' + a.ref('owner-a').path + '?updateMask.fieldPaths=platform', 'PATCH', {fields: fields({platform: b.context.registration()})}, a.who);
  await denied(documents + '/' + a.ref('owner-a').path + '?updateMask.fieldPaths=score', 'PATCH', {fields: fields({score: 0})}, a.who);
  await assert.rejects(() => attachPlatformRegistration({...a.options, context: b.context}), /another registration/); checks++;
  await assert.rejects(() => attachPlatformRegistration({...a.options, participantRef: a.ref('owner-b')}), /403/); checks++;
  console.log('PASS: ' + checks + ' actual Firestore emulator checks; isolated project ' + project + '; zero production access.');
})().catch(error => {console.error(error.message); process.exitCode = 1;});
