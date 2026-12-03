/* Preview by default. Apply only after deploying the session-routing client and rules.
   node tools/consolidate-students.cjs --project ... --aliases <reviewed-private-json>
   Add --apply --backup <new-private-file-outside-repository> to consolidate.
   Original documents are archived both locally and in an instructor-only collection. */
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { connect, data, encode } = require('./firestore-admin.cjs');
const { plan, indexKey, stable, C } = require('./consolidation-plan.cjs');
const A = require('../approvals.js');
const args = process.argv.slice(2), option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const project = option('--project'), apply = args.includes('--apply'), backup = option('--backup');
const aliases = option('--aliases') ? JSON.parse(fs.readFileSync(option('--aliases'), 'utf8')) : [];
const columns = ['simPlatformStudents', 'simPlatformApprovals', 'simPlatformRecovery', 'simPlatformStudentIdentities', 'simPlatformStudentSessions'];
const metadata = ['completed', 'loginIdentities', 'legacyUids', 'completionHistory', 'consolidationVersion', 'createdAt'];
const fields = object => encode(object).mapValue.fields;
function prepare(snapshot, api) {
  const rows = snapshot.simPlatformStudents.map(data), groups = plan(rows, snapshot.simPlatformApprovals.map(data), aliases);
  const roster = new Map(snapshot.simPlatformStudents.map(d => [d.name.split('/').pop(), d]));
  const indices = new Map(snapshot.simPlatformStudentIdentities.map(d => [d.name.split('/').pop(), d]));
  const sessions = new Map(snapshot.simPlatformStudentSessions.map(d => [d.name.split('/').pop(), d]));
  const writes = [], deletes = [], targetBySource = new Map();
  for (const g of groups) for (const uid of g.sourceIds) targetBySource.set(uid, g.id);
  function write(collection, key, value, old) {
    if (old && stable(data(old)) === stable(value)) return;
    writes.push({ update: { name: `${api.prefix}/${collection}/${key}`, fields: fields(value) },
      currentDocument: old ? { updateTime: old.updateTime } : { exists: false } });
  }
  for (const g of groups) {
    const original = roster.get(g.id), before = data(original);
    const patch = Object.fromEntries(metadata.filter(k => g.canonical[k] !== undefined && stable(before[k] ?? null) !== stable(g.canonical[k])).map(k => [k, g.canonical[k]]));
    if (Object.keys(patch).length) writes.push({ update: { name: original.name, fields: fields(patch) },
      updateMask: { fieldPaths: Object.keys(patch) }, currentDocument: { updateTime: original.updateTime } });
    for (const identity of A.identities(g.canonical)) {
      const key = indexKey(identity), old = indices.get(key), previous = old && data(old);
      if (previous && !g.sourceIds.includes(previous.recordId) && previous.recordId !== g.id) throw Error('Identity is linked to a different student; refusing to replace it.');
      write('simPlatformStudentIdentities', key, { ...identity, recordId: g.id, ...(previous?.disabled ? { disabled: true } : {}) }, old);
    }
    for (const uid of g.canonical.legacyUids) {
      const old = sessions.get(uid), previous = old && data(old);
      // Respect an authenticated session that has deliberately switched to a different account.
      if (previous && !g.sourceIds.includes(previous.recordId) && previous.recordId !== g.id) continue;
      write('simPlatformStudentSessions', uid, { recordId: g.id }, old);
    }
    for (const uid of g.remove) deletes.push({ delete: roster.get(uid).name, currentDocument: { updateTime: roster.get(uid).updateTime } });
  }
  for (const [uid, old] of sessions) {
    if (roster.has(uid)) continue;
    const before = data(old), target = targetBySource.get(before.recordId);
    if (target && target !== before.recordId) write('simPlatformStudentSessions', uid, { recordId: target }, old);
  }
  if (writes.length > 500 || deletes.length > 500) throw Error('This plan exceeds the bounded migration size; no data was changed.');
  const completions = {};
  for (const g of groups) for (const [key, entry] of Object.entries(g.canonical.completed)) if (C.isDone(entry)) completions[key] = (completions[key] || 0) + 1;
  return { groups, writes, deletes, summary: { originalRecords: rows.length, studentRecords: groups.length, duplicates: deletes.length,
    preparedWrites: writes.length, approvedStudents: groups.filter(g => g.approved).length, completions } };
}
(async () => {
  const api = await connect(project);
  let tx = await api.post(':beginTransaction', { options: { readOnly: {} } });
  let snapshot;
  try { snapshot = await api.snapshot(columns, tx.transaction); } finally { await api.post(':rollback', tx); }
  const prepared = prepare(snapshot, api);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', project, ...prepared.summary }));
  if (!apply) return;
  if (!backup) throw Error('--apply requires --backup outside the repository.');
  const relative = path.relative(path.resolve(__dirname, '..'), path.resolve(backup));
  if (!(relative.startsWith('..' + path.sep) || path.isAbsolute(relative))) throw Error('Keep the private backup outside the repository.');
  if (!prepared.deletes.length && !prepared.writes.length) { console.log('Already consolidated; no writes needed.'); return; }
  const run = 'consolidation-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
  fs.writeFileSync(backup, JSON.stringify({ project, run, capturedAt: new Date().toISOString(), aliases, snapshot, ...prepared }, null, 2), { flag: 'wx', mode: 0o600 });
  const archive = snapshot.simPlatformStudents.map(original => ({ update: {
    name: `${api.prefix}/simPlatformStudentArchive/${run}/records/${original.name.split('/').pop()}`,
    fields: { original: { mapValue: { fields: original.fields } }, originalPath: { stringValue: original.name }, originalUpdateTime: { stringValue: original.updateTime } }
  }, currentDocument: { exists: false } }));
  for (let i = 0; i < archive.length; i += 400) await api.post(':commit', { writes: archive.slice(i, i + 400) });
  tx = await api.post(':beginTransaction', { options: { readWrite: {} } });
  let committed = false;
  try {
    const current = await api.snapshot(columns, tx.transaction);
    for (const col of columns) {
      const versions = values => values.map(d => d.name + ':' + d.updateTime).sort();
      if (stable(versions(current[col])) !== stable(versions(snapshot[col]))) throw Error('Live data changed after the backup; no consolidation was applied. Preview again.');
    }
    await api.post(':commit', { transaction: tx.transaction, writes: prepared.writes }); committed = true;
  } finally { if (!committed) await api.post(':rollback', tx).catch(() => {}); }
  // All login routes now point at complete canonical records. Conditional deletion
  // refuses to discard a duplicate if an older browser wrote new data meanwhile.
  if (prepared.deletes.length) await api.post(':commit', { writes: prepared.deletes });
  const after = await api.snapshot(columns);
  const finalRows = new Map(after.simPlatformStudents.map(d => [d.name.split('/').pop(), data(d)]));
  if (finalRows.size !== prepared.groups.length) throw Error('Unexpected final roster size; inspect the saved backup and live records.');
  for (const g of prepared.groups) {
    const actual = finalRows.get(g.id);
    for (const key of metadata) if (stable(actual[key] ?? null) !== stable(g.canonical[key] ?? null)) throw Error('Canonical record changed during verification.');
  }
  if (stable(snapshot.simPlatformApprovals) !== stable(after.simPlatformApprovals)) throw Error('Approval records changed during verification.');
  if (stable(snapshot.simPlatformRecovery) !== stable(after.simPlatformRecovery)) throw Error('Recovery records changed during verification.');
  fs.writeFileSync(backup + '.result.json', JSON.stringify({ run, verifiedAt: new Date().toISOString(), summary: prepared.summary, snapshot: after }, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ verified: true, archive: `simPlatformStudentArchive/${run}/records`, backup, ...prepared.summary }));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
