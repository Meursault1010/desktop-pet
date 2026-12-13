'use strict';
const {spawn}=require('node:child_process');
const {EventEmitter}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const path=require('node:path');
const fs=require('node:fs');
function executable(){
 const root=path.resolve(__dirname,'../../../..');
 const packaged=path.join(process.resourcesPath||'','selection/yuki-selection.exe');
 const file=fs.existsSync(packaged)?packaged:path.join(root,'.electron-build/selection/yuki-selection.exe');
 if(!fs.existsSync(file))throw Error('取词组件未安装，请运行 build-selection.ps1 并重新打包');
 return file;
}
function query(exe,args,timeout=1200){
 return new Promise((resolve,reject)=>{
  const child=spawn(exe,args,{windowsHide:true,stdio:['ignore','pipe','ignore']});let output='',settled=false;
  const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
  const timer=setTimeout(()=>{child.kill();finish(Error('timeout'));},timeout);
  child.on('error',()=>finish(Error('unavailable')));
  child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{output+=chunk;if(output.length>50000){child.kill();finish(Error('overflow'));}});
  child.on('close',()=>{try{finish(null,JSON.parse(output.trim()));}catch{finish(Error('unavailable'));}});
 });
}
async function raiseSelectionPopup(nativeHandle){
 const hwnd=nativeHandle.length===8?nativeHandle.readBigUInt64LE():nativeHandle.readUInt32LE();
 const result=await query(executable(),['raise-popup',String(hwnd),String(process.pid)]);
 return result.raised===true;
}
async function captureMonitor(point,nativeImage,{signal,launch=spawn,getExecutable=executable}={}){
 signal?.throwIfAborted();
 if(![point.x,point.y].every(Number.isSafeInteger))throw Error('截图坐标无效');
 const maxBytes=64*1024*1024;
 const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
 const png=await new Promise((resolve,reject)=>{
  const child=launch(getExecutable(),['capture-monitor',String(point.x),String(point.y)],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  const chunks=[];
  let size=0,settled=false;
  const finish=(error,value)=>{
   if(settled)return;
   settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
   chunks.length=0;
   if(error){child.kill();reject(error);}else resolve(value);
  };
  const abort=()=>finish(signal.reason instanceof Error?signal.reason:new DOMException('屏幕截图已取消','AbortError'));
  const timer=setTimeout(()=>finish(Error('屏幕截图超时')),8000);
  signal?.addEventListener('abort',abort,{once:true});
  child.stdout.on('data',chunk=>{
   if(settled)return;
   size+=chunk.length;
   if(size>maxBytes){finish(Error('屏幕截图过大'));return;}
   chunks.push(chunk);
  });
  child.stdout.once('error',()=>finish(Error('屏幕截图无法读取')));
  child.once('error',()=>finish(Error('屏幕截图组件不可用')));
  child.once('close',code=>{
   if(settled)return;
   if(code!==0||size<pngSignature.length){finish(Error('无法截取当前屏幕'));return;}
   const result=Buffer.concat(chunks,size);
   if(!result.subarray(0,pngSignature.length).equals(pngSignature)){finish(Error('屏幕截图格式无效'));return;}
   finish(null,result);
  });
  if(signal?.aborted)abort();
 });
 signal?.throwIfAborted();
 const image=nativeImage.createFromBuffer(png);
 if(image.isEmpty())throw Error('无法读取屏幕截图');
 return image;
}
// Reuse the native runtime while reading. There is never more than one
// request in flight. A timed-out worker cannot reply to the next request.
class SelectionReader {
 constructor(launch=spawn){this.launch=launch;}
 open(exe){
  clearTimeout(this.idle);
  if(this.child)return this.child;
  const child=this.child=this.launch(exe,['read-loop'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const failed=()=>this.close(child,Error('unavailable'));
  child.once('error',failed);child.once('close',failed);
  child.stdin.on('error',failed);child.stdout.on('error',failed);
  let buffer='';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
   if(this.child!==child)return;
   buffer+=chunk;
   if(buffer.length>50000||!this.pending)return failed();
   if(!buffer.includes('\n'))return;
   try{
    const response=JSON.parse(buffer);buffer='';
    if(!response||typeof response!=='object')return failed();
    this.pending(null,response);
   }catch{failed();}
  });
  this.armIdle(child);
  return child;
 }
 armIdle(child){
  clearTimeout(this.idle);
  this.idle=setTimeout(()=>this.close(child),30000);
  this.idle.unref();
 }
 close(child=this.child,error=Error('unavailable')){
  if(!child||child!==this.child)return;
  clearTimeout(this.idle);this.child=null;
  this.pending?.(error);
  child.kill();
 }
 async read(exe,[mode,hwnd,x=0,y=0],timeout,signal,pid){
  signal?.throwIfAborted();
  if(!Number.isSafeInteger(pid)||pid<=0)return query(exe,[mode,hwnd,String(x),String(y)],timeout);
  if(!['uia','copy'].includes(mode)||!/^\d{1,20}$/.test(hwnd)||![x,y].every(n=>/^-?\d{1,10}$/.test(n)))return {skipped:true};
  if(this.pending)throw Error('busy');
  const child=this.open(exe);
  clearTimeout(this.idle);
  return new Promise((resolve,reject)=>{
   const abort=()=>this.close(child,Error('cancelled'));
   const timer=setTimeout(()=>this.close(child,Error('timeout')),timeout);
   this.pending=(error,result)=>{
    this.pending=null;clearTimeout(timer);signal?.removeEventListener('abort',abort);
    if(this.child===child)this.armIdle(child);
    if(error)reject(error);else resolve(result);
   };
   signal?.addEventListener('abort',abort,{once:true});
   try{child.stdin.write([mode,hwnd,x,y,pid].join(' ')+'\n');}
   catch(error){this.close(child,error);}
  });
 }
}
class SelectionWatcher extends EventEmitter {
 constructor({exclude=()=>[],suppressClipboard=()=>{},launch=spawn,read,getExecutable=executable}={}){
  super();Object.assign(this,{exclude,suppressClipboard,launch,getExecutable});this.generation=0;
  if(!read)this.reader=new SelectionReader(launch);
  this.read=read||this.reader.read.bind(this.reader);
 }
 invalidate(){
  this.ticket=(this.ticket||0)+1;
  this.queued=null;
  // Abort only the read-only query or a retry delay. The clipboard transaction
  // must finish restoring its backup before another selection can use it.
  this.controller?.abort();
  return this.ticket;
 }
 start(){
  if(this.child)return;const exe=this.getExecutable(),generation=++this.generation;
  this.child=this.launch(exe,['watch',[process.pid,...this.exclude()].join(',')],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  let pending='';this.child.stdout.setEncoding('utf8');this.child.stdout.on('data',chunk=>{
   pending+=chunk;if(pending.length>65536){pending='';return;}
   const lines=pending.split('\n');pending=lines.pop();for(const line of lines){try{
    const event=JSON.parse(line);
    if(generation!==this.generation||!Number.isFinite(event.x)||!Number.isFinite(event.y))continue;
    if(event.kind==='pointer-down'){
     this.invalidate();
     this.emit('pointer-down',{x:event.x,y:event.y});
    }
    else if(event.kind==='selection'&&/^\d{1,20}$/.test(event.hwnd))void this.capture(exe,event,generation);
   }catch{}}
  });
  const child=this.child;
  const unavailable=()=>{if(generation===this.generation&&this.child===child){this.child=null;this.generation++;this.invalidate();if(!this.reader?.pending)this.reader?.close();this.emit('unavailable');}};
  child.once('error',unavailable);
  child.once('exit',unavailable);
  if(this.reader&&!this.busy)try{this.reader.open(exe);}catch{/* Retry on the first gesture. */}
 }
 async capture(exe,event,generation){
  if(generation!==this.generation)return;
  const ticket=this.invalidate();
  if(this.busy){this.queued={exe,event,generation};return;}this.busy=true;
  const controller=this.controller=new AbortController(),signal=controller.signal;
  const current=()=>generation===this.generation&&ticket===this.ticket&&!signal.aborted;
  const valid=result=>typeof result.text==='string'&&result.text.trim();
  const uia=async()=>{
   try{return await this.read(exe,['uia',event.hwnd,String(event.x),String(event.y)],1200,signal,event.pid);}
   catch{return {error:'unavailable'};}
  };
  try{
   const started=Date.now();
   let result=await uia();
   if(!current()||result.blocked||result.skipped)return;
   if(!valid(result)){
    // With a warm worker WPS may still be committing the mouse-up selection.
    const settle=event.reader?55-(Date.now()-started):0;
    if(settle>0)await delay(settle,null,{signal});
    if(!current())return;
    this.suppressClipboard(4000);
    try{
     for(let attempt=0;attempt<2;attempt++){
      try{result=await this.read(exe,['copy',event.hwnd],1800,undefined,event.pid);}
      catch{result={error:'unavailable'};}
      if(!current()||result.blocked||result.skipped)return;
      if(valid(result)||attempt||!(result.retryable||event.reader&&result.error==='unavailable'))break;
      await delay(event.reader?65:120,null,{signal});
      if(!current())return;
      if(event.reader){
       result=await uia();
       if(!current()||result.blocked||result.skipped)return;
       if(valid(result))break;
       this.suppressClipboard(2000);
      }
     }
    }finally{this.suppressClipboard(800);}
   }
   if(!current())return;
   if(valid(result))this.emit('text',{...event,text:result.text.trim()});
   else if(event.reader===true)this.emit('unreadable',{x:event.x,y:event.y});
  }catch(error){if(!signal.aborted)throw error;}
  finally{
   this.busy=false;this.controller=null;
   const next=this.queued;this.queued=null;
   if(next&&next.generation===this.generation)void this.capture(next.exe,next.event,next.generation);
   else if(!this.child&&generation!==this.generation)this.reader?.close();
  }
 }
 stop(){this.generation++;const child=this.child;this.child=null;this.invalidate();child?.kill();if(!this.reader?.pending)this.reader?.close();}
}
module.exports={SelectionWatcher,SelectionReader,query,executable,raiseSelectionPopup,captureMonitor};
