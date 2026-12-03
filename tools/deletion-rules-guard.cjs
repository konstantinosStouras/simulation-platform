/* Isolated Firestore REST emulator checks. Never uses production credentials. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');

const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8787';
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) {
  throw Error('This test requires a loopback Firestore emulator.');
}
// Dedicated test namespace: loading rules and resetting data cannot touch
// another guard's project, a classroom fixture, or a production database.
const project = 'demo-simulation-deletion';
const resource = `projects/${project}/databases/(default)/documents`;
const root = `http://${host}/v1/${resource}`;
const archiveCollection = 'simPlatformDeletedStudents';
const hash = value => createHash('sha256').update(value).digest('hex');

function token(uid, email) {
  const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return enc({ alg: 'none', typ: 'JWT' }) + '.' + enc({
    iss: `https://securetoken.google.com/${project}`, aud: project,
    sub: uid, user_id: uid, iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    firebase: { sign_in_provider: email ? 'password' : 'anonymous', identities: {} },
    ...(email ? { email } : {})
  }) + '.';
}
function value(v) {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(value) } };
  if (typeof v === 'object') return { mapValue: { fields: fields(v) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v) };
}
function fields(data) {
  return Object.fromEntries(Object.entries(data).map(([key, v]) => [key, value(v)]));
}
async function request(path, method, data, who) {
  const response = await fetch(root + path, {
    method, signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + who } : {}) },
    ...(data == null ? {} : { body: JSON.stringify(data) })
  });
  return { status: response.status, data: await response.json() };
}
async function expect(status, ...args) {
  const result = await request(...args);
  assert.equal(result.status, status, `${args[1]} ${args[0]}: ${JSON.stringify(result)}`);
  return result.data;
}
const set = (path, data, createOnly = false) => ({
  update: { name: resource + '/' + path, fields: fields(data) },
  ...(createOnly ? { currentDocument: { exists: false } } : {})
});
const remove = path => ({ delete: resource + '/' + path });

(async () => {
  const rules = readFileSync(__dirname + '/../firestore.rules', 'utf8');
  assert.match(rules, /match \/simPlatformDeletedStudents\/\{[^}]+\}/,
    'Deployable source must contain the immutable deletion archive rules.');
  const load = await fetch(`http://${host}/emulator/v1/projects/${project}:securityRules`, {
    method: 'PUT', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } })
  });
  assert.equal(load.ok, true, await load.text());
  const reset = await fetch(`http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`, {
    method: 'DELETE', signal: AbortSignal.timeout(15000)
  });
  assert.equal(reset.ok, true, await reset.text());

  const admin = token('instructor', 'admin@admin.com');
  const student = token('student');
  const permissionPath = '/' + archiveCollection + '/permission-check';
  const permissionRecord = { registration: { uid: 'student', name: 'Synthetic private archive' } };
  await expect(200, permissionPath, 'PATCH', { fields: fields(permissionRecord) }, admin);
  await expect(200, permissionPath, 'GET', null, admin);
  await expect(200, '/' + archiveCollection, 'GET', null, admin);
  for (const who of [student, null]) {
    await expect(403, permissionPath, 'GET', null, who);
    await expect(403, '/' + archiveCollection, 'GET', null, who);
    await expect(403, '/' + archiveCollection + '/forbidden-create', 'PATCH', { fields: fields(permissionRecord) }, who);
    await expect(403, permissionPath, 'PATCH', { fields: fields({ changed: true }) }, who);
    await expect(403, permissionPath, 'DELETE', null, who);
  }
  await expect(403, permissionPath, 'PATCH', { fields: fields({ changed: true }) }, admin);
  await expect(403, permissionPath, 'DELETE', null, admin);

  async function seed(uid) {
    const auth = token(uid);
    const identity = { email: `${uid}@example.test`, studentId: `${uid}-id` };
    const registration = {
      uid, name: 'Synthetic ' + uid, ...identity, age: '25', gender: 'Female',
      nationality: 'Irish', country: 'Ireland', levelOfStudy: 'Postgraduate',
      workExperience: '3', occupation: 'Student', industry: 'Education',
      englishFluency: 'Fluent', createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-02T10:00:00.000Z',
      completed: {
        'problem-solving': { ts: 12345, session: 'OLD-SESSION', src: 'client' },
        __profileHistory: { metadata: true, identities: [{ email: `${uid}-old@example.test`, studentId: `${uid}-old-id` }] }
      }
    };
    const recovery = { ...registration };
    delete recovery.uid;
    const approval = { ...identity, approved: true };
    const studentPath = 'simPlatformStudents/' + uid;
    const recoveryPath = 'simPlatformRecovery/' + hash(identity.email);
    const accessPath = 'simPlatformRecoveryAccess/' + uid;
    const approvalPath = 'simPlatformApprovals/' + hash(JSON.stringify([identity.email, identity.studentId]));
    await expect(200, '/' + studentPath, 'PATCH', { fields: fields(registration) }, auth);
    await expect(200, '/' + recoveryPath, 'PATCH', { fields: fields(recovery) }, auth);
    await expect(200, '/' + accessPath, 'PATCH', { fields: fields(identity) }, auth);
    await expect(200, '/' + approvalPath, 'PATCH', { fields: fields(approval) }, admin);
    return { uid, identity, registration, recovery, approval, studentPath, recoveryPath, accessPath, approvalPath };
  }
  function deletionWrites(fixture, archiveId) {
    const snapshot = {
      schemaVersion: 1, registration: fixture.registration,
      recovery: fixture.recovery, approval: fixture.approval,
      removedBy: 'instructor'
    };
    const archive = set(archiveCollection + '/' + archiveId, snapshot);
    archive.updateTransforms = [{ fieldPath: 'removedAt', setToServerValue: 'REQUEST_TIME' }];
    return [
      archive,
      remove(fixture.studentPath), remove(fixture.recoveryPath), remove(fixture.accessPath),
      set(fixture.approvalPath, { ...fixture.approval, approved: false })
    ];
  }

  const selected = await seed('student');
  const responseId = 'synthetic-response-1234567890';
  const responsePath = '/problemSolvingResponses/' + responseId;
  const profilePath = '/problemSolvingProfiles/' + responseId;
  const response = { owner: 'student', rule: 'A synthetic saved response', confidence: 4,
    eventsJson: '[{"index":1,"nums":[2,4,6],"passes":true}]', analysisVersion: 'evidence-2026-10-13' };
  const privateProfile = { owner: 'student', profileJson: JSON.stringify(selected.registration) };
  await expect(200, ':commit', 'POST', { writes: [
    set(responsePath.slice(1), response, true), set(profilePath.slice(1), privateProfile, true)
  ] }, student);
  const beforeResponse = await expect(200, responsePath, 'GET', null, null);
  const beforeProfile = await expect(200, profilePath, 'GET', null, admin);
  const archiveId = 'selected-student-snapshot';
  await expect(200, ':commit', 'POST', { writes: deletionWrites(selected, archiveId) }, admin);
  for (const path of [selected.studentPath, selected.recoveryPath, selected.accessPath]) {
    await expect(404, '/' + path, 'GET', null, admin);
  }
  const archived = await expect(200, '/' + archiveCollection + '/' + archiveId, 'GET', null, admin);
  assert.deepEqual(archived.fields.registration.mapValue.fields, fields(selected.registration), 'Full profile and completion history must be archived.');
  assert.deepEqual(archived.fields.recovery.mapValue.fields, fields(selected.recovery), 'Recovery snapshot must be archived.');
  assert.deepEqual(archived.fields.approval.mapValue.fields, fields(selected.approval), 'Original approval must be archived.');
  assert.ok(archived.fields.removedAt.timestampValue, 'Removal time must be generated by Firestore.');
  const revoked = await expect(200, '/' + selected.approvalPath, 'GET', null, admin);
  assert.equal(revoked.fields.approved.booleanValue, false);
  assert.deepEqual(await expect(200, responsePath, 'GET', null, null), beforeResponse,
    'Deleting platform registration must leave same-project gameplay byte-equivalent.');
  assert.deepEqual(await expect(200, profilePath, 'GET', null, admin), beforeProfile,
    'Deleting platform registration must leave same-project private profile byte-equivalent.');

  // An archive collision must abort every write, including the registration
  // delete and approval revocation, rather than losing an unarchived profile.
  const retained = await seed('retained');
  const retainedPaths = [retained.studentPath, retained.recoveryPath, retained.accessPath, retained.approvalPath];
  const beforeRetained = await Promise.all(retainedPaths.map(path => expect(200, '/' + path, 'GET', null, admin)));
  const collision = await request(':commit', 'POST', { writes: deletionWrites(retained, archiveId) }, admin);
  assert.ok([400, 403, 409].includes(collision.status), JSON.stringify(collision));
  assert.ok(['ALREADY_EXISTS', 'FAILED_PRECONDITION', 'PERMISSION_DENIED'].includes(collision.data.error?.status), JSON.stringify(collision));
  const afterRetained = await Promise.all(retainedPaths.map(path => expect(200, '/' + path, 'GET', null, admin)));
  assert.deepEqual(afterRetained, beforeRetained, 'Failed archive write must leave every source record and approval unchanged.');
  assert.deepEqual(await expect(200, '/' + archiveCollection + '/' + archiveId, 'GET', null, admin), archived,
    'An existing archive must never be replaced.');
  console.log('PASS: immutable admin-only deletion archives, atomic backup/removal, complete profile retention, unchanged downstream profile/gameplay, and safe archive-collision failure');
})().catch(error => { console.error(error); process.exitCode = 1; });
