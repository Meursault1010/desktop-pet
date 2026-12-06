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
class SelectionWatcher extends EventEmitter {
 constructor({exclude=()=>[],suppressClipboard=()=>{},launch=spawn,read=query,getExecutable=executable}={}){super();Object.assign(this,{exclude,suppressClipboard,launch,read,getExecutable});this.generation=0;}
 start(){
  if(this.child)return;const exe=this.getExecutable(),generation=++this.generation;
  this.child=this.launch(exe,['watch',[process.pid,...this.exclude()].join(',')],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  let pending='';this.child.stdout.setEncoding('utf8');this.child.stdout.on('data',chunk=>{
   pending+=chunk;if(pending.length>65536){pending='';return;}
   const lines=pending.split('\n');pending=lines.pop();for(const line of lines){try{
    const event=JSON.parse(line);
    if(generation!==this.generation||!Number.isFinite(event.x)||!Number.isFinite(event.y))continue;
    if(event.kind==='pointer-down'){
     this.ticket=(this.ticket||0)+1;
     this.queued=null;
     this.emit('pointer-down',{x:event.x,y:event.y});
    }
    else if(event.kind==='selection'&&/^\d{1,20}$/.test(event.hwnd))void this.capture(exe,event,generation);
   }catch{}}
  });
  const child=this.child;
  const unavailable=()=>{if(generation===this.generation&&this.child===child){this.child=null;this.emit('unavailable');}};
  child.once('error',unavailable);
  child.once('exit',unavailable);
 }
 async capture(exe,event,generation){
  const ticket=this.ticket=(this.ticket||0)+1;
  if(this.busy){this.queued={exe,event,generation};return;}this.busy=true;
  try{
   let result={};
   try{result=await this.read(exe,['uia',event.hwnd,String(event.x),String(event.y)]);}catch{/* Let this selection use the copy fallback. */}
   if(generation!==this.generation||ticket!==this.ticket||result.blocked)return;
   if(typeof result.text!=='string'||!result.text.trim()){
    this.suppressClipboard(4000);
    try{
     result=await this.read(exe,['copy',event.hwnd],1800);
     if(result.retryable){
      await delay(120);
      if(generation!==this.generation||ticket!==this.ticket)return;
      result=await this.read(exe,['copy',event.hwnd],1800);
     }
    }catch{return;}
    finally{this.suppressClipboard(800);}
   }
   if(generation===this.generation&&ticket===this.ticket&&typeof result.text==='string'&&result.text.trim())this.emit('text',{...event,text:result.text.trim()});
  }finally{this.busy=false;const next=this.queued;this.queued=null;if(next&&next.generation===this.generation)void this.capture(next.exe,next.event,next.generation);}
 }
 stop(){this.generation++;this.queued=null;this.child?.kill();this.child=null;}
}
module.exports={SelectionWatcher,query,executable,raiseSelectionPopup,captureMonitor};
