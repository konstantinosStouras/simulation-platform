/* Approval belongs to a student identity, not to an anonymous browser login.
   Shared by the browser and the one-time legacy-approval migration. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SIMP_APPROVALS = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  function normalize(value) { return String(value || '').trim().toLowerCase(); }
  function identity(row) {
    var email = normalize(row && row.email), studentId = normalize(row && row.studentId);
    return email && studentId ? JSON.stringify([email, studentId]) : '';
  }
  function decision(row, approval) {
    return !!(identity(row) && identity(row) === identity(approval) && approval.approved === true);
  }
  function record(row, approved) {
    if (!identity(row)) throw new Error('Approval requires a student ID and e-mail.');
    return { email: normalize(row.email), studentId: normalize(row.studentId), approved: !!approved };
  }
  function identities(row) {
    var seen = new Set(), result = [];
    [row].concat((row && row.loginIdentities) || []).forEach(function (value) {
      var key = identity(value);
      if (key && !seen.has(key)) {
        seen.add(key);
        result.push({ email: normalize(value.email), studentId: normalize(value.studentId) });
      }
    });
    return result;
  }
  function decorate(rows, approvals) {
    var byIdentity = new Map();
    (approvals || []).forEach(function (a) { byIdentity.set(identity(a), a); });
    return (rows || []).map(function (r) {
      return Object.assign({}, r, { approved: decision(r, byIdentity.get(identity(r))) });
    });
  }
  function legacyRecords(rows) {
    var records = new Map();
    (rows || []).forEach(function (r) {
      if (typeof r.approved !== 'boolean') return; // a fresh login is not a revocation
      var key = identity(r);
      if (!key) throw new Error('A legacy approval has no complete student identity.');
      if (records.has(key) && records.get(key).approved !== r.approved) {
        throw new Error('Conflicting legacy approvals: resolve the student in the admin panel before migrating.');
      }
      records.set(key, record(r, r.approved));
    });
    return Array.from(records.values());
  }
  return { identity: identity, identities: identities, decision: decision, record: record, decorate: decorate, legacyRecords: legacyRecords };
});
