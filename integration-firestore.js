/* Optional Firestore adapter; all Firebase functions are supplied by the app.
   Joins/authentication must finish first. This module never creates a record. */
const clone = value => JSON.parse(JSON.stringify(value));
const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function assign(object, key, value) {
  Object.defineProperty(object, key, {value, enumerable: true, configurable: true, writable: true});
}
function fillMissing(existing, incoming) {
  const result = clone(existing);
  for (const key of Object.keys(incoming)) {
    if (!Object.prototype.hasOwnProperty.call(existing, key)) assign(result, key, clone(incoming[key]));
    else if (isMap(existing[key]) && isMap(incoming[key])) assign(result, key, fillMissing(existing[key], incoming[key]));
  }
  return result;
}

/** Attach a complete platform registration to this app's existing participant.
 * Required: context from SimpIntegration.connect(), authenticated app Auth,
 * Firestore db/ref, and firestore:{runTransaction} from the app's SDK version.
 * Rules remain responsible for enforcing ownership and session membership.
 */
export async function attachPlatformRegistration({
  context, db, participantRef, auth, firestore,
  ownerField = 'uid', profileField = 'platform'
} = {}) {
  if (!context || typeof context.registration !== 'function' ||
      typeof context.assertCurrent !== 'function' || typeof context.assertCompatible !== 'function') {
    throw new Error('A connected platform registration is required.');
  }
  if (!db || !participantRef || typeof participantRef.path !== 'string' ||
      typeof firestore?.runTransaction !== 'function') {
    throw new Error('Provide the existing participant reference, database, and runTransaction.');
  }
  if (participantRef.firestore && participantRef.firestore !== db) {
    throw new Error('The participant reference belongs to another database.');
  }
  if (![ownerField, profileField].every(key => typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) || ownerField === profileField) {
    throw new Error('Owner and profile must be distinct top-level field names.');
  }
  const uid = auth?.currentUser?.uid;
  if (typeof uid !== 'string' || !uid) throw new Error('Wait for the simulation participant to sign in.');
  const assertCurrent = () => {
    if (auth.currentUser?.uid !== uid) throw new Error('The simulation account changed. Retry after signing in.');
    context.assertCurrent();
  };
  assertCurrent();
  const incoming = clone(context.registration());
  context.assertCompatible(incoming);

  const result = await firestore.runTransaction(db, async transaction => {
    const snapshot = await transaction.get(participantRef);
    assertCurrent();
    if (!snapshot.exists()) throw new Error('Join the simulation before attaching a platform registration.');
    const participant = snapshot.data();
    if (participant[ownerField] !== uid) throw new Error('This participant belongs to another simulation account.');
    const previous = participant[profileField];
    context.assertCompatible(previous);
    const registration = previous == null ? clone(incoming) : fillMissing(previous, incoming);
    // Older receivers stored only flat profile fields. When adding the raw
    // profile map, keep their original answers consistent with the flat view.
    // Reserved metadata names cannot safely be inferred as legacy answers.
    if (previous != null && !isMap(previous.profile) && isMap(incoming.profile)) {
      const reserved = new Set(['profile', 'source', 'sim', 'session', 'launchId', 'uid']);
      for (const key of Object.keys(incoming.profile)) {
        if (reserved.has(key) || !Object.prototype.hasOwnProperty.call(previous, key)) continue;
        assign(registration.profile, key,
          isMap(previous[key]) && isMap(incoming.profile[key])
            ? fillMissing(previous[key], incoming.profile[key]) : clone(previous[key]));
      }
    }
    const updated = previous == null || JSON.stringify(previous) !== JSON.stringify(registration);
    if (updated) {
      const patch = {};
      assign(patch, profileField, registration);
      transaction.update(participantRef, patch);
    }
    return {updated, uid, participantId: participantRef.id || null, registration: clone(registration)};
  });
  // A commit may already have succeeded when Auth changes. Surface that state;
  // retries are idempotent and can never reassign the saved participant.
  assertCurrent();
  return result;
}
