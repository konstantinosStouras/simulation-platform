/* Validate the staged SSC registration integration with its real demo store
   and real Firestore rules. Requires the loopback Firestore emulator. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const app = resolve(__dirname, '../.integration-work/sustainable-supply-chains');
const storeSource = readFileSync(app + '/store.js', 'utf8');
const profile = { name:'Synthetic SSC Student', email:'ssc@example.test', studentId:'SSC-01', age:'25-34',
 gender:'Female', nationality:'Irish', country:'Ireland', levelOfStudy:'Postgraduate', workExperience:'3',
 occupation:'Student', industry:'Education', englishFluency:'Fluent' };
const handoff = { v:2, launchId:'synthetic-ssc-launch', uid:'platform-user-1', ts:Date.now(), sim:'ssc', profile };
const data = new Map();
function demo(h) {
 const context = { window:{ location:{search:''}, addEventListener(){}, simpReadHandoff:()=>h },
  localStorage:{ getItem:k=>data.get(k)||null, setItem:(k,v)=>data.set(k,String(v)), removeItem:k=>data.delete(k) },
  setInterval(){}, setTimeout, console };
 vm.runInNewContext(storeSource,context);
 return context.window.SSCStore;
}
const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8787';
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) throw Error('Loopback emulator required');
const project='demo-ssc-profile', root=`http://${host}/v1/projects/${project}/databases/(default)/documents`;
function token(uid,email) { const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 return enc({alg:'none',typ:'JWT'})+'.'+enc({iss:`https://securetoken.google.com/${project}`,aud:project,
 sub:uid,user_id:uid,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600,
 firebase:{sign_in_provider:email?'password':'anonymous',identities:{}},...(email?{email}:{})})+'.'; }
function fields(obj) { return Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,v===null?{nullValue:null}:
 Array.isArray(v)?{arrayValue:{values:v.map(x=>typeof x==='string'?{stringValue:x}:{mapValue:{fields:fields(x)}})}}:
 typeof v==='number'?{integerValue:String(v)}:typeof v==='object'?{mapValue:{fields:fields(v)}}:{stringValue:String(v)}])); }
async function request(status,path,method,payload,who) { const r=await fetch(root+path,{method,headers:{'Content-Type':'application/json',...(who?{Authorization:'Bearer '+who}:{})},
 ...(payload?{body:JSON.stringify({fields:fields(payload)})}:{})}); const result=await r.json();
 assert.equal(r.status,status,JSON.stringify(result)); return result; }
(async()=>{
 const first=demo(handoff), uid=await first.uid();
 const session=await first.createSession({code:'SSC-TEST',settings:{rounds:1}});
 await first.saveParticipant(session,null);
 await first.setFirm(session,'firm-a',{members:[{uid,name:profile.name}],memberUids:[uid]});
 await first.saveParticipant(session,'firm-a');
 const result={firmId:'firm-a',round:1,profit:42,produced:10,sold:{one:10}};
 await first.saveResolution(session,1,{results:{'firm-a':result},market:{round:1}});
 const pack=await first.fetchAll(session);
 assert.equal(pack.participants.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(pack.participants[0].platform)),profile);
 assert.equal(pack.participants[0].firmId,pack.results[0].firmId);
 assert.equal(pack.participants[0].uid,pack.firms[0].members[0].uid);
 assert.equal(pack.firms[0].platform,undefined,'private demographics never enter public firm doc');
 assert.equal(pack.firms[0].members[0].email,undefined);
 handoff.profile={...profile,name:'Later edited name'};
 await first.saveParticipant(session,'firm-a');
 assert.equal((await first.fetchAll(session)).participants[0].platform.name,profile.name,'snapshot remains immutable');
 const second=demo({...handoff,uid:'platform-user-2',profile:{...profile,email:'other@example.test',studentId:'SSC-02'}});
 assert.notEqual(await second.uid(),uid,'shared-browser next student gets a different identity');
 await second.saveParticipant(session,null);
 assert.equal((await second.fetchAll(session)).participants.length,2);
 assert.equal(await first.uid(),uid,'existing tab stays bound to original participant');
 await first.deleteSession(session);
 assert.equal((await first.fetchAll(session)).participants.length,0,'session deletion removes dependent registrations');

 const load=await fetch(`http://${host}/emulator/v1/projects/${project}:securityRules`,{method:'PUT',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:readFileSync(app+'/firestore.rules','utf8')}]}})});
 assert.equal(load.ok,true,await load.text());
 const reset=await fetch(`http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`,{method:'DELETE'});assert.equal(reset.ok,true);
 const student=token('student'),other=token('other'),admin=token('instructor','admin@admin.com');
 await request(200,'/sscSessions/test','PATCH',{code:'TEST',phase:'lobby'},admin);
 const registration={uid:'student',sessionId:'test',firmId:null,platform:profile,platformUid:'platform-1',launchId:'launch-1',source:'simulation-platform',registeredAt:Date.now()};
 await request(200,'/sscSessions/test/participants/student','PATCH',registration,student);
 await request(200,'/sscSessions/test/participants/student','GET',null,student);
 await request(200,'/sscSessions/test/participants/student','GET',null,admin);
 await request(403,'/sscSessions/test/participants/student','GET',null,other);
 await request(403,'/sscSessions/test/participants/student','GET',null,null);
 await request(403,'/sscSessions/test/participants','GET',null,student);
 await request(200,'/sscSessions/test/participants','GET',null,admin);
 await request(403,'/sscSessions/test/participants/other','PATCH',registration,student);
 await request(403,'/sscSessions/test/participants/student?updateMask.fieldPaths=platform','PATCH',{platform:{...profile,name:'Overwrite'}},student);
 await request(200,'/sscSessions/test/firms/team','PATCH',{memberUids:['student']},admin);
 await request(200,'/sscSessions/test/participants/student?updateMask.fieldPaths=firmId','PATCH',{firmId:'team'},student);
 await request(403,'/sscSessions/test/participants/other','PATCH',{...registration,uid:'other',firmId:'team'},other);
 await request(403,'/sscSessions/test/participants/student','DELETE',null,student);
 await request(200,'/sscSessions/test/participants/student','DELETE',null,admin);
 console.log('PASS: SSC full immutable profiles, team-result linkage, shared-browser identity separation, session cleanup, private profile reads and membership-enforced linking');
})().catch(error=>{console.error(error);process.exitCode=1;});
