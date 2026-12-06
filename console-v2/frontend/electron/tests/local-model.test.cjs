'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter,once}=require('node:events');
const {LocalModel,ENDPOINT,MODEL}=require('../main/local-model.cjs');
test('reuses a ready local Qwen without spawning or stopping another process',async()=>{
  let spawned=false;
  const runtime=new LocalModel({root:'missing',fetchImpl:async url=>{assert.equal(url,ENDPOINT+'/models');return Response.json({data:[{id:MODEL}]});},spawnProcess:()=>{spawned=true;}});
  await runtime.ensure();await runtime.stop();assert.equal(spawned,false);
});
test('does not accept an unrelated model on the bundled endpoint',async()=>{
  const runtime=new LocalModel({root:'missing',fetchImpl:async()=>Response.json({data:[{id:'another-model'}]})});
  assert.equal(await runtime.ready(),false);await assert.rejects(runtime.ensure(),/缺失/);
});
test('coalesces concurrent initialization and permits retry after failure',async()=>{
  const runtime=new LocalModel({root:'missing'});let calls=0;
  runtime.start=async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,5));throw Error('load failed');};
  const a=runtime.ensure(),b=runtime.ensure();assert.equal(a,b);
  await assert.rejects(a,/load failed/);await assert.rejects(runtime.ensure(),/load failed/);assert.equal(calls,2);
});
test('shutdown prevents a later lazy restart',async()=>{
  const runtime=new LocalModel({root:'missing'});await runtime.stop();await assert.rejects(runtime.ensure(),/已停止/);
});

test('stop terminates owned inference and resume can start again',async()=>{
  const runtime=new LocalModel({root:'missing'});
  const child=new EventEmitter();let killed=false;
  child.kill=()=>{killed=true;queueMicrotask(()=>{runtime.child=null;child.emit('close',0);});};
  runtime.child=child;await runtime.stop();assert.equal(killed,true);
  await assert.rejects(runtime.ensure());
  let starts=0;runtime.start=async()=>{starts++;};
  await runtime.resume();assert.equal(starts,1);assert.equal(runtime.stopped,false);
});
test('idle release waits for all requests and an overlapping wake waits for process exit',async()=>{
  const runtime=new LocalModel({root:'missing',idleTimeout:15});
  const child=new EventEmitter();
  child.kill=()=>child.emit('kill');
  runtime.child=child;
  runtime.setIdleUnload(true);
  const releaseChat=runtime.acquire();
  const releaseTranslation=runtime.acquire();
  releaseChat();
  assert.equal(runtime.idleTimer,null);
  const idleTermination=once(child,'kill',{signal:AbortSignal.timeout(1000)});
  const keepTestAlive=setTimeout(()=>{},1000);
  try{
    releaseTranslation();
    await idleTermination;
    let started=false;
    runtime.start=async()=>{started=true;};
    const wake=runtime.ensure();
    assert.equal(started,false);
    runtime.child=null;
    child.emit('close',0);
    await wake;
    assert.equal(started,true);
    assert.equal(runtime.stopped,false);
    await runtime.stop();
  }finally{clearTimeout(keepTestAlive);}
});
test('canceling one request does not abort a shared model warmup',async()=>{
  const runtime=new LocalModel({root:'missing'});
  let complete;runtime.start=()=>new Promise(resolve=>{complete=resolve;});
  const controller=new AbortController();
  const canceled=runtime.waitUntilReady(controller.signal);
  const other=runtime.waitUntilReady();
  controller.abort();await assert.rejects(canceled,{name:'AbortError'});
  complete();await other;
});
test('builtin preference defaults off, persists, and survives endpoint saves',async()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {ModelConfig}=require('../main/model-config.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-builtin-'));
  try{
    const file=path.join(dir,'model.json'),storage={isAsyncEncryptionAvailable:async()=>false};
    const config=new ModelConfig(file,storage);
    await config.ready;
    assert.equal(config.snapshot().builtinEnabled,false);
    await config.setBuiltinEnabled(true);await config.set({endpoint:ENDPOINT,model:MODEL});
    const enabled=new ModelConfig(file,storage);await enabled.ready;assert.equal(enabled.snapshot().builtinEnabled,true);
    await config.setBuiltinEnabled(false);
    const disabled=new ModelConfig(file,storage);await disabled.ready;assert.equal(disabled.snapshot().builtinEnabled,false);
    await assert.rejects(config.setBuiltinEnabled('false'));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
