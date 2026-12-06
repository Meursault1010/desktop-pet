'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {test}=require('node:test');
const {captureMonitor}=require('../main/selection.cjs');

function fixture(signal){
 const child=new EventEmitter();
 child.stdout=new PassThrough();
 let killed=0;
 child.kill=()=>{killed++;};
 const image={isEmpty:()=>false};
 const decoded=[];
 const nativeImage={createFromBuffer:buffer=>{decoded.push(buffer);return image;}};
 const launch=(file,args,options)=>{
  assert.equal(file,'selection.fixture');
  assert.deepEqual(args,['capture-monitor','-1200','340']);
  assert.equal(options.windowsHide,true);
  return child;
 };
 const result=captureMonitor({x:-1200,y:340},nativeImage,{signal,launch,getExecutable:()=>'selection.fixture'});
 return {child,result,image,decoded,killed:()=>killed};
}

test('target monitor capture preserves signed physical coordinates and binary output',async()=>{
 const {child,result,image,decoded,killed}=fixture();
 const png=Buffer.from([137,80,78,71,13,10,26,10,255]);
 child.stdout.write(png.subarray(0,2));
 child.stdout.end(png.subarray(2));
 child.emit('close',0);
 assert.equal(await result,image);
 assert.deepEqual(decoded,[png]);
 assert.equal(killed(),0);
});

test('target monitor capture rejects a failed capture or malformed payload before decoding',async()=>{
 for(const code of [0,1]){
  const {child,result,decoded}=fixture();
  child.stdout.end(Buffer.from('unavailable'));
  child.emit('close',code);
  await assert.rejects(result,code===0?/格式无效/:/无法截取/);
  assert.deepEqual(decoded,[]);
 }
});

test('cancelled target monitor capture kills its worker and drops late output',async()=>{
 const controller=new AbortController();
 const {child,result,decoded,killed}=fixture(controller.signal);
 controller.abort();
 child.stdout.end(Buffer.from('obsolete'));
 child.emit('close',0);
 await assert.rejects(result,{name:'AbortError'});
 assert.equal(killed(),1);
 assert.deepEqual(decoded,[]);
});
