/* Local browser regression fixture. Requires Auth + Firestore emulators.
   No production data or credentials. Start with node tools/approval-browser-server.cjs.
   Student: http://127.0.0.1:4175/simulation/ (ID TEST123, returning@example.test)
   Instructor: http://localhost:4175/simulation/admin/ (admin@admin.com, test-only-approval)
   Different hostnames isolate the instructor and student's browser sessions. */
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { resolve, extname, sep } = require('node:path');
const { createHash } = require('node:crypto');
const Approval = require('../approvals.js');
const Answers = require('../answers.js');
const project = 'demo-simulation-approval', root = resolve(__dirname, '..');
const firestorePort = Number(process.env.SIM_TEST_FIRESTORE_PORT || 8787), authPort = Number(process.env.SIM_TEST_AUTH_PORT || 9099), httpPort = Number(process.env.SIM_TEST_HTTP_PORT || 4175);
const db = `http://127.0.0.1:${firestorePort}/v1/projects/${project}/databases/(default)/documents`;
function fields(data) {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } :
    typeof v === 'object' ? { mapValue: { fields: fields(v) } } : { stringValue: String(v) }]));
}
async function seed(path, data) {
  const res = await fetch(db + '/' + path, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields(data) }) });
  if (!res.ok) throw Error('Fixture seed failed: ' + res.status);
}
(async () => {
  const p = { name: 'Returning Student', email: 'returning@example.test', studentId: 'TEST123', workExperience: '0', createdAt: '2026-01-01', updatedAt: '2026-01-01' };
  for (const [k, values] of Object.entries(Answers.sets)) p[k] = values[0];
  const hash = value => createHash('sha256').update(value).digest('hex');
  await seed('simPlatformRecovery/' + hash(p.email), p);
  await seed('simPlatformStudents/legacy-browser', { ...p, uid: 'legacy-browser', approved: true });
  await seed('simPlatformStudentIdentities/' + [p.email, p.studentId.toLowerCase()].map(hash).join('_'), { email: p.email, studentId: p.studentId.toLowerCase(), recordId: 'legacy-browser' });
  await seed('simPlatformStudentSessions/legacy-browser', { recordId: 'legacy-browser' });
  await seed('simPlatformApprovals/' + hash(Approval.identity(p)), Approval.record(p, true));
  await seed('simPlatform/config', { sims: { 'search-v2': { active: true, sessionId: 'TEST' } } });
  const signup = await fetch(`http://127.0.0.1:${authPort}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@admin.com', password: 'test-only-approval', returnSecureToken: true })
  });
  const result = await signup.json();
  if (!signup.ok && result.error?.message !== 'EMAIL_EXISTS') throw Error('Fixture admin seed failed');
  createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/lab/search-v2/') {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>Synthetic handoff fixture</title><script>window.SIMP_EXPECT="search-v2"</script><script src="/simulation/prefill.js"></script><pre id="profile"></pre><button id="complete" onclick="window.simpMarkCompleted()">Complete synthetic simulation</button><script>document.getElementById("profile").textContent=JSON.stringify(window.SIMP_HANDOFF)</script>');
        return;
      }
      if (url.pathname === '/lab/answerarena/arena-config.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(''); return; }
      if (!url.pathname.startsWith('/simulation/')) { res.writeHead(404); res.end(); return; }
      const relative = decodeURIComponent(url.pathname.slice('/simulation/'.length));
      const path = resolve(root, relative + (relative.endsWith('/') || !relative ? 'index.html' : ''));
      if (!path.startsWith(root + sep)) { res.writeHead(403); res.end(); return; }
      let body = await readFile(path, 'utf8');
      if (relative === 'firebase-config.js') body = `window.SIMP_FIREBASE_CONFIG={apiKey:'test',projectId:'${project}',authDomain:'localhost',appId:'test'};window.SIMP_ADMIN_EMAILS=['admin@admin.com'];`;
      if (relative === 'platform.js') body = body
        .replace('var auth = A.getAuth(app);', `var auth = A.getAuth(app); A.connectAuthEmulator(auth, 'http://127.0.0.1:${authPort}', {disableWarnings:true});`)
        .replace('var confRef = D.doc(fs, PATHS.config);', `D.connectFirestoreEmulator(fs, '127.0.0.1', ${firestorePort}); var confRef = D.doc(fs, PATHS.config);`);
      res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' })[extname(path)] || 'text/plain');
      res.setHeader('Cache-Control', 'no-store'); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  }).listen(httpPort, '127.0.0.1', () => console.log(`Approval fixture ready at http://127.0.0.1:${httpPort}/simulation/`));
})().catch(e => { console.error(e); process.exitCode = 1; });
