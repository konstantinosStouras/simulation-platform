/* Simulation Platform — shared engine (student page + admin panel).
   Backend switch follows sustainable-supply-chains/store.js: Firebase when
   firebase-config.js carries real values, otherwise a LOCAL mode in which
   everything lives in this browser's localStorage and the committed
   config.json is the published source of truth for students. */
(function () {
  'use strict';

  var cfg = window.SIMP_FIREBASE_CONFIG || {};
  var CONFIGURED = !!(cfg.apiKey && cfg.apiKey.indexOf('PASTE_') !== 0 &&
                      cfg.projectId && cfg.projectId.indexOf('PASTE_') !== 0);
  var BASE = window.SIMP_BASE || '.';
  /* Defaults MERGED under any override, so a firebase-config.js written
     before a new path existed can never leave it undefined. */
  var PATHS = Object.assign(
    { config: 'simPlatform/config', students: 'simPlatformStudents', recovery: 'simPlatformRecovery', recoveryAccess: 'simPlatformRecoveryAccess', approvals: 'simPlatformApprovals', identities: 'simPlatformStudentIdentities', sessions: 'simPlatformStudentSessions', deletedStudents: 'simPlatformDeletedStudents', retiredStudents: 'simPlatformRetiredStudents' },
    window.SIMP_PATHS || {});
  var Approval = window.SIMP_APPROVALS;

  var LS_PROFILE = 'simp:profile:v1';   // the student's one-time registration
  var LS_DRAFT   = 'simp:config-draft:v1'; // admin's local (unpublished) activation edits
  var LS_HANDOFF = 'simp:handoff:v1';   // written at launch; read by prefill.js inside each sim
  var LS_LAUNCH = 'simp:launch:v1:';    // immutable snapshot addressed by the launch URL
  var LS_SYNCED  = 'simp:profile-synced:v1'; // updatedAt of the last profile mirrored to Firestore
  var LS_COMPLETED = 'simp:completed:v1';  // {simKey:{ts,session}} — written by each sim's done screen (via prefill.js's simpMarkCompleted)
  var LS_RECOVERY = 'simp:recovery-synced:v1'; // updatedAt of the last profile mirrored to the e-mail recovery doc
  var LS_REVOKED = 'simp:revoked:v1';      // {simKey: <ms>} tombstones seen from the roster — see revokeCompletion
  var LS_UID = 'simp:profile-uid:v1';       // the identity to which LS_SYNCED applies
  var profileEpoch = 0;                   // cancels queued writes after logout

  /* ---------- catalog ---------- */
  var customSimulations = [];
  function catalog() { return (window.SIMP_CATALOG || []).concat(customSimulations); }
  function siteOrigin() {
    return typeof location !== 'undefined' && location.origin ? location.origin : 'https://www.stouras.com';
  }
  function safeSimulationUrl(value, optional) {
    value = String(value || '').trim();
    if (!value && optional) return '';
    if (!value || /[\u0000-\u0020\\]/.test(value) || value.indexOf('//') === 0) throw new Error('Use an HTTPS URL or a path beginning with /.');
    var url = new URL(value, siteOrigin());
    if ((value.charAt(0) !== '/' && !/^https:\/\//i.test(value)) ||
        (url.protocol !== 'https:' && url.origin !== siteOrigin()) || url.username || url.password) {
      throw new Error('Use an HTTPS URL without embedded credentials.');
    }
    return url.origin === siteOrigin() ? url.pathname + url.search + url.hash : url.href;
  }
  function validateCustomSimulation(value) {
    value = value || {};
    var key = String(value.key || '').trim();
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(key) || key === 'constructor' || key === 'prototype') throw new Error('The key must be 2–48 lowercase letters, digits or hyphens, beginning with a letter.');
    if ((window.SIMP_CATALOG || []).some(function (s) { return s.key === key; })) throw new Error('That key belongs to a built-in simulation.');
    var title = String(value.title || '').trim();
    if (!title || title.length > 100) throw new Error('Enter a simulation name of at most 100 characters.');
    var appUrl = safeSimulationUrl(value.appUrl || value.external || value.path);
    var external = /^https:\/\//i.test(appUrl);
    var integration = value.integration === 'profile' ? 'profile' : 'launch-only';
    if (external && integration === 'profile') throw new Error('Automatic registration requires a simulation hosted on this website. Use launch-only for an external site.');
    var session = value.session || 'none';
    if (['none', 'auto', 'prefill', 'inapp'].indexOf(session) < 0) throw new Error('Choose a supported session mode.');
    var param = String(value.sessionParam || '').trim();
    if ((session === 'auto' || session === 'prefill') && !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(param)) throw new Error('Enter the session URL parameter, for example code.');
    if (/^(simpLaunch|__proto__|constructor|prototype)$/i.test(param)) throw new Error('That URL parameter is reserved.');
    return {
      key: key, title: title, icon: String(value.icon || '🎮').slice(0, 16),
      appUrl: appUrl, path: appUrl, external: external ? appUrl : '', custom: true,
      blurb: String(value.blurb || '').trim().slice(0, 300),
      session: session, sessionParam: session === 'none' || session === 'inapp' ? '' : param,
      optionalSession: session !== 'none' && !!value.optionalSession,
      integration: integration, adminUrl: safeSimulationUrl(value.adminUrl, true),
      adminAuth: value.adminAuth === 'firebase' ? 'firebase' : 'open',
      adminNote: integration === 'profile'
        ? 'This simulation uses the shared registration integration. Its own backend and admin export must save the full profile with the participant’s gameplay.'
        : 'Launch link only. This simulation has not been connected to automatic registration storage.'
    };
  }
  function setCustomSimulations(values) {
    if (!Array.isArray(values) || values.length > 100) throw new Error('At most 100 added simulations are supported.');
    var seen = Object.create(null);
    var next = values.map(function (s) {
      var clean = validateCustomSimulation(s);
      if (seen[clean.key]) throw new Error('Two simulations use the key ' + clean.key + '.');
      seen[clean.key] = true;
      return clean;
    });
    customSimulations = next;
    return JSON.parse(JSON.stringify(next));
  }
  function receivedConfig(c, source) {
    c = c || {};
    var errors = [], valid = [];
    (Array.isArray(c.customSimulations) ? c.customSimulations.slice(0, 100) : []).forEach(function (item) {
      try {
        var clean = validateCustomSimulation(item);
        if (valid.some(function (s) { return s.key === clean.key; })) throw new Error('Duplicate key ' + clean.key);
        valid.push(clean);
      } catch (e) { errors.push(String(e.message || e)); }
    });
    setCustomSimulations(valid);
    return { sims: c.sims || {}, customSimulations: valid, catalogErrors: errors, source: source };
  }
  function sim(key) {
    var c = catalog();
    for (var i = 0; i < c.length; i++) if (c[i].key === key) return c[i];
    return null;
  }

  /* ---------- student profile ---------- */
  var PROFILE_FIELDS = ['name', 'email', 'studentId', 'age', 'gender', 'nationality', 'country', 'levelOfStudy', 'workExperience', 'occupation', 'industry', 'englishFluency'];
  // Only copy registration data; approval and completion state are separate.
  function applyProfile(data) {
    var p = {};
    PROFILE_FIELDS.concat(['createdAt', 'updatedAt']).forEach(function (k) {
      if (data[k] != null) p[k] = data[k];
    });
    localStorage.setItem(LS_PROFILE, JSON.stringify(p));
    localStorage.setItem(LS_SYNCED, p.updatedAt || '');
    localStorage.setItem(LS_RECOVERY, p.updatedAt || '');
    if (data.uid) localStorage.setItem(LS_UID, data.uid);
    return p;
  }
  function getProfile() {
    try { return JSON.parse(localStorage.getItem(LS_PROFILE) || 'null'); }
    catch (e) { return null; }
  }
  function saveProfile(p, options) {
    p = p || {};
    var old = getProfile();
    p.updatedAt = new Date().toISOString();
    /* keep a recovered profile's ORIGINAL registration date */
    p.createdAt = (old && old.createdAt) || p.createdAt || p.updatedAt;
    localStorage.setItem(LS_PROFILE, JSON.stringify(p));
    syncProfile(old, options || { restore: false });
    return p;
  }
  /* sha256 hex of the normalized e-mail — the deterministic recovery-doc key
     (same e-mail → same key on any device; no listing, you must KNOW it). */
  function emailKeyOf(email) {
    var s = String(email || '').trim().toLowerCase();
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    });
  }
  /* Returning student on a NEW device / cleared browser: look their saved
     registration up by e-mail (Firebase mode only). Resolves to the profile
     (with any play-once completion markers restored into this browser) or
     null when no registration exists for that e-mail. */
  function recoverByEmail(email, studentId) {
    if (!CONFIGURED) return Promise.resolve(null);
    if (!String(email || '').trim() || !String(studentId || '').trim()) return Promise.resolve(null);
    return fb().then(function (F) { return F.getRecovery(email, studentId); }).then(function (rec) {
      if (!rec) return null;
      /* When a student ID is supplied it must ALSO match — logging back in
         takes both the e-mail and the university ID used at registration, so
         knowing a classmate's e-mail alone is not enough to assume their
         identity. Compared trimmed + case-insensitively. */
      if (studentId != null && String(studentId).trim() !== '') {
        var a = String(studentId).trim().toLowerCase();
        var b = String(rec.studentId || '').trim().toLowerCase();
        if (a !== b) return null;
      }
      /* Restores completions AND honours revocation tombstones, so a student
         cannot dodge a revoked completion by restoring on another browser. */
      if (rec.completed) applyRosterCompletions(rec);
      var p = {};
      PROFILE_FIELDS.concat(['createdAt', 'updatedAt']).forEach(function (k) {
        if (rec[k] != null) p[k] = rec[k];
      });
      return p;
    });
  }
  function clearProfile() { localStorage.removeItem(LS_PROFILE); localStorage.removeItem(LS_SYNCED); }
  /* Completions recorded by the sims' own done screens ({simKey:{ts,session}}).
     Read by the student page to badge a card "✓ Completed" and block a second
     play of the same run (a NEW pinned Session ID unlocks the card again). */
  function completed() {
    try { return JSON.parse(localStorage.getItem(LS_COMPLETED) || '{}'); }
    catch (e) { return {}; }
  }
  /* Revocation tombstones seen from the roster: {simKey: <ms revoked at>}.
     A completion is REVOKED when the instructor removes it — either by hand
     or because the reconciliation found the student is no longer a completed
     participant in the simulation's own backend (e.g. deleted from Answer
     Arena so they may retake it). The tombstone lives INSIDE the roster's
     already-allowed `completed` map ({revoked:1, rts}), so no Firestore rules
     change is needed; this local copy stops the browser re-pushing a marker
     the instructor has just removed. */
  function revokedLocal() {
    try { return JSON.parse(localStorage.getItem(LS_REVOKED) || '{}'); }
    catch (e) { return {}; }
  }
  function isTombstone(e) { return !!(e && e.revoked); }
  /* A tombstone carries `rts` = the INSTRUCTOR's clock, which must never be
     compared with a marker's `ts` = the STUDENT's clock (a laptop minutes
     fast would defeat every revocation; minutes slow would erase a genuine
     retake). So `rts` is used ONLY as an identity — "is this a tombstone I
     have not seen before?" — and the moment one is first seen we stamp
     `seenAt` from THIS browser's clock. Every later decision compares
     marker.ts against seenAt: one clock, monotonic within the browser. */
  function tombRts(rv, k) { var e = rv[k]; return typeof e === 'number' ? e : (e ? Number(e.rts) || 0 : 0); }
  function tombSeen(rv, k) { var e = rv[k]; return typeof e === 'number' ? e : (e ? Number(e.seenAt) || 0 : 0); }
  /* The markers this browser may legitimately push up: a completion that was
     revoked at or after it happened is NOT pushed (it would resurrect the ✓
     the instructor just removed). A genuine RETAKE writes a newer marker,
     which beats the tombstone and syncs normally. */
  function pushableMarkers() {
    var m = completed(), rv = revokedLocal(), out = {};
    Object.keys(m).forEach(function (k) {
      var ts = Number(m[k] && m[k].ts) || 0;
      if (ts <= tombSeen(rv, k)) return;   // superseded by a revocation we have seen
      out[k] = m[k];
    });
    return out;
  }
  /* Apply a roster doc's completion record to this browser: pull down
     completions verified centrally, and honour tombstones by forgetting a
     revoked completion (which unlocks the card so the student can retake).
     Returns true when the local markers changed. */
  function applyRosterCompletions(data) {
    var rc = (data && data.completed) || null;
    if (!rc) return false;
    var changed = false;
    try {
      var m = completed(), rv = revokedLocal();
      Object.keys(rc).forEach(function (k) {
        if (k === '__profileHistory') return;
        var e = rc[k] || {};
        if (isTombstone(e)) {
          var rts = Number(e.rts) || 0;
          if (rts > tombRts(rv, k)) { rv[k] = { rts: rts, seenAt: Date.now() }; changed = true; }
          /* Forget only a completion recorded BEFORE we saw this revocation —
             a retake finished afterwards has a newer ts and must survive.
             Both timestamps come from this browser's clock (see tombSeen). */
          if (m[k] && (Number(m[k].ts) || 0) <= tombSeen(rv, k)) { delete m[k]; changed = true; }
          return;
        }
        if (!m[k]) {
          /* Carry `src` down with the mark. Without it, a completion the
             INSTRUCTOR set by hand came back from the roster as an ordinary
             local marker, went up again on the next sync stamped 'client',
             and the reconciliation's "marks you set by hand are never removed"
             guard — which tests src === 'manual' — no longer recognised it. */
          m[k] = { ts: Number(e.ts) || 0, session: e.session || null };
          if (e.src) m[k].src = e.src;
          changed = true;
        }
      });
      if (changed) {
        /* Tombstones FIRST: if the second write fails (quota), the guard that
           stops a revoked marker being re-pushed is already in place. */
        localStorage.setItem(LS_REVOKED, JSON.stringify(rv));
        localStorage.setItem(LS_COMPLETED, JSON.stringify(m));
      }
    } catch (e) { return false; }
    return changed;
  }
  /* Mirror the local completion markers onto the student's roster doc so the
     admin can track who answered which simulation (Firebase mode; a silent
     no-op otherwise). The student page calls this at load and whenever a sim
     tab stamps a completion (the storage event). Non-fatal by design. */
  function syncCompleted() {
    if (!CONFIGURED) return Promise.resolve();
    var m = pushableMarkers();
    if (!Object.keys(m).length) return Promise.resolve();
    return fb().then(function (F) { return F.saveCompleted(m); }).catch(function () {});
  }
  /* Log out of the platform on this browser: forget the saved registration
     (and the launch handoff), and sign out the Firebase user so the NEXT
     registration on this machine gets its own roster doc instead of
     overwriting this student's — the shared-computer case. The roster doc
     itself stays (logging out is not unregistering from class). */
  function logout() {
    profileEpoch++;
    clearProfile();
    try { localStorage.removeItem(LS_HANDOFF); } catch (e) {}
    try { localStorage.removeItem(LS_COMPLETED); } catch (e) {}   // next student starts fresh
    try { localStorage.removeItem(LS_REVOKED); } catch (e) {}
    try { localStorage.removeItem(LS_RECOVERY); localStorage.removeItem(LS_UID); } catch (e) {}
    if (!CONFIGURED) return Promise.resolve();
    return fb().then(function (F) { return F.adminSignOut(); }).catch(function () {});
  }
  /* Mirror the saved profile to the Firestore roster, once per change — also
     called at page load, so a profile registered while the platform was still
     in LOCAL mode joins the roster on the student's next visit. */
  var profileSyncP = Promise.resolve();
  function syncProfile(previous, options) {
    if (!CONFIGURED) return;
    var p = getProfile();
    options = options || { restore: true };
    if (!p) return;
    var epoch = profileEpoch;
    /* Separate high-water marks: a browser that synced its roster doc BEFORE
       the e-mail recovery feature existed must still write its recovery doc
       on the next visit (else the student can never log back in by e-mail). */
    // Serialize edits so a slower earlier save cannot overwrite a later one,
    // or replace the recovery proof while its earlier update is in flight.
    var save = function () {
      if (epoch !== profileEpoch) return;
      return fb().then(function (F) { return F.studentUid().then(function (uid) {
      if (epoch !== profileEpoch) return;
      var needStudent = localStorage.getItem(LS_SYNCED) !== p.updatedAt;
      var needRecovery = localStorage.getItem(LS_RECOVERY) !== p.updatedAt;
      var previousUid = localStorage.getItem(LS_UID);
      if (previousUid && previousUid !== uid) needStudent = true;
      var proof = previous && previous.email && previous.studentId && needRecovery
        ? F.prepareRecovery(previous) : Promise.resolve();
      var a = proof.then(function () {
        if (epoch !== profileEpoch) return;
        return needStudent
        ? F.saveStudent(p, options).then(function (saved) {
            if (epoch !== profileEpoch) return;
            if (saved) {
              var isCurrent = getProfile() && getProfile().updatedAt === p.updatedAt;
              p = Object.assign({}, saved, { uid: uid });
              if (isCurrent) p = applyProfile(p);
            }
            localStorage.setItem(LS_SYNCED, p.updatedAt);
            localStorage.setItem(LS_UID, uid);
          })
        : undefined; });
      // Recovery rules require this uid's saved registration to match. Do not
      // race its creation/update against the recovery mirror.
      return a.then(function () {
        if (epoch !== profileEpoch) return;
        return needRecovery
          ? F.saveRecovery(p).then(function () { localStorage.setItem(LS_RECOVERY, p.updatedAt); }).catch(function () {})
          : undefined;
      });
    }); }); };
    profileSyncP = profileSyncP.then(save, save).catch(function () { /* retried on the next visit */ });
    return profileSyncP;
  }

  /* ---------- activation config ----------
     shape: { sims: { key: { active, sessionId, note } }, updated } */
  function draft() {
    try { return JSON.parse(localStorage.getItem(LS_DRAFT) || 'null'); }
    catch (e) { return null; }
  }
  function saveDraft(c) { c.updated = new Date().toISOString(); localStorage.setItem(LS_DRAFT, JSON.stringify(c)); return c; }
  function clearDraft() { localStorage.removeItem(LS_DRAFT); }
  function fetchStatic() {
    return fetch(BASE + '/config.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('config.json ' + r.status); return r.json(); })
      .catch(function () { return { v: 1, sims: {} }; });
  }
  /* watchConfig(cb): calls cb({ sims, source }) once now and, in Firebase
     mode, again on every remote change. source: 'firestore' | 'draft' | 'static'.
     Returns an unsubscribe function. */
  function watchConfig(cb) {
    if (CONFIGURED) {
      var stop = function () {};
      fb().then(function (F) {
        stop = F.watchConfig(function (c) {
          if (c) cb(receivedConfig(c, 'firestore'));
          else fetchStatic().then(function (s) { cb(receivedConfig(s, 'static')); });
        });
      }).catch(function () {
        fetchStatic().then(function (s) { cb(receivedConfig(s, 'static')); });
      });
      return function () { stop(); };
    }
    var d = draft();
    if (d) { cb(receivedConfig(d, 'draft')); return function () {}; }
    fetchStatic().then(function (s) { cb(receivedConfig(s, 'static')); });
    return function () {};
  }
  /* saveConfig(c): Firestore in Firebase mode; the local draft otherwise.
     Resolves to 'firestore' | 'draft'. */
  function saveConfig(c) {
    try { c.customSimulations = setCustomSimulations(c.customSimulations || customSimulations); }
    catch (e) { return Promise.reject(e); }
    if (CONFIGURED) return fb().then(function (F) { return F.saveConfig(c).then(function () { return 'firestore'; }); });
    saveDraft(c);
    return Promise.resolve('draft');
  }

  /* ---------- launch ---------- */
  function buildLaunch(s, profile, session) {
    session = (session || '').trim();
    var url = s.external || s.path;
    var q = [];
    if (session && s.sessionParam) q.push(encodeURIComponent(s.sessionParam) + '=' + encodeURIComponent(session));
    if (s.params) {
      var extra = s.params(profile || {}, session) || {};
      Object.keys(extra).forEach(function (k) {
        if (extra[k] != null && extra[k] !== '') q.push(encodeURIComponent(k) + '=' + encodeURIComponent(extra[k]));
      });
    }
    if (q.length) url = appendQuery(url, q.join('&'));
    return url;
  }
  function appendQuery(url, query) {
    var parts = url.split('#'), base = parts.shift();
    var question = base.indexOf('?');
    var path = question < 0 ? base : base.slice(0, question);
    var pairs = question < 0 ? [] : base.slice(question + 1).split('&').filter(Boolean);
    function key(pair) {
      try { return decodeURIComponent(pair.split('=')[0].replace(/\+/g, ' ')); } catch (e) { return pair.split('=')[0]; }
    }
    query.split('&').forEach(function (pair) {
      pairs = pairs.filter(function (previous) { return key(previous) !== key(pair); });
      pairs.push(pair);
    });
    return path + '?' + pairs.join('&') + (parts.length ? '#' + parts.join('#') : '');
  }
  /* launch(key, session): writes the handoff + any storage seeds, returns the
     URL to open (null for an unknown key). */
  function launch(key, session) {
    var s = sim(key);
    if (!s) return null;
    var profile = getProfile() || {};
    var launchId = crypto.randomUUID ? crypto.randomUUID() : Array.prototype.map.call(
      crypto.getRandomValues(new Uint8Array(16)), function (n) { return ('0' + n.toString(16)).slice(-2); }).join('');
    var snapshot = JSON.stringify({
      v: 2, launchId: launchId, ts: Date.now(), sim: s.key,
      session: (session || '').trim() || null, profile: profile,
      uid: localStorage.getItem(LS_UID) || null
    });
    try {
      // Remove only expired transport snapshots, never another active launch.
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var storedKey = localStorage.key(i);
        if (storedKey && storedKey.indexOf(LS_LAUNCH) === 0) {
          try {
            var old = JSON.parse(localStorage.getItem(storedKey));
            if (!old || Date.now() - Number(old.ts) > 6 * 60 * 60 * 1000) localStorage.removeItem(storedKey);
          } catch (ignore) { localStorage.removeItem(storedKey); }
        }
      }
      localStorage.setItem(LS_LAUNCH + launchId, snapshot);
      // Compatibility for already-deployed simulation versions. Updated apps
      // resolve the URL token instead, so simultaneous launches cannot collide.
      localStorage.setItem(LS_HANDOFF, snapshot);
      (s.seeds ? s.seeds(profile, (session || '').trim()) : []).forEach(function (kv) {
        localStorage.setItem(kv[0], kv[1]);
      });
    } catch (e) { throw new Error('Your registration could not be passed to the simulation. Please allow browser storage and try again.'); }
    var url = buildLaunch(s, profile, session);
    if (!s.external) url = appendQuery(url, 'simpLaunch=' + encodeURIComponent(launchId));
    return url;
  }

  /* ---------- Firebase backend (lazy; only when configured) ---------- */
  var fbP = null;
  function fb() {
    if (!CONFIGURED) return Promise.reject(new Error('Firebase not configured'));
    // An older cached HTML page may load the new engine before it includes
    // approvals.js. Load the shared module before constructing the backend.
    if (!Approval || !Approval.identities) return import('./approvals.js?v=20261203-consolidation').then(function () {
      Approval = window.SIMP_APPROVALS;
      return fb();
    });
    if (fbP) return fbP;
    var U = 'https://www.gstatic.com/firebasejs/10.12.2/';
    fbP = Promise.all([
      import(U + 'firebase-app.js'),
      import(U + 'firebase-auth.js'),
      import(U + 'firebase-firestore.js')
    ]).then(function (m) {
      var A = m[1], D = m[2];
      var app = m[0].initializeApp(cfg, 'simp');
      var auth = A.getAuth(app);
      /* Some networks (campus proxies, antivirus HTTPS inspection) silently
         break the SDK's streaming Listen channel: the FIRST snapshot arrives
         but live pushes never do — "it only updates after a refresh". The
         auto-detect option makes the SDK probe the channel and fall back to
         long-polling, which those middleboxes pass through. */
      var fs;
      try {
        fs = D.initializeFirestore
          ? D.initializeFirestore(app, { experimentalAutoDetectLongPolling: true })
          : D.getFirestore(app);
      } catch (e) { fs = D.getFirestore(app); }
      var confRef = D.doc(fs, PATHS.config);
      var anonP = null, anonUser = null;
      function ensureAnon() {
        // Wait for the restored auth state before deciding — auth.currentUser
        // is null while Firebase is still restoring a previous session, and
        // signing in anonymously at that moment would mint a NEW uid (and a
        // duplicate roster doc) on every visit.
        // MEMOIZED: concurrent callers on one page load (the profile sync and
        // the approval watch fire together right after registration) must
        // share ONE sign-in — two concurrent signInAnonymously calls mint TWO
        // uids, landing the roster doc under one identity while the approval
        // watch listens to the other's doc, so the instructor's Approve never
        // reached the page until a refresh reunified them.
        // Another tab can sign out or switch users. A resolved promise must
        // never keep returning the previous student's uid after that change.
        if (anonUser && (!auth.currentUser || auth.currentUser.uid !== anonUser.uid)) { anonP = null; anonUser = null; }
        if (anonP) return anonP;
        anonP = new Promise(function (res, rej) {
          var un = A.onAuthStateChanged(auth, function (u) {
            un();
            if (u) { anonUser = u; res(u); }
            else A.signInAnonymously(auth).then(function (cred) { anonUser = cred.user; res(cred.user); },
              function (e) { anonP = null; rej(e); });   // allow a retry after a failure
          });
        });
        return anonP;
      }
      function approvalRef(row) {
        var identity = Approval.identity(row);
        if (!identity) return Promise.resolve(null);
        return emailKeyOf(identity).then(function (key) { return D.doc(fs, PATHS.approvals + '/' + key); });
      }
      function rowsOf(qs) {
        var rows = [];
        qs.forEach(function (d) { rows.push(d.data()); });
        return rows;
      }
      function readApproval(row, fromServer) {
        return approvalRef(row).then(function (ref) {
          if (!ref) return null;
          return (fromServer ? D.getDocFromServer(ref) : D.getDoc(ref)).then(function (s) {
            return s.exists() ? s.data() : null;
          });
        });
      }
      function setApproval(writer, ref, row, approved) {
        writer.set(ref, Object.assign(Approval.record(row, approved), { updatedAt: D.serverTimestamp() }));
      }
      function setRecoveryAccess(u, p) {
        return D.setDoc(D.doc(fs, PATHS.recoveryAccess + '/' + u.uid), {
          email: String(p.email || '').trim().toLowerCase(),
          studentId: String(p.studentId || '').trim().toLowerCase()
        });
      }
      function identityRef(p) {
        if (!Approval.identity(p)) return Promise.reject(new Error('A student ID and email are required.'));
        return Promise.all([emailKeyOf(p.email), emailKeyOf(p.studentId)]).then(function (keys) {
          return D.doc(fs, PATHS.identities + '/' + keys.join('_'));
        });
      }
      function sessionRef(u) { return D.doc(fs, PATHS.sessions + '/' + u.uid); }
      function studentContext(p, forceIdentity) {
        return ensureAnon().then(function (u) {
          return D.getDocFromServer(sessionRef(u)).then(function (s) {
            if (s.exists() && !forceIdentity) return { user: u, id: s.data().recordId, linked: true };
            p = p || getProfile();
            if (!Approval.identity(p)) return { user: u, id: u.uid };
            return setRecoveryAccess(u, p).then(function () { return identityRef(p); }).then(function (ref) {
              return D.getDocFromServer(ref);
            }).then(function (index) {
              if (!index.exists()) return { user: u, id: u.uid };
              var entry = index.data();
              if (!Approval.identity(entry) || Approval.identity(entry) !== Approval.identity(p) || entry.disabled) {
                throw new Error('This login has been replaced. Use your current registration details.');
              }
              return D.setDoc(sessionRef(u), { recordId: entry.recordId }).then(function () {
                return { user: u, id: entry.recordId, linked: true };
              });
            });
          });
        }).then(function (ctx) { ctx.ref = D.doc(fs, PATHS.students + '/' + ctx.id); return ctx; });
      }
      function indexRecord(p, id) {
        var entry = Approval.record(p, false);
        delete entry.approved;
        entry.recordId = id;
        return entry;
      }
      return {
        auth: auth,
        studentUid: function () { return ensureAnon().then(function (u) { return u.uid; }); },
        adminSignIn: function (email, pass) { return A.signInWithEmailAndPassword(auth, email, pass); },
        adminSignOut: function () { anonP = null; anonUser = null; return A.signOut(auth); },
        onAuth: function (cb) { return A.onAuthStateChanged(auth, cb); },
        watchConfig: function (cb) {
          return D.onSnapshot(confRef,
            function (snap) { cb(snap.exists() ? snap.data() : { sims: {} }); },
            function () { cb(null); });
        },
        saveConfig: function (c) { c.updated = new Date().toISOString(); return D.setDoc(confRef, c); },
        saveStudent: function (p, options) {
          options = options || {};
          return ensureAnon().then(function (u) {
            var doc = {};
            PROFILE_FIELDS.concat(['createdAt', 'updatedAt']).forEach(function (k) {
              if (p[k] != null && p[k] !== '') doc[k] = p[k];
            });
            return setRecoveryAccess(u, p).then(function () { return identityRef(p); }).then(function (inputRef) {
              return D.runTransaction(fs, function (tx) {
                return Promise.all([tx.get(sessionRef(u)), tx.get(inputRef)]).then(function (first) {
                  var bound = first[0].exists() && first[0].data().recordId;
                  var index = first[1].exists() ? first[1].data() : null;
                  var restoreExisting = options.restore || (!bound && index);
                  if (!bound && index && index.disabled) throw new Error('Use your current registration details.');
                  var id = bound || (index && index.recordId) || u.uid;
                  var ref = D.doc(fs, PATHS.students + '/' + id);
                  return tx.get(ref).then(function (snap) {
                    if (!snap.exists() && bound && options.restore) throw new Error('Registration was removed by the instructor.');
                    if (!snap.exists() && bound) {
                      // Never reuse a deleted record ID: other sessions may still
                      // point at it. Re-registration gets its own lifetime.
                      id = u.uid + '_' + crypto.randomUUID(); ref = D.doc(fs, PATHS.students + '/' + id);
                    }
                    var existing = snap.exists() ? snap.data() : null;
                    var saved = existing && restoreExisting ? existing : Object.assign({}, existing || {}, doc, { uid: id });
                    return Promise.all([identityRef(saved), existing ? identityRef(existing) : null]).then(function (refs) {
                      return Promise.all([tx.get(refs[0]), refs[1] ? tx.get(refs[1]) : null]).then(function (indices) {
                        var target = indices[0];
                        if (target.exists() && (target.data().recordId !== id || target.data().disabled)) {
                          throw new Error('Those details already belong to another registration. Log in with them instead.');
                        }
                        if (!existing || !restoreExisting) tx.set(ref, Object.assign({}, doc, { uid: id }), { merge: true });
                        if (!target.exists()) tx.set(refs[0], indexRecord(saved, id));
                        if (existing && indices[1].exists() && Approval.identity(existing) !== Approval.identity(saved)) {
                          tx.set(refs[1], Object.assign(indexRecord(existing, id), { disabled: true }));
                        }
                        if (!bound || bound !== id) tx.set(sessionRef(u), { recordId: id });
                        return saved;
                      });
                    });
                  });
                });
              });
            });
          });
        },
        /* Live roster (admin-only per the rules): cb(rows) now and on every
           change; cb(null) on a permission error. Returns unsubscribe.
           Belt & braces: where the streaming channel is dead (see the
           initializeFirestore note) a cheap count() poll every 10 s spots a
           new registration and refetches once — so a student appears within
           seconds of registering even without a working stream. */
        watchStudents: function (cb) {
          var col = D.collection(fs, PATHS.students);
          var approvalsCol = D.collection(fs, PATHS.approvals);
          var rows = null, approvals = null, stopped = false;
          function emit() { if (!stopped && rows && approvals) cb(Approval.decorate(rows, approvals)); }
          var lastN = -1;
          var fetchAll = function () {
            return Promise.all([D.getDocsFromServer(col), D.getDocsFromServer(approvalsCol)]).then(function (snaps) {
              lastN = snaps[0].size;
              rows = rowsOf(snaps[0]); approvals = rowsOf(snaps[1]);
              emit();
            });
          };
          var un = D.onSnapshot(col, function (qs) {
            lastN = qs.size;
            rows = rowsOf(qs); emit();
          }, function () { cb(null); });
          var unApprovals = D.onSnapshot(approvalsCol, function (qs) {
            approvals = rowsOf(qs); emit();
          }, function () { cb(null); });
          var tick = 0;
          var timer = ((D.getCountFromServer && D.getDocs) ? setInterval(function () {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            D.getCountFromServer(col).then(function (s) {
              if (s.data().count !== lastN || ++tick % 3 === 0) return fetchAll();
            }).catch(function () {});
          }, 10000) : null);
          return function () { stopped = true; un(); unApprovals(); if (timer) clearInterval(timer); };
        },
        /* Delete roster docs (admin-only per the rules — test registrations
           etc.). Takes the uids backing one displayed student row, so a
           re-registration's collapsed duplicates go too. */
        deleteStudents: function (uids) {
          // This Firebase app owns only platform registrations. Never call a
          // simulation adapter here: historical game records belong to the game.
          if (!Array.isArray(uids) || uids.some(function (uid) {
            return typeof uid !== 'string' || !uid || uid.indexOf('/') >= 0;
          })) return Promise.reject(new Error('Invalid registration selection. Refresh the roster.'));
          uids = Array.from(new Set(uids));
          return Promise.all(uids.map(function (uid) {
            var ref = D.doc(fs, PATHS.students + '/' + uid);
            var archiveRef = D.doc(fs, PATHS.deletedStudents + '/' + uid + '-' + crypto.randomUUID());
            return D.runTransaction(fs, function (tx) {
              return tx.get(ref).then(function (snap) {
                var data = snap.exists() ? snap.data() : {};
                var identities = Approval.identities(data);
                return Promise.all(identities.map(function (identity) {
                  return Promise.all([emailKeyOf(identity.email), approvalRef(identity), identityRef(identity)]);
                })).then(function (keys) {
                  return Promise.all(keys.map(function (key) {
                    return Promise.all([tx.get(D.doc(fs, PATHS.recovery + '/' + key[0])), tx.get(key[1]), tx.get(key[2])]);
                  })).then(function (copies) {
                    var records = copies.map(function (copy, i) {
                      var ownRecovery = copy[0].exists() && Approval.identity(copy[0].data()) === Approval.identity(identities[i]);
                      return { identity: identities[i], recovery: ownRecovery ? copy[0].data() : null,
                        approval: copy[1].exists() ? copy[1].data() : null,
                        index: copy[2].exists() ? copy[2].data() : null };
                    });
                    // Copy the exact registration before removing it. Both
                    // writes commit together: an unavailable backup aborts
                    // removal. Older games may not hold all of these fields.
                    if (snap.exists()) tx.set(archiveRef, {
                      schemaVersion: 1,
                      registration: data,
                      recovery: records[0] ? records[0].recovery : null,
                      approval: records[0] ? records[0].approval : null,
                      identities: records,
                      removedAt: D.serverTimestamp(),
                      removedBy: auth.currentUser && auth.currentUser.uid || null
                    });
                    tx.delete(ref);
                    tx.delete(D.doc(fs, PATHS.recoveryAccess + '/' + uid));
                    if (snap.exists()) tx.set(D.doc(fs, PATHS.retiredStudents + '/' + uid), { retired: true });
                    // Recovery is keyed by email, not student ID. A conflicting
                    // registration may own it; never erase that student's copy.
                    records.forEach(function (record, i) {
                      // A concurrent profile correction may have assigned this
                      // identity elsewhere; preserve that student's route/grant.
                      if (!record.index || record.index.recordId === uid) {
                        if (record.recovery) tx.delete(D.doc(fs, PATHS.recovery + '/' + keys[i][0]));
                        if (record.index) tx.delete(keys[i][2]);
                        setApproval(tx, keys[i][1], identities[i], false);
                      }
                    });
                  });
                });
              });
            }).then(function () { return { uid: uid }; }, function (error) {
              return { uid: uid, error: error };
            });
          })).then(function (results) {
            // Wait for EVERY transaction before reporting partial failure.
            // Otherwise a late success could remove a row after the UI retries.
            var deletedUids = results.filter(function (r) { return !r.error; }).map(function (r) { return r.uid; });
            var failed = results.filter(function (r) { return r.error; });
            if (failed.length) {
              var error = new Error(deletedUids.length + ' registration(s) removed; ' + failed.length +
                ' could not be removed. Remaining registrations are still listed. ' +
                (failed[0].error.message || String(failed[0].error)));
              error.deletedUids = deletedUids;
              error.failedUids = failed.map(function (r) { return r.uid; });
              throw error;
            }
            return { deletedUids: deletedUids };
          });
        },
        /* Mirror the student's play-once completion markers onto their own
           roster doc ({completed: {simKey: {ts, session}}}), so the admin
           roster can track who has answered which active simulation — and
           onto the e-mail recovery doc, so the markers survive a device
           switch (a replay can't be earned by changing browsers). */
        saveCompleted: function (m) {
          return studentContext().then(function (ctx) {
            var clean = {}, patch = {};
            Object.keys(m || {}).forEach(function (k) {
              /* src records WHO ESTABLISHED the completion, not who wrote it
                 last: an instructor's manual mark keeps `src:'manual'` when
                 this browser pushes it back, or the reconciliation would stop
                 recognising the override it is required never to undo.
                 Written on every push through a dotted path, which REPLACES
                 the whole nested entry — a deep merge would fuse {ts,session}
                 into a tombstone ({revoked:1,rts,ts,session}), leaving the row
                 reading as revoked forever even after a genuine retake. */
              var v = m[k] || {};
              clean[k] = { ts: Number(v.ts) || 0, session: v.session || null, src: v.src || 'client' };
              patch['completed.' + k] = clean[k];
            });
            if (!Object.keys(patch).length) return;
            var ref = ctx.ref;
            /* uid included in the fallback so the write also passes the CREATE
               rule when the profile sync hasn't made the doc yet. */
            // A completion arriving from an open game must not resurrect a
            // registration the administrator deleted.
            var main = D.updateDoc(ref, patch);
            var p = getProfile();
            if (!p || !p.email) return main;
            return main.then(function () {
              return emailKeyOf(p.email).then(function (key) {
                var rref = D.doc(fs, PATHS.recovery + '/' + key);
                return D.updateDoc(rref, patch).catch(function () {
                  return D.setDoc(rref, { completed: clean }, { merge: true });
                });
              }).catch(function () {});
            });
          });
        },
        /* E-mail recovery doc: the registration mirrored under a key derived
           from the e-mail, so a returning student on a NEW device can restore
           their details by typing just their e-mail. */
        saveRecovery: function (p) {
          return emailKeyOf(p.email).then(function (key) {
            return ensureAnon().then(function (u) {
              var doc = {};
              PROFILE_FIELDS.concat(['createdAt', 'updatedAt']).forEach(function (k) {
                if (p[k] != null && p[k] !== '') doc[k] = p[k];
              });
              return D.setDoc(D.doc(fs, PATHS.recovery + '/' + key), doc, { merge: true })
                .then(function () { return setRecoveryAccess(u, p); });
            });
          });
        },
        prepareRecovery: function (p) {
          return ensureAnon().then(function (u) { return setRecoveryAccess(u, p); });
        },
        /* One fresh read of the whole roster (admin-only per the rules). The
           reconciliation decides from THIS, never from the live-snapshot
           cache, whose streaming channel can be stale on the very networks
           the long-polling fallback exists for. */
        listStudents: function () {
          return Promise.all([D.getDocsFromServer(D.collection(fs, PATHS.students)),
            D.getDocsFromServer(D.collection(fs, PATHS.approvals))]).then(function (snaps) {
            return Approval.decorate(rowsOf(snaps[0]), rowsOf(snaps[1]));
          });
        },
        /* Admin-side backfill: one recovery copy per e-mail, with the same
           merged completion history as the roster. Only fill missing data:
           an existing recovery decision may be newer than this snapshot. */
        backfillRecovery: function (rows) {
          var C = window.SIMP_COMPLETIONS, fields = PROFILE_FIELDS.concat(['createdAt', 'updatedAt']);
          if (!C) return Promise.reject(new Error('Completion helpers are not loaded. Refresh the admin page.'));
          var groups = C.groupByStudent(rows), byEmail = new Map();
          rows = (rows || []).flatMap(function (r) {
            return Approval.identities(r).map(function (identity) { return Object.assign({}, r, identity); });
          });
          groups = C.groupByStudent(rows);
          (rows || []).forEach(function (r) {
            var email = String(r && r.email || '').trim().toLowerCase();
            if (!email) return;
            if (!byEmail.has(email)) byEmail.set(email, []);
            byEmail.get(email).push(r);
          });
          return Promise.all(Array.from(byEmail.values()).map(function (duplicates) {
            duplicates = duplicates.slice().sort(C.docNewer);
            var r = duplicates[0];
            // E-mail recovery cannot disambiguate different student IDs.
            if (duplicates.some(function (other) { return C.rowKey(other, groups) !== C.rowKey(r, groups); })) return false;
            return emailKeyOf(r.email).then(function (key) {
              var ref = D.doc(fs, PATHS.recovery + '/' + key);
              return D.runTransaction(fs, function (tx) {
                // This job may run well after the roster snapshot was taken.
                // Read its sources in the same transaction so deleting a row
                // cannot race a background job that recreates its recovery.
                var sourceRefs = duplicates.filter(function (row) { return !!row.uid; }).map(function (row) {
                  return D.doc(fs, PATHS.students + '/' + row.uid);
                });
                return Promise.all([tx.get(ref)].concat(sourceRefs.map(function (source) { return tx.get(source); }))).then(function (snaps) {
                  var snap = snaps[0], email = String(r.email || '').trim().toLowerCase();
                  var sources = snaps.slice(1).filter(function (source) { return source.exists(); }).flatMap(function (source) {
                    var row = source.data();
                    return Approval.identities(row).filter(function (identity) { return identity.email === email; })
                      .map(function (identity) { return Object.assign({}, row, identity); });
                  }).sort(C.docNewer);
                  if (!sources.length) return false;
                  var liveGroups = C.groupByStudent(sources), currentRow = sources[0];
                  if (sources.some(function (row) { return C.rowKey(row, liveGroups) !== C.rowKey(currentRow, liveGroups); })) return false;
                  var completed = liveGroups[C.rowKey(currentRow, liveGroups)].completed;
                  var current = snap.exists() ? snap.data() : {}, patch = {};
                  if (current.studentId && C.studentKey(current) !== C.studentKey(currentRow)) return false;
                  fields.forEach(function (k) {
                    if ((current[k] == null || current[k] === '') && currentRow[k] != null && currentRow[k] !== '') patch[k] = currentRow[k];
                  });
                  if (!snap.exists()) {
                    if (Object.keys(completed).length) patch.completed = completed;
                    tx.set(ref, patch);
                  } else {
                    Object.keys(completed).forEach(function (k) {
                      if (!Object.prototype.hasOwnProperty.call(current.completed || {}, k)) patch['completed.' + k] = completed[k];
                    });
                    if (Object.keys(patch).length) tx.update(ref, patch);
                  }
                  return true;
                });
              });
            });
          })).then(function (results) { return results.filter(Boolean).length; });
        },
        getRecovery: function (email, studentId) {
          if (!String(email || '').trim() || !String(studentId || '').trim()) return Promise.resolve(null);
          return emailKeyOf(email).then(function (key) {
            return ensureAnon().then(function (u) {
              // The supplied pair is checked by Firestore BEFORE the private
              // profile is returned, not merely compared after downloading it.
              return setRecoveryAccess(u, { email: email, studentId: studentId }).then(function () {
                return D.getDocFromServer(D.doc(fs, PATHS.recovery + '/' + key));
              });
            });
          }).then(function (snap) {
            if (!snap.exists()) return null;
            var recovered = snap.data();
            return studentContext({ email: email, studentId: studentId }, true).then(function (ctx) {
              return D.getDocFromServer(ctx.ref).then(function (record) {
                return record.exists() && (ctx.linked || Approval.identity(record.data()) === Approval.identity(recovered)) ? record.data() : recovered;
              });
            });
          }).catch(function (e) {
            if (e && (e.code === 'permission-denied' || e.code === 'not-found')) return null;
            throw e;
          });
        },
        /* Admin-only: stamp a VERIFIED completion onto roster docs — the
           "Verify from <simulation>" reconciliation (one per active
           simulation that keeps identifiable participant records), for
           students whose own browser never mirrored the marker (platform tab
           closed, direct URL, another browser). The student's page pulls it
           down live via its own-doc watch. */
        stampCompleted: function (rows, simKey, mark) {
          /* Dotted path REPLACES the nested entry. A deep merge would fuse the
             new mark into an existing tombstone ({revoked:1,rts}) and the row
             would still read as revoked. src records who stamped it ('verify'
             = a reconciliation from the simulation's own records — 'arena' in
             legacy rows, when Answer Arena was the only verifiable one —,
             'manual' = the instructor by hand) so a reconciliation can never
             undo a manual override. */
          var entry = { ts: Number(mark.ts) || 0, session: mark.session || null };
          if (mark.src) entry.src = mark.src;
          var patch = {};
          patch['completed.' + simKey] = entry;
          /* Takes [{uid, email}] like revokeCompletion — bare uid strings are
             still accepted (older callers), they just skip the replica. */
          var list = (rows || []).map(function (r) {
            return (typeof r === 'string') ? { uid: r } : (r || {});
          }).filter(function (r) { return r.uid; });
          var jobs = [];
          list.forEach(function (r) {
            jobs.push(D.updateDoc(D.doc(fs, PATHS.students + '/' + r.uid), patch)
              .catch(function () {
                var p = { completed: {} }; p.completed[simKey] = entry;
                return D.setDoc(D.doc(fs, PATHS.students + '/' + r.uid), p, { merge: true });
              }));
            /* The completion map is replicated on the e-mail RECOVERY doc —
               that is what a student restores when they log in on another
               device, and the new device's registration becomes their NEWEST
               roster doc. Without this, a verified ✓ vanished from the roster
               the moment the student logged in elsewhere: the replica never
               carried it, so there was nothing to restore and nothing to push
               onto the new doc. revokeCompletion has always written both, for
               the mirror-image reason. */
            if (r.email) {
              jobs.push(emailKeyOf(r.email).then(function (key) {
                var rref = D.doc(fs, PATHS.recovery + '/' + key);
                return D.updateDoc(rref, patch).catch(function () {
                  var p = { completed: {} }; p.completed[simKey] = entry;
                  return D.setDoc(rref, p, { merge: true });
                });
              }));
            }
          });
          return Promise.allSettled(jobs).then(function (rs) {
            var bad = rs.filter(function (x) { return x.status === 'rejected'; });
            if (bad.length === rs.length && rs.length) throw (bad[0].reason || new Error('stamp failed'));
            return { failed: bad.length };
          });
        },
        /* Admin-only: REVOKE a completion — the student no longer counts as
           having done it and may retake it. Writes a TOMBSTONE rather than
           deleting the field, because the student's own browser holds a
           play-once marker in localStorage: a bare delete cannot tell that
           browser to forget it (and it would be re-pushed on the next sync,
           resurrecting the ✓). The tombstone lives inside the existing
           `completed` map, so the deployed Firestore rules already allow it. */
        revokeCompletion: function (rows, simKey) {
          var tomb = { revoked: 1, rts: Date.now() };
          var patch = {};
          patch['completed.' + simKey] = tomb;
          var list = (rows || []).map(function (r) {
            return (typeof r === 'string') ? { uid: r } : (r || {});
          }).filter(function (r) { return r.uid; });
          /* The completion map is replicated on the e-mail RECOVERY doc too
             (that is what a student restores when they log in on another
             browser), so the tombstone must be written to BOTH — otherwise a
             revoked completion comes back the moment they log in elsewhere.
             allSettled: one failed row must not hide the rest. */
          var jobs = [];
          list.forEach(function (r) {
            jobs.push(D.updateDoc(D.doc(fs, PATHS.students + '/' + r.uid), patch));
            if (r.email) {
              jobs.push(emailKeyOf(r.email).then(function (key) {
                var rref = D.doc(fs, PATHS.recovery + '/' + key);
                return D.updateDoc(rref, patch).catch(function () {
                  var p = { completed: {} }; p.completed[simKey] = tomb;
                  return D.setDoc(rref, p, { merge: true });
                });
              }));
            }
          });
          return Promise.allSettled(jobs).then(function (rs) {
            var bad = rs.filter(function (x) { return x.status === 'rejected'; });
            if (bad.length === rs.length && rs.length) throw (bad[0].reason || new Error('revoke failed'));
            return { failed: bad.length };
          });
        },
        /* Patch fields on ONE roster doc (admin-only per the rules). Used to
           repair answers that were stored in the student's display language —
           see simulation/answers.js. Merge, so nothing else is touched. */
        editStudents: function (uids, input) {
          var patch = {};
          PROFILE_FIELDS.forEach(function (k) {
            patch[k] = String(input[k] == null ? '' : input[k]).trim();
            if (!patch[k]) throw new Error('Please complete ' + k + '.');
            if (window.SIMP_ANSWERS && window.SIMP_ANSWERS.sets[k] &&
                !window.SIMP_ANSWERS.isCanonical(k, patch[k])) throw new Error('Invalid ' + k + '.');
          });
          if (!Number.isInteger(Number(patch.workExperience)) || Number(patch.workExperience) < 0 || Number(patch.workExperience) > 50) throw new Error('Work experience must be a whole number between 0 and 50 years.');
          patch.updatedAt = new Date().toISOString();
          var refs = Array.from(new Set(uids || [])).map(function (uid) { return D.doc(fs, PATHS.students + '/' + uid); });
          if (!refs.length) return Promise.reject(new Error('No registration selected.'));
          return D.runTransaction(fs, function (tx) {
            return Promise.all(refs.map(function (ref) { return tx.get(ref); })).then(function (snaps) {
              var rows = snaps.map(function (s) {
                if (!s.exists()) throw new Error('Registration no longer exists. Refresh the roster.');
                return s.data();
              });
              var identitiesByKey = new Map();
              rows.flatMap(Approval.identities).forEach(function (identity) { identitiesByKey.set(Approval.identity(identity), identity); });
              var oldIdentities = Array.from(identitiesByKey.values()), allIdentities = oldIdentities.concat([patch]);
              return Promise.all([Promise.all(allIdentities.map(approvalRef)),
                Promise.all(allIdentities.map(function (r) { return emailKeyOf(r.email || ''); })),
                Promise.all(allIdentities.map(identityRef))]).then(function (keys) {
                var approvalRefs = keys[0], emails = keys[1], indices = keys[2], target = oldIdentities.length;
                return Promise.all([Promise.all(approvalRefs.map(function (ref) { return ref ? tx.get(ref) : null; })),
                  tx.get(indices[target])]).then(function (reads) {
                  var grants = reads[0], destination = reads[1];
                  if (destination.exists() && rows.every(function (r) { return r.uid !== destination.data().recordId; })) {
                    throw new Error('Those details belong to another student. No records were changed.');
                  }
                  // Existing target decisions (especially revocations) win. Otherwise carry
                  // the old identity's decision through this explicit instructor correction.
                  var approved = grants[target].exists()
                    ? Approval.decision(patch, grants[target].data())
                    : oldIdentities.every(function (r, i) { return grants[i] && grants[i].exists() && Approval.decision(r, grants[i].data()); });
                  var identities = [], completed = {};
                  function remember(p) {
                    var identity = { studentId: p.studentId || '', email: p.email || '' };
                    if (!identities.some(function (v) { return v.studentId === identity.studentId && v.email === identity.email; })) identities.push(identity);
                  }
                  rows.slice().sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); }).forEach(function (r) {
                    var c = r.completed || {};
                    Object.keys(c).forEach(function (k) { if (!(k in completed)) completed[k] = c[k]; });
                    ((c.__profileHistory || {}).identities || []).forEach(remember);
                    remember(r);
                  });
                  remember(patch);
                  var metadata = { metadata: true, identities: identities };
                  refs.forEach(function (ref) { tx.update(ref, Object.assign({}, patch, { approved: approved, loginIdentities: Approval.identities(patch), 'completed.__profileHistory': metadata })); });
                  completed.__profileHistory = metadata;
                  var recovery = Object.assign({}, patch, { completed: completed });
                  if (rows[0].createdAt) recovery.createdAt = rows[0].createdAt;
                  tx.set(D.doc(fs, PATHS.recovery + '/' + emails[target]), recovery, { merge: true });
                  new Set(emails.slice(0, target)).forEach(function (key) {
                    if (key !== emails[target]) tx.delete(D.doc(fs, PATHS.recovery + '/' + key));
                  });
                  var revoked = new Set();
                  oldIdentities.forEach(function (r, i) {
                    var identity = Approval.identity(r);
                    if (identity && identity !== Approval.identity(patch) && !revoked.has(identity)) {
                      setApproval(tx, approvalRefs[i], r, false); revoked.add(identity);
                      tx.set(indices[i], Object.assign(indexRecord(r, rows[0].uid), { disabled: true }));
                    }
                  });
                  tx.set(indices[target], indexRecord(patch, rows[0].uid));
                  setApproval(tx, approvalRefs[target], patch, approved);
                });
              });
            });
          }).then(function () { return patch; });
        },
        profileForLaunch: function () {
          var epoch = profileEpoch;
          return studentContext().then(function (ctx) {
            return D.getDocFromServer(ctx.ref).then(function (snap) { return { snap: snap, user: ctx.user }; });
          }).then(function (result) {
            var snap = result.snap;
            if (!snap.exists()) throw new Error('Your registration must be approved before playing.');
            var data = snap.data();
            return readApproval(data, true).then(function (approval) {
              if (epoch !== profileEpoch) throw new Error('Your sign-in changed. Please sign in again before playing.');
              if (!Approval.decision(data, approval)) throw new Error('Your registration must be approved before playing.');
              return applyProfile(Object.assign({}, data, { uid: result.user.uid }));
            });
          });
        },
        updateStudent: function (uid, patch) {
          return D.setDoc(D.doc(fs, PATHS.students + '/' + uid), patch || {}, { merge: true });
        },
        /* Approve / revoke a student (admin-only per the rules): only approved
           students can launch the active simulations — the owner's guard
           against class links being passed to students who are not in the
           room. Writes every uid behind one displayed roster row. */
        approveStudents: function (uids, approved) {
          // One transaction: no partial approvals, no recreated deleted rows,
          // and retries if a profile is edited while its identity is being read.
          var refs = Array.from(new Set(uids || [])).map(function (uid) { return D.doc(fs, PATHS.students + '/' + uid); });
          return D.runTransaction(fs, function (tx) {
            return Promise.all(refs.map(function (ref) { return tx.get(ref); })).then(function (snaps) {
              var rows = snaps.map(function (s) {
                if (!s.exists()) throw new Error('Registration no longer exists. Refresh the roster.');
                Approval.record(s.data(), approved); // validate before writing anything
                return s.data();
              });
              var identities = rows.flatMap(Approval.identities);
              return Promise.all(identities.map(approvalRef)).then(function (approvalRefs) {
                var written = new Set();
                rows.forEach(function (row, i) { tx.update(refs[i], { approved: !!approved }); });
                identities.forEach(function (row, i) {
                  var identity = Approval.identity(row);
                  if (!written.has(identity)) { setApproval(tx, approvalRefs[i], row, approved); written.add(identity); }
                });
              });
            });
          });
        },
        /* Watch THIS student's roster doc and durable identity approval. cb(approved,
           exists) now and on every CHANGE — the student page unlocks itself
           the moment the instructor approves. Belt & braces: alongside the
           snapshot listener, a cheap own-doc poll runs every 5 s while still
           unapproved, so the unlock lands within seconds even where the
           streaming channel is dead (see the initializeFirestore note). */
        watchApproval: function (cb) {
          return studentContext().then(function (ctx) {
            var ref = ctx.ref;
            var last, lastExists, data = null, grant = null, ready = false;
            var identity = '', generation = 0, closed = false, grantRef = null, unGrant = null;
            var emit = function () {
              if (closed) return;
              var exists = !!data, approved = ready && Approval.decision(data, grant);
              if (approved === last && exists === lastExists) return;
              last = approved; lastExists = exists;
              cb(approved, exists);
            };
            /* The roster doc is the VERIFIED record: pull centrally stamped
               completions down into this browser's play-once markers (so the
               cards read correctly wherever the student logs in) and honour
               revocations (so a completion the instructor removed unlocks the
               card for a retake). */
            var firstApplied = false;
            var apply = function (snap) {
              if (closed) return;
              data = snap.exists() ? snap.data() : null;
              if (data && data.updatedAt && (!getProfile() || data.updatedAt > (getProfile().updatedAt || ''))) {
                applyProfile(Object.assign({}, data, { uid: ctx.user.uid }));
                last = undefined;
              }
              if (data && applyRosterCompletions(data)) last = undefined;   // force a re-render
              var nextIdentity = Approval.identity(data);
              if (nextIdentity !== identity) {
                identity = nextIdentity;
                var version = ++generation;
                if (unGrant) unGrant();
                unGrant = null; grantRef = null; grant = null; ready = false;
                if (identity) approvalRef(data).then(function (r) {
                  if (closed || version !== generation) return;
                  grantRef = r;
                  unGrant = D.onSnapshot(r, function (s) {
                    if (closed || version !== generation) return;
                    grant = s.exists() ? s.data() : null; ready = true; emit();
                  }, function () { if (version === generation) { ready = false; emit(); } });
                }).catch(function () { if (version === generation) { ready = false; emit(); } });
              }
              emit();
              /* Only push local markers up AFTER the first roster snapshot has
                 been applied. Pushing at page load would race the download and
                 could re-assert a completion the instructor has just revoked
                 (the push is immediate; the snapshot is a round-trip away). */
              if (!firstApplied) { firstApplied = true; syncCompleted(); }
            };
            var recordId = ctx.id, recordVersion = 0, un = function () {};
            function watchRecord(id) {
              recordId = id; ref = D.doc(fs, PATHS.students + '/' + id);
              var version = ++recordVersion;
              un();
              un = D.onSnapshot(ref, function (snap) { if (version === recordVersion) apply(snap); },
                function () { if (version === recordVersion) { data = null; ready = false; emit(); } });
            }
            watchRecord(recordId);
            var unSession = D.onSnapshot(sessionRef(ctx.user), function (snap) {
              var id = snap.exists() ? snap.data().recordId : ctx.user.uid;
              if (!closed && id !== recordId) watchRecord(id);
            });
            /* Poll fallback for networks whose streaming channel is dead.
               Fast while the student is waiting to be approved, slow (and
               visible-tab only) afterwards — but NEVER stopped, because a
               completion can be verified or revoked at any time and must
               still reach this page. */
            var tick = 0;
            var timer = (D.getDoc ? setInterval(function () {
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
              tick++;
              if (last === true && (tick % 6)) return;   // approved → ~every 30 s
              D.getDocFromServer(sessionRef(ctx.user)).then(function (session) {
                if (closed) return;
                var id = session.exists() ? session.data().recordId : ctx.user.uid;
                if (id !== recordId) watchRecord(id);
                return D.getDocFromServer(ref);
              }).then(function (s) {
                if (!s || closed) return;
                apply(s);
                var version = generation, r = grantRef;
                if (r) return D.getDocFromServer(r).then(function (a) {
                  if (closed || version !== generation) return;
                  grant = a.exists() ? a.data() : null; ready = true; emit();
                });
              }).catch(function () {});
            }, 5000) : null);
            return function () { closed = true; generation++; recordVersion++; un(); unSession(); if (unGrant) unGrant(); if (timer) clearInterval(timer); };
          });
        }
      };
    });
    return fbP;
  }

  window.SimPlatform = {
    configured: CONFIGURED,
    catalog: catalog, sim: sim, validateCustomSimulation: validateCustomSimulation, setCustomSimulations: setCustomSimulations,
    getProfile: getProfile, saveProfile: saveProfile, clearProfile: clearProfile, syncProfile: syncProfile,
    logout: logout, completed: completed, syncCompleted: syncCompleted,
    recoverByEmail: recoverByEmail,
    watchConfig: watchConfig, saveConfig: saveConfig, draft: draft, clearDraft: clearDraft,
    buildLaunch: buildLaunch, launch: launch,
    firebase: fb,
    KEYS: { profile: LS_PROFILE, handoff: LS_HANDOFF, draft: LS_DRAFT, completed: LS_COMPLETED, adminCreds: 'simp:admin-creds' }
  };
})();
