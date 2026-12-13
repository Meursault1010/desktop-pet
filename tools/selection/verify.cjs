'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const {query,SelectionReader}=require(path.join(root,'console-v2/frontend/electron/main/selection.cjs'));
async function verify(delayed){
 const fixture=spawn(path.join(root,'.electron-build/selection-test.exe'),delayed?['--delayed-text']:[],{windowsHide:false,stdio:['pipe','pipe','ignore']});
 try{
  fixture.stdout.setEncoding('utf8');let buffer='';
  const value=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('fixture timeout')),5000);fixture.on('error',reject);fixture.stdout.on('data',chunk=>{buffer+=chunk;if(buffer.includes('\n')){clearTimeout(timeout);resolve(JSON.parse(buffer.trim()));}});});
  assert.equal(value.foreground,value.hwnd,'test fixture must own foreground before querying');
  const exe=path.join(root,'.electron-build/selection/yuki-selection.exe');
  const uia=await query(exe,['uia',value.hwnd,String(value.x),String(value.y)],2500);
  assert.ok(uia.text?.includes('Hello Yuki'));
  const reader=new SelectionReader(),other=new SelectionReader();
  let copy;
  try{
   const read=(mode,pid=fixture.pid)=>reader.read(exe,[mode,value.hwnd,value.x,value.y],2500,undefined,pid);
   assert.equal((await read('uia',fixture.pid+1)).skipped,true);
   assert.equal((await read('uia')).text===uia.text,true);
   for(let i=0;i<(delayed?2:4);i++){
    // The preceding reader is still alive but idle, just as it is when
    // another app tries to copy immediately after a translation.
    const worker=!delayed&&i%2?other:reader;
    copy=await worker.read(exe,['copy',value.hwnd],2500,undefined,fixture.pid);
    assert.equal(copy.text,uia.text,delayed?'lost delayed EPUB selection':'incorrect selection');
    assert.equal(copy.restored,true);
   }
  }finally{reader.close();other.close();}
  return {passed:true,uia:uia.text,copy:copy.text,clipboardRestored:copy.restored};
 }finally{fixture.stdin.end('\n');}
}
async function main(){
 const report=await verify(false);
 report.delayedText=(await verify(true)).passed;
 const dir=path.join(root,'docs/验收资料/translation-20261020');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'native-selection.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
