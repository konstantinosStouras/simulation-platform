/* Real platform/prefill code against isolated browser storage; no backend mocks
   are involved in the handoff transport. Run: node tools/launch-isolation-guard.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const harness = require('./platform-harness.cjs');
const source = fs.readFileSync(__dirname + '/../platform.js', 'utf8');
const prefill = fs.readFileSync(__dirname + '/../prefill.js', 'utf8');
const profile = { name: 'Synthetic Student', email: 'stress@example.test', studentId: 'STRESS-001',
  age: '25-34', gender: 'Female', nationality: 'Irish', country: 'Ireland', levelOfStudy: 'Postgraduate',
  workExperience: '3', occupation: 'Student', industry: 'Education', englishFluency: 'Fluent' };
let now = Date.now();
class Clock extends Date { static now() { return now; } }
function storage(seed) {
  const data = new Map(seed);
  return { data, get length() { return data.size; }, key: i => [...data.keys()][i],
    getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
}
const local = storage();
local.setItem('simp:profile:v1', JSON.stringify(profile));
local.setItem('simp:profile-uid:v1', 'original-uid');
const platform = { window: { SIMP_CATALOG: [
  { key: 'one', path: '/one/', sessionParam: 'code' },
  { key: 'two', path: '/two/', sessionParam: 'code' }
] }, localStorage: local, Date: Clock, crypto: webcrypto, Uint8Array, URL, console };
vm.runInNewContext(source, platform);
const P = platform.window.SimPlatform;
function tab(url, expected, session = storage()) {
  const parsed = new URL(url, 'https://example.test');
  const context = { window: { SIMP_EXPECT: expected }, localStorage: local, sessionStorage: session,
    location: parsed, URLSearchParams, Date: Clock, console,
    document: { readyState: 'loading', addEventListener() {} } };
  vm.runInNewContext(prefill, context);
  return { context, session, window: context.window };
}

(async () => {
  const launches = [];
  for (let i = 0; i < 64; i++) {
    now++;
    local.setItem('simp:profile:v1', JSON.stringify({ ...profile, nationality: 'Snapshot ' + i }));
    const sim = i % 2 ? 'one' : 'two';
    launches.push({ url: P.launch(sim, 'SESSION-' + i), sim, index: i });
  }
  assert.equal(new Set(launches.map(x => new URL(x.url, 'https://example.test').searchParams.get('simpLaunch'))).size, 64);
  const tabs = [];
  for (const launch of [...launches].reverse()) {
    const t = tab(launch.url, launch.sim);
    const h = t.window.simpReadHandoff(launch.sim);
    assert.equal(h.session, 'SESSION-' + launch.index, 'out-of-order loads retain their own session');
    assert.equal(h.profile.nationality, 'Snapshot ' + launch.index, 'out-of-order loads retain the immutable profile');
    for (const [k, value] of Object.entries(profile)) if (k !== 'nationality') assert.equal(h.profile[k], value, k);
    assert.equal(tab(launch.url, launch.sim, t.session).window.SIMP_HANDOFF.launchId, h.launchId, 'reload keeps the exact launch');
    assert.equal(tab('/' + launch.sim + '/play', launch.sim, t.session).window.SIMP_HANDOFF.launchId, h.launchId, 'router navigation preserves the tab binding');
    tabs.push(t);
  }
  assert.equal(tabs[0].window.simpMarkCompleted(), true);
  assert.equal(tabs.at(-2).window.simpMarkCompleted(), false, 'a late older run cannot replace a newer completed run');
  assert.equal(JSON.parse(local.getItem('simp:completed:v1')).one.session, 'SESSION-63');
  assert.equal(tab('/one/?simpLaunch=unknown', 'one', tabs[0].session).window.SIMP_HANDOFF, undefined);
  assert.equal(tab('/one/?simpLaunch=00000000000000000000000000000000', 'one', tabs[0].session).window.SIMP_HANDOFF, undefined);
  assert.equal(tab(launches[0].url, 'one').window.SIMP_HANDOFF, undefined, 'wrong simulation rejected');
  assert.equal(tab('/one/', 'one').window.SIMP_HANDOFF, undefined, 'standalone visit never inherits a v2 launch');
  assert.equal(tab('/one/?code=ANOTHER-SESSION', 'one', tabs[0].session).window.SIMP_HANDOFF, undefined);
  assert.equal(typeof tab('/one/', 'one').window.simpReadHandoff, 'function', 'reader always exported');
  local.setItem('simp:profile:v1', JSON.stringify({ ...profile, email: 'corrected@example.test', studentId: 'CORRECTED' }));
  assert.equal(tabs[0].window.simpMarkCompleted(), true, 'same uid permits instructor profile corrections');
  await P.logout();
  assert.equal(tabs[0].window.simpMarkCompleted(), false, 'logged-out completion rejected');
  local.setItem('simp:profile:v1', JSON.stringify({ ...profile, email: 'other@example.test', studentId: 'OTHER' }));
  local.setItem('simp:profile-uid:v1', 'different-uid');
  assert.equal(tabs[0].window.simpMarkCompleted(), false, 'old game cannot mark the next student completed');
  assert.equal(local.getItem('simp:completed:v1'), null);
  assert.equal(tab(launches[0].url, launches[0].sim).window.SIMP_HANDOFF, undefined, 'old URL cannot use previous student profile');
  assert.equal(tab('/one/play', 'one', tabs[0].session).window.SIMP_HANDOFF, undefined, 'cached tab cannot reuse previous student profile');
  local.setItem('simp:profile:v1', JSON.stringify(profile));
  assert.equal(tabs[0].window.simpMarkCompleted(), true, 'same identity recovered under a new uid is still the same student');
  now += 7 * 60 * 60 * 1000;
  assert.equal(tab(launches[0].url, launches[0].sim).window.SIMP_HANDOFF, undefined, 'expired snapshots rejected');
  P.launch('one', 'NEW');
  assert.equal([...local.data.keys()].filter(k => k.startsWith('simp:launch:v1:')).length, 1, 'expired snapshots pruned without retaining personal data indefinitely');
  const write = local.setItem;
  local.setItem = () => { throw Error('quota exceeded'); };
  assert.throws(() => P.launch('one', 'BLOCKED'), /registration could not be passed/, 'storage failure never silently drops registration');
  local.setItem = write;

  const h = await harness();
  assert.equal(await h.F.studentUid(), 'u1');
  h.auth.currentUser = { uid: 'another-tab-login' };
  assert.equal(await h.F.studentUid(), 'another-tab-login', 'auth changes in another tab invalidate cached uid');
  h.auth.currentUser = null;
  assert.notEqual(await h.F.studentUid(), 'another-tab-login', 'sign-out in another tab invalidates cached uid');
  assert.equal(await h.P.recoverByEmail(profile.email), null, 'recovery requires the student ID');
  const cancelled = await harness();
  cancelled.P.saveProfile(profile);
  await cancelled.P.logout();
  await cancelled.settle();
  assert.equal(cancelled.docs.size, 0, 'queued profile sync cannot register the logged-out student under a new uid');
  console.log('PASS: 64 concurrent immutable launches, all profile fields, reload/routes, account switching, corrections, completion isolation, expired/unknown tokens, quota failure and auth changes');
})().catch(error => { console.error(error); process.exitCode = 1; });
