/* Real SSC UI + SDK on the local Firebase emulators; synthetic accounts only. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'), app=resolve(root,'.integration-work/sustainable-supply-chains');
const {chromium}=await import(pathToFileURL(process.env.PW||'C:/Users/LENOVO/node_modules/playwright/index.mjs').href);
const project='demo-simulation-approval', host='http://127.0.0.1:8787', auth='http://127.0.0.1:9099';
const platformRules=await readFile(root+'/firestore.rules','utf8'), sscRules=await readFile(app+'/firestore.rules','utf8');
const combinedRules=platformRules.replace(/\s*}\s*}\s*$/, '\nfunction signedIn() { return request.auth != null; }\n'+sscRules.slice(sscRules.indexOf('    match /sscSessionCodes/')).replace(/\s*}\s*}\s*$/, '')+'\n  }\n}');
const rules=await fetch(`${host}/emulator/v1/projects/${project}:securityRules`,{method:'PUT',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:combinedRules}]}})});
assert.equal(rules.ok,true,await rules.text());
await fetch(`${auth}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=test`,{method:'POST',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({email:'admin@admin.com',password:'test-only-approval',returnSecureToken:true})});
const server=createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost');let path=decodeURIComponent(url.pathname);
 if(path==='/blank'){res.setHeader('content-type','text/html');res.end('<!doctype html><title>Fixture</title>');return;}
 if(path.endsWith('/'))path+='index.html';
 if(path==='/sustainable-supply-chains/firebase-config.js'){
  res.setHeader('content-type','text/javascript');res.end(`window.SSC_FIREBASE_CONFIG={apiKey:'test',projectId:'${project}',authDomain:'localhost',appId:'test',emulators:{auth:'${auth}',firestoreHost:'127.0.0.1',firestorePort:8787}};window.SSC_ADMIN_EMAILS=['admin@admin.com'];`);return;
 }
 const file=path.startsWith('/simulation/')?resolve(root,path.slice('/simulation/'.length)):resolve(app,path.replace(/^\/sustainable-supply-chains\//,''));
 if(!file.startsWith(root)){res.writeHead(403);res.end();return;}
 res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'})[extname(file)]||'application/octet-stream');
 res.end(await readFile(file));
}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`, code='PROFILE'+Date.now().toString(36).toUpperCase();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const errors=[];
const profile={name:'Synthetic SSC Student',email:'ssc-one@example.test',studentId:'SSC-01',age:'25-34',gender:'Female',nationality:'Irish',country:'Ireland',levelOfStudy:'Postgraduate',workExperience:'3',occupation:'Student',industry:'Education',englishFluency:'Fluent'};
async function seed(page,p,uid){await page.goto(base+'/blank');const launchId=randomUUID();await page.evaluate(({p,uid,launchId,code})=>{
 localStorage.setItem('simp:profile:v1',JSON.stringify(p));localStorage.setItem('simp:profile-uid:v1',uid);
 localStorage.setItem('simp:launch:v1:'+launchId,JSON.stringify({v:2,launchId,ts:Date.now(),sim:'ssc',profile:p,uid,session:code}));
},{p,uid,launchId,code});return launchId;}
try{
 const shared=await browser.newContext();
 const admin=await shared.newPage(), student=await shared.newPage();
 for(const p of [admin,student]){p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')console.error(m.text());});}
 await admin.goto(base+'/sustainable-supply-chains/admin/');
 await admin.fill('#in-email','admin@admin.com');await admin.fill('#in-pass','test-only-approval');await admin.click('#btn-login');
 await admin.waitForSelector('#a-dash.active').catch(async e=>{console.error(await admin.locator('body').innerText());throw e;});
 await admin.fill('#f-code',code);await admin.fill('#f-rounds','1');await admin.click('#btn-save-session');
 await admin.click('#btn-goto-ctrl');
 const token=await seed(student,profile,'platform-one');
 await student.goto(base+'/sustainable-supply-chains/?code='+code+'&simpLaunch='+token);
 await student.waitForSelector('#s-firm.active');
 assert.equal(await student.inputValue('#in-members'),profile.name,'name supplied without registration');
 await student.fill('#in-firmname','Synthetic Profile Firm');await student.selectOption('#in-hub','europe');await student.click('#btn-create-firm');
 await student.waitForSelector('#s-lobby.active');
 const uid=await student.evaluate(()=>SSCStore.uid());
 assert.notEqual(uid,await admin.evaluate(()=>SSCStore.uid()),'student platform auth must not reuse instructor uid');
 await admin.waitForSelector('#c-start:not([disabled])');await admin.click('#c-start');
 await student.waitForSelector('#s-game.active');
 await student.fill('#qty-battery-bat_gda','100');await student.fill('#qty-frame-frm_por','100');
 await student.fill('#qty-drive-drv_stu','100');await student.fill('#qty-electronics-ele_ein','100');
 await student.fill('#f-production','100');await student.fill('#price-europe','1200');await student.click('#btn-submit');
 await student.waitForSelector('#submitted-banner');
 const second=await shared.newPage();second.on('pageerror',e=>errors.push(e.message));second.on('console',m=>{if(m.type()==='error')console.error(m.text());});second.on('dialog',async d=>{console.error('Student dialog:',d.message());await d.accept();});
 second.on('response',async r=>{if(r.status()>=400)console.error('HTTP',r.status(),r.url(),(await r.text()).slice(0,800));});
 const other={...profile,name:'Second Synthetic Student',email:'ssc-two@example.test',studentId:'SSC-02'};
 const otherToken=await seed(second,other,'platform-two');
 await second.goto(base+'/sustainable-supply-chains/?code='+code+'&simpLaunch='+otherToken);
 await second.waitForSelector('#s-firm.active');
 const otherUid=await second.evaluate(()=>SSCStore.uid());assert.notEqual(otherUid,uid,'new platform student must get new simulation UID');
 assert.equal(await second.inputValue('#in-joinname'),other.name);
 await second.getByRole('button',{name:'Join this firm',exact:true}).click();
 await second.waitForSelector('#s-game.active',{timeout:10000}).catch(async e=>{console.error(await second.locator('body').innerText());console.error('Page errors:',errors);throw e;});
 await second.reload();await second.waitForSelector('#s-game.active');
 assert.equal(await second.evaluate(()=>SSCStore.uid()),otherUid,'reload preserves current student');
 admin.on('dialog',d=>d.accept());await admin.click('#c-resolve');
 await admin.waitForFunction(()=>/Game over/.test(document.querySelector('#ctrl-root').textContent));
 await admin.click('[data-tab="data"]');
 await admin.waitForFunction(()=>document.querySelector('#data-root').textContent.includes('SSC-01')&&document.querySelector('#data-root').textContent.includes('SSC-02'));
 const pack=await admin.evaluate(async(code)=>{const s=await SSCStore.getSessionByCode(code);return SSCStore.fetchAll(s.id);},code);
 await admin.selectOption('#data-select',pack.session.id);
 await admin.waitForFunction(code=>document.querySelector('#data-select').selectedOptions[0].textContent.includes(code),code);
 assert.equal(pack.participants.length,2);
 for(const p of [profile,other]){const saved=pack.participants.find(x=>x.platform.studentId===p.studentId);for(const[k,v]of Object.entries(p))assert.equal(saved.platform[k],v,k);
  assert.ok(pack.results.some(r=>r.firmId===saved.firmId),'each full profile matches actual game result');}
 assert.ok(pack.events.some(e=>e.uid===uid&&e.type==='decision_submitted'),'actual submit logged against participant UID');
 await admin.evaluate(()=>{window.SSCXlsx.download=(name,sheets)=>{window.savedSheets=sheets;};});
 await admin.click('#btn-xlsx');await admin.waitForFunction(()=>window.savedSheets?.some(s=>s.name==='ParticipantRounds'));
 const sheets=await admin.evaluate(()=>window.savedSheets);assert.equal(sheets.find(s=>s.name==='Participants').rows.length,3);
 assert.equal(sheets.find(s=>s.name==='ParticipantRounds').rows.length,3);
 assert.deepEqual(errors,[]);
 console.log('PASS real Chromium + Firebase: no-repeat registration, private full profiles, actual gameplay/submit/result joins, shared-browser student switch, instructor auth isolation, reload, admin profile table and matched XLSX rows');
}finally{await browser.close();await new Promise(r=>server.close(r));}
