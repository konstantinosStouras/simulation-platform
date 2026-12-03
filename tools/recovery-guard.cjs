const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const harness = require('./platform-harness.cjs');
const recoveryKey = email => 'simPlatformRecovery/' + createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));

(async () => {
  const profile = { name: 'Returning Student', email: 'returning@example.test', studentId: 'ABC123' };
  const old = { ...profile, uid: 'old', updatedAt: '2026-01-01', completed: {
    'search-v2': { revoked: 1, rts: 10 },
    portfoliofit: { ts: 2, session: 'CLASS', src: 'manual' }
  } };
  const recent = { ...profile, uid: 'recent', updatedAt: '2026-02-01', completed: {
    'search-v2': { ts: 20, session: 'CLASS', src: 'client' }
  } };
  const newest = { ...profile, uid: 'newest', updatedAt: '2026-03-01' };
  // Deliberately unordered: the old tombstone must never be merged into the retake.
  const rows = [recent, newest, old];
  const original = clone(rows);
  const docs = new Map(rows.map(r => ['simPlatformStudents/' + r.uid, clone(r)]));
  const h = await harness({ docs, uid: 'returning-browser' });
  const count = await h.F.backfillRecovery(rows);
  const recovered = docs.get(recoveryKey(profile.email));
  assert.deepEqual(recovered.completed['search-v2'], recent.completed['search-v2']);
  assert.deepEqual(recovered.completed.portfoliofit, old.completed.portfoliofit);
  assert.equal(recovered.updatedAt, newest.updatedAt);
  assert.equal(recovered.approved, undefined);
  assert.equal(count, 1, 'one recovery write per email, regardless of duplicate login count');
  assert.deepEqual(rows, original, 'backfill cannot mutate its roster snapshot');

  await h.F.approveStudents(rows.map(r => r.uid), true);
  for (let i = 0; i < 3; i++) {
    await h.P.logout();
    const p = await h.P.recoverByEmail(' RETURNING@example.test ', ' abc123 ');
    assert.ok(p);
    h.P.saveProfile(p); await h.P.syncProfile();
    const stop = await h.F.watchApproval(() => {}); await h.settle(); stop();
    await h.F.profileForLaunch();
    assert.deepEqual(clone(h.P.completed()), {
      'search-v2': recent.completed['search-v2'], portfoliofit: old.completed.portfoliofit
    });
    const activeId = docs.get('simPlatformStudentSessions/' + h.auth.currentUser.uid).recordId;
    const active = docs.get('simPlatformStudents/' + activeId);
    assert.deepEqual(active.completed, recovered.completed);
  }
  for (const r of original) assert.deepEqual(docs.get('simPlatformStudents/' + r.uid).completed, r.completed);

  // A stale admin snapshot must not overwrite a newer recovery decision or lose a recovery-only completion.
  recovered.completed['search-v2'] = { revoked: 1, rts: 99 };
  recovered.completed['new-simulation'] = { ts: 100, session: 'NEW' };
  recovered.name = 'Corrected name';
  docs.set(recoveryKey(profile.email), clone(recovered));
  const before = clone(docs.get(recoveryKey(profile.email)));
  await h.F.backfillRecovery(rows);
  assert.deepEqual(docs.get(recoveryKey(profile.email)), before);

  // Fill missing entries, but never fuse a completion into an existing tombstone.
  delete docs.get(recoveryKey(profile.email)).completed.portfoliofit;
  await h.F.backfillRecovery(rows);
  assert.deepEqual(docs.get(recoveryKey(profile.email)).completed.portfoliofit, old.completed.portfoliofit);
  assert.deepEqual(docs.get(recoveryKey(profile.email)).completed['search-v2'], { revoked: 1, rts: 99 });

  // Ambiguous reuse of an email by different student IDs cannot mix their completion histories.
  const ambiguous = await harness();
  const shared = [old, { ...recent, uid: 'someone-else', studentId: 'DIFFERENT' }];
  assert.equal(await ambiguous.F.backfillRecovery(shared), 0);
  assert.equal(ambiguous.docs.has(recoveryKey(profile.email)), false);

  // The same typed student ID with a different email is a separate identity.
  // Without an explicit correction history it cannot inherit another person's play.
  const alternate = { ...newest, uid: 'alternate', email: 'previous@example.test' };
  const aliases = await harness();
  for (const row of [old, recent, newest, alternate]) aliases.docs.set('simPlatformStudents/' + row.uid, clone(row));
  await aliases.F.backfillRecovery([old, recent, newest, alternate]);
  assert.equal(aliases.docs.get(recoveryKey(alternate.email)).completed, undefined);
  assert.equal(aliases.docs.get(recoveryKey(alternate.email)).email, alternate.email);
  assert.ok(h.writes.every(p => /^simPlatform(Students|Approvals|Recovery|RecoveryAccess|StudentIdentities|StudentSessions|DeletedStudents|RetiredStudents)\//.test(p)), 'no simulation database writes');
  console.log('PASS: duplicate completion merge, repeated approved logins, manual marks, revocations, stale backfills and identity isolation');
})().catch(e => { console.error(e); process.exitCode = 1; });
