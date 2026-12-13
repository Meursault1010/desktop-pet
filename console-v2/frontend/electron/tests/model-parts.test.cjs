'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {modelParts}=require('../main/model-parts.cjs');
const {LocalModel}=require('../main/local-model.cjs');

const data=Buffer.from('GGUF mock model');
async function fixture(t,fetchImpl){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'yuki-model-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,'data','model.gguf');
  const meta={modelFile:'Qwen3.8-4B-Q4_K_M.gguf',version:'v1.2.3',modelSha256:createHash('sha256').update(data).digest('hex')};
  await fs.writeFile(path.join(root,'release-manifest.json'),JSON.stringify(meta));
  await fs.mkdir(path.dirname(file));
  const parts=modelParts(root,'1.2.3',file,{bytes:data.length,fetchImpl:fetchImpl||(()=>assert.fail('unexpected network'))});
  const signal=new AbortController().signal;
  return {root,file,parts,signal};
}
test('model download streams directly to a verified file, then reuses it without a second request',async t=>{
  let requests=0;
  const {file,parts,signal}=await fixture(t,async(url,options)=>{
    assert.match(url,/^https:\/\/huggingface\.co\/empero-ai\/Qwen3\.8-4B-Distill-GGUF\/resolve\/391fc7d\/Qwen3\.8-4B-Q4_K_M\.gguf$/);
    assert.equal(options.credentials,'omit');requests++;
    return new Response(data);
  });
  assert.equal(parts.status(),'missing');
  let percent=0;
  await parts.install(undefined,signal,(done,total)=>{percent=done*100/total;});
  assert.equal(percent,100);
  assert.equal(parts.status(),'verified');
  assert.deepEqual(await fs.readFile(file),data);
  await parts.install(undefined,signal);
  assert.equal(requests,1);
});
test('same-size damage requires an explicit hash check, and bad downloads never replace the original',async t=>{
  const bad=Buffer.alloc(data.length,1);
  const {file,parts,signal}=await fixture(t,async()=>new Response(bad));
  await fs.writeFile(file,Buffer.alloc(data.length));
  assert.equal(parts.status(),'installed');
  assert.equal(await parts.verify(signal),false);
  assert.equal(parts.status(),'corrupt');
  await assert.rejects(parts.install(undefined,signal),/校验失败/);
  assert.deepEqual(await fs.readFile(file),Buffer.alloc(data.length));
  assert.deepEqual(await fs.readdir(path.dirname(file)),['model.gguf']);
});
test('partial files are detected immediately and can be repaired with two local parts',async t=>{
  const {root,file,parts,signal}=await fixture(t);
  await fs.writeFile(file,'GG');
  assert.equal(parts.status(),'corrupt');
  assert.equal(await parts.verify(signal),false);
  await fs.writeFile(path.join(root,'yuki-model-v1.2.3.part01'),data.subarray(0,3));
  assert.equal(parts.find(root),null);
  await fs.writeFile(path.join(root,'yuki-model-v1.2.3.part02'),data.subarray(3));
  await parts.install(parts.find(root),signal);
  assert.deepEqual(await fs.readFile(file),data);
  assert.equal(await parts.verify(signal),true);
  await fs.writeFile(file,'GGU');
  assert.equal(parts.status(),'corrupt');
});
test('canceling a transfer cleans its temporary file and permits retry',async t=>{
  const {file,parts,signal}=await fixture(t,async()=>new Response(data));
  const controller=new AbortController();
  await assert.rejects(parts.install(undefined,controller.signal,()=>controller.abort()),{name:'AbortError'});
  assert.deepEqual(await fs.readdir(path.dirname(file)),[]);
  await parts.install(undefined,signal);
  assert.equal(parts.status(),'verified');
});
test('model download does not overwrite a file another installer created during the transfer',async t=>{
  const {file,parts,signal}=await fixture(t,async()=>{
    await fs.writeFile(file,'other');
    return new Response(data);
  });
  await assert.rejects(parts.install(undefined,signal),/文件有变化/);
  assert.equal(await fs.readFile(file,'utf8'),'other');
});
test('HTTP failures and oversized streams leave no file behind',async t=>{
  const replies=[new Response('',{status:503}),new Response(Buffer.alloc(data.length+1))];
  const {file,parts,signal}=await fixture(t,async()=>replies.shift());
  await assert.rejects(parts.install(undefined,signal),/模型下载失败/);
  await assert.rejects(parts.install(undefined,signal),/文件大小异常/);
  assert.deepEqual(await fs.readdir(path.dirname(file)),[]);
});
test('runtime and model issues surface distinct, actionable messages before a launch',async t=>{
  const {root,file,parts}=await fixture(t);
  const model=new LocalModel({root,modelFile:file,fetchImpl:async()=>new Response('',{status:503}),spawnProcess:()=>assert.fail('invalid model must never be launched')});
  model.inspectFile=parts.status;
  await assert.rejects(model.ensure(),/推理程序缺失/);
  await fs.mkdir(path.join(root,'runtime'));
  await fs.writeFile(path.join(root,'runtime','llama-server.exe'),'stub');
  await assert.rejects(model.ensure(),/模型配置.*下载/);
  await fs.writeFile(file,'GG');
  await assert.rejects(model.ensure(),/校验失败/);
  assert.equal(model.available,false);
});
