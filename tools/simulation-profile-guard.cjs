// Executes the real persistence and export functions with a synthetic store.
// Set SIM_INTEGRATION_ROOT to a checkout parent; defaults to staged fixes.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const root=process.env.SIM_INTEGRATION_ROOT||path.join(__dirname,'..','.integration-work');
const read=(repo,file)=>fs.readFileSync(path.join(root,repo,file),'utf8');
const pf=read('lab-portfoliofit','experiment.js'),arena=read('lab-answerarena','arena-app.js');
function section(source,start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a,`source section ${start}`);return source.slice(a,b);}
const keys=['name','email','studentId','age','gender','nationality','country','levelOfStudy','workExperience','occupation','industry','englishFluency','createdAt','updatedAt'];
const profile={name:'Synthetic Test',email:'synthetic@example.test',studentId:'TEST-101',age:'25-34',gender:'Female',nationality:'Irish',country:'Ireland',levelOfStudy:'Postgraduate',workExperience:'0',occupation:'Student',industry:'Education',englishFluency:'Fluent',createdAt:'2026-12-03T10:00:00Z',updatedAt:'2026-12-03T11:00:00Z'};
const clone=x=>JSON.parse(JSON.stringify(x));
const handoff=(changes={})=>({v:2,launchId:'launch-test',sim:'portfoliofit',uid:'platform-test',session:'CLASS',profile:clone(profile),...changes});
function shared(h){return {window:{simpReadHandoff:()=>h},crypto:webcrypto,TextEncoder,console,PREVIEW:false,isPreview:false,Date,localStorage:{getItem:()=>null}};}
function verifyProfile(p){for(const k of keys)assert.equal(p[k],profile[k],`retained ${k}`);assert.equal(p.source,'simulation-platform');}
async function pfContext(h=handoff(),fail=false){
  const writes=[],names=[];
  const A={getAuth:()=>({}),onAuthStateChanged:()=>{}};
  const F={getFirestore:()=>({}),doc:(_, ...args)=>args.join('/'),serverTimestamp:()=>123,setDoc:async(ref,data)=>{if(fail)throw Error('offline');writes.push({ref,data:clone(data)});}};
  const ctx=shared(h);Object.assign(ctx,{S:{user:{uid:'player'},sessionId:'CLASS',participant:{stats:{score:4}}},fb:{F,db:{}},renderTopbar:()=>{},onAuthChanged:()=>{},FIREBASE_CONFIG:{},FB_BASE:'',importRetry:async url=>url==='firebase-app.js'?{getApp:n=>{names.push(n);return{};}}:url==='firebase-auth.js'?A:F});
  vm.createContext(ctx);
  vm.runInContext(section(pf,'  var platformHandoff;','  var SIMP_ID_MAP')+section(pf,'  async function createParticipant()','  // ---- Phase: training')+section(pf,'  async function saveRegistration(','  // Load this anonymous')+section(pf,'  async function initFirebase()','  // Cloud Functions are optional'),ctx);
  return {ctx,writes,names};
}
async function arenaName(h){
  const store=read('lab-answerarena','arena-store.js');const names=[];
  const ctx=shared(h);ctx.window.SIMP_EXPECT='answerarena';ctx.window.ARENA_FIREBASE={};ctx.FB_BASE='';
  ctx.mods=[{getApp:n=>{names.push(n);return{};}},{getAuth:()=>({}),onAuthStateChanged:()=>{}},{getFirestore:()=>({})}];
  const src=section(store,'  function FirebaseBackend()','  // Pick the backend.').replaceAll("import(FB_BASE + 'firebase-app.js')",'Promise.resolve(mods[0])').replaceAll("import(FB_BASE + 'firebase-auth.js')",'Promise.resolve(mods[1])').replaceAll("import(FB_BASE + 'firebase-firestore.js')",'Promise.resolve(mods[2])');
  vm.createContext(ctx);vm.runInContext(src+'\nvar backend=new FirebaseBackend();',ctx);await ctx.backend.init();return names[0];
}
(async()=>{
  // Persist the full snapshot at join, independent of registration-enabled.
  let {ctx,writes}=await pfContext();await ctx.createParticipant();verifyProfile(writes[0].data.platform);assert.equal(writes[0].data.studentId,profile.studentId);
  ctx.S.participant.stats={score:4};await ctx.saveRegistration({custom:'kept'},false,false);verifyProfile(writes[1].data.platform);assert.equal(ctx.S.participant.stats.score,4);assert.equal(ctx.S.participant.registration.custom,'kept');
  ({ctx,writes}=await pfContext(handoff(),true));const before=clone(ctx.S.participant);await assert.rejects(()=>ctx.saveRegistration({custom:'failed'},false,false),/offline/);assert.deepEqual(clone(ctx.S.participant),before,'failed save cannot advance local registration state');await assert.rejects(()=>ctx.createParticipant(),/offline/);assert.equal(writes.length,0);
  const a=await pfContext();await a.ctx.initFirebase();const first=a.names[0];
  const repeat=await pfContext(handoff({launchId:'second-launch',profile:{...profile,email:' SYNTHETIC@example.test ',studentId:' test-101 '}}));await repeat.ctx.initFirebase();assert.equal(repeat.names[0],first,'repeat launch resumes the same student/session account');
  for(const changed of [{session:'OTHER'},{profile:{...profile,email:'other@example.test',studentId:'TEST-102'}}]){const next=await pfContext(handoff(changed));await next.ctx.initFirebase();assert.notEqual(next.names[0],first,'different session/person receives separate account');}
  const arenaFirst=await arenaName(handoff({sim:'answerarena'}));assert.equal(arenaFirst,await arenaName(handoff({sim:'answerarena',launchId:'second-launch'})));assert.notEqual(arenaFirst,await arenaName(handoff({sim:'answerarena',session:'OTHER'})));
  // Concurrent synthetic intakes retain all fields even with an empty form.
  for(let i=0;i<100;i++){
    const h=handoff({sim:'answerarena',profile:{...profile,studentId:'TEST-'+i,email:'test'+i+'@example.test'}}),saved=[];
    const c=shared(h);Object.assign(c,{S:{},Store:{currentUser:()=>({uid:'u'+i}),setParticipant:async(uid,data)=>saved.push(clone(data))},assignCondition:()=>({}),curSid:()=> 'CLASS',nowStamp:()=>123,topbar:()=>{},startTraining:()=>{},setScreen:()=>{},overlayWrap:x=>x,card:()=>({}),el:()=>({})});
    vm.createContext(c);vm.runInContext(section(arena,'  var platformHandoff;','  var SIMP_ID_MAP')+section(arena,'  function finishRegister(','  function authError('),c);
    c.finishRegister({},[],null,false);for(let n=0;n<5;n++)await Promise.resolve();
    assert.equal(saved.length,1);assert.equal(saved[0].platform.studentId,'TEST-'+i);for(const k of keys)assert.equal(saved[0].platform[k],h.profile[k]);
  }
  // Execute each export's row builder, preserving gameplay and all profile fields.
  const admin=read('lab-portfoliofit','admin.js');const c={gatherExport:async()=>({partInfo:[{platform:profile,stats:{totalNet:77}}],survey:[],play:[],calc:[],notes:[],rounds:[],events:[]}),effRegQs:()=>[],effSurveyQs:()=>[],whoOf:()=> 'test',sidOf:()=>profile.studentId,fmtTs:()=>''};vm.createContext(c);vm.runInContext(section(admin,'  async function buildSheetMap(','  // Build & download'),c);const sheets=await c.buildSheetMap([],[],[]);for(const k of keys)assert.equal(sheets.Participants[0]['platform_'+k],profile[k]);assert.equal(sheets.Participants[0]['Final Net Value'],77);
  const ac={p:{platform:profile,registration:{}},base:{score:77},orderedAnswers:()=>({}),activeQuestions:()=>[],pRows:[]};vm.createContext(ac);const aas=read('lab-answerarena','admin.js');vm.runInContext(section(aas,'          var prow =','          chain = chain.then'),ac);for(const k of keys)assert.equal(ac.pRows[0]['platform_'+k],profile[k]);assert.equal(ac.pRows[0].score,77);
  for(const repo of ['lab-portfoliofit','lab-answerarena']){const html=read(repo,'index.html'),app=repo==='lab-portfoliofit'?'experiment.js':'arena-store.js';const helper=html.indexOf('src="/simulation/prefill.js'),consumer=html.indexOf('src="'+app);assert(helper>=0&&consumer>helper,'handoff helper must load before consuming app');}
  console.log('PASS: full join/intake persistence, failed-save isolation, 100 synthetic Arena profiles, repeat-launch identity, cross-person/session isolation, and both export row builders');
})().catch(e=>{console.error(e);process.exitCode=1;});
