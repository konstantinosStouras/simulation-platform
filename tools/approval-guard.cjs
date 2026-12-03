const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const Approval = require('../approvals.js');
const harness = require('./platform-harness.cjs');
const Answers = require('../answers.js');
const ref = p => 'simPlatformApprovals/' + createHash('sha256').update(Approval.identity(p)).digest('hex');
const student = { name: 'Returning Student', email: 'returning@example.test', studentId: 'ABC123', updatedAt: '2026-01-01', createdAt: '2026-01-01' };

(async () => {
  assert.equal(Approval.identity(student), Approval.identity({ email: ' RETURNING@example.test ', studentId: ' abc123 ' }));
  assert.notEqual(Approval.identity(student), Approval.identity({ ...student, studentId: 'other' }));
  assert.equal(Approval.decision(student, undefined), false);
  assert.equal(Approval.decision({ ...student, studentId: 'other' }, Approval.record(student, true)), false);
  assert.equal(Approval.legacyRecords([{ ...student, approved: true }, { ...student, uid: 'new-login' }]).length, 1);
  assert.throws(() => Approval.legacyRecords([{ ...student, approved: true }, { ...student, approved: false }]), /Conflicting/);

  const h = await harness(), { P, F, docs } = h;
  await F.saveStudent({ ...student, approved: true, arbitrary: 'forged' });
  assert.equal(docs.get('simPlatformStudents/u1').approved, undefined);
  assert.equal(docs.get('simPlatformStudents/u1').arbitrary, undefined);
  await F.saveRecovery({ ...student, approved: true });
  assert.ok([...docs].filter(([p]) => p.startsWith('simPlatformRecovery/')).every(([, d]) => d.approved == null));
  await assert.rejects(() => F.profileForLaunch(), /approved/);
  await F.approveStudents(['u1'], true);
  assert.equal(docs.get(ref(student)).approved, true);

  // The actual regression: each logout/recovery creates a new uid. One approval must cover all.
  for (let i = 0; i < 3; i++) {
    await P.logout();
    const recovered = await P.recoverByEmail(student.email, student.studentId);
    assert.ok(recovered);
    assert.equal(recovered.approved, undefined);
    P.saveProfile(recovered); await P.syncProfile(); await h.settle();
    assert.notEqual(h.auth.currentUser.uid, 'u1');
    assert.equal((await F.profileForLaunch()).studentId, student.studentId);
  }
  assert.equal(await P.recoverByEmail(student.email, 'wrong-id'), null);
  assert.ok((await F.listStudents()).every(r => r.approved), 'roster and new login agree');
  const events = [];
  const unwatch = await F.watchApproval((approved, exists) => events.push({ approved, exists }));
  await h.settle(); assert.equal(events.at(-1).approved, true);

  // Revoke from an older row. Even a newer uid unknown to that old admin tab must lose access.
  await F.approveStudents(['u1'], false); await h.settle();
  assert.equal(events.at(-1).approved, false);
  await assert.rejects(() => F.profileForLaunch(), /approved/);
  assert.ok((await F.listStudents()).every(r => !r.approved));
  await F.saveStudent(student); await F.saveRecovery(student);
  assert.equal(docs.get(ref(student)).approved, false, 'profile sync cannot reset a revocation');
  await F.approveStudents(['u1'], true); await h.settle();
  assert.equal(events.at(-1).approved, true);

  // Streaming blocked: the server poll still notices revocation without a count change.
  h.stream(false);
  await F.approveStudents(['u1'], false);
  for (let i = 0; i < 6; i++) await h.tick();
  assert.equal(events.at(-1).approved, false);
  h.stream(true);
  await F.approveStudents(['u1'], true); await h.settle();
  unwatch(); assert.equal(h.timers.size, 0);

  const count = h.writes.length;
  await assert.rejects(() => F.approveStudents(['u1', 'deleted'], false), /no longer exists/);
  assert.equal(h.writes.length, count, 'failed batch cannot partially change approval');
  assert.equal(docs.has('simPlatformStudents/deleted'), false);
  assert.equal(docs.get(ref(student)).approved, true);

  assert.equal((await F.listStudents()).length, 1, 'returning logins reuse one student record');
  await F.deleteStudents(['u1']);
  await assert.rejects(() => F.profileForLaunch(), /approved/);
  assert.equal(docs.get(ref(student)).approved, false);
  await F.saveStudent(student); // explicit registration after deletion still needs approval
  await assert.rejects(() => F.profileForLaunch(), /approved/);
  await P.logout();
  await F.saveStudent({ ...student, studentId: 'someone-else', email: 'else@example.test' });
  await assert.rejects(() => F.profileForLaunch(), /approved/);
  assert.ok(h.writes.every(p => /^simPlatform(Students|Recovery|RecoveryAccess|Approvals|StudentIdentities|StudentSessions|DeletedStudents|RetiredStudents)\//.test(p)), 'no simulation writes');

  // A restored profile's sync timestamp belongs to its original auth uid.
  const storage = new Map([['simp:profile:v1', JSON.stringify(student)],
    ['simp:profile-synced:v1', student.updatedAt], ['simp:profile-uid:v1', 'old-browser']]);
  const rotated = await harness({ storage, docs, uid: 'new-browser' });
  await rotated.P.syncProfile();
  const savedId = docs.get('simPlatformStudentSessions/new-browser').recordId;
  assert.ok(docs.has('simPlatformStudents/' + savedId), 'a changed auth uid must bind its student record');
  await rotated.F.deleteStudents([savedId]);
  await rotated.P.syncProfile();
  assert.equal(docs.has('simPlatformStudents/new-browser'), false, 'ordinary sync must not recreate an instructor-deleted registration');

  // Correcting identity carries the decision once, and must not overwrite an existing target revocation.
  const editor = await harness({ uid: 'edit-user' });
  const profile = { ...student, workExperience: '0' };
  for (const [k, values] of Object.entries(Answers.sets)) profile[k] = values[0];
  await editor.F.saveStudent(profile);
  await editor.F.approveStudents(['edit-user'], true);
  const corrected = { ...profile, email: 'corrected@example.test' };
  editor.docs.set(ref(corrected), Approval.record(corrected, false));
  await editor.F.editStudents(['edit-user'], corrected);
  assert.equal(editor.docs.get(ref(corrected)).approved, false);
  assert.equal(editor.docs.get(ref(profile)).approved, false);
  await assert.rejects(() => editor.F.profileForLaunch(), /approved/);
  assert.equal((await editor.F.listStudents())[0].approved, false);
  console.log('PASS: repeated logins, normalization, shared computers, roster agreement, revocation, polling, atomic failure, deletion and protected profile writes');
})().catch(e => { console.error(e); process.exitCode = 1; });
