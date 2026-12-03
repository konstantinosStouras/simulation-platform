/* Run with the Firestore emulator only. No production credentials or network. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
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
  const identity = { email: 's@example.test', studentId: '123' };
  const recoveryPath = '/simPlatformRecovery/' + createHash('sha256').update(identity.email).digest('hex');
  const recovery = { ...identity, name: 'Private registration', country: 'Ireland' };
  await expect(200, recoveryPath, 'PATCH', { fields: fields(recovery) }, student);
  await expect(403, '/simPlatformRecovery/wrong-key', 'PATCH', { fields: fields(recovery) }, student);
  await expect(403, recoveryPath, 'GET', null, student); // no pair supplied yet
  await expect(403, recoveryPath, 'GET', null, other);
  await expect(403, recoveryPath, 'GET', null, null);
  await expect(403, '/simPlatformRecovery', 'GET', null, student);
  await expect(403, '/simPlatformRecoveryAccess/student', 'PATCH', { fields: fields(identity) }, other);
  await expect(200, '/simPlatformRecoveryAccess/student', 'PATCH', { fields: fields({ email: ' S@EXAMPLE.TEST ', studentId: ' 123 ' }) }, student);
  await expect(200, recoveryPath, 'GET', null, student);
  await expect(403, '/simPlatformRecoveryAccess/student', 'GET', null, other);
  await expect(403, '/simPlatformRecoveryAccess', 'GET', null, student);
  await expect(200, '/simPlatformRecoveryAccess/other', 'PATCH', { fields: fields({ ...identity, studentId: 'wrong' }) }, other);
  await expect(403, recoveryPath, 'GET', null, other); // email alone is insufficient
  await expect(200, '/simPlatformStudents/other', 'PATCH', { fields: fields({ uid: 'other', ...identity, studentId: 'wrong' }) }, other);
  await expect(403, recoveryPath, 'PATCH', { fields: fields({ ...recovery, name: 'Forged' }) }, other);
  await expect(403, recoveryPath, 'PATCH', { fields: fields({ ...recovery, studentId: 'wrong', name: 'Forged' }) }, other);
  await expect(403, recoveryPath + '?updateMask.fieldPaths=completed', 'PATCH', { fields: fields({ completed: { search: { ts: 999 } } }) }, other);
  await expect(403, recoveryPath, 'DELETE', null, other);
  await expect(200, recoveryPath, 'GET', null, admin);
  // The intended new-device login works with the same pair; no old uid is required.
  await expect(200, '/simPlatformRecoveryAccess/other', 'PATCH', { fields: fields(identity) }, other);
  await expect(200, recoveryPath, 'GET', null, other);
  // An owner can correct their student ID by supplying the previous pair.
  await expect(200, '/simPlatformStudents/student?updateMask.fieldPaths=studentId', 'PATCH', { fields: fields({ studentId: 'corrected' }) }, student);
  await expect(200, recoveryPath, 'PATCH', { fields: fields({ ...recovery, studentId: 'corrected' }) }, student);
  await expect(403, recoveryPath, 'GET', null, other); // old pair ceases to authorize
  await expect(200, '/simPlatformRecoveryAccess/student', 'PATCH', { fields: fields({ ...identity, studentId: 'corrected' }) }, student);
  await expect(200, recoveryPath, 'GET', null, student);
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
  const privateProfile = { owner: 'student', profileJson: JSON.stringify({ name: 'Private Test', email: 'private@example.test', studentId: 'private-id' }) };
  await expect(403, '/problemSolvingProfiles/test-response-1234567890', 'PATCH', { fields: fields(privateProfile) }, other);
  await expect(200, '/problemSolvingProfiles/test-response-1234567890', 'PATCH', { fields: fields(privateProfile) }, student);
  await expect(403, '/problemSolvingProfiles/test-response-1234567890', 'GET', null, null);
  await expect(403, '/problemSolvingProfiles/test-response-1234567890', 'GET', null, other);
  await expect(403, '/problemSolvingProfiles', 'GET', null, student);
  await expect(200, '/problemSolvingProfiles/test-response-1234567890', 'GET', null, student);
  await expect(200, '/problemSolvingProfiles', 'GET', null, admin);
  await expect(403, '/problemSolvingProfiles/test-response-1234567890', 'PATCH', { fields: fields({ ...privateProfile, profileJson: '{}' }) }, student);
  await expect(403, '/problemSolvingProfiles/foreign-response-1234567890', 'PATCH', { fields: fields(privateProfile) }, student);
  const makeWrite=(collection,id,data)=>({update:{name:`projects/${project}/databases/(default)/documents/${collection}/${id}`,fields:fields(data)},currentDocument:{exists:false}});
  const atomicId='atomic-response-1234567890';
  await expect(200, ':commit', 'POST', {writes:[makeWrite('problemSolvingResponses',atomicId,response),makeWrite('problemSolvingProfiles',atomicId,privateProfile)]},student);
  await expect(200, '/problemSolvingProfiles/'+atomicId, 'GET', null, student);
  const rejectedId='rejected-response-1234567890';
  await expect(403, ':commit', 'POST', {writes:[makeWrite('problemSolvingResponses',rejectedId,response),makeWrite('problemSolvingProfiles',rejectedId,{...privateProfile,owner:'other'})]},student);
  await expect(404, '/problemSolvingResponses/'+rejectedId, 'GET', null, null);
  // Stable student records: a new browser may bind with the pair, but cannot create a duplicate or forge a route.
  const firstBrowser = token('first-browser'), nextBrowser = token('next-browser'), stranger = token('stranger');
  const stableIdentity = { email: 'stable@example.test', studentId: 'stable-id' };
  const indexKey = [stableIdentity.email, stableIdentity.studentId].map(v => createHash('sha256').update(v).digest('hex')).join('_');
  await expect(200, ':commit', 'POST', { writes: [
    makeWrite('simPlatformStudents', 'first-browser', { ...stableIdentity, uid: 'first-browser' }),
    makeWrite('simPlatformStudentIdentities', indexKey, { ...stableIdentity, recordId: 'first-browser' }),
    makeWrite('simPlatformStudentSessions', 'first-browser', { recordId: 'first-browser' })
  ] }, firstBrowser);
  await expect(403, '/simPlatformStudents/next-browser', 'PATCH', { fields: fields({ ...stableIdentity, uid: 'next-browser' }) }, nextBrowser);
  await expect(403, '/simPlatformStudents/first-browser', 'GET', null, nextBrowser);
  await expect(403, '/simPlatformStudentSessions/next-browser', 'PATCH', { fields: fields({ recordId: 'first-browser' }) }, nextBrowser);
  await expect(200, '/simPlatformRecoveryAccess/next-browser', 'PATCH', { fields: fields(stableIdentity) }, nextBrowser);
  await expect(200, '/simPlatformStudentSessions/next-browser', 'PATCH', { fields: fields({ recordId: 'first-browser' }) }, nextBrowser);
  await expect(200, '/simPlatformStudents/first-browser', 'GET', null, nextBrowser);
  await expect(200, '/simPlatformStudents/first-browser?updateMask.fieldPaths=completed', 'PATCH', { fields: fields({ completed: { search: { ts: 123 } } }) }, nextBrowser);
  await expect(403, '/simPlatformStudents/first-browser?updateMask.fieldPaths=approved', 'PATCH', { fields: fields({ approved: true }) }, nextBrowser);
  await expect(403, '/simPlatformStudents/first-browser?updateMask.fieldPaths=consolidationVersion', 'PATCH', { fields: fields({ consolidationVersion: 999 }) }, nextBrowser);
  await expect(403, '/simPlatformStudentSessions/next-browser', 'GET', null, stranger);
  await expect(403, '/simPlatformStudentIdentities/' + indexKey + '?updateMask.fieldPaths=recordId', 'PATCH', { fields: fields({ recordId: 'stranger' }) }, nextBrowser);
  await expect(403, '/simPlatformStudentIdentities/wrong-key', 'PATCH', { fields: fields({ ...stableIdentity, recordId: 'first-browser' }) }, firstBrowser);
  await expect(403, '/simPlatformStudentIdentities', 'GET', null, nextBrowser);
  await expect(200, '/simPlatformStudentArchive/test/records/old', 'PATCH', { fields: fields({ original: 'private original record' }) }, 'owner');
  await expect(403, '/simPlatformStudentArchive/test/records/old', 'GET', null, nextBrowser);
  await expect(200, '/simPlatformStudentArchive/test/records/old', 'GET', null, admin);
  // Retiring a canonical record must not let an old session read its replacement.
  await expect(200, '/simPlatformStudents/first-browser', 'DELETE', null, admin);
  await expect(200, '/simPlatformStudentIdentities/' + indexKey, 'DELETE', null, admin);
  await expect(200, '/simPlatformRetiredStudents/first-browser', 'PATCH', { fields: fields({ retired: true }) }, admin);
  await expect(403, '/simPlatformRetiredStudents/first-browser', 'DELETE', null, firstBrowser);
  await expect(403, '/simPlatformRetiredStudents/first-browser', 'PATCH', { fields: fields({ retired: false }) }, admin);
  await expect(403, '/simPlatformStudents/first-browser', 'PATCH', { fields: fields({ ...stableIdentity, uid: 'first-browser' }) }, firstBrowser);
  const replacementId = 'first-browser_11111111-1111-4111-8111-111111111111';
  await expect(200, '/simPlatformRecoveryAccess/first-browser', 'PATCH', { fields: fields(stableIdentity) }, firstBrowser);
  await expect(200, ':commit', 'POST', { writes: [
    makeWrite('simPlatformStudents', replacementId, { ...stableIdentity, uid: replacementId }),
    makeWrite('simPlatformStudentIdentities', indexKey, { ...stableIdentity, recordId: replacementId }),
    { update: { name: `projects/${project}/databases/(default)/documents/simPlatformStudentSessions/first-browser`, fields: fields({ recordId: replacementId }) } }
  ] }, firstBrowser);
  await expect(403, '/simPlatformStudents/' + replacementId, 'GET', null, nextBrowser);
  await expect(403, '/simPlatformStudents/' + replacementId + '?updateMask.fieldPaths=completed', 'PATCH', { fields: fields({ completed: { search: { ts: 999 } } }) }, nextBrowser);
  await expect(403, '/simPlatformStudents/next-browser', 'PATCH', { fields: fields({ uid: 'next-browser', email: 'new@example.test', studentId: 'NEW' }) }, nextBrowser);
  console.log('PASS: real Firestore rules deny student approval writes, deletion, enumeration, email-only recovery reads, foreign profile/completion writes and forged keys; allow pair-based recovery, identity corrections, instructor decisions and normal updates');
})().catch(e => { console.error(e); process.exitCode = 1; });
