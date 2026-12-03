/* Synthetic-only Idea Search Lab live check. Imported by the Search smoke test
   so both games use ONE actual platform registration/browser context.
   node tools/live-idea-smoke.mjs --manifest prints seed data; never writes it.
   The caller must wait for publication before calling runIdeaSmoke(). */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {writeFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
const profileFields=['name','email','studentId','age','gender','nationality','country','levelOfStudy','workExperience','occupation','industry','englishFluency','createdAt','updatedAt'];
const validTag=x=>/^SIMPQA[A-Z0-9]{6,34}$/.test(x||'');

export function ideaManifest(tag=process.env.LIVE_IDEA_SESSION||'SIMPQA20261203R1IDEA') {
  assert(validTag(tag),'A unique SIMPQA synthetic session ID is required');
  return {tag,records:[{project:'ideasearchlab',path:'sessions/'+tag,data:{
    code:tag,name:'Synthetic platform integration QA '+tag,
    instructorId:process.env.LIVE_IDEA_INSTRUCTOR_UID||'synthetic-platform-qa',
    instructorName:'Synthetic integration QA',status:'waiting',joinCount:0,syntheticTest:true,
    phaseConfig:{individualPhaseActive:true,groupPhaseActive:false,phaseOrder:'individual_first',groupSize:1,maxIdeasIndividual:3,ideasCarriedToGroup:1,individualGenerationDuration:null,individualSelectionDuration:null,groupIdeationDuration:null,groupVotingDuration:null},
    aiConfig:{individualAI:false,groupAI:false},
    registrationConfig:{fields:[{id:'ucdStudentId',label:'Student ID',type:'text',required:true}],consents:[]},
    surveyConfig:{questions:[]}
  }}]};
}
const decode=v=>'stringValue'in v?v.stringValue:'booleanValue'in v?v.booleanValue:'integerValue'in v?Number(v.integerValue):'doubleValue'in v?v.doubleValue:'timestampValue'in v?v.timestampValue:'arrayValue'in v?(v.arrayValue.values||[]).map(decode):'mapValue'in v?Object.fromEntries(Object.entries(v.mapValue.fields||{}).map(([k,x])=>[k,decode(x)])):null;
async function adminReader(){
  const cli=process.env.FIREBASE_TOOLS_DIR||join(process.env.APPDATA||'','npm/node_modules/firebase-tools');
  const auth=require(join(cli,'lib/auth.js')),account=auth.getGlobalDefaultAccount();
  assert(account,'Firebase CLI sign-in is required for verification');
  const token=await auth.getAccessToken(account.tokens.refresh_token,['https://www.googleapis.com/auth/cloud-platform']);
  return async path=>{
    const r=await fetch('https://firestore.googleapis.com/v1/projects/ideasearchlab/databases/(default)/documents/'+path,{headers:{Authorization:'Bearer '+token.access_token}});
    assert(r.ok,'Admin verification failed: '+r.status);
    const data=await r.json();
    return (data.documents||[]).map(d=>({id:d.name.split('/').pop(),...Object.fromEntries(Object.entries(d.fields||{}).map(([k,v])=>[k,decode(v)]))}));
  };
}
async function poll(fn,description){
  const deadline=Date.now()+60000;
  do{const result=await fn();if(result)return result;await new Promise(r=>setTimeout(r,500));}while(Date.now()<deadline);
  throw Error('Timed out: '+description);
}

export async function runIdeaSmoke({context,platform,launchProfile,platformUid,sessionId=process.env.LIVE_IDEA_SESSION,output='.integration-work/live-checks'}){
  assert(validTag(sessionId),'Only a synthetic SIMPQA session may be used');
  assert(validTag(launchProfile?.studentId)&&String(launchProfile?.email).endsWith('@example.test'),'Only the synthetic platform profile may be used');
  for(const field of profileFields)assert.notEqual(launchProfile[field],undefined,'Missing authoritative field '+field);
  const read=await adminReader(),receipt={sessionId,platformUid,startedAt:new Date().toISOString(),checks:[]};
  const check=(ok,message)=>{assert(ok,message);receipt.checks.push(message);};
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    check(await platform.evaluate(()=>localStorage.getItem('simp:profile-uid:v1'))===platformUid,'same platform registration UID used for both simulations');
    const launch=await platform.evaluate(sid=>SimPlatform.launch('ideasearchlab',sid),sessionId);
    check(launch.includes('simpLaunch='),'isolated platform launch token used');
    await page.goto(new URL(launch,'https://www.stouras.com').href,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'I agree and continue',exact:true}).click({timeout:90000});
    await page.getByRole('button',{name:'Skip tour',exact:true}).click({timeout:30000});
    await page.waitForURL(new RegExp('/session/'+sessionId+'/individual(?:[?#]|$)'),{timeout:120000});
    check(true,'short registration was saved automatically without re-entry');
    const participants=await poll(async()=>{const p=await read('sessions/'+sessionId+'/participants');return p.some(x=>x.platform?.uid===platformUid)?p:null;},'saved platform registration');
    const matched=participants.filter(p=>p.platform?.uid===platformUid);
    check(matched.length===1,'exactly one Idea participant matches the platform UID');
    const participant=matched[0];receipt.participantId=participant.id;
    for(const field of profileFields)check(participant.platform[field]===launchProfile[field],'saved full profile: '+field);
    check(participant.platform.silentRegistration===true,'registration was silent');
    check(participant.platform.session===sessionId,'profile contains the chosen session');
    check(participant.demographics.ucdStudentId===launchProfile.studentId,'short simulation form contains the correct student ID');
    const start=page.getByRole('button',{name:'Start',exact:true});if(await start.isVisible())await start.click();
    const title='Synthetic QA idea '+sessionId,description='Synthetic integration check: one platform registration must remain matched to this saved idea.';
    await page.getByPlaceholder('Idea title',{exact:true}).fill(title,{timeout:30000});
    await page.getByPlaceholder('Description (Enter to add, Shift+Enter for a new line)',{exact:true}).fill(description);
    await page.getByRole('button',{name:'+ Add Idea',exact:true}).click();
    const idea=await poll(async()=>{const ideas=await read('sessions/'+sessionId+'/ideas');return ideas.find(i=>i.authorId===participant.id&&i.title===title&&i.description===description);},'saved gameplay joined to participant');
    check(idea.phase==='individual','actual individual-phase gameplay saved');
    check(idea.authorId===participant.id,'gameplay author matches full-profile participant');
    receipt.ideaId=idea.id;receipt.idea=idea;
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByText(title,{exact:true}).waitFor({timeout:60000});
    const after=await read('sessions/'+sessionId+'/participants');
    check(after.length===participants.length&&after.some(p=>p.id===participant.id),'reload preserves participant identity and creates no duplicate');
    receipt.participant=after.find(p=>p.id===participant.id);
    for(const field of profileFields)check(receipt.participant.platform[field]===launchProfile[field],'profile preserved after gameplay/reload: '+field);
    check(errors.length===0,'no browser exceptions: '+errors.join('; '));
    receipt.cleanup={session:'sessions/'+sessionId,subcollections:['participants','participantPublic','ideas','groups'],authUser:participant.id};
    receipt.passed=true;receipt.finishedAt=new Date().toISOString();
    console.log('LIVE IDEA SMOKE PASSED: '+receipt.checks.length+' checks; same platform UID; '+sessionId);
    return receipt;
  }catch(error){receipt.error=String(error.stack||error);throw error;}
  finally{await mkdir(resolve(output),{recursive:true});await writeFile(resolve(output,sessionId+'.json'),JSON.stringify(receipt,null,2));await page.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  assert(!process.argv.includes('--run'),'Run through the Search smoke hook so the registration/browser context is shared');
  console.log(JSON.stringify(ideaManifest(),null,2));
}
