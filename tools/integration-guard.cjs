/* Real shared SDK + launch transport; no service, Firebase or browser required. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto, createHash} = require('node:crypto');
const source = name => fs.readFileSync(__dirname + '/../' + name, 'utf8');
const sdkSource = source('integration.js'), prefillSource = source('prefill.js');
let now = Date.now(), checks = 0;
class Clock extends Date { static now() { return now; } }
function storage() {
  const data = new Map();
  return {data, get length() { return data.size; }, key: i => [...data.keys()][i],
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key)};
}
const local = storage();
const profile = {name: 'Synthetic Student', email: 'future@example.test', studentId: 'NEW-42',
  age: '25-34', gender: 'Other', nationality: 'Irish', country: 'Ireland', levelOfStudy: 'Undergraduate',
  workExperience: '0', occupation: 'Student', industry: 'Education', englishFluency: 'Fluent',
  futureQuestion: {choices: ['one', 'two'], accepted: true, score: 0, optional: null},
  source: 'a future registration question', profile: 'another future question'};
local.setItem('simp:profile:v1', JSON.stringify(profile));
local.setItem('simp:profile-uid:v1', 'platform-user');
const platform = {window: {SIMP_CATALOG: [{key: 'future-sim', path: '/future/', sessionParam: 'code'}]},
  localStorage: local, Date: Clock, crypto: webcrypto, Uint8Array, URL, console};
vm.runInNewContext(source('platform.js'), platform);
const launch = session => platform.window.SimPlatform.launch('future-sim', session);

function tab(url, options = {}) {
  const state = {loads: 0, loadedUrls: []};
  const context = {window: {}, localStorage: local, sessionStorage: options.sessionStorage || storage(),
    location: new URL(url, 'https://example.test'), URL, URLSearchParams, Date: Clock,
    crypto: webcrypto, Uint8Array, TextEncoder, setTimeout, clearTimeout, console};
  context.document = {readyState: 'loading', addEventListener() {}, currentScript: {src: 'https://example.test/simulation/integration.js?v=test'},
    createElement: () => ({remove() {}}), head: {appendChild(script) {
      state.loads++; state.loadedUrls.push(script.src);
      queueMicrotask(() => {
        if (options.failLoad) { script.onerror(); return; }
        vm.runInContext(prefillSource, context);
        script.onload();
      });
    }}};
  vm.createContext(context);
  if (options.preloaded) { context.window.SIMP_EXPECT = 'future-sim'; vm.runInContext(prefillSource, context); }
  vm.runInContext(sdkSource, context);
  return {...state, state, context, api: context.window.SimpIntegration};
}
const check = (condition, message) => {assert.ok(condition, message); checks++;};
const rejects = async (fn, expression) => {await assert.rejects(fn, expression); checks++;};
const plain = value => JSON.parse(JSON.stringify(value));

(async () => {
  const urls = Array.from({length: 64}, (_, i) => {now++; local.setItem('simp:profile:v1', JSON.stringify({...profile, sequence: i})); return launch('CLASS-' + i);});
  for (let i = 63; i >= 0; i--) {
    const t = tab(urls[i]);
    const [a, b] = await Promise.all([t.api.connect({simulation: 'future-sim', session: ' CLASS-' + i + ' '}), t.api.connect({simulation: 'future-sim'})]);
    check(a.profile.sequence === i && b.profile.sequence === i, 'out-of-order launches keep their entire snapshot');
    check(t.state.loads === 1, 'concurrent connect loads the reader once');
    check(t.state.loadedUrls[0] === 'https://example.test/simulation/prefill.js?v=test', 'reader uses the SDK sibling and cache version');
    check(a.registration().session === 'CLASS-' + i, 'session stays launch scoped');
  }
  const t = tab(urls[0]), ctx = await t.api.connect({simulation: 'future-sim', session: 'CLASS-0'});
  check(Object.isFrozen(ctx) && Object.isFrozen(ctx.profile) && Object.isFrozen(ctx.profile.futureQuestion.choices), 'context and all nested profile fields are immutable');
  const saved = ctx.registration();
  assert.deepEqual(plain(saved.profile.futureQuestion), profile.futureQuestion); checks++;
  check(saved.source === 'simulation-platform' && saved.profile.source === profile.source && saved.profile.profile === profile.profile, 'metadata never loses colliding future fields');
  saved.futureQuestion.choices[0] = 'changed'; saved.profile.futureQuestion.choices[0] = 'changed';
  check(ctx.registration().profile.futureQuestion.choices[0] === 'one', 'every registration copy is independent');
  check(await ctx.identityKey() === createHash('sha256').update(JSON.stringify(['future@example.test', 'new-42'])).digest('hex'), 'identity key is normalized SHA256');
  check(ctx.assertCompatible({email: ' FUTURE@EXAMPLE.TEST ', studentId: 'new-42', uid: 'different-device'}) === true, 'same identity from another device is compatible');
  check(ctx.assertCompatible(null) && ctx.assertCompatible({}), 'new participant can receive registration');
  assert.throws(() => ctx.assertCompatible({uid: 'platform-user', email: 'other@example.test', studentId: 'NEW-42'}), /another registration/); checks++;
  assert.throws(() => ctx.assertCompatible({uid: 'platform-user'}), /both email and student ID/); checks++;
  assert.throws(() => ctx.assertCompatible({email: 'other@example.test', profile}), /another registration/); checks++;
  assert.throws(() => ctx.assertCompatible({...profile, profile: {email: 'other@example.test'}}), /another registration/); checks++;
  const exported = t.api.flattenProfile({...profile, formula: '\t=1+1', negativeNumber: -4});
  check(exported.platform_futureQuestion === JSON.stringify(profile.futureQuestion), 'nested future answers retain complete JSON in exports');
  check(exported.platform_formula === "'\t=1+1" && exported.platform_negativeNumber === -4, 'formula strings are neutralized without changing numeric values');
  check(t.api.flattenProfile({formula: '=1+1'}, {prefix: '', safeCells: false}).formula === '=1+1', 'raw nonspreadsheet export is explicit');
  const special = JSON.parse('{"__proto__":{"safe":true}}');
  check(Object.hasOwn(t.api.flattenProfile(special, {prefix: ''}), '__proto__') && !({}).safe, 'special keys cannot mutate object prototypes');
  const {attachPlatformRegistration} = await import('data:text/javascript;base64,' + Buffer.from(source('integration-firestore.js')).toString('base64'));
  function store(initial, mode = {}) {
    let data = plain(initial), updates = 0, callbacks = 0;
    const auth = {currentUser: {uid: 'simulation-user'}}, db = {};
    const participantRef = {id: 'simulation-user', path: 'sessions/CLASS/participants/simulation-user', firestore: db};
    const firestore = {async runTransaction(_db, callback) {
      assert.equal(_db, db);
      let patch, result;
      for (let i = 0; i < (mode.retry ? 2 : 1); i++) {
        callbacks++;
        result = await callback({
          get: async ref => {assert.equal(ref, participantRef); if (mode.switchAuth) auth.currentUser = {uid: 'other-user'}; return {exists: () => data !== null, data: () => plain(data)};},
          update: (ref, value) => {assert.equal(ref, participantRef); patch = plain(value);}
        });
      }
      if (mode.rejectCommit) throw Error('permission-denied');
      if (patch) {data = {...data, ...patch}; updates++;}
      return result;
    }};
    return {options: {context: ctx, db, participantRef, auth, firestore}, mode,
      state: () => ({data, updates, callbacks})};
  }
  const fixture = {uid: 'simulation-user', rounds: [{answer: 42, nested: {kept: true}}], score: 97};
  const attached = store(fixture, {retry: true});
  const attachment = await attachPlatformRegistration(attached.options);
  check(attachment.updated && attached.state().callbacks === 2 && attached.state().updates === 1, 'transaction retry attaches once');
  check(JSON.stringify(attached.state().data.rounds) === JSON.stringify(fixture.rounds) && attached.state().data.score === 97, 'attachment preserves all gameplay');
  check(attached.state().data.platform.profile.futureQuestion.choices[1] === 'two', 'attachment stores the full future profile');
  check(!(await attachPlatformRegistration(attached.options)).updated && attached.state().updates === 1, 'repeating attachment does not write or overwrite');
  const partial = store({...fixture, platform: {email: profile.email, studentId: profile.studentId, launchId: 'original-launch', futureQuestion: {choices: ['old']}}});
  await attachPlatformRegistration(partial.options);
  check(partial.state().data.platform.launchId === 'original-launch' && partial.state().data.platform.futureQuestion.choices[0] === 'old' && partial.state().data.platform.futureQuestion.accepted === true,
    'existing snapshot values survive while missing fields are filled');
  check(partial.state().data.platform.profile.futureQuestion.choices[0] === 'old', 'legacy flat answers remain consistent with the added raw profile map');
  const failed = store(fixture, {rejectCommit: true});
  await rejects(() => attachPlatformRegistration(failed.options), /permission-denied/);
  check(!failed.state().data.platform && failed.state().updates === 0, 'failed commit leaves no partial attachment');
  failed.mode.rejectCommit = false;
  check((await attachPlatformRegistration(failed.options)).updated, 'explicit retry succeeds after failed commit');
  const foreign = store({...fixture, uid: 'another-student'});
  await rejects(() => attachPlatformRegistration(foreign.options), /another simulation account/);
  check(foreign.state().updates === 0, 'foreign participant is never changed');
  const conflicting = store({...fixture, platform: {email: 'other@example.test', studentId: profile.studentId}});
  await rejects(() => attachPlatformRegistration(conflicting.options), /another registration/);
  check(conflicting.state().updates === 0, 'conflicting profile is never replaced');
  const missing = store(null);
  await rejects(() => attachPlatformRegistration(missing.options), /Join the simulation/);
  check(missing.state().updates === 0, 'adapter never creates a participant or bypasses joining');
  const switched = store(fixture, {switchAuth: true});
  await rejects(() => attachPlatformRegistration(switched.options), /account changed/);
  check(switched.state().updates === 0, 'Auth switch before transaction write aborts attachment');
  await rejects(() => attachPlatformRegistration({...attached.options, profileField: 'rounds.score'}), /top-level field/);
  await rejects(() => attachPlatformRegistration({...attached.options, participantRef: {...attached.options.participantRef, firestore: {}}}), /another database/);
  check(!local.getItem('simp:completed:v1'), 'connect/registration never claim completion');
  check(ctx.complete() === true, 'explicit completion delegates the accepted launch callback');
  check(JSON.parse(local.getItem('simp:completed:v1'))['future-sim'].launchId === ctx.launchId, 'completion belongs to exact launch');

  await rejects(() => tab(urls[0]).api.connect({simulation: 'future-sim', session: 'ANOTHER'}), /another session/);
  await rejects(() => tab(urls[0]).api.connect({simulation: 'future-sim', session: 'class-0'}), /another session/);
  await rejects(() => tab(urls[0]).api.connect({simulation: 'wrong-sim'}), /invalid|another/);
  await rejects(() => tab('/future/?simpLaunch=unknown-token-123456').api.connect({simulation: 'future-sim'}), /invalid/);
  await rejects(() => tab('/future/?simpLaunch=').api.connect({simulation: 'future-sim'}), /invalid/);
  await rejects(() => tab('/future/').api.connect({simulation: 'javascript:bad'}), /simulation key/);
  await rejects(() => t.api.connect({simulation: 'other'}), /another simulation/);
  check(await tab('/future/').api.connect({simulation: 'future-sim'}) === null, 'direct visit does not consume another tab global v2 launch');
  const broken = tab(urls[0], {failLoad: true});
  await rejects(() => broken.api.connect({simulation: 'future-sim'}), /could not be loaded/);
  const preloaded = tab(urls[0], {preloaded: true});
  check((await preloaded.api.connect({simulation: 'future-sim'})).launchId === ctx.launchId && preloaded.state.loads === 0, 'existing correct reader is reused');
  const reloaded = tab('/future/next', {sessionStorage: t.context.sessionStorage});
  check((await reloaded.api.connect({simulation: 'future-sim'})).launchId === ctx.launchId, 'bound tab survives route changes without URL token');

  local.setItem('simp:profile:v1', JSON.stringify({...profile, email: 'changed@example.test'}));
  check(ctx.assertCurrent(), 'same platform UID can finish an already-bound corrected profile');
  local.setItem('simp:profile-uid:v1', 'new-student');
  assert.throws(() => ctx.registration(), /registration or launch changed/); checks++;
  assert.throws(() => ctx.complete(), /registration or launch changed/); checks++;
  await rejects(() => tab(urls[0]).api.connect({simulation: 'future-sim'}), /invalid/);
  local.setItem('simp:profile:v1', JSON.stringify(profile)); local.setItem('simp:profile-uid:v1', 'platform-user');
  const tampered = JSON.parse(local.getItem('simp:launch:v1:' + ctx.launchId));
  tampered.profile.name = 'Changed snapshot'; local.setItem('simp:launch:v1:' + ctx.launchId, JSON.stringify(tampered));
  assert.throws(() => ctx.complete(), /registration or launch changed/); checks++;
  now += 6 * 60 * 60 * 1000 + 1;
  await rejects(() => tab(urls[1]).api.connect({simulation: 'future-sim'}), /invalid/);
  console.log('PASS: ' + checks + ' shared integration checks, including 64 concurrent/out-of-order launches.');
})().catch(error => {console.error(error); process.exitCode = 1;});
