'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Console}=require('node:console');
const {Writable}=require('node:stream');

const MAX_FILE_BYTES=10*1024*1024;
const MAX_PENDING_BYTES=1024*1024;
const MAX_RECENT_MESSAGES=128;
const REPEAT_WINDOW_MS=30_000;

// A GUI may outlive the shell that launched it. Electron itself calls
// console.error when an IPC handler rejects, even if our code never logs there.
// Keep the diagnostic in a file; a lost terminal must not become a second crash.
function createMainLogger({file,mirror=false,stdout=process.stdout,stderr=process.stderr,maxFileBytes=MAX_FILE_BYTES,maxPendingBytes=MAX_PENDING_BYTES}){
  let pending=[],pendingBytes=0,skipped=0,writing=null,fileBytes;
  const recent=new Map();
  const record=(message,now=Date.now())=>{
    const text=`${new Date(now).toISOString()} ${message}\n`;
    return {text,bytes:Buffer.byteLength(text)};
  };
  async function rotate(from,to){
    try{await fs.rename(from,to);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  async function writeBatch(batch){
    if(fileBytes===undefined){
      await fs.mkdir(path.dirname(file),{recursive:true});
      try{fileBytes=(await fs.stat(file)).size;}catch(error){if(error.code!=='ENOENT')throw error;fileBytes=0;}
      if(fileBytes>maxFileBytes){
        // Keep the pre-upgrade log available without copying it or rotating it into deletion.
        await fs.rename(file,`${file}.legacy-${randomUUID()}`);
        fileBytes=0;
      }
    }
    let group=[],groupBytes=0;
    const writeGroup=async()=>{
      if(!groupBytes)return;
      await fs.appendFile(file,group.join(''));
      fileBytes+=groupBytes;group=[];groupBytes=0;
    };
    for(const entry of batch){
      if(fileBytes+groupBytes+entry.bytes>maxFileBytes&&fileBytes+groupBytes>0){
        await writeGroup();
        await rotate(`${file}.1`,`${file}.2`);
        await rotate(file,`${file}.1`);
        fileBytes=0;
      }
      group.push(entry.text);groupBytes+=entry.bytes;
    }
    await writeGroup();
  }
  async function drain(){
    while(pending.length||skipped){
      const batch=pending;pending=[];pendingBytes=0;
      if(skipped){batch.push(record(`Omitted ${skipped} diagnostics while the log writer was busy.`));skipped=0;}
      try{await writeBatch(batch);}catch{
        // A failed log write must not replace the original operation's error.
        fileBytes=undefined;
      }
    }
  }
  function scheduleWrite(){
    if(writing)return;
    writing=Promise.resolve().then(drain).finally(()=>{
      writing=null;
      if(pending.length||skipped)scheduleWrite();
    });
  }
  function enqueue(entry){
    if(pendingBytes+entry.bytes>maxPendingBytes){skipped++;scheduleWrite();return false;}
    pending.push(entry);pendingBytes+=entry.bytes;scheduleWrite();return true;
  }
  function summarize(message,entry){
    if(entry.repeats){
      enqueue(record(`Suppressed ${entry.repeats} repeated diagnostics: ${message.split('\n',1)[0].slice(0,200)}`));
      entry.repeats=0;
    }
  }
  function append(message){
    if(!file)return;
    const line=String(message).slice(0,8192),now=Date.now();
    const previous=recent.get(line);
    if(previous&&now-previous.at<REPEAT_WINDOW_MS){previous.repeats++;return;}
    if(previous){summarize(line,previous);recent.delete(line);}
    if(!enqueue(record(line,now)))return;
    if(recent.size===MAX_RECENT_MESSAGES){
      const [oldest,entry]=recent.entries().next().value;
      recent.delete(oldest);summarize(oldest,entry);
    }
    recent.set(line,{at:now,repeats:0});
  }
  async function flush(){
    for(const [line,entry] of recent)summarize(line,entry);
    while(writing)await writing;
  }
  const guards=[];
  const sink=(name,terminal)=>{
    let connected=true;
    const disconnected=error=>{
      // Do not suppress unrelated stream failures or general app exceptions.
      if(error.code!=='EPIPE')throw error;
      if(connected){connected=false;append(`[${name}] terminal pipe closed (EPIPE)`);}
    };
    terminal.on('error',disconnected);
    guards.push(()=>terminal.removeListener('error',disconnected));
    return new Writable({write(chunk,_encoding,done){
      append(`[${name}] ${chunk.toString('utf8').trimEnd()}`);
      if(mirror&&connected&&!terminal.destroyed&&!terminal.writableEnded){
        try{terminal.write(chunk);}catch(error){disconnected(error);}
      }
      done();
    }});
  };
  const output=sink('stdout',stdout),errors=sink('stderr',stderr);
  return {console:new Console({stdout:output,stderr:errors,ignoreErrors:false}),
    log:message=>append(message instanceof Error?message.stack||message.message:message),
    flush,
    dispose:()=>{for(const remove of guards)remove();output.end();errors.end();return flush();}};
}
module.exports={createMainLogger};
