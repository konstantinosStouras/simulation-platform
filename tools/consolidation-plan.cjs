const fs = require('node:fs');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const A = require('../approvals.js');
const context = { window: {} };
vm.runInNewContext(fs.readFileSync(__dirname + '/../completions.js', 'utf8'), context);
const C = context.window.SIMP_COMPLETIONS;
const clone = x => JSON.parse(JSON.stringify(x));
const hash = value => createHash('sha256').update(value).digest('hex');
const indexKey = p => [p.email, p.studentId].map(v => hash(String(v).trim().toLowerCase())).join('_');
const stable = value => JSON.stringify(value && typeof value === 'object'
  ? Array.isArray(value) ? value.map(v => JSON.parse(stable(v)))
    : Object.fromEntries(Object.keys(value).sort().map(k => [k, JSON.parse(stable(value[k]))])) : value);

function plan(rows, approvals, aliases = []) {
  const parents = new Map(), identities = new Map();
  function find(key) { const p = parents.get(key); if (p === undefined) throw Error('Alias identity is not in this roster.'); return p === key ? p : find(p); }
  for (const row of rows) {
    const key = A.identity(row);
    if (!key || !row.uid) throw Error('A registration lacks a complete identity or uid; no automatic consolidation is safe.');
    if (!parents.has(key)) parents.set(key, key);
    for (const identity of A.identities(row)) {
      const alias = A.identity(identity);
      if (!parents.has(alias)) parents.set(alias, alias);
      identities.set(alias, identity);
      if (alias !== key) parents.set(find(alias), find(key));
    }
  }
  // Cross-email merges require an explicitly reviewed alias list. An ID match alone is insufficient.
  for (const group of aliases) {
    const keys = group.map(A.identity);
    if (new Set(group.map(p => String(p.studentId).trim().toLowerCase())).size !== 1) throw Error('Alias groups must have the same verified student ID.');
    for (const key of keys.slice(1)) parents.set(find(key), find(keys[0]));
  }
  const grouped = new Map(), decisions = new Map(approvals.map(a => [A.identity(a), a]));
  for (const row of rows) { const key = find(A.identity(row)); if (!grouped.has(key)) grouped.set(key, []); grouped.get(key).push(row); }
  const groups = [];
  for (const entries of grouped.values()) {
    const ordered = entries.slice().sort((a, b) => C.docNewer(a, b) || a.uid.localeCompare(b.uid));
    const head = ordered[0], logins = new Map();
    for (const row of ordered) for (const identity of A.identities(row)) logins.set(A.identity(identity), identity);
    const states = [...logins.values()].map(identity => A.decision(identity, decisions.get(A.identity(identity))));
    if (new Set(states).size !== 1) throw Error('Conflicting approvals in a proposed group; no decision will be overwritten.');
    const completed = clone(C.mergeCompleted(ordered));
    const history = new Map();
    for (const row of ordered) {
      for (const identity of ((row.completed || {}).__profileHistory || {}).identities || []) history.set(A.identity(identity), identity);
    }
    if (logins.size > 1 || history.size) {
      for (const [key, identity] of logins) history.set(key, identity);
      completed.__profileHistory = { metadata: true, identities: [...history.values()] };
    }
    const legacyUids = [...new Set(ordered.flatMap(row => [row.uid, ...(row.legacyUids || [])]))].sort();
    const historyEntries = new Map();
    function keep(simulation, entry, sourceUids) {
      const key = simulation + ':' + stable(entry);
      if (!historyEntries.has(key)) historyEntries.set(key, { simulation, entry: clone(entry), sourceUids: [] });
      const item = historyEntries.get(key);
      item.sourceUids = [...new Set(item.sourceUids.concat(sourceUids))].sort();
    }
    for (const row of ordered) {
      for (const item of row.completionHistory || []) keep(item.simulation, item.entry, item.sourceUids);
      for (const [simulation, entry] of Object.entries(row.completed || {})) {
        if (simulation !== '__profileHistory' && !(row.consolidationVersion && historyEntries.has(simulation + ':' + stable(entry)))) keep(simulation, entry, [row.uid]);
      }
    }
    const canonical = { ...clone(head), completed, loginIdentities: [...logins.values()], legacyUids,
      completionHistory: [...historyEntries].sort(([a], [b]) => a.localeCompare(b)).map(([, item]) => item), consolidationVersion: 1 };
    const firstRegistration = ordered.map(r => r.createdAt).filter(v => typeof v === 'string').sort()[0];
    if (firstRegistration) canonical.createdAt = firstRegistration;
    groups.push({ id: head.uid, canonical, sourceIds: ordered.map(r => r.uid), remove: ordered.slice(1).map(r => r.uid), approved: states[0] });
  }
  return groups.sort((a, b) => a.id.localeCompare(b.id));
}
module.exports = { plan, indexKey, hash, stable, clone, C };
