const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync(__dirname+'/../.integration-work/lab-problem-solving/data-store.js','utf8');
const profile={name:'Synthetic Private Profile',email:'private@example.test',studentId:'TEST-101',age:'25-34',gender:'Female',nationality:'Irish',country:'Ireland',levelOfStudy:'Postgraduate',workExperience:'0',occupation:'Student',industry:'Education',englishFluency:'Fluent',createdAt:'2026-12-03',updatedAt:'2026-12-03'};
let current={sim:'problem-solving',uid:'platform-u',session:null,launchId:'test-launch',profile},failPrivate=true,loseResponse=false;
const docs=new Map(),reads=[];
const ctx={window:{simpReadHandoff:()=>current},AbortSignal,URL,console,testUser:async()=>({uid:'u',getIdToken:async()=> 'test-token'}),fetch:async(url,options={})=>{
  const u=new URL(url);
  if(options.method==='POST'){
    assert(u.pathname.endsWith('/documents:commit'));
    const writes=JSON.parse(options.body).writes;
    assert(writes.every(w=>w.currentDocument.exists===false));
    if(failPrivate&&writes.some(w=>w.update.name.includes('/problemSolvingProfiles/')))return {ok:false,status:503};
    const records=writes.map(w=>[w.update.name.split('/').slice(-2).join('/'),{name:w.update.name,fields:w.update.fields,createTime:'2026-12-03'}]);
    if(records.some(([key])=>docs.has(key)))return {ok:false,status:409};
    records.forEach(([key,doc])=>docs.set(key,doc));
    if(loseResponse){loseResponse=false;throw Error('response lost');}
    return {ok:true,json:async()=>({commitTime:'2026-12-03'})};
  }
  const key=u.pathname.split('/').slice(-2).join('/');reads.push({key,headers:options.headers});
  return {ok:docs.has(key),json:async()=>docs.get(key)};
}};
vm.createContext(ctx);vm.runInContext(source.replace('const player=await user()','const player=await testUser()'),ctx);
const S=ctx.ProblemStore;
(async()=>{
 const body={submissionId:'synthetic-response-1234567890',analysisVersion:'evidence-2026-10-13',rule:'Increasing values',confidence:3,events:[{index:1,nums:[1,2,3],passes:true}]};
 await assert.rejects(()=>S.save(body),/Save could not be verified/);
 assert.equal(docs.size,0,'failed private save cannot leave orphan public gameplay');
 current={...current,profile:{...profile,email:'different@example.test'}};failPrivate=false;loseResponse=true;
 await S.save(body);assert.equal(docs.size,2,'retry reuses the same response and profile identifiers');
 const publicDoc=docs.get('problemSolvingResponses/'+body.submissionId);
 assert(!JSON.stringify(publicDoc).includes(profile.email));assert(!JSON.stringify(publicDoc).includes(profile.name));
 const privateDoc=docs.get('problemSolvingProfiles/'+body.submissionId),saved=JSON.parse(privateDoc.fields.profileJson.stringValue);
 for(const key of S.profileFields)assert.equal(saved[key],profile[key],'retry retains original launch profile '+key);
 assert(reads.filter(r=>r.key.startsWith('problemSolvingProfiles/')).every(r=>r.headers.Authorization==='Bearer test-token'));
 await S.save(body);assert.equal(docs.size,2,'repeated retry does not duplicate records');
 const row=S.rowFromDocument(publicDoc),enriched=S.withProfiles({headers:S.headers,rows:[row]}, {[body.submissionId]:saved});
 assert.equal(enriched.rows[0][enriched.headers.indexOf('platform_email')],profile.email);
 assert.deepEqual(Array.from(enriched.rows[0].slice(0,S.headers.length)),Array.from(row),'admin enrichment preserves all gameplay columns');
 assert.equal(S.headers.length,13,'public headers never gain private fields');
 console.log('PASS: private profile isolation, failed-save retry, original identity retention, idempotency, exact response/profile join and unchanged public gameplay data');
})().catch(e=>{console.error(e);process.exitCode=1;});
