const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Conversations}=require('../main/conversations.cjs');

function store(t,name){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-chats-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,name);}
const user=(id,content)=>({id,role:'user',content});
const bot=(id,content)=>({id,role:'assistant',content});

test('conversations persist across restarts and take their title from the first question',t=>{
  const file=store(t,'conversations.json');
  const chats=new Conversations(file);
  const first=chats.create();
  const id=first.activeId;
  const saved=chats.store(id,[user('m1','今天过得怎么样'),bot('m2','很好')]);
  assert.equal(saved.sessions[0].title,'今天过得怎么样');assert.equal(saved.sessions[0].count,2);
  const reloaded=new Conversations(file);
  assert.deepEqual(reloaded.snapshot().messages.map(item=>item.content),['今天过得怎么样','很好']);
  assert.equal(reloaded.snapshot().activeId,id);assert.equal(reloaded.snapshot().persistence,true);
});
test('restored chats keep file labels but only live attachments can enter the next model request',async t=>{
  const {Assistant}=require('../main/assistant.cjs');
  const file=store(t,'conversations.json'),document=path.join(path.dirname(file),'notes.txt');
  fs.writeFileSync(document,'synthetic document body');
  const original=new Assistant();
  const first=await original.attachments.add(document),second=await original.attachments.add(document);
  const load=assistant=>Conversations.loadAsync(file,{maxSessions:1,hasAttachment:id=>assistant.attachments.items.has(id)});
  const chats=await load(original);
  const id=(await chats.create()).activeId;
  await chats.store(id,[{...user('q','介绍附件'),attachments:[first.id,second.id],files:[first,second]},bot('a','已介绍')]);
  const requests=[];
  const restarted=new Assistant({fetchImpl:async (url,options)=>{
    requests.push(JSON.parse(options.body));
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
  }});
  async function followUp({messages}){
    assert.deepEqual(messages[0].files.map(item=>item.name),['notes.txt','notes.txt']);
    assert.equal(messages[0].attachments,undefined);
    const result=await restarted.chat({id:'next',model:'test',messages:[...messages,user('next','继续')]},()=>{});
    assert.equal(result.text,'ok');
    assert.deepEqual(requests.at(-1).messages.slice(-3).map(item=>item.content),['介绍附件','已介绍','继续']);
  }
  await followUp((await load(restarted)).snapshot());
  await chats.create();
  await followUp(await (await load(restarted)).open(id));
  assert.throws(()=>restarted.reviewAttachments([first.id],'test'),/附件已失效/);
});

test('switching recent chats and reopening archives use the current attachment cache',async t=>{
  const file=store(t,'conversations.json');
  const available=new Set(['a','b']);
  const chats=await Conversations.loadAsync(file,{maxSessions:2,hasAttachment:id=>available.has(id)});
  const id=(await chats.create()).activeId;
  await chats.store(id,[{...user('q','附件'),attachments:['a','b']}]);
  const next=(await chats.create()).activeId;
  available.delete('a');
  assert.deepEqual((await chats.open(id)).messages[0].attachments,['b']);
  await chats.open(next);
  await chats.store(next,[user('u','最近对话')]);
  await chats.create();
  assert.equal(chats.snapshot().archive[0].id,id);
  assert.deepEqual((await chats.open(id)).messages[0].attachments,['b']);
  available.clear();
  assert.equal(chats.snapshot().messages[0].attachments,undefined);
});

test('the recent list stays bounded and older conversations can be reopened after restart',t=>{
  const file=store(t,'many.json');const chats=new Conversations(file,{maxSessions:3});
  const ids=[];
  for(const text of ['第一个','第二个','第三个','第四个']){const snapshot=chats.create();ids.push(snapshot.activeId);chats.store(snapshot.activeId,[user('u-'+snapshot.activeId,text)]);}
  const snapshot=chats.snapshot();
  assert.equal(snapshot.sessions.length,3);assert.equal(snapshot.sessions[0].title,'第四个');
  assert.equal(snapshot.sessions.some(item=>item.title==='第一个'),false);
  const opened=chats.open(ids[ids.length-2]);assert.deepEqual(opened.messages[0].content,'第三个');
  assert.equal(opened.sessions.find(item=>item.id===ids[0]),undefined);
  assert.equal(opened.archive.length,1);
  assert.equal(opened.archive[0].id,ids[0]);
  assert.equal(opened.archive[0].messages,undefined);
  const restored=new Conversations(file,{maxSessions:3});
  assert.equal(restored.archive[0].messages,undefined);
  assert.equal(restored.open(ids[0]).messages[0].content,'第一个');
  assert.equal(restored.snapshot().sessions.length,3);
  assert.equal(restored.snapshot().archive.length,1);
  assert.equal(restored.snapshot().archive[0].id,ids[1]);
  assert.equal(new Conversations(file).snapshot().messages[0].content,'第一个');
});
test('turning persistence off deletes the file and keeps the run usable until it returns',t=>{
  const file=store(t,'memory-only.json');const chats=new Conversations(file);
  const id=chats.create().activeId;chats.store(id,[user('u1','记住我'),bot('a1','好')]);
  assert.equal(fs.existsSync(file),true);
  const off=chats.setPersistence(false);
  assert.equal(fs.existsSync(file),false);assert.equal(off.persistence,false);
  chats.store(id,[user('u2','这一条不该落盘')]);
  assert.equal(fs.existsSync(file),false);assert.equal(new Conversations(file).snapshot().sessions.length,0);
  const back=chats.setPersistence(true);
  assert.equal(fs.existsSync(file),true);assert.equal(back.messages.length,1);
  assert.equal(new Conversations(file).snapshot().messages[0].content,'这一条不该落盘');
  assert.throws(()=>chats.setPersistence('yes'),/开关无效/);
});
test('damaged files switch to memory-only chat without overwriting the original',t=>{
  const file=store(t,'broken.json');fs.writeFileSync(file,'{not json');
  const chats=new Conversations(file);
  assert.equal(chats.snapshot().persistence,false);
  assert.match(chats.snapshot().warning,/原文件已保留/);
  chats.create();
  assert.equal(fs.readFileSync(file,'utf8'),'{not json');
  fs.writeFileSync(file,JSON.stringify({persistence:true,activeId:'ghost',sessions:[{id:'s1',title:'坏',messages:[{role:'wizard',content:'x'}]}]}));
  const second=new Conversations(file);
  assert.equal(second.snapshot().sessions.length,0);assert.equal(second.snapshot().activeId,'');
});
test('archives are loaded on demand, exported without attachments, and cleared with the index',async t=>{
  const file=store(t,'conversations.json'),chats=await Conversations.loadAsync(file,{maxSessions:1});
  const first=(await chats.create()).activeId;
  await chats.store(first,[{...user('q','带附件的问题'),files:[{id:'private',name:'privatefile',kind:'document'}]},bot('a','来自雪的答复')]);
  const second=(await chats.create()).activeId;
  await chats.store(second,[user('u','新对话的问题')]);
  assert.equal(fs.readFileSync(file,'utf8').includes('来自雪的答复'),false);
  assert.equal(fs.readdirSync(chats.archiveDir).length,1);
  assert.equal(await chats.export(first),'带附件的问题\r\n\r\n你\r\n带附件的问题\r\n\r\n雪\r\n来自雪的答复\r\n');
  assert.equal(chats.snapshot().activeId,second);
  const again=await Conversations.loadAsync(file,{maxSessions:1});
  const [opened,created]=await Promise.all([again.open(first),again.create()]);
  assert.equal(opened.messages[1].content,'来自雪的答复');
  assert.equal(created.archive.length,2);
  await again.remove(first);
  assert.equal(fs.readdirSync(chats.archiveDir).length,1);
  await again.clear();
  assert.equal(fs.readdirSync(chats.archiveDir).length,0);
  assert.deepEqual((await Conversations.loadAsync(file)).snapshot().archive,[]);
});
test('long chats archive whole earlier turns without losing recent context or sending old text',async t=>{
  const file=store(t,'conversations.json'),chats=await Conversations.loadAsync(file);
  const id=(await chats.create()).activeId;
  const conversation=Array.from({length:402},(_,i)=>(i%2?bot:user)('m-'+i,'内容'+i));
  await chats.store(id,conversation.slice(0,400));
  const next=await chats.store(id,conversation);
  assert.equal(next.messages.length,102);
  assert.equal(next.activeId,id);
  assert.equal(next.archive[0].count,300);
  const restored=await Conversations.loadAsync(file);
  const previous=await restored.open(next.archive[0].id);
  assert.deepEqual([...previous.messages,...next.messages],conversation);
  await restored.store(id,[user('q','问题'),bot('a','回'.repeat(6500))]);
  assert.equal((await Conversations.loadAsync(file)).snapshot().messages.at(-1).content.length,6500);
});
test('disabling persistence clears archives on disk but keeps them in memory until exit',async t=>{
  const file=store(t,'private.json'),chats=await Conversations.loadAsync(file,{maxSessions:1});
  const first=(await chats.create()).activeId;
  await chats.store(first,[user('q','不落盘')]);
  await chats.create();
  await chats.setPersistence(false);
  assert.equal(fs.existsSync(file),false);
  assert.equal(fs.readdirSync(chats.archiveDir).length,0);
  assert.equal((await chats.open(first)).messages[0].content,'不落盘');
  assert.equal(fs.existsSync(file),false);
});
test('a missing archive never evicts a recent conversation and can be explicitly removed',async t=>{
  const file=store(t,'conversations.json'),chats=await Conversations.loadAsync(file,{maxSessions:1});
  const first=(await chats.create()).activeId;
  await chats.store(first,[user('q','旧对话')]);
  const second=(await chats.create()).activeId;
  await chats.store(second,[user('u','新对话')]);
  fs.unlinkSync(path.join(chats.archiveDir,fs.readdirSync(chats.archiveDir)[0]));
  await assert.rejects(chats.open(first),/归档/);
  assert.equal(chats.snapshot().activeId,second);
  assert.equal(chats.snapshot().messages[0].content,'新对话');
  assert.equal((await chats.remove(first)).archive.length,0);
});
test('a failed archive write leaves the previous conversation and disk index unchanged',async t=>{
  const file=store(t,'conversations.json'),chats=await Conversations.loadAsync(file,{maxSessions:1});
  const id=(await chats.create()).activeId;
  await chats.store(id,[user('q','旧对话')]);
  fs.writeFileSync(chats.archiveDir,'blocked');
  await assert.rejects(chats.create(),/没有保存成功/);
  assert.equal(chats.snapshot().activeId,id);
  assert.equal((await Conversations.loadAsync(file)).snapshot().messages[0].content,'旧对话');
});
test('storage rejects oversized content, unknown shapes and missing sessions',t=>{
  const file=store(t,'reject.json');const chats=new Conversations(file);
  const id=chats.create().activeId;
  assert.throws(()=>chats.store(id,[{role:'user',content:'a'.repeat(6001)}]),/消息内容无效/);
  assert.throws(()=>chats.store(id,[{role:'user',content:'ok',sneaky:true}]),/消息格式不正确/);
  assert.throws(()=>chats.store(id,[{role:'user',content:'   '}]),/消息内容无效/);
  assert.throws(()=>chats.store(id,new Array(401).fill(user('u','x'))),/消息列表无效/);
  assert.throws(()=>chats.rename(id,'   '),/1～40/);assert.throws(()=>chats.rename(id,'x'.repeat(41)),/1～40/);
  assert.throws(()=>chats.open('nope'),/对话不存在/);assert.throws(()=>chats.remove('nope'),/对话不存在/);
  const stored=chats.store(id,[{id:'u1',role:'user',content:'带附件',attachments:['a'.repeat(90),'valid-id'],files:[{id:'f1',name:'图.png',size:12,kind:'image',preview:'data:image/png;base64,SECRET',characters:3}]}]);
  assert.deepEqual(stored.messages[0].attachments,['valid-id'],'oversized attachment ids are dropped');
  assert.equal(JSON.stringify(stored).includes('SECRET'),false,'base64 previews never reach the store');
  assert.deepEqual(stored.messages[0].files,[{id:'f1',name:'图.png',size:12,kind:'image',characters:3}]);
});
test('renaming, deleting and clearing always leave one usable conversation',t=>{
  const file=store(t,'lifecycle.json');const chats=new Conversations(file);
  const first=chats.create().activeId;chats.store(first,[user('u1','第一个话题')]);
  const second=chats.create().activeId;chats.store(second,[user('u2','第二个话题')]);
  assert.equal(chats.rename(first,'我的话题').sessions.find(item=>item.id===first).title,'我的话题');
  assert.equal(chats.rename(first,'我的话题').messages.length,1,'renaming keeps the visible transcript');
  const afterDelete=chats.remove(second);
  assert.equal(afterDelete.activeId,first);assert.equal(afterDelete.sessions.length,1);
  const cleared=chats.clear();
  assert.equal(cleared.sessions.length,1);assert.deepEqual(cleared.messages,[]);
  assert.equal(new Conversations(file).snapshot().sessions.length,1);
});
