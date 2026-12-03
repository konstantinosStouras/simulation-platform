/* Exercise real roster rendering and click handlers with synthetic records only.
   No Firebase SDK, credentials, network or live snapshot is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../admin/admin.js', 'utf8');
const start = source.indexOf('  /* ---------- roster (Firebase mode; auto-loaded + live) ---------- */');
const end = source.indexOf('  var recoveryBackfilled = false;', start);
assert.ok(start >= 0 && end > start, 'real roster implementation must be found');
const clone = value => JSON.parse(JSON.stringify(value));

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.style = {};
    this.dataset = {}; this.hidden = false; this.disabled = false;
    this.textContent = ''; this.className = ''; this.classList = { add() {} };
  }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  set innerHTML(value) { assert.equal(value, '', 'fixture only expects cleared markup'); this.children = []; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  querySelector(selector) { return this.queries?.[selector] || null; }
}

function fixture(records, { confirm = true, prompt = 'DELETE', remove } = {}) {
  const elements = {}, calls = [], confirmations = [], prompts = [];
  const el = id => elements[id] ||= new Element();
  const table = el('rostertab');
  table.queries = { 'thead tr': new Element('tr'), tbody: new Element('tbody') };
  const context = {
    window: {
      confirm: text => { confirmations.push(text); return confirm; },
      prompt: text => { prompts.push(text); return prompt; }
    },
    document: { createElement: tag => new Element(tag), querySelectorAll: () => [] },
    P: {
      catalog: () => [{ key: 'search', title: 'Search', icon: 'S' }],
      sim: () => ({ title: 'Search' }),
      firebase: async () => ({ deleteStudents: async uids => {
        calls.push(Array.from(uids));
        return remove ? remove(Array.from(uids)) : { deletedUids: Array.from(uids), failedUids: [] };
      } })
    },
    CFG: { sims: { search: { active: true } } },
    $: el, renderVerifyButtons() {}, profileUpdateBusy: false, RULES_HINT: '',
    editRegistration() { throw Error('deletion invoked profile edit'); },
    updatePlayedProfiles() { throw Error('deletion invoked downstream profile update'); },
    updatePlayedProfilesBatch() { throw Error('deletion invoked downstream bulk update'); },
    console, setTimeout, clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(__dirname + '/../completions.js', 'utf8'), context);
  vm.runInContext(source.slice(start, end), context);
  context.renderRoster(clone(records));
  return {
    context, calls, confirmations, prompts, el,
    rows: () => table.queries.tbody.children,
    ids: () => Array.from(context.lastRows, r => r.uid).sort(),
    rowDelete: name => {
      const row = table.queries.tbody.children.find(r => r.children[0].textContent === name);
      assert.ok(row, 'displayed row: ' + name);
      const button = row.children.at(-1).children.find(b => b.textContent === 'Delete');
      assert.ok(button, 'row Delete button'); return button;
    },
    approvalHeader: () => table.queries['thead tr'].children[5],
    completionHeader: () => table.queries['thead tr'].children[6]
  };
}

const records = [
  { uid: 'a-old', name: 'Alice old login', email: 'alice@example.test', studentId: 'A', approved: true, updatedAt: '2026-01-01', completed: { search: { ts: 1 } } },
  { uid: 'a', name: 'Alice', email: 'alice@example.test', studentId: 'A', approved: true, updatedAt: '2026-02-01' },
  { uid: 'b', name: 'Bob', email: 'bob@example.test', studentId: 'B', approved: false, updatedAt: '2026-02-01' },
  // Conflicting email under the same ID is another identity and must survive an Alice removal.
  { uid: 'c', name: 'Carol', email: 'carol@example.test', studentId: 'A', approved: false, updatedAt: '2026-02-01' }
];
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };

(async () => {
  let f = fixture(records, { confirm: false });
  f.rowDelete('Alice').onclick(); await settle();
  assert.deepEqual(f.calls, [], 'cancelling a row removal must not call deletion');
  assert.equal(f.rows().length, 3);

  f = fixture(records, { confirm: false });
  f.el('btn-delete-all').onclick(); await settle();
  assert.deepEqual(f.calls, []); assert.deepEqual(f.prompts, [], 'first cancellation must stop before typed confirmation');
  for (const prompt of [null, '', 'KEEP', 'delete all']) {
    f = fixture(records, { prompt });
    f.el('btn-delete-all').onclick(); await settle();
    assert.deepEqual(f.calls, [], 'cancelled or incorrect typed confirmation: ' + prompt);
    assert.deepEqual(f.ids(), ['a', 'a-old', 'b', 'c']);
  }

  f = fixture(records);
  f.rowDelete('Alice').onclick(); await settle();
  assert.deepEqual(f.calls.map(ids => ids.sort()), [['a', 'a-old']], 'row removal includes collapsed logins, not a conflicting identity');
  assert.deepEqual(f.ids(), ['b', 'c'], 'successful row removal must update cached roster without a snapshot');
  f.context.renderRoster(f.context.lastRows);
  assert.equal(f.rows().length, 2, 'changing filters must not resurrect removed rows from stale cache');

  f = fixture(records, { prompt: ' delete ' });
  f.approvalHeader().onclick(); // only approved rows
  f.el('btn-delete-all').onclick(); await settle();
  assert.deepEqual(f.calls.map(ids => ids.sort()), [['a', 'a-old']], 'bulk approval filter must limit removal to shown identities');
  assert.match(f.confirmations[0], /shown|filter/i, 'confirmation describes filtered scope');
  assert.deepEqual(f.ids(), ['b', 'c']);

  f = fixture(records);
  f.completionHeader().onclick(); // only completed rows; Alice completion comes from older login
  f.el('btn-delete-all').onclick(); await settle();
  assert.deepEqual(f.calls.map(ids => ids.sort()), [['a', 'a-old']], 'completion filters include merged history and keep hidden rows');
  assert.deepEqual(f.ids(), ['b', 'c']);

  f = fixture(records);
  f.el('btn-delete-all').onclick(); await settle();
  assert.deepEqual(f.calls.map(ids => ids.sort()), [['a', 'a-old', 'b', 'c']]);
  assert.deepEqual(f.ids(), []);
  assert.equal(f.rows().length, 0); assert.equal(f.el('rostertab').hidden, true);
  assert.equal(f.el('btn-delete-all').hidden, true, 'empty roster hides bulk removal');

  f = fixture(records, { remove: async () => {
    const error = Error('2 registrations removed; 2 failed. Retry the remaining registrations.');
    error.deletedUids = ['a', 'a-old']; error.failedUids = ['b', 'c']; throw error;
  } });
  f.el('btn-delete-all').onclick(); await settle();
  assert.deepEqual(f.ids(), ['b', 'c'], 'partial failure removes only confirmed successes from cached roster');
  assert.equal(f.rows().length, 2, 'failed registrations remain visible');
  assert.match(f.el('roster-count').textContent, /failed|remaining/i);

  f = fixture(records, { remove: async () => { throw Error('Connection failed before any confirmed removal'); } });
  f.rowDelete('Bob').onclick(); await settle();
  assert.deepEqual(f.ids(), ['a', 'a-old', 'b', 'c'], 'unconfirmed failure must retain every registration');
  assert.equal(f.rowDelete('Bob').disabled, false, 'failed row removal can be retried');
  assert.match(f.el('roster-count').textContent, /failed/i);

  console.log('PASS: real roster handlers preserve cancellation, typed confirmation, row/filtered/all scope, collapsed identities, no-snapshot refresh and partial-failure accuracy');
})().catch(error => { console.error(error); process.exitCode = 1; });
