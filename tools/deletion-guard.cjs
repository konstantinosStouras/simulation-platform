/* Synthetic stores only: execute the real platform deletion implementation. */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const harness = require('./platform-harness.cjs');
const Approval = require('../approvals.js');
const hash = value => createHash('sha256').update(value).digest('hex');
const recoveryRef = row => 'simPlatformRecovery/' + hash(row.email.trim().toLowerCase());
const approvalRef = row => 'simPlatformApprovals/' + hash(Approval.identity(row));
const clone = value => JSON.parse(JSON.stringify(value));
function seed(h, uid, overrides = {}) {
  const row = { uid, name: 'Synthetic ' + uid, email: uid + '@example.test', studentId: uid,
    country: 'Ireland', completed: { search: { ts: 42, session: 'OLD' } }, ...overrides };
  h.docs.set('simPlatformStudents/' + uid, clone(row));
  h.docs.set(recoveryRef(row), clone(row));
  if (Approval.identity(row)) h.docs.set(approvalRef(row), Approval.record(row, true));
  h.docs.set('simPlatformRecoveryAccess/' + uid, { email: row.email, studentId: row.studentId });
  return row;
}
function seedProtected(h, row) {
  const protectedDocs = new Map([
    ['simPlatform/config', { sims: { search: { active: true } } }],
    ['problemSolvingResponses/submission', { owner: row.uid, answers: [1, 2], score: 19 }],
    ['problemSolvingProfiles/submission', { owner: row.uid, profileJson: JSON.stringify(row) }],
    ['sessions/OLD/participants/' + row.uid, { platform: row, rounds: [4, 5], survey: 'Keep me' }],
    ['runs/OLD/results/' + row.uid, { registration: row, score: 37 }]
  ]);
  for (const [path, value] of protectedDocs) h.docs.set(path, clone(value));
  return () => {
    for (const [path, value] of protectedDocs) assert.deepEqual(h.docs.get(path), value, path + ' preserved');
    assert.ok(h.writes.every(path => /^simPlatform(Students|Recovery|RecoveryAccess|Approvals|DeletedStudents|StudentIdentities|RetiredStudents)\//.test(path)),
      'deletion never writes a simulation document or platform configuration');
  };
}

(async () => {
  const h = await harness();
  const first = seed(h, 'first'), keep = seed(h, 'keep');
  const checkProtected = seedProtected(h, first);
  const keptBefore = [...h.docs].filter(([path]) => path.endsWith('/keep') || path === recoveryRef(keep) || path === approvalRef(keep));
  const result = await h.F.deleteStudents(['first', 'first']);
  assert.deepEqual(Array.from(result.deletedUids), ['first'], 'selection deduplicated');
  assert.equal(h.docs.has('simPlatformStudents/first'), false);
  assert.equal(h.docs.has(recoveryRef(first)), false);
  assert.equal(h.docs.has('simPlatformRecoveryAccess/first'), false);
  assert.equal(h.docs.get(approvalRef(first)).approved, false, 'explicit registration needs fresh approval');
  assert.equal(await h.F.backfillRecovery([first]), 0, 'delayed background work skips deleted source');
  assert.equal(h.docs.has(recoveryRef(first)), false, 'stale backfill cannot recreate removed recovery');
  const archives = () => [...h.docs].filter(([path]) => path.startsWith('simPlatformDeletedStudents/')).map(([, row]) => row);
  assert.equal(archives().length, 1);
  assert.deepEqual(archives()[0].registration, first, 'all source fields preserved, including inactive completion history');
  assert.deepEqual(archives()[0].recovery, first);
  assert.equal(archives()[0].approval.approved, true, 'pre-removal approval retained in private backup');
  for (const [path, value] of keptBefore) assert.deepEqual(h.docs.get(path), value, 'unselected student preserved');
  checkProtected();
  const writesBeforeRetry = h.writes.length;
  await h.F.deleteStudents(['first']);
  assert.equal(archives().length, 1, 'a stale retry does not create an empty backup');
  assert.equal(h.docs.get(approvalRef(first)).approved, false, 'retry cannot revive access');
  assert.ok(h.writes.length >= writesBeforeRetry);
  checkProtected();

  // Two registrations may share an email while having conflicting student IDs.
  const conflict = await harness();
  const remove = seed(conflict, 'remove', { email: 'shared@example.test', studentId: 'old-id' });
  const retained = seed(conflict, 'retained', { email: 'shared@example.test', studentId: 'kept-id' });
  await conflict.F.deleteStudents(['remove']);
  assert.deepEqual(conflict.docs.get(recoveryRef(retained)), retained, 'retained identity keeps its recovery profile');
  assert.equal(conflict.docs.get(approvalRef(retained)).approved, true);
  assert.equal(conflict.docs.get(approvalRef(remove)).approved, false);
  // Missing identity information is not evidence that the recovery copy is ours.
  const incomplete = seed(conflict, 'incomplete', { email: 'shared@example.test', studentId: '' });
  conflict.docs.set(recoveryRef(incomplete), clone(retained));
  await conflict.F.deleteStudents(['incomplete']);
  assert.deepEqual(conflict.docs.get(recoveryRef(retained)), retained);

  // Validate the entire selection before any write, including a valid first ID.
  for (const bad of [null, 'keep', ['keep', 'wrong/path'], ['keep', ''], ['keep', null]]) {
    const n = h.writes.length;
    await assert.rejects(() => h.F.deleteStudents(bad), /Invalid registration selection/);
    assert.equal(h.writes.length, n);
    assert.ok(h.docs.has('simPlatformStudents/keep'));
  }

  // Reject a transaction after it has queued its writes. Nothing from that
  // transaction may be applied, while slower successful siblings must settle.
  const partial = await harness();
  const fail = seed(partial, 'fail'); seed(partial, 'slow');
  const failedBefore = new Map([...partial.docs].map(([p, v]) => [p, clone(v)]));
  const runTransaction = partial.D.runTransaction;
  let slowFinished = false;
  partial.D.runTransaction = (_, operation) => runTransaction(_, async tx => {
    const originalGet = tx.get; let selected;
    tx.get = async path => { if (path.startsWith('simPlatformStudents/')) selected = path.split('/')[1]; return originalGet(path); };
    await operation(tx);
    if (selected === 'fail') throw Error('Synthetic permission failure');
    await new Promise(resolve => setImmediate(resolve));
    slowFinished = true;
  });
  await assert.rejects(() => partial.F.deleteStudents(['fail', 'slow']), error => {
    assert.equal(slowFinished, true, 'all deletion attempts settle before error returns');
    assert.deepEqual(Array.from(error.deletedUids), ['slow']);
    assert.deepEqual(Array.from(error.failedUids), ['fail']);
    assert.match(error.message, /1 registration\(s\) removed; 1 could not be removed/);
    return true;
  });
  for (const path of ['simPlatformStudents/fail', recoveryRef(fail), approvalRef(fail), 'simPlatformRecoveryAccess/fail']) {
    assert.deepEqual(partial.docs.get(path), failedBefore.get(path), 'failed transaction remains intact: ' + path);
  }
  assert.equal(partial.docs.has('simPlatformStudents/slow'), false);
  assert.equal([...partial.docs.values()].filter(row => row.registration?.uid === 'fail').length, 0, 'failed transaction has no partial archive');

  // An archive permission/storage failure must prevent any destructive write.
  const blocked = await harness(); seed(blocked, 'blocked');
  const blockedBefore = clone([...blocked.docs]);
  const runBlocked = blocked.D.runTransaction;
  blocked.D.runTransaction = (_, operation) => runBlocked(_, async tx => {
    const set = tx.set;
    tx.set = (path, ...args) => { if (path.startsWith('simPlatformDeletedStudents/')) throw Error('Backup unavailable'); return set(path, ...args); };
    return operation(tx);
  });
  await assert.rejects(() => blocked.F.deleteStudents(['blocked']), /Backup unavailable/);
  assert.deepEqual([...blocked.docs], blockedBefore, 'backup failure leaves every document unchanged');
  assert.equal(blocked.writes.length, 0);

  // More than 500 total writes are safe: no oversized single Firestore batch.
  const bulk = await harness();
  const ids = Array.from({ length: 160 }, (_, i) => 'bulk-' + i);
  ids.forEach(uid => seed(bulk, uid));
  const checkBulkProtected = seedProtected(bulk, bulk.docs.get('simPlatformStudents/bulk-0'));
  const bulkResult = await bulk.F.deleteStudents(ids);
  assert.equal(bulkResult.deletedUids.length, 160);
  assert.equal([...bulk.docs.keys()].filter(p => p.startsWith('simPlatformStudents/')).length, 0);
  checkBulkProtected();
  console.log('PASS: selected/all deletion, downstream profile/results preservation, shared-email isolation, revocation, retries, invalid selections, atomic per-student failure and settled partial results');
})().catch(error => { console.error(error); process.exitCode = 1; });
