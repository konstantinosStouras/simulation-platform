# Adding a simulation

For a readable setup page with copyable snippets, open
[the integration guide](integration-guide.html).

Adding a catalog entry makes a simulation discoverable. A receiving integration
is also required to save the complete registration beside its gameplay. The
SDK below supplies that registration; it does not create a database, save data,
grant session membership, or verify an instructor account.

The six existing connected simulations keep their current integrations. New
simulations can use this contract without changing those applications.

## Receive the registration

Host the simulation on the same origin as the platform, for example
`https://www.stouras.com/lab/my-simulation/`. Load the SDK before your application:

```html
<script src="/simulation/integration.js"></script>
<script type="module" src="./app.js"></script>
```

```js
let platform;
try {
  platform = await window.SimpIntegration.connect({
    simulation: 'my-simulation', // exact catalog key
    session: resolvedSessionCode // pass the actual code when your app has one
  });
} catch (error) {
  showBlockingError(error.message); // offer reopening from the platform
  return;                          // never silently enter a different account
}
if (!platform) {
  showStandaloneRegistration();    // ordinary direct visitor, no platform launch
  return;
}
```

The SDK loads its sibling `prefill.js` once if needed. One page is bound to one
simulation. An invalid, expired, unknown, or wrong-simulation explicit launch
throws; it never falls back to another student's registration. A supplied
session must match exactly after trimming; case is significant. If the code is only known
after session resolution, call `connect` again with that code before joining.
For a sessionless app omit `session` (or explicitly pass `null`).

The opaque launch token in the URL refers to an immutable browser snapshot;
no demographic fields need to appear in URLs. The reader supports route changes
and reloads in the same tab. Snapshots expire after six hours. Separate domains
cannot read this storage: they need an authenticated backend exchange, not a
raw profile in query parameters or an unrestricted `postMessage` listener.

The returned context provides:

| Member | Contract |
|---|---|
| `profile` | Deeply frozen complete JSON registration, including future fields |
| `registration()` | Fresh database-ready copy: flat profile fields, metadata `source`, `sim`, `session`, `launchId`, `uid`, and the entire original map in `profile` |
| `identityKey()` | Promise of SHA-256 of the trimmed, lowercase email/student-ID pair; stable across device UIDs |
| `assertCurrent()` | Throws if the current browser no longer owns this exact launch |
| `assertCompatible(existingPlatform)` | Rejects an existing conflicting or unidentified profile; accepts a missing profile or the same normalized pair |
| `complete()` | Records the platform completion for this launch; call only after the required final write succeeds |

Metadata uses `uid` for the **platform** UID. The simulation's own authenticated
UID belongs in its participant record, separately. `profile` preserves every
original field even if a future question happens to be named `source`, `uid`,
or `profile`. Do not replace the complete profile with the subset shown by your
simulation's registration form. Simulation-specific answers belong alongside
it, for example in `registrationAnswers`.

`identityKey()` is an identity partition key, not a password or proof of
authorization. The launch snapshot is editable client data. The platform's
existing email/student-ID recovery is also pair based, not verified account
authentication. A simulation must enforce its own membership and roles. A
verified cross-project identity would require a backend token exchange.

## Save before starting gameplay

Use the simulation's own Firebase project and an isolated participant Auth
instance. Partition its named Firebase app/session by the normalized identity
key **and** the actual session. Wait for persisted Auth to restore before
creating an anonymous account. Do not reuse the default instructor Auth instance
or a previous student's account. Do not derive a participant document solely
from an unverified student ID.

Resolve the session on the backend, check that it admits this participant, and
establish authoritative membership and the participant document before this
example. Here `auth` is the simulation's Auth instance, `participantRef` is its
existing participant document, and `db` is that simulation's Firestore instance.
These are app-specific values, not values trusted from the platform profile.

The dependency-free [Firestore attachment module](integration-firestore.js)
checks the current Auth UID and the participant owner inside a transaction. It
only updates the selected profile field; it never creates a participant or
constructs a database path. It preserves existing snapshot values and fills
missing registration fields, so repeated calls are idempotent. Non-Firebase
applications should enforce the same checks in their own storage adapter.

```js
import {runTransaction} from 'firebase/firestore';
import {attachPlatformRegistration} from '/simulation/integration-firestore.js';

await attachPlatformRegistration({
  context: platform, db, participantRef, auth,
  firestore: {runTransaction},
  ownerField: 'uid', // change to the actual Auth UID field in your participant
  profileField: 'platform'
});
showGame(); // only after the attachment transaction commits
```

For native browser modules the server-path import above works directly. With
Vite or another bundler, configure that import as external, copy the module
into your source tree, or load the deployed module at runtime inside your
async startup (the comment prevents Vite from resolving it during the build):

```js
const moduleUrl = new URL('/simulation/integration-firestore.js', location.origin).href;
const {attachPlatformRegistration} = await import(/* @vite-ignore */ moduleUrl);
```

Handle a failed save with a visible retry. Do not start an unregistered round
after a permission error, network failure, or identity mismatch. Transactions
may execute their callback more than once: keep network calls, UI changes,
random IDs, and completion notifications outside the callback.

Each response, event, round, survey and score must refer to this participant
document. A team game additionally stores its current firm/team ID after the
backend verifies membership. Keep rich registration private from other
participants; public leaderboards need a separate limited record.

## Commit results, then mark completion

Assign a stable result ID for the logical submission before starting its save.
Reuse it on network retries and reloads. A successful retry must not append the
same event twice or clear an already completed participant.

```js
// doc, runTransaction and serverTimestamp come from your Firebase SDK.
const authUid = auth.currentUser.uid;
const resultRef = doc(participantRef, 'results', submissionId);
await runTransaction(db, async tx => {
  const [participant, priorResult] = await Promise.all([
    tx.get(participantRef), tx.get(resultRef)
  ]);
  platform.assertCurrent();
  if (!participant.exists()) throw new Error('Registration has not been saved.');
  platform.assertCompatible(participant.data().platform);
  if (priorResult.exists()) return;
  tx.set(resultRef, {
    authUid, participantId: authUid, sessionId,
    answers: finalAnswers, savedAt: serverTimestamp()
  });
  tx.update(participantRef, {status: 'completed', completedAt: serverTimestamp()});
});
platform.complete();
```

This completion is a client notification for the platform card, not independent
evidence of a saved result. Add a read-only admin verification adapter when the
platform should reconcile completion from your backend. Ongoing/rejoinable team
games may have no single completion point; do not gate them prematurely.

Firestore rules must enforce session membership, the authenticated owner UID,
and the relationship between participant and result paths. Only an authorized
instructor may list private registrations. Prevent students from changing the
participant owner, session, or saved profile identity. If registration and a
result are created in one batch, use `getAfter` to require their valid
post-commit relationship. Treat scores requiring integrity as server-computed.
Never grant instructor access from `platform`, email text, URL flags, or the
presence of a launch token.

An instructor correction to name or demographics can be handled without a new
identity. A changed email/student-ID pair requires an explicit reviewed
reconciliation; `assertCompatible` deliberately does not treat an equal
platform UID alone as permission to overwrite another pair. Preserve historical
gameplay and record the correction rather than silently reassigning it.

## Export the complete matched record

Join results by the participant document ID, never by display name. For teams,
join each private participant to its authorized team and that team's rounds.
Generate the union of columns across all exported rows so later questions are
not omitted because the first participant had an older profile.

```js
const rawProfile = participant.platform.profile || participant.platform;
const columns = SimpIntegration.flattenProfile(rawProfile);
const exportRow = {participantId, sessionId, ...columns, ...resultColumns};
```

`flattenProfile` exports **all** top-level keys, JSON-encoding nested objects and
arrays. Its default prefix is `platform_`; it protects spreadsheet formula-like
strings by prefixing an apostrophe. It preserves numeric values. Pass
`{safeCells: false}` only for a nonspreadsheet destination that needs raw strings.
Your CSV writer must still quote commas, newlines and quotes. JSON exports can
retain the original nested registration directly.

## Verify the receiving integration

Run `node tools/integration-guard.cjs` for the SDK contract. Also test the actual
simulation against its database rules and UI: register once; join a form with
fewer fields; save a real response; inspect its complete matched profile; retry;
reload; switch students on the same device; keep an instructor signed in; join
two sessions concurrently; deny a profile write; and inspect private/public
exports. Include a future nested profile field in the fixtures. A catalog entry
or successful autofill alone does not demonstrate durable integration.
