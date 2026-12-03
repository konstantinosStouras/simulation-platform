/* Local browser-only fixture: never uses production configuration or writes. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,dirname,extname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const answers=require('../answers.js');
const fixture='<!doctype html><title>Future receiver fixture</title><script src="/simulation/integration.js"></script><pre id="received"></pre><button id="complete">Complete</button><script>SimpIntegration.connect({simulation:"future-game",session:"Class-X"}).then(c=>{window.received=c;document.getElementById("received").textContent=JSON.stringify(c.registration());document.getElementById("complete").onclick=()=>c.complete()}).catch(e=>{document.getElementById("received").textContent=e.stack})</script>';
const server=createServer(async(req,res)=>{
 try{
  let url=new URL(req.url,'http://fixture'),path=url.pathname;
  res.setHeader('content-type',({'/future/':'text/html'})[path]||({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'})[extname(path)]||'text/html');
  if(path==='/simulation/firebase-config.js'||path==='/lab/answerarena/arena-config.js'){res.end('');return;}
  if(path==='/future/'){res.end(fixture);return;}
  if(!path.startsWith('/simulation/'))throw Error('unmapped path');
  path=path.slice('/simulation/'.length);if(!path||path.endsWith('/'))path+='index.html';
  const file=resolve(root,path);if(!file.startsWith(root))throw Error('invalid path');
  res.end(await readFile(file));
 }catch{res.statusCode=404;res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const {chromium}=await import(process.env.PW?pathToFileURL(process.env.PW):'playwright');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true});
try{
 const context=await browser.newContext(),admin=await context.newPage(),errors=[];
 context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));admin.on('pageerror',e=>errors.push(e.message));
 await admin.goto(base+'/simulation/admin/?key=stouras');
 await admin.locator('#btn-add-simulation').click();
 await admin.locator('#ce-title').fill('Future Game');await admin.locator('#ce-url').fill('/future/?code=OLD#play');
 await admin.locator('#ce-key').fill('future-game');await admin.locator('#ce-admin').fill('/future/admin/');
 await admin.locator('#ce-session').selectOption('auto');await admin.locator('#ce-integration').selectOption('profile');
 await admin.locator('#catalog-editor button[type=submit]').click();
 const row=admin.locator('#simtab tr[data-key="future-game"]');
 assert.equal(await row.locator('.c-active').isChecked(),false,'added simulations begin inactive');
 await row.locator('label.switch').click();await row.locator('.c-session').fill('Class-X');await row.locator('.c-note').fill('Synthetic class');
 await admin.locator('#btn-savecfg').click();await admin.waitForFunction(()=>document.querySelector('#save-note').textContent.includes('Draft saved'));
 await admin.reload();await row.waitFor();assert.equal(await row.locator('.c-session').inputValue(),'Class-X');
 await row.getByRole('button',{name:'Edit',exact:true}).click();await admin.locator('#ce-title').fill('Renamed Future Game');
 await admin.locator('#catalog-editor button[type=submit]').click();await admin.locator('#btn-savecfg').click();
 await admin.waitForFunction(()=>document.querySelector('#save-note').textContent.includes('Draft saved'));
 await admin.locator('#btn-add-simulation').click();await admin.locator('#ce-title').fill('Unsafe');await admin.locator('#ce-key').fill('unsafe-game');
 await admin.locator('#ce-url').fill('https://outside.example/');await admin.locator('#ce-integration').selectOption('profile');
 await admin.locator('#catalog-editor button[type=submit]').click();await admin.locator('#ce-error').filter({hasText:'requires a simulation hosted on this website'}).waitFor();
 await admin.locator('#ce-cancel').click();assert.equal(await admin.locator('#simtab tr[data-key="unsafe-game"]').count(),0);
 const profile={name:'Synthetic Catalog Student',email:'catalog@example.test',studentId:'CATALOG001',workExperience:'0'};
 for(const [key,values]of Object.entries(answers.sets))profile[key]=values[0];
 await admin.evaluate(p=>SimPlatform.saveProfile(p),profile);
 const learner=await context.newPage();await learner.goto(base+'/simulation/');
 const [game]=await Promise.all([context.waitForEvent('page'),learner.getByRole('button',{name:/Renamed Future Game/}).click()]);
 await game.waitForFunction(()=>document.querySelector('#received')?.textContent.startsWith('{'));
 const saved=JSON.parse(await game.locator('#received').textContent());
 for(const[key,value]of Object.entries(profile))assert.equal(saved[key],value,'receiver '+key);
 assert.equal(saved.session,'Class-X');assert.equal(new URL(game.url()).hash,'#play');
 assert.deepEqual(new URL(game.url()).searchParams.getAll('code'),['Class-X']);
 await game.locator('#complete').click();await learner.waitForFunction(()=>document.querySelector('#cards').textContent.includes('Completed'));
 await row.getByRole('button',{name:'Remove',exact:true}).click();await admin.locator('#btn-savecfg').click();
 await admin.waitForFunction(()=>document.querySelector('#save-note').textContent.includes('Draft saved'));await admin.reload();
 assert.equal(await admin.locator('#simtab tr[data-key="future-game"]').count(),0);
 assert.ok(await admin.evaluate(()=>SimPlatform.getProfile().studentId==='CATALOG001'));
 assert.deepEqual(errors,[]);
 console.log('PASS real Chromium: add/edit/remove custom simulation, inactive default, persisted config, unsafe external-profile refusal, single-registration launch, full SDK profile and completion');
}finally{await browser.close();await new Promise(r=>server.close(r));}
