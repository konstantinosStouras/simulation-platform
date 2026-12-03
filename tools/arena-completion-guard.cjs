// Execute production save functions with deliberate failures and retries.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=process.env.SIM_INTEGRATION_ROOT||path.join(__dirname,'..','.integration-work');
const source=fs.readFileSync(path.join(root,'lab-answerarena','arena-app.js'),'utf8').replace(/\r\n/g,'\n');
const store=fs.readFileSync(path.join(root,'lab-answerarena','arena-store.js'),'utf8').replace(/\r\n/g,'\n');
const part=(s,a,b)=>{const x=s.indexOf(a),y=s.indexOf(b,x);assert(x>=0&&y>x);return s.slice(x,y);};
const copy=x=>JSON.parse(JSON.stringify(x));
function node(tag,attrs={},children=[]){return {tag,...attrs,children,disabled:false,appendChild(x){this.children.push(x);}};}
(async()=>{
  let mode='survey',surveyCalls=0,completeCalls=0,thanks=0;
  const c={S:{user:{uid:'player'},p:{status:'survey',completedSessions:{old:3}}},cfg:{surveyQuestions:[]},Store:{saveSurvey:async()=>{surveyCalls++;if(mode==='survey')throw Error('offline');},setParticipant:async()=>{completeCalls++;if(mode==='completion')throw Error('offline');}},el:node,buildField:()=>{},persist:()=>{},curSid:()=> 'class',nowStamp:()=>123,overlayWrap:x=>x,card:(title,children)=>({children}),t:(k,d)=>d,setScreen:x=>c.screen=x,showThankYou:()=>{thanks++;},Date};
  vm.createContext(c);vm.runInContext(part(source,'  function showSurvey()','  /* ========================== THANK YOU')+part(source,'  async function markCompleted()','  // Best-effort save'),c);
  c.showSurvey();const form=c.screen.children[1],button=form.children[1].children[0],err=form.children[0];
  await button.on.click();assert.equal(thanks,0);assert.equal(completeCalls,0);assert.equal(button.disabled,false);assert(err.textContent.includes('could not be saved'));
  mode='completion';await button.on.click();assert.equal(thanks,0);assert.equal(c.S.p.status,'survey');assert.equal(c.S.p.completedSessions.class,undefined);
  mode='ok';await button.on.click();assert.equal(thanks,1);assert.equal(c.S.p.completedSessions.class,123);assert.equal(c.S.p.completedSessions.old,3);assert.equal(surveyCalls,3);assert.equal(completeCalls,2);
  await button.on.click();assert.equal(thanks,1,'double submit cannot save twice');
  let fail='response';const responses=[];const key=()=>{};
  const a={submitted:false,pendingResponse:null,S:{user:{uid:'player'},p:{idx:0},idx:0,spent:0,shownAt:0,condition:null,draft:{choice:'left'}},comp:{getData:()=>({complete:true,choice:'left',prefValue:-1})},document:{onkeydown:key},draftTimer:null,task:{id:'q1',costA:2,costB:3},leftId:'o1',rightId:'o2',costOf:()=>2,updateCostMeter:()=>{},curSid:()=> 'class',modelPref:x=>x,nowStamp:()=>123,nextBtn:{},proceedBtn:{},hint:{},Store:{addResponse:async(uid,r)=>{responses.push(copy(r));if(fail==='response')throw Error('offline');},setParticipant:async()=>{if(fail==='progress')throw Error('offline');}},Date,clearTimeout};
  vm.createContext(a);vm.runInContext(part(source,'    async function commitCurrent()','    async function next()'),a);
  assert.equal(await a.commitCurrent(),false);assert.equal(a.S.idx,0);assert.equal(a.S.spent,0);assert.equal(a.document.onkeydown,key);assert.equal(a.submitted,false);
  fail='progress';assert.equal(await a.commitCurrent(),false);assert.equal(a.S.idx,0);assert.equal(a.S.spent,0);
  fail='ok';assert.equal(await a.commitCurrent(),true);assert.equal(a.S.idx,1);assert.equal(a.S.spent,2);assert.equal(a.S.draft,null);assert.deepEqual(responses[0],responses[2],'retry uses same response identity and data');assert.equal(await a.commitCurrent(),false);
  // Both persistence implementations overwrite the stable response key on retry.
  const methods=[part(store,'    this.addResponse = function (u, resp)','    this.listResponses'),part(store,'    this.addResponse = async function (u, resp)','    this.listResponses')];
  const data={participants:{}};const local={db:()=>data,write:()=>{}};vm.createContext(local);vm.runInContext(methods[0],local);await local.addResponse('p',{responseId:'class-0',choice:'left'});await local.addResponse('p',{responseId:'class-0',choice:'left'});assert.equal(data.participants.p.responses.length,1);
  let writeCalls=0;const saved=new Map(),api={serverTimestamp:()=>123,doc:(db,...p)=>p.join('/'),getDoc:async ref=>({exists:()=>saved.has(ref),data:()=>saved.get(ref)}),setDoc:async(ref,d)=>{writeCalls++;if(saved.has(ref))throw Error('immutable');saved.set(ref,d);throw Error('lost acknowledgement');},addDoc:()=>{throw Error('random duplicate key');}};const remote={F:()=>api,D:()=>({})};vm.createContext(remote);vm.runInContext(methods[1],remote);await remote.addResponse('p',{responseId:'class-0',choice:'left'});await remote.addResponse('p',{responseId:'class-0',choice:'left'});assert.equal(saved.size,1);assert.equal(writeCalls,1);await assert.rejects(()=>remote.addResponse('p',{responseId:'class-0',choice:'right'}),/different answer/);
  assert(!part(source,'  function showThankYou()','  // Shown when').includes('markCompleted()'),'render must not race completion writes');
  assert(!part(store,'    this.saveSurvey = function (u, sid, answers) {\n      sid =','    this.getSurvey =').includes("status: 'done'"),'survey cannot mark complete independently');
  console.log('PASS: Arena response/survey/completion failures, preserved retry data, double-submit guard, stable response upsert, and completion only after saved results');
})().catch(e=>{console.error(e);process.exitCode=1;});
