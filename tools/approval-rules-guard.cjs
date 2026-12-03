/* Run with the Firestore emulator only. No production credentials or network. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8787';
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) throw Error('This test requires a loopback emulator.');
const project = 'demo-simulation-approval';
const root = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
function token(uid, email) {
  const enc = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  return enc({ alg: 'none', typ: 'JWT' }) + '.' + enc({
    iss: `https://securetoken.google.com/${project}`, aud: project,
    sub: uid, user_id: uid, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
    firebase: { sign_in_provider: email ? 'password' : 'anonymous', identities: {} }, ...(email ? { email } : {})
  }) + '.';
}
function fields(data) {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k,
    typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } :
    typeof v === 'object' ? { mapValue: { fields: fields(v) } } : { stringValue: String(v) }]));
}
async function request(path, method, data, who) {
  const res = await fetch(root + path, { method, headers: { 'Content-Type': 'application/json',
    ...(who ? { Authorization: 'Bearer ' + who } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
  return { status: res.status, data: await res.json() };
}
async function expect(status, ...args) {
  const res = await request(...args);
  assert.equal(res.status, status, JSON.stringify(res));
  return res.data;
}
(async () => {
  const load = await fetch(`http://${host}/emulator/v1/projects/${project}:securityRules`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: readFileSync(__dirname + '/../firestore.rules', 'utf8') }] } })
  });
  assert.equal(load.ok, true, await load.text());
  const reset = await fetch(`http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(reset.ok, true);
  const student = token('student'), other = token('other'), admin = token('instructor', 'admin@admin.com');
  await expect(200, '/simPlatformStudents/student', 'PATCH', { fields: fields({ uid: 'student', email: 's@example.test', studentId: '123' }) }, student);
  await expect(403, '/simPlatformStudents/other', 'PATCH', { fields: fields({ uid: 'other', approved: true }) }, other);
  await expect(403, '/simPlatformApprovals/grant', 'PATCH', { fields: fields({ approved: true }) }, student);
  await expect(200, '/simPlatformApprovals/grant', 'PATCH', { fields: fields({ approved: true, email: 's@example.test', studentId: '123' }) }, admin);
  await expect(200, '/simPlatformApprovals/grant', 'GET', null, student);
  await expect(403, '/simPlatformApprovals/grant', 'GET', null, null);
  await expect(403, '/simPlatformApprovals', 'GET', null, student);
  await expect(200, '/simPlatformApprovals', 'GET', null, admin);
  await expect(403, '/simPlatformApprovals/grant?updateMask.fieldPaths=approved', 'PATCH', { fields: fields({ approved: false }) }, student);
  await expect(403, '/simPlatformApprovals/grant', 'DELETE', null, student);
  await expect(200, '/simPlatformStudents/student?updateMask.fieldPaths=approved', 'PATCH', { fields: fields({ approved: true }) }, admin);
  await expect(403, '/simPlatformStudents/student?updateMask.fieldPaths=approved', 'PATCH', { fields: fields({ approved: false }) }, student);
  await expect(200, '/simPlatformStudents/student?updateMask.fieldPaths=name', 'PATCH', { fields: fields({ name: 'Updated profile' }) }, student);
  await expect(200, '/simPlatformStudents/student?updateMask.fieldPaths=completed', 'PATCH', { fields: fields({ completed: { search: { ts: '123' } } }) }, student);
  await expect(403, '/simPlatformRecovery/recovery', 'PATCH', { fields: fields({ email: 's@example.test', approved: true }) }, student);
  await expect(200, '/simPlatformApprovals/grant?updateMask.fieldPaths=approved', 'PATCH', { fields: fields({ approved: false }) }, admin);
  const revoked = await expect(200, '/simPlatformApprovals/grant', 'GET', null, other);
  assert.equal(revoked.fields.approved.booleanValue, false);
  // The live project also hosts Problem Solving. A platform deployment must preserve its rules.
  const response = { owner: 'student', rule: 'A synthetic test rule', confidence: 3,
    eventsJson: '[{}]', analysisVersion: 'evidence-2026-10-13' };
  await expect(200, '/problemSolvingResponses/test-response-1234567890', 'PATCH', { fields: fields(response) }, student);
  await expect(200, '/problemSolvingResponses/test-response-1234567890', 'GET', null, null);
  await expect(403, '/problemSolvingResponses/test-response-1234567890', 'PATCH', { fields: fields({ ...response, confidence: 4 }) }, student);
  await expect(403, '/problemSolvingLegacy/test-response-1234567890', 'PATCH', { fields: fields(response) }, student);
  console.log('PASS: real Firestore rules deny student approval writes, deletion, enumeration and recovery forgery; allow instructor decisions and normal profile/completion updates');
})().catch(e => { console.error(e); process.exitCode = 1; });
