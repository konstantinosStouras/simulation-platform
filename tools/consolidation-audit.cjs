/* Offline replay against a private Firestore snapshot. Never connects to a backend. */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { data } = require('./firestore-admin.cjs');
const { plan, indexKey, clone, C, stable } = require('./consolidation-plan.cjs');
const A = require('../approvals.js');
const harness = require('./platform-harness.cjs');
const args = process.argv.slice(2), option = name => args[args.indexOf(name) + 1];
if (!args.includes('--snapshot')) throw Error('Pass --snapshot <private JSON snapshot>.');
const input = JSON.parse(fs.readFileSync(option('--snapshot'), 'utf8')), snapshot = input.snapshot || input;
const aliases = args.includes('--aliases') ? JSON.parse(fs.readFileSync(option('--aliases'), 'utf8')) : input.aliases || [];
const rows = snapshot.simPlatformStudents.map(data), grants = snapshot.simPlatformApprovals.map(data);
const groups = plan(rows, grants, aliases), base = new Map();
for (const [collection, records] of Object.entries(snapshot)) {
  if (!collection.startsWith('simPlatform') || !Array.isArray(records)) continue;
  for (const record of records) base.set(collection + '/' + record.name.split('/').pop(), data(record));
}
if (args.includes('--projected')) for (const g of groups) {
  base.set('simPlatformStudents/' + g.id, clone(g.canonical));
  for (const uid of g.remove) base.delete('simPlatformStudents/' + uid);
  for (const uid of g.canonical.legacyUids) base.set('simPlatformStudentSessions/' + uid, { recordId: g.id });
  for (const identity of A.identities(g.canonical)) base.set('simPlatformStudentIdentities/' + indexKey(identity), { ...identity, recordId: g.id });
}
const expected = new Map(groups.map(g => [g.id, g.canonical]));
const studentCount = () => [...base.keys()].filter(k => k.startsWith('simPlatformStudents/')).length;
function verify(h, target) {
  const actualCount = [...h.docs.keys()].filter(k => k.startsWith('simPlatformStudents/')).length;
  assert.equal(actualCount, studentCount(), 'login created a duplicate record');
  const completed = h.P.completed();
  for (const [key, entry] of Object.entries(target.completed)) {
    if (key === '__profileHistory') continue;
    assert.equal(C.isDone(completed[key]), C.isDone(entry), 'completion state changed');
    if (C.isDone(entry)) {
      assert.equal(Number(completed[key].ts) || 0, Number(entry.ts) || 0, 'completion time changed');
      assert.equal(completed[key].session || null, entry.session || null, 'completion session changed');
      if (entry.src) assert.equal(completed[key].src, entry.src, 'completion provenance changed');
    }
  }
  for (const [key, value] of base) if (key.startsWith('simPlatformApprovals/')) assert.equal(stable(h.docs.get(key)), stable(value));
}
(async () => {
  let existing = 0, returning = 0;
  for (const g of groups) for (const uid of g.canonical.legacyUids) {
    const h = await harness({ docs: new Map(clone([...base])), uid });
    const stop = await h.F.watchApproval(() => {}); await h.settle(); stop();
    if (g.approved) await h.F.profileForLaunch(); else await assert.rejects(() => h.F.profileForLaunch(), /approved/);
    verify(h, expected.get(g.id)); existing++;
  }
  for (const g of groups) for (const identity of A.identities(g.canonical)) {
    const h = await harness({ docs: new Map(clone([...base])), uid: 'new-audit-browser' });
    for (let attempt = 0; attempt < 2; attempt++) {
      const p = await h.P.recoverByEmail(identity.email, identity.studentId);
      assert.ok(p, 'saved identity cannot recover');
      h.P.saveProfile(p, { restore: true }); await h.P.syncProfile();
      const stop = await h.F.watchApproval(() => {}); await h.settle(); stop();
      if (g.approved) await h.F.profileForLaunch(); else await assert.rejects(() => h.F.profileForLaunch(), /approved/);
      verify(h, expected.get(g.id)); returning++;
      await h.P.logout();
    }
  }
  console.log(JSON.stringify({ passed: true, mode: args.includes('--projected') ? 'projected' : 'actual snapshot',
    studentRecords: studentCount(), existingSessions: existing, returningLogins: returning, approvalOrCompletionFailures: 0 }));
})().catch(error => { console.error(error); process.exitCode = 1; });
