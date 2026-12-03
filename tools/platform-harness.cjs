const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const Approval = require('../approvals.js');
const Answers = require('../answers.js');
const clone = x => x == null ? x : JSON.parse(JSON.stringify(x));
const settle = () => new Promise(resolve => setImmediate(resolve));

module.exports = async function harness({ docs = new Map(), storage = new Map(), uid = 'u1' } = {}) {
  const listeners = new Map(), timers = new Set(), writes = [];
  let serial = 0, stream = true;
  const auth = { currentUser: uid ? { uid } : null };
  const docSnap = path => ({ exists: () => docs.has(path), data: () => clone(docs.get(path)) });
  const snap = path => path.includes('/') ? docSnap(path) : {
    size: [...docs.keys()].filter(k => k.startsWith(path + '/')).length,
    forEach: fn => [...docs.keys()].filter(k => k.startsWith(path + '/')).forEach(k => fn(docSnap(k)))
  };
  function notify() {
    if (stream) for (const [path, callbacks] of listeners) for (const cb of callbacks) queueMicrotask(() => cb(snap(path)));
  }
  function merge(a, b) {
    const out = clone(a) || {};
    for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v;
    return out;
  }
  function writer() {
    const ops = [];
    const tx = {
      get: async path => snap(path),
      set: (path, value, options) => ops.push(['set', path, clone(value), options]),
      update: (path, value) => ops.push(['update', path, clone(value)]),
      delete: path => ops.push(['delete', path]),
      commit: async () => {
        for (const [op, path] of ops) if (op === 'update' && !docs.has(path)) throw Error('not-found');
        for (const [op, path, value, options] of ops) {
          writes.push(path);
          if (op === 'delete') { docs.delete(path); continue; }
          if (op === 'set') { docs.set(path, options?.merge ? merge(docs.get(path), value) : value); continue; }
          const out = clone(docs.get(path));
          for (const [key, val] of Object.entries(value)) {
            const keys = key.split('.'); let target = out;
            for (const part of keys.slice(0, -1)) target = target[part] ||= {};
            target[keys.at(-1)] = val;
          }
          docs.set(path, out);
        }
        notify();
      }
    };
    return tx;
  }
  const D = {
    getFirestore: () => ({}), doc: (_, p) => p, collection: (_, p) => p,
    getDoc: async p => snap(p), getDocFromServer: async p => snap(p),
    getDocs: async p => snap(p), getDocsFromServer: async p => snap(p),
    getCountFromServer: async p => ({ data: () => ({ count: snap(p).size }) }),
    serverTimestamp: () => 'SERVER_TIMESTAMP', writeBatch: writer,
    runTransaction: async (_, fn) => { const tx = writer(); const result = await fn(tx); await tx.commit(); return result; },
    setDoc: async (p, v, opts) => { const tx = writer(); tx.set(p, v, opts); await tx.commit(); },
    updateDoc: async (p, v) => { const tx = writer(); tx.update(p, v); await tx.commit(); },
    onSnapshot: (p, cb) => {
      if (!listeners.has(p)) listeners.set(p, new Set());
      listeners.get(p).add(cb); queueMicrotask(() => cb(snap(p)));
      return () => listeners.get(p).delete(cb);
    }
  };
  const context = {
    window: { SIMP_FIREBASE_CONFIG: { apiKey: 'test', projectId: 'demo-approval' }, SIMP_APPROVALS: Approval, SIMP_ANSWERS: Answers },
    localStorage: { getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
    crypto: webcrypto, TextEncoder, console, document: { visibilityState: 'visible' },
    setInterval: cb => { timers.add(cb); return cb; }, clearInterval: cb => timers.delete(cb),
    modules: [{ initializeApp: () => ({}) }, {
      getAuth: () => auth,
      onAuthStateChanged: (_, cb) => { queueMicrotask(() => cb(auth.currentUser)); return () => {}; },
      signInAnonymously: async () => ({ user: auth.currentUser = { uid: `login-${++serial}` } }),
      signOut: async () => { auth.currentUser = null; }
    }, D]
  };
  vm.runInNewContext(readFileSync(__dirname + '/../completions.js', 'utf8'), context);
  let source = readFileSync(__dirname + '/../platform.js', 'utf8');
  source = source.replace(/Promise\.all\(\[\s*import\(U \+ 'firebase-app.js'\),\s*import\(U \+ 'firebase-auth.js'\),\s*import\(U \+ 'firebase-firestore.js'\)\s*\]\)/, 'Promise.resolve(modules)');
  vm.runInNewContext(source, context);
  const P = context.window.SimPlatform, F = await P.firebase();
  return { P, F, D, docs, storage, writes, auth, notify, listeners, timers,
    stream: enabled => { stream = enabled; },
    tick: async () => { for (const cb of timers) cb(); await settle(); await settle(); },
    settle: async () => { for (let i = 0; i < 10; i++) await settle(); }
  };
};
