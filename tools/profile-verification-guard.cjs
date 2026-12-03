const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx={window:{}};vm.createContext(ctx);vm.runInContext(fs.readFileSync(__dirname+'/../admin/verify.js','utf8'),ctx);
const V=ctx.window.SIMP_VERIFY;
const snap=rows=>({size:rows.length,forEach:cb=>rows.forEach((data,i)=>cb({id:String(i),data:()=>data}))});
function context(parts,sessions=[]){return {fs:{},D:{collection:(_,name)=>name,where:(...a)=>a,limit:n=>n,query:(...a)=>a,getDocs:async q=>snap(q==='sessions'?sessions:parts)}};}
(async()=>{
  const parts=Array.from({length:250},(_,i)=>({platform:{studentId:'Student'+i,email:'student'+i+'@example.test'},status:'done',sessionId:'class',updatedAt:500,createdAt:100}));
  let r=await V.portfoliofit(context(parts));
  assert.equal(Object.keys(r.doneById).length,250);assert.equal(Object.keys(r.doneByEmail).length,250);assert.equal(r.unidentifiedCompleted,0);
  r=await V.answerarena(context([{platform:{studentId:'P1',email:'p1@example.test'},completedSessions:{'0':200},updatedAt:999}], [{code:'CLASS'}]));
  assert.equal(r.doneById.p1.ts,200,'later participant edits must not replace completion time');
  assert.equal(r.doneById.p1.session,'CLASS');
  const runs=parts.map((p,i)=>({pid:'legacy'+i,event:'session_end',run_id:'r',participant_code:'P'+i,info:JSON.stringify({platform:p.platform,total_score:i}),t:300,sessionCode:'class'}));
  r=await V['search-v2'](context(runs));
  assert.equal(Object.keys(r.doneById).length,250);assert.equal(Object.keys(r.doneByEmail).length,250);
  assert.equal(r.doneByEmail['student249@example.test'].id,'student249');
  assert.equal(r.profileRecords.length,250);
  console.log('PASS: 750 full-profile verification records, Search email matching, and authoritative Arena completion timestamps');
})().catch(e=>{console.error(e);process.exitCode=1;});
