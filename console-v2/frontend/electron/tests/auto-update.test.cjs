'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {Updater}=require('../main/updater.cjs');
const zip='verified archive';
const sha=createHash('sha256').update(zip).digest('hex');
const full='yuki-win32-x64-v1.1.11.zip', delta='yuki-update-x64-v1.1.10-to-v1.1.11.zip';
const asset=(name,size)=>({name,size,state:'uploaded',digest:'sha256:'+sha,
  browser_download_url:'https://github.com/Meursault1010/desktop-pet/releases/download/v1.1.11/'+name});
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yuki-auto-'));
  const app={getVersion:()=>'1.1.10',getPath:()=>dir};
  const calls=[],phases=[];
  const updater=new Updater({app,enabled:true,setupInstall:true,log:()=>{},changed:s=>phases.push(s.phase),canRestart:()=>false});
  t.after(async()=>{updater.stop();await fs.rm(dir,{force:true,recursive:true});});
  const release={tag_name:'v1.1.11',assets:[asset(delta,zip.length),asset(full,zip.length+1)]};
  t.mock.method(global,'fetch',async url=>{
    calls.push(String(url));
    if(String(url).endsWith('/latest'))return Response.json(release);
    return new Response(zip);
  });
  return {updater,phases,calls,release,dir};
}

test('automatic update checks, downloads once and waits for idle before installing',async t=>{
  const {updater,calls,phases}=await fixture(t);
  await updater.check(true);
  assert.equal(updater.snapshot().phase,'ready');
  assert.equal(calls.length,2);
  assert.ok(calls[1].endsWith(delta));
  assert.ok(phases.includes('downloading'));
  let installed=0;
  updater.install=async automatic=>{assert.equal(automatic,true);installed++;};
  await updater.tryAutoInstall();
  assert.equal(installed,0);
  updater.canRestart=()=>true;
  await updater.tryAutoInstall();
  assert.equal(installed,1);
});

test('automatic downloads reject bad bytes and do not loop on installation errors',async t=>{
  const {updater,calls,release}=await fixture(t);
  release.assets[0].digest='sha256:'+'a'.repeat(64);
  await updater.check(true);
  assert.equal(updater.snapshot().phase,'error');
  assert.equal(updater.downloaded,undefined);
  assert.equal(calls.length,2);
});

test('turning automatic updates off persists and still allows manual checking',async t=>{
  const {updater,calls}=await fixture(t);
  await updater.setAutomatic(false);
  const reopened=new Updater({app:{getVersion:()=>'1.1.10',getPath:()=>updater.userData},enabled:true,changed:()=>{}});
  assert.equal(reopened.snapshot().automatic,false);
  await reopened.check(true);
  assert.equal(calls.length,0);
  await reopened.check();
  assert.equal(reopened.snapshot().phase,'available');
  assert.equal(calls.length,1);
  reopened.stop();
});

test('a base mismatch automatically fetches the full ZIP only once',async t=>{
  const {updater,calls,release,dir}=await fixture(t);
  const stage=await fs.mkdtemp(path.join(dir,'test-'));
  await fs.writeFile(path.join(stage,'result.json'),JSON.stringify({status:'base-mismatch'}));
  release.assets=[asset(delta,zip.length-1),asset(full,zip.length)];
  await updater.observeResult({stage,version:'1.1.11',automatic:true,incremental:true});
  assert.equal(updater.snapshot().phase,'ready');
  assert.ok(calls.at(-1).endsWith(full));
  assert.equal(updater.snapshot().incremental,false);
  await fs.writeFile(path.join(stage,'result.json'),JSON.stringify({status:'error'}));
  await updater.observeResult({stage,version:'1.1.11',automatic:true});
  assert.equal(updater.snapshot().phase,'error');
  assert.equal(calls.length,2);
});

test('automatic installation waits again when the user returns during preparation', {timeout:5000}, async t=>{
  const {updater,dir}=await fixture(t);
  const progress=path.join(dir,'install-progress');
  const allow=path.join(dir,'allow-switch');
  let quit=false;
  updater.quit=()=>{quit=true;};
  await fs.writeFile(progress,'waiting -1');
  const watching=updater.watchPreparation(dir,'1.1.11',()=>false,{automatic:true});
  await new Promise(resolve=>setTimeout(resolve,350));
  assert.equal(updater.snapshot().installStep,'waiting');
  await assert.rejects(fs.access(allow),{code:'ENOENT'});
  assert.equal(quit,false);
  updater.canRestart=()=>true;
  for(let i=0;i<20 && !await fs.stat(allow).catch(()=>null);i++)await new Promise(resolve=>setTimeout(resolve,75));
  assert.equal(await fs.readFile(allow,'utf8'),String(process.pid));
  await fs.writeFile(progress,'switching -1');
  await watching;
  assert.equal(quit,true);
});

test('the Windows helper executes the script and reports an invalid install without quitting', {
  skip:process.platform!=='win32',timeout:20000,
},async t=>{
  const {updater,dir}=await fixture(t);
  updater.installDir=dir;
  await updater.check();
  const stage=updater.downloaded.stage;
  t.after(()=>fs.rm(stage,{recursive:true,force:true,maxRetries:3}));
  await updater.install();
  for(let i=0;i<100 && updater.snapshot().phase==='installing';i++)await new Promise(resolve=>setTimeout(resolve,125));
  assert.equal(updater.snapshot().phase,'error');
  assert.match(await fs.readFile(path.join(stage,'update.log'),'utf8'),/Missing or invalid yuki\.exe/);
  await assert.rejects(fs.access(updater.marker),{code:'ENOENT'});
});
