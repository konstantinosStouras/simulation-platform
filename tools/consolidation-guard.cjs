const assert = require('node:assert/strict');
const harness = require('./platform-harness.cjs');
const A = require('../approvals.js');
const Answers = require('../answers.js');
const { plan, indexKey, hash, stable, clone, C } = require('./consolidation-plan.cjs');
const p = { name: 'Same Student', studentId: 'ID1', email: 'current@example.test', workExperience: '0' };
for (const [k, values] of Object.entries(Answers.sets)) p[k] = values[0];
const alias = { ...p, email: 'previous@example.test' };
const rows = [
  { ...p, uid: 'old', createdAt: '2025-01-01', updatedAt: '2025-01-01', completed: { search: { revoked: 1, rts: 1 }, portfolio: { ts: 2, src: 'manual' } } },
  { ...p, uid: 'current', createdAt: '2026-01-01', updatedAt: '2026-01-01', completed: { search: { ts: 3, session: 'CLASS' } } },
  { ...alias, uid: 'alternate', createdAt: '2025-02-01', updatedAt: '2025-02-01', completed: { arena: { ts: 4 } } }
];
const grants = [A.record(p, true), A.record(alias, true)];
const original = clone(rows), aliases = [[p, alias]], groups = plan(rows, grants, aliases), g = groups[0];
assert.equal(groups.length, 1);
assert.equal(g.id, 'current');
assert.deepEqual(rows, original, 'planning preserves every original document');
assert.equal(g.canonical.createdAt, '2025-01-01');
assert.equal(Object.keys(g.canonical.completed).filter(k => C.isDone(g.canonical.completed[k])).length, 3);
assert.equal(g.canonical.completionHistory.length, 4, 'both the removal and later completion remain in history');
assert.equal(plan(rows, grants).length, 2, 'different emails are not automatically treated as one student');
assert.throws(() => plan(rows, [grants[0], A.record(alias, false)], aliases), /Conflicting approvals/);
assert.equal(stable(plan([g.canonical], grants, aliases)[0].canonical), stable(g.canonical), 'replanning a consolidated record is idempotent');

function seeded() {
  const docs = new Map([['simPlatformStudents/' + g.id, clone(g.canonical)]]);
  for (const identity of A.identities(g.canonical)) {
    docs.set('simPlatformApprovals/' + hash(A.identity(identity)), A.record(identity, true));
    docs.set('simPlatformStudentIdentities/' + indexKey(identity), { ...identity, recordId: g.id });
    docs.set('simPlatformRecovery/' + hash(identity.email), { ...clone(g.canonical), ...identity });
  }
  for (const uid of g.sourceIds) docs.set('simPlatformStudentSessions/' + uid, { recordId: g.id });
  return docs;
}
(async () => {
  // Every existing uid reaches one record, including the uid of an archived duplicate.
  for (const old of rows) {
    const docs = seeded(), storage = new Map([['simp:profile:v1', JSON.stringify(old)]]);
    const h = await harness({ docs, storage, uid: old.uid });
    const events = [], stop = await h.F.watchApproval((approved, exists) => events.push({ approved, exists }));
    await h.settle(); assert.deepEqual(events.at(-1), { approved: true, exists: true });
    const profile = await h.F.profileForLaunch(); assert.equal(profile.email, p.email);
    await h.F.saveCompleted({ search: { ts: 5, session: 'NEW' } });
    assert.equal(docs.get('simPlatformStudents/current').completed.search.ts, 5);
    assert.equal([...docs.keys()].filter(k => k.startsWith('simPlatformStudents/')).length, 1);
    stop();
  }
  // New devices and alternative emails also reuse that record, preserving canonical profile data.
  const h = await harness({ docs: seeded(), uid: 'new-device' });
  for (let i = 0; i < 6; i++) {
    const login = i % 2 ? alias : p;
    const recovered = await h.P.recoverByEmail(login.email, login.studentId);
    assert.equal(recovered.email, p.email);
    h.P.saveProfile(recovered, { restore: true }); await h.P.syncProfile();
    const stop = await h.F.watchApproval(() => {}); await h.settle(); stop();
    await h.F.profileForLaunch();
    assert.equal([...h.docs.keys()].filter(k => k.startsWith('simPlatformStudents/')).length, 1);
    for (const key of ['search', 'portfolio', 'arena']) assert(C.isDone(h.P.completed()[key]), key);
    await h.P.logout();
  }
  const second = await harness({ docs: h.docs, uid: 'registration-again' });
  await second.F.saveStudent({ ...p, name: 'Stale local profile' });
  assert.equal(second.docs.get('simPlatformStudents/current').name, p.name, 're-registering an existing identity cannot overwrite its profile');
  const before = clone(second.docs.get('simPlatformStudents/current').completed);
  await second.F.approveStudents(['current'], false);
  for (const identity of [p, alias]) assert.equal(second.docs.get('simPlatformApprovals/' + hash(A.identity(identity))).approved, false);
  await assert.rejects(() => second.F.profileForLaunch(), /approved/);
  await second.F.approveStudents(['current'], true);
  assert.deepEqual(second.docs.get('simPlatformStudents/current').completed, before);
  // A live browser follows a migration's session redirect before its duplicate disappears.
  const movingDocs = seeded(); movingDocs.set('simPlatformStudents/old', clone(rows[0])); movingDocs.delete('simPlatformStudentSessions/old');
  const moving = await harness({ docs: movingDocs, uid: 'old' }), events = [];
  const stop = await moving.F.watchApproval((approved, exists) => events.push({ approved, exists }));
  await moving.settle(); movingDocs.set('simPlatformStudentSessions/old', { recordId: 'current' }); moving.notify(); await moving.settle();
  movingDocs.delete('simPlatformStudents/old'); moving.notify(); await moving.settle();
  assert.deepEqual(events.at(-1), { approved: true, exists: true }); stop();
  // Deletion retires the canonical lifetime. A replacement must never become
  // visible through any of the original login links.
  const removed = await harness({ docs: seeded(), uid: 'current' });
  await removed.F.deleteStudents(['current']);
  assert.equal(removed.docs.get('simPlatformRetiredStudents/current').retired, true);
  for (const identity of [p, alias]) {
    assert.equal(removed.docs.has('simPlatformStudentIdentities/' + indexKey(identity)), false);
    assert.equal(removed.docs.has('simPlatformRecovery/' + hash(identity.email)), false);
    assert.equal(removed.docs.get('simPlatformApprovals/' + hash(A.identity(identity))).approved, false);
  }
  const archived = [...removed.docs].find(([key]) => key.startsWith('simPlatformDeletedStudents/'))[1];
  assert.deepEqual(archived.registration, g.canonical);
  assert.equal(archived.identities.length, 2);
  const replacement = await removed.F.saveStudent({ ...p, studentId: 'NEW', email: 'new@example.test' });
  assert.notEqual(replacement.uid, 'current');
  await removed.F.approveStudents([replacement.uid], true);
  for (const uid of ['old', 'alternate']) {
    const stale = await harness({ docs: removed.docs, uid });
    await assert.rejects(() => stale.F.profileForLaunch(), /approved|removed|registration/i);
    await assert.rejects(() => stale.F.saveCompleted({ search: { ts: 99 } }), /not-found/);
  }
  const aliasBackfill = await harness({ docs: seeded() });
  aliasBackfill.docs.delete('simPlatformRecovery/' + hash(alias.email));
  await aliasBackfill.F.backfillRecovery([g.canonical]);
  assert.equal(aliasBackfill.docs.get('simPlatformRecovery/' + hash(alias.email)).completed.search.ts, 3);
  await aliasBackfill.F.deleteStudents(['current']);
  assert.equal(await aliasBackfill.F.backfillRecovery([g.canonical]), 0, 'stale canonical alias cannot recreate recovery');
  const reassigned = await harness({ docs: seeded() });
  const routeKey = 'simPlatformStudentIdentities/' + indexKey(alias);
  reassigned.docs.set(routeKey, { ...alias, recordId: 'retained' });
  const retainedRecovery = clone(reassigned.docs.get('simPlatformRecovery/' + hash(alias.email)));
  await reassigned.F.deleteStudents(['current']);
  assert.deepEqual(reassigned.docs.get('simPlatformRecovery/' + hash(alias.email)), retainedRecovery);
  assert.equal(reassigned.docs.get(routeKey).recordId, 'retained');
  assert.equal(reassigned.docs.get('simPlatformApprovals/' + hash(A.identity(alias))).approved, true);
  assert.ok(h.writes.every(path => /^simPlatform(Students|Approvals|Recovery|RecoveryAccess|StudentIdentities|StudentSessions|DeletedStudents|RetiredStudents)\//.test(path)));
  console.log('PASS: reversible merge plan, completion history, alias review, old sessions, live redirects, new logins, no recreated duplicates and preserved approvals');
})().catch(error => { console.error(error); process.exitCode = 1; });
