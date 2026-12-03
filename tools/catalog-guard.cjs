/* Custom catalog validation and real launch transport; no network. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const data = new Map();
const storage = {getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k),key:i=>[...data.keys()][i],get length(){return data.size;}};
const origin = 'https://www.stouras.com';
const context = {window:{SIMP_CATALOG:[{key:'existing',title:'Existing',path:'/existing/',session:'none'}]},
  localStorage:storage,location:new URL(origin+'/simulation/'),URL,crypto:webcrypto,Uint8Array,console,
  fetch:async()=>({ok:true,json:async()=>({sims:{}})})};
vm.runInNewContext(fs.readFileSync(__dirname+'/../platform.js','utf8'),context);
const P=context.window.SimPlatform;
const input={key:'future-game',title:'Future Game',appUrl:'/future/?code=OLD&mode=study#play',adminUrl:'/future/admin/',integration:'profile',session:'auto',sessionParam:'code'};
const profile={name:'Synthetic Future Student',email:'future@example.test',studentId:'FUTURE001',futureField:{region:'test'}};
storage.setItem('simp:profile:v1',JSON.stringify(profile));storage.setItem('simp:profile-uid:v1','future-uid');
(async()=>{
  for(const url of ['javascript:alert(1)','data:text/html,test','//evil.test/','/\\evil.test/','https://user:pass@evil.test/','http://evil.test/','relative/path','/hello world']){
    assert.throws(()=>P.validateCustomSimulation({...input,appUrl:url}),url);
  }
  for(const key of ['existing','__proto__','constructor','prototype','bad key','X','A-game','x'.repeat(49)]){
    assert.throws(()=>P.validateCustomSimulation({...input,key}),key);
  }
  assert.throws(()=>P.validateCustomSimulation({...input,adminUrl:'javascript:alert(1)'}));
  assert.throws(()=>P.validateCustomSimulation({...input,appUrl:'https://external.test/',integration:'profile'}));
  assert.throws(()=>P.validateCustomSimulation({...input,sessionParam:'simpLaunch'}));
  assert.throws(()=>P.setCustomSimulations([input,input]));
  assert.equal(P.catalog().length,1,'failed validation does not partially update catalog');
  P.setCustomSimulations([input]);
  assert.equal(P.catalog().length,2);
  const href=P.launch('future-game','CLASS 1'),url=new URL(href,origin);
  assert.equal(url.pathname,'/future/');assert.equal(url.hash,'#play');
  assert.deepEqual(url.searchParams.getAll('code'),['CLASS 1']);
  assert.equal(url.searchParams.get('mode'),'study');assert.ok(url.searchParams.get('simpLaunch'));
  assert.ok(!href.includes(profile.email)&&!href.includes(profile.name),'PII is not embedded in launch URL');
  const handoff=JSON.parse(storage.getItem('simp:launch:v1:'+url.searchParams.get('simpLaunch')));
  assert.deepEqual(handoff.profile,profile,'future registration fields travel unchanged');
  const custom=P.validateCustomSimulation({...input,key:'external-game',appUrl:'https://external.test/?code=old#start',integration:'launch-only'});
  P.setCustomSimulations([input,custom]);
  const ext=new URL(P.launch('external-game','NEW'));
  assert.equal(ext.origin,'https://external.test');assert.equal(ext.hash,'#start');
  assert.equal(ext.searchParams.get('code'),'NEW');assert.equal(ext.searchParams.has('simpLaunch'),false);
  await P.saveConfig({v:1,sims:{'future-game':{active:true,sessionId:'CLASS'}},customSimulations:[input]});
  const saved=P.draft();assert.equal(saved.customSimulations[0].key,'future-game');
  P.setCustomSimulations([]);
  let observed;P.watchConfig(c=>observed=c);
  assert.equal(observed.source,'draft');assert.equal(P.sim('future-game').title,'Future Game');
  assert.equal(observed.sims['future-game'].sessionId,'CLASS');
  saved.customSimulations.push({...input,key:'unsafe',appUrl:'javascript:alert(1)'});
  storage.setItem(P.KEYS.draft,JSON.stringify(saved));P.watchConfig(c=>observed=c);
  assert.equal(observed.catalogErrors.length,1);assert.equal(P.sim('unsafe'),null);
  assert.ok(P.sim('existing'),'built-ins survive malformed additions');
  await assert.rejects(P.saveConfig({...saved,customSimulations:[input,input]}));
  await P.saveConfig({sims:{},customSimulations:[]});P.watchConfig(c=>observed=c);
  assert.equal(P.sim('future-game'),null,'removed entry does not linger');
  assert.equal(JSON.parse(storage.getItem('simp:profile:v1')).email,profile.email,'catalog editing leaves profiles untouched');
  console.log('PASS custom catalog: safe URLs/keys, duplicate rejection, local persistence, built-in isolation, future profile fields, session query replacement and hash routes');
})().catch(error=>{console.error(error);process.exitCode=1;});
