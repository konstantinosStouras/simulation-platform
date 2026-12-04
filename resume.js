/* Authenticated resume for receiving simulations. No profile/token in URLs. */
(function(){'use strict';
 const pending=new Map();
 async function token(options){
  const h=window.simpReadHandoff&&window.simpReadHandoff(options.simulation);
  if(!h)return null;
  const session=String(options.session??h.session??'').trim();
  const key=options.project+'|'+options.simulation+'|'+session;
  if(pending.has(key))return pending.get(key);
  const work=(async()=>{
   const base='https://www.gstatic.com/firebasejs/10.12.2/';
   const [A,U]=await Promise.all([import(base+'firebase-app.js'),import(base+'firebase-auth.js')]);
   await import('/simulation/firebase-config.js');
   const config=window.SIMP_FIREBASE_CONFIG;
   if(config?.projectId!=='simulation-platform-233cf')throw Error('Return to the Simulation Platform and sign in again.');
   const app=A.getApps().find(a=>a.name==='simp')||A.initializeApp(config,'simp');const auth=U.getAuth(app);
   await auth.authStateReady();if(!auth.currentUser)throw Error('Sign into the Simulation Platform again before reopening this simulation.');
   const platformToken=await auth.currentUser.getIdToken();
   const r=await fetch('https://'+(options.region||'europe-west1')+'-'+options.project+'.cloudfunctions.net/resumePlatformParticipant',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{platformToken,simulation:options.simulation,session}}),signal:AbortSignal.timeout(60000)});
   const body=await r.json();if(!r.ok||body.error)throw Error(body.error?.message||'Your saved simulation could not be opened. Please retry.');
   const result=body.result||body.data;if(!result?.customToken)throw Error('The saved-participant service returned an invalid response.');const norm=x=>String(x||'').trim().toLowerCase();if(JSON.stringify(result.identity)!==JSON.stringify([norm(h.profile.email),norm(h.profile.studentId)]))throw Error('Your platform login changed. Return to the platform and launch again.');return result;
  })().catch(e=>{pending.delete(key);throw e;});pending.set(key,work);return work;
 }
 window.SimpResume=Object.freeze({token});
})();
