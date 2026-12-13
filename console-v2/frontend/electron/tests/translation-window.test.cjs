'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {TranslationWindows}=require('../main/translation-windows.cjs');
function setup(ocr){
 const handlers=new Map(),area={x:0,y:0,width:1920,height:1080};let bounds={x:200,y:160,width:420,height:360};
 const windows=new TranslationWindows({ipcMain:{handle:(name,callback)=>handlers.set(name,callback)},screen:{getDisplayNearestPoint:()=>({workArea:area})},translation:{cancel(){},snapshot:()=>({})},ocr,raisePopup:async()=>true});
 windows.guard=()=>{};
 windows.popup={getBounds:()=>({...bounds}),setPosition:(x,y)=>{bounds={...bounds,x,y};},setSize:(width,height)=>{bounds={...bounds,width,height};},hide(){},isDestroyed:()=>false,isVisible:()=>true};
 return {windows,gesture:input=>handlers.get('yuki:translation-gesture')({},input),captureRegion:region=>handlers.get('yuki:capture-region')({},region),control:name=>handlers.get('yuki:translation-control')({},name),edit:value=>handlers.get('yuki:translation-edit')({},value),bounds:()=>({...bounds})};
}
test('quick queued window drag uses event coordinates and keeps the title reachable',()=>{
 const {gesture,bounds}=setup();
 gesture({phase:'start',kind:'move',x:300,y:200});gesture({phase:'update',x:450,y:260});gesture({phase:'end'});
 assert.deepEqual(bounds(),{x:350,y:220,width:420,height:360});
 gesture({phase:'start',kind:'move',x:450,y:260});gesture({phase:'update',x:-9000,y:-9000});gesture({phase:'end'});
 assert.equal(bounds().x,-356);assert.equal(bounds().y,0);
});
test('resize preserves the top-left, enforces minimum size and remembers the chosen size',()=>{
 const {windows,gesture,bounds}=setup();
 gesture({phase:'start',kind:'resize',x:600,y:500});gesture({phase:'update',x:900,y:680});gesture({phase:'end'});
 assert.deepEqual(bounds(),{x:200,y:160,width:720,height:540});assert.deepEqual(windows.popupSize,{width:720,height:540});
 gesture({phase:'start',kind:'resize',x:900,y:680});gesture({phase:'update',x:-500,y:-500});gesture({phase:'end'});
 assert.deepEqual(bounds(),{x:200,y:160,width:320,height:240});
 windows.dismiss();gesture({phase:'update',x:9999,y:9999});assert.equal(bounds().width,320);
});
test('window gesture rejects malformed coordinates and unauthorized bounds fields',()=>{
 const {gesture}=setup();
 for(const input of [null,{phase:'start',kind:'exec',x:0,y:0},{phase:'update',x:Infinity,y:0},{phase:'update',x:'10',y:0},{phase:'start',kind:'move',x:0,y:0,width:9999}])assert.throws(()=>gesture(input),/窗口/);
});
test('outside clicks dismiss completed inactive popups using logical screen coordinates',()=>{
 const {windows}=setup();let phase='loading',closed=0,awaitingContinuation=false;
 windows.translation.snapshot=()=>({phase,awaitingContinuation});
 windows.screen.screenToDipPoint=({x,y})=>({x:x/2,y:y/2});
 Object.assign(windows.popup,{isDestroyed:()=>false,isVisible:()=>true,hide:()=>{closed++;}});
 windows.dismissOutside({x:200,y:200});assert.equal(closed,0);
 phase='done';
 windows.dismissOutside({x:600,y:400});assert.equal(closed,0);
 windows.gesture={kind:'move'};
 windows.dismissOutside({x:200,y:200});assert.equal(closed,0);
 windows.gesture=null;
 awaitingContinuation=true;
 windows.dismissOutside({x:200,y:200});assert.equal(closed,0);
 awaitingContinuation=false;
 windows.dismissOutside({x:200,y:200});assert.equal(closed,1);
 phase='error';
 windows.dismissOutside({x:200,y:200});assert.equal(closed,2);
});
test('a failed popup load is replaced before showing the translation',async()=>{
 let created=0,shown=0,raised=0;
 class Popup extends EventEmitter {
  constructor(){super();this.attempt=++created;this.webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler(){},send(){}});}
  setMenuBarVisibility(){} setBounds(){} showInactive(){shown++;}
  getNativeWindowHandle(){return Buffer.alloc(8);}
  setAlwaysOnTop(value,level){assert.equal(shown,1);assert.equal(value,true);assert.equal(level,'floating');raised++;}
  isDestroyed(){return !!this.destroyed;}
  destroy(){this.destroyed=true;this.emit('closed');}
  async loadURL(){if(this.attempt===1)throw Error('renderer unavailable');}
 }
 const {windows}=setup();windows.popup=null;windows.BrowserWindow=Popup;
 windows.translation.enabled=true;windows.translation.state={method:'selection'};
 windows.translation.snapshot=()=>windows.translation.state;
 windows.screen.screenToDipPoint=point=>point;
 await windows.show({x:10,y:20});
 assert.equal(created,2);assert.equal(shown,1);assert.equal(raised,1);
 windows.popup.emit('resize');
 assert.deepEqual(windows.popupSize,{width:420,height:360});
 windows.popup.emit('will-resize',{}, {width:500,height:400});
 assert.deepEqual(windows.popupSize,{width:500,height:400});
});
test('a hidden popup is released while its chosen size survives and reuse cancels disposal',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {windows}=setup();let visible=true,released=0,joining=false;
 windows.popupIdleMs=30;
 windows.translation.snapshot=()=>({phase:'done',awaitingContinuation:joining});
 Object.assign(windows.popup,{
  hide(){visible=false;},showInactive(){visible=true;},isVisible:()=>visible,isDestroyed:()=>released>0,
  destroy(){released++;},setAlwaysOnTop(){},getNativeWindowHandle:()=>Buffer.alloc(8)
 });
 windows.popupSize={width:500,height:400};
 windows.dismiss();t.mock.timers.tick(29);
 assert.equal(released,0);assert.equal(visible,false);
 windows.restorePopup();t.mock.timers.tick(30);
 assert.equal(released,0);assert.equal(visible,true);
 windows.dismiss();joining=true;t.mock.timers.tick(30);
 assert.equal(released,0);
 joining=false;windows.dismiss();t.mock.timers.tick(30);
 assert.equal(released,1);assert.deepEqual(windows.popupSize,{width:500,height:400});
});
test('screen capture requests just the selected mixed-DPI display and can fall back',async()=>{
 const {windows}=setup();
 const display={id:21,bounds:{x:-1536,y:48,width:1536,height:864},size:{width:1536,height:864},scaleFactor:1.25};
 const shot={isEmpty:()=>false,getSize:()=>({width:1920,height:1080})};
 const fallback={isEmpty:()=>false};
 let calls=0;
 windows.screen.dipToScreenPoint=center=>{
  assert.deepEqual(center,{x:-768,y:480});return {x:-960,y:600};
 };
 windows.captureDisplay=async(point,_image,{signal})=>{
  assert.deepEqual(point,{x:-960,y:600});assert.ok(!signal.aborted);return shot;
 };
 windows.desktopCapturer={getSources:async options=>{
  calls++;
  assert.deepEqual(options,{types:['screen'],thumbnailSize:{width:1920,height:1080}});
  return [{display_id:'2',thumbnail:{}},{display_id:'21',thumbnail:fallback}];
 }};
 const request=new AbortController();
 assert.equal(await windows.screenshot(display,request.signal),shot);
 assert.equal(calls,0);
 windows.captureDisplay=async()=>{throw Error('unavailable');};
 assert.equal(await windows.screenshot(display,request.signal),fallback);
 assert.equal(calls,1);
 request.abort();
 await assert.rejects(windows.screenshot(display,request.signal),{name:'AbortError'});
 assert.equal(calls,1);
});
test('a small OCR crop is enlarged, and a failed second page preserves the pending text',async()=>{
 let fail=true;
 const {windows,captureRegion}=setup({async recognize(){if(fail)throw Error('没有识别到文字');return {text:'before the guests arrived.'};}});
 const state={awaitingContinuation:true,phase:'done',source:'She opened the door',text:'她打开了门。'};
 const selections=[];let cropped,resized,restored=0;
 Object.assign(windows.translation,{
  enabled:true,generation:1,snapshot:()=>({...state}),update:change=>Object.assign(state,change),
  async acceptSelection(event,method){selections.push({event,method});state.awaitingContinuation=false;}
 });
 windows.restorePopup=()=>{restored++;};
 const prepareCrop=()=>{
  windows.overlay={getContentBounds:()=>({x:120,y:0,width:600,height:400}),destroy(){}};
  windows.captureImage={getSize:()=>({width:1200,height:1000}),crop:rect=>{
   cropped=rect;
   return {getSize:()=>({width:rect.width,height:rect.height}),resize:options=>{resized=options;return {toPNG:()=>Buffer.alloc(1)};}};
  }};
 };
 const region={x:10,y:20,width:80,height:20};
 prepareCrop();await captureRegion(region);
 assert.equal(restored,1);assert.equal(state.awaitingContinuation,true);assert.equal(state.source,'She opened the door');assert.match(state.error,/没有识别到文字/);assert.equal(state.offerCapture,true);
 assert.deepEqual(cropped,{x:20,y:50,width:160,height:50});
 assert.deepEqual(resized,{width:346,height:108,quality:'best'});
 fail=false;prepareCrop();await captureRegion(region);
 assert.deepEqual(selections,[{event:{text:'before the guests arrived.',x:210,y:40},method:'ocr'}]);
 assert.equal(state.awaitingContinuation,false);
});

test('manual OCR requires a visible fallback, and cancelling the overlay restores its original state',async()=>{
 const {windows,control,captureRegion,edit}=setup();
 const state={phase:'error',offerCapture:false,source:''};
 let captures=0,restored=0,edits=0,visible=true;
 Object.assign(windows.translation,{enabled:true,snapshot:()=>({...state}),edit:async()=>{edits++;}});
 windows.popup.isVisible=()=>visible;
 windows.restorePopup=()=>{restored++;};
 windows.capture=async()=>{captures++;};
 await control('capture');assert.equal(captures,0);
 state.offerCapture=true;visible=false;
 await control('capture');await edit('stale draft');assert.equal(captures,0);assert.equal(edits,0);
 visible=true;await control('capture');assert.equal(captures,1);
 windows.restoreOnCancel=true;windows.overlay={destroy(){}};
 await captureRegion(null);assert.equal(restored,1);assert.equal(state.offerCapture,true);
 windows.overlay={destroy(){}};await captureRegion(null);assert.equal(restored,1);
});

test('cancelling continuation during OCR stops recognition and discards a late result',async()=>{
 let finish,signal,submitted=0,visible=false;
 const {windows,captureRegion,control}=setup({recognize:(_image,options)=>{
  signal=options.signal;return new Promise(resolve=>{finish=resolve;});
 }});
 const state={awaitingContinuation:true,phase:'done',source:'She opened the door'};
 Object.assign(windows.translation,{enabled:true,generation:1,snapshot:()=>({...state}),
  update:change=>Object.assign(state,change),setContinuation:enabled=>Object.assign(state,{awaitingContinuation:enabled,readingNext:false}),
  acceptSelection:()=>{submitted++;}});
 windows.restorePopup=()=>{visible=true;};
 windows.overlay={getContentBounds:()=>({x:0,y:0,width:400,height:300}),destroy(){}};
 windows.captureImage={getSize:()=>({width:400,height:300}),crop:()=>({getSize:()=>({width:250,height:120}),toPNG:()=>Buffer.alloc(1)})};
 const pending=captureRegion({x:2,y:10,width:250,height:120});
 assert.equal(visible,true);assert.equal(state.readingNext,true);
 await control('continue');assert(signal.aborted);assert.equal(state.awaitingContinuation,false);
 finish({text:'another page'});await pending;assert.equal(submitted,0);assert.equal(state.source,'She opened the door');
});
