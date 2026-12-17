'use strict';
// Conversation storage for the workbench chat. The renderer stays the editor and
// pushes the whole message list after each change; this module is only the store.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

const MAX_SESSIONS=20,MAX_MESSAGES=400,MAX_CONTENT=6000,MAX_TITLE=40,MAX_CONVERSATION_PAYLOAD=16_000_000;
const ID=/^[a-zA-Z0-9-]{1,80}$/;
const ARCHIVE_NAME=/^yuki-session-[a-f0-9-]{36}\.json$/;

function summary(item){
  return {id:item.id,title:item.title,updatedAt:item.updatedAt,count:item.messages?.length??item.count};
}
function archiveMessages(raw,item,readMessage){
  const saved=JSON.parse(raw);
  if(saved.id!==item.id||!Array.isArray(saved.messages)||saved.messages.length!==item.count)throw Error('归档内容不完整');
  return saved.messages.map(readMessage);
}
function exportText(session){
  // Never export attachment identifiers, previews, local paths or model configuration.
  return [session.title,...session.messages.map(item=>(item.role==='user'?'你':'雪')+'\r\n'+item.content)].join('\r\n\r\n')+'\r\n';
}

function message(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['id','role','content','attachments','files'].includes(key)))throw new Error('消息格式不正确');
  if(!['user','assistant'].includes(input.role))throw new Error('消息角色无效');
  if(typeof input.content!=='string'||!input.content.trim()||input.content.length>(input.role==='assistant'?65536:MAX_CONTENT))throw new Error('消息内容无效');
  const attachments=Array.isArray(input.attachments)?input.attachments.filter(id=>typeof id==='string'&&ID.test(id)).slice(0,4):undefined;
  // Base64 previews would bloat the file; only the label is kept, so a reloaded
  // image chip shows its name without a thumbnail.
  const files=Array.isArray(input.files)?input.files.slice(0,4).filter(item=>item&&typeof item==='object').map(item=>({id:String(item.id||'').slice(0,80),name:String(item.name||'').slice(0,160),size:Number(item.size)||0,kind:item.kind==='image'?'image':'document',characters:Number(item.characters)||0})):undefined;
  const next={id:typeof input.id==='string'&&ID.test(input.id)?input.id:randomUUID(),role:input.role,content:input.content};
  if(attachments?.length)next.attachments=attachments;
  if(files?.length)next.files=files;
  return next;
}
// A file label survives a restart. Its contents are only available while
// the current assistant still holds the attachment in its bounded cache.
function availableMessage(item,hasAttachment){
  if(!item.attachments)return item;
  const {attachments,...rest}=item;
  const live=attachments.filter(id=>hasAttachment?.(id));
  if(live.length===attachments.length)return item;
  return live.length?{...rest,attachments:live}:rest;
}
function derivedTitle(messages){
  const first=messages.find(item=>item.role==='user');
  const text=String(first?.content||'').replace(/\s+/g,' ').trim();
  return (text||'新对话').slice(0,MAX_TITLE);
}

class Conversations {
  constructor(file,{maxSessions=MAX_SESSIONS,log=()=>{},asyncStorage=false,hasAttachment}={}){
    Object.assign(this,{file,maxSessions,log,asyncStorage,hasAttachment});
    this.readMessage=hasAttachment?message:input=>availableMessage(message(input));
    this.persistence=true;this.activeId='';this.sessions=[];this.archive=[];this.pending=Promise.resolve();
    this.archiveDir=file+'.archive';
    if(!asyncStorage)this.load();
  }
  static async loadAsync(file,options){
    const store=new Conversations(file,{...options,asyncStorage:true});
    let saved;
    try{saved=JSON.parse(await fs.promises.readFile(file,'utf8'));}catch(error){store.readFailure(error);return store;}
    store.restore(saved);
    return store;
  }
  load(){
    let saved;
    try{saved=JSON.parse(fs.readFileSync(this.file,'utf8'));}catch(error){this.readFailure(error);return;}
    this.restore(saved);
  }
  readFailure(error){
    if(error?.code==='ENOENT')return;
    // Do not replace unreadable history with a new empty conversation on startup.
    this.unreadable=true;
    this.persistence=false;
    this.warning='部分本机记录无法读取。原文件已保留，本次对话仅临时保存，请及时导出。';
    this.log(this.warning);
  }
  restore(saved){
    if(!saved||!Array.isArray(saved.sessions))return this.readFailure();
    this.persistence=saved.persistence!==false;
    this.sessions=saved.sessions.filter(item=>item&&typeof item==='object').map(item=>{
      let messages=[];
      try{messages=item.messages.map(this.readMessage);}catch{return null;}
      return {id:String(item.id||'').slice(0,80)||randomUUID(),title:String(item.title||'').slice(0,MAX_TITLE)||derivedTitle(messages),updatedAt:Number(item.updatedAt)||Date.now(),messages};
    }).filter(Boolean);
    const archived=Array.isArray(saved.archive)?saved.archive:[];
    this.archive=archived.filter(item=>item&&typeof item.file==='string'&&ARCHIVE_NAME.test(item.file)&&
      typeof item.id==='string'&&ID.test(item.id)&&typeof item.title==='string'&&Number.isSafeInteger(item.count)&&item.count>=0)
      .map(item=>({id:item.id,title:item.title.slice(0,MAX_TITLE),updatedAt:Number(item.updatedAt)||0,count:item.count,file:item.file}));
    if(saved.sessions.length!==this.sessions.length||archived.length!==this.archive.length||
      (saved.archive!==undefined&&!Array.isArray(saved.archive)))this.readFailure();
    const wanted=String(saved.activeId||'');
    this.activeId=this.sessions.some(item=>item.id===wanted)?wanted:(this.sessions[0]?.id||'');
    for(const item of this.sessions)this.splitLong(this,item);
    this.keepRecent(this);
  }
  splitLong(draft,item){
    while(item.messages.length>MAX_MESSAGES){
      // Leave the latest context in the active chat. Avoid cutting a question
      // from its answer, even when an earlier turn was manually deleted.
      let cut=300;
      if(item.messages[cut].role==='assistant'&&item.messages[cut-1].role==='user')cut--;
      draft.archive.unshift({...item,id:randomUUID(),title:item.title.slice(0,36)+'（前篇）',messages:item.messages.slice(0,cut)});
      item.messages=item.messages.slice(cut);
    }
  }
  keepRecent(draft){
    while(draft.sessions.length>this.maxSessions){
      const index=draft.sessions.findLastIndex(item=>item.id!==draft.activeId);
      if(index<0)break;
      const [session]=draft.sessions.splice(index,1);
      if(session.messages.length||session.title!=='新对话')draft.archive.unshift(session);
    }
  }
  archiveFile(item){return path.join(this.archiveDir,item.file);}
  loadArchive(item){
    if(item.messages)return item.messages;
    const read=raw=>archiveMessages(raw,item,this.readMessage);
    const failed=()=>{throw Error('这段归档暂时无法读取，请检查本机文件。其他对话已保留。');};
    if(this.asyncStorage)return fs.promises.readFile(this.archiveFile(item),'utf8').then(read).catch(failed);
    try{return read(fs.readFileSync(this.archiveFile(item),'utf8'));}catch{return failed();}
  }
  // Write immutable archive files first, atomically replace the index next, and
  // only then retire files it no longer references. A failed write leaves the
  // previous index and its transcripts usable.
  stage(draft){
    const writes=[];
    if(draft.persistence)draft.archive=draft.archive.map(item=>{
      if(item.file)return item;
      const index={...summary(item),file:`yuki-session-${randomUUID()}.json`};
      writes.push({file:this.archiveFile(index),session:item});
      return index;
    });
    const keep=new Set(draft.archive.map(item=>item.file));
    const retire=this.archive.filter(item=>item.file&&!keep.has(item.file)).map(item=>this.archiveFile(item));
    return {writes,retire};
  }
  cleanupFailure(){
    this.warning='部分旧归档文件未能从磁盘移除，请检查文件权限后重新清空。';
    this.log(this.warning);
  }
  save(draft,remove,{writes,retire}){
    if(!draft.persistence){
      if(remove)fs.rmSync(this.file,{force:true});
      for(const file of retire)try{fs.rmSync(file,{force:true});}catch{this.cleanupFailure();}
      return;
    }
    const temporary=`${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try{
      fs.mkdirSync(path.dirname(this.file),{recursive:true});
      if(writes.length)fs.mkdirSync(this.archiveDir,{recursive:true});
      for(const {file,session} of writes)fs.writeFileSync(file,JSON.stringify(session),{flag:'wx'});
      fs.writeFileSync(temporary,JSON.stringify(draft));
      fs.renameSync(temporary,this.file);
    }catch(error){
      try{fs.rmSync(temporary,{force:true});}catch{}
      for(const {file} of writes)try{fs.rmSync(file,{force:true});}catch{}
      throw this.writeError(error);
    }
    for(const file of retire)try{fs.rmSync(file,{force:true});}catch{this.cleanupFailure();}
  }
  async saveAsync(draft,remove,{writes,retire}){
    if(!draft.persistence){
      if(remove)await fs.promises.rm(this.file,{force:true});
      for(const file of retire)try{await fs.promises.rm(file,{force:true});}catch{this.cleanupFailure();}
      return;
    }
    const temporary=`${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try{
      await fs.promises.mkdir(path.dirname(this.file),{recursive:true});
      if(writes.length)await fs.promises.mkdir(this.archiveDir,{recursive:true});
      for(const {file,session} of writes)await fs.promises.writeFile(file,JSON.stringify(session),{flag:'wx'});
      await fs.promises.writeFile(temporary,JSON.stringify(draft));
      await fs.promises.rename(temporary,this.file);
    }catch(error){
      try{await fs.promises.rm(temporary,{force:true});}catch{}
      for(const {file} of writes)try{await fs.promises.rm(file,{force:true});}catch{}
      throw this.writeError(error);
    }
    for(const file of retire)try{await fs.promises.rm(file,{force:true});}catch{this.cleanupFailure();}
  }
  writeError(error){
    this.log('会话写入失败：'+String(error.message||error));
    return new Error('对话记录没有保存成功，请检查磁盘空间后重试。',{cause:error});
  }
  update(change,{remove=false,openId,clear=false}={}){
    const select=()=>this.archive.filter(item=>!item.messages&&(remove||item.id===openId));
    const prepare=loaded=>{
      const draft={persistence:this.persistence,activeId:this.activeId,sessions:this.sessions.map(session=>({...session})),
        archive:this.archive.map(item=>loaded.has(item)?{id:item.id,title:item.title,updatedAt:item.updatedAt,messages:loaded.get(item)}:{...item})};
      change(draft);
      this.keepRecent(draft);
      return draft;
    };
    const commit=draft=>{Object.assign(this,draft);return this.snapshot();};
    if(!this.asyncStorage){
      const draft=prepare(new Map(select().map(item=>[item,this.loadArchive(item)])));
      const plan=this.stage(draft);
      if(clear||remove)this.sweepPlan(plan);
      this.save(draft,remove,plan);
      return commit(draft);
    }
    // Serialize complete changes, including privacy toggles. A failed write
    // cannot roll back a later mutation or expose an unsaved draft as current.
    const operation=this.pending.then(async()=>{
      const loaded=new Map();
      for(const item of select())loaded.set(item,await this.loadArchive(item));
      const draft=prepare(loaded);
      const plan=this.stage(draft);
      if(clear||remove)await this.sweepPlan(plan);
      await this.saveAsync(draft,remove,plan);
      return commit(draft);
    });
    this.pending=operation.then(()=>{},()=>{});
    return operation;
  }
  sweepPlan(plan){
    // Also clean leftovers from a previous interrupted write on an explicit wipe.
    const add=names=>{plan.retire=names.filter(name=>ARCHIVE_NAME.test(name)).map(name=>path.join(this.archiveDir,name));};
    const fail=error=>{if(error.code!=='ENOENT')throw Error('无法清理本机归档，请检查文件权限。');};
    if(this.asyncStorage)return fs.promises.readdir(this.archiveDir).then(add,fail);
    try{add(fs.readdirSync(this.archiveDir));}catch(error){fail(error);}
  }
  async flush(){
    let pending;
    do{pending=this.pending;await pending;}while(pending!==this.pending);
  }
  find(id,sessions=this.sessions){return sessions.find(item=>item.id===id);}
  snapshot(){
    const messages=this.find(this.activeId)?.messages||[];
    return {persistence:this.persistence,activeId:this.activeId,sessions:this.sessions.map(summary),
      messages:this.hasAttachment?messages.map(item=>availableMessage(item,this.hasAttachment)):messages,
      archive:this.archive.map(summary),warning:this.warning||''};
  }
  addSession(draft,id=randomUUID()){
    const session={id,title:'新对话',updatedAt:Date.now(),messages:[]};
    draft.activeId=id;
    draft.sessions.unshift(session);
    return session;
  }
  requireSession(draft,id){
    const session=this.find(typeof id==='string'?id:'',draft.sessions);
    if(!session)throw new Error('对话不存在');
    return session;
  }
  create(){return this.update(draft=>{this.addSession(draft);});}
  open(id){
    return this.update(draft=>{
      const index=draft.archive.findIndex(item=>item.id===id);
      if(index>=0)draft.sessions.unshift(...draft.archive.splice(index,1));
      const session=this.requireSession(draft,id);
      draft.sessions=[session,...draft.sessions.filter(other=>other!==session)];
      draft.activeId=session.id;
    },{openId:id});
  }
  async export(id){
    await this.flush();
    const item=this.find(id);
    if(item)return exportText(item);
    const archived=this.find(id,this.archive);
    if(!archived)throw Error('对话不存在');
    return exportText({...archived,messages:await this.loadArchive(archived)});
  }
  rename(id,value){
    return this.update(draft=>{
      const session=this.requireSession(draft,id);
      const name=typeof value==='string'?value.replace(/\s+/g,' ').trim():'';
      if(!name||name.length>MAX_TITLE)throw new Error('标题应为 1～40 个字符');
      session.title=name;
    });
  }
  remove(id){
    return this.update(draft=>{
      const index=draft.archive.findIndex(item=>item.id===id);
      if(index>=0){draft.archive.splice(index,1);return;}
      const session=this.requireSession(draft,id);
      draft.sessions=draft.sessions.filter(item=>item!==session);
      if(draft.activeId===session.id)draft.activeId=draft.sessions[0]?.id||'';
      if(!draft.sessions.length)this.addSession(draft);
    });
  }
  store(id,messages,input={id,messages}){
    if(JSON.stringify(input).length>MAX_CONVERSATION_PAYLOAD)throw new Error('这段对话已达到本机保存上限，请新建对话后继续。');
    if(!Array.isArray(messages)||messages.length>MAX_MESSAGES+2)throw new Error('消息列表无效');
    const normalized=messages.map(message);
    const key=typeof id==='string'&&ID.test(id)?id:undefined;
    return this.update(draft=>{
      const session=key?this.requireSession(draft,key):this.addSession(draft);
      if(normalized.length>MAX_MESSAGES&&(session.messages.length!==normalized.length-2||
         !session.messages.every((item,i)=>item.id===normalized[i].id)))throw Error('消息列表无效');
      session.messages=normalized;
      this.splitLong(draft,session);
      if(!session.title||session.title==='新对话')session.title=derivedTitle(session.messages);
      session.updatedAt=Date.now();
      draft.activeId=session.id;
    });
  }
  clear(){
    return this.update(draft=>{
      if(this.unreadable)throw Error('原文件未能读取，已避免覆盖本机记录。');
      draft.sessions=[];draft.archive=[];this.addSession(draft);
    },{clear:true});
  }
  setPersistence(enabled){
    if(typeof enabled!=='boolean')throw new Error('会话保存开关无效');
    if(this.unreadable)throw Error('原文件未能读取，已避免覆盖本机记录。');
    return this.update(draft=>{draft.persistence=enabled;},{remove:!enabled});
  }
}
module.exports={Conversations,conversationMessage:message,MAX_CONVERSATION_PAYLOAD};
