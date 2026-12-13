'use strict';
const path=require('node:path');
const {webPreferences,harden,trusted}=require('./security.cjs');
const {popupBounds}=require('./translation.cjs');
const {raiseSelectionPopup,captureMonitor}=require('./selection.cjs');
const POPUP_IDLE_MS=30_000;
class TranslationWindows {
 constructor({BrowserWindow,screen,desktopCapturer,ipcMain,nativeImage,clipboard,translation,ocr,captureDisplay=captureMonitor,raisePopup=raiseSelectionPopup,popupIdleMs=POPUP_IDLE_MS}){
  Object.assign(this,{BrowserWindow,screen,desktopCapturer,ipcMain,nativeImage,clipboard,translation,ocr,captureDisplay,raisePopup,popupIdleMs});
  ipcMain.handle('yuki:translation-view',event=>{this.guard(event,this.popup);return translation.snapshot();});
  ipcMain.handle('yuki:translation-edit',async(event,source)=>{
   this.guard(event,this.popup);
   if(!this.popup.isVisible()||translation.snapshot().awaitingContinuation)return translation.snapshot();
   if(typeof source!=='string'||source.length>4000)throw Error('原文长度无效');
   const value=source.trim();
   if(!value){translation.cancel();translation.update({source:'',text:'',error:'',target:'',phase:'idle',offerCapture:false});return translation.snapshot();}
   await translation.edit(value);return translation.snapshot();
  });
  ipcMain.handle('yuki:translation-gesture',(event,input)=>{
   this.guard(event,this.popup);
   if(!input||Object.keys(input).some(key=>!['phase','kind','x','y'].includes(key))||!['start','update','end'].includes(input.phase))throw Error('窗口操作无效');
   if(input.phase!=='end'&&![input.x,input.y].every(value=>Number.isFinite(value)&&Math.abs(value)<=1000000))throw Error('窗口坐标无效');
   if(input.phase==='start'){
    if(!['move','resize'].includes(input.kind))throw Error('窗口操作无效');
    this.gesture={kind:input.kind,point:{x:input.x,y:input.y},bounds:this.popup.getBounds()};return;
   }
   if(input.phase==='end'){this.gesture=null;return;}
   if(!this.gesture)return;
   const {kind,point,bounds}=this.gesture,cursor={x:input.x,y:input.y},dx=cursor.x-point.x,dy=cursor.y-point.y;
   const area=screen.getDisplayNearestPoint(kind==='move'?cursor:{x:bounds.x,y:bounds.y}).workArea;
   if(kind==='move'){
    const x=Math.round(Math.max(area.x-bounds.width+64,Math.min(bounds.x+dx,area.x+area.width-64))),y=Math.round(Math.max(area.y,Math.min(bounds.y+dy,area.y+area.height-40)));
    // Keep the dimensions captured at pointerdown. Frameless Windows windows
    // can report a transient size while moving (especially across DPI areas);
    // setBounds makes a move incapable of changing the popup's size.
    if(typeof this.popup.setBounds==='function')this.popup.setBounds({x,y,width:bounds.width,height:bounds.height});
    else this.popup.setPosition(x,y);
   }
   else{const width=Math.round(Math.max(320,Math.min(bounds.width+dx,area.x+area.width-bounds.x))),height=Math.round(Math.max(240,Math.min(bounds.height+dy,area.y+area.height-bounds.y)));this.popup.setSize(width,height);this.popupSize={width,height};}
  });
  ipcMain.handle('yuki:translation-control',async(event,name)=>{
   this.guard(event,this.popup);
   if(name==='close'){this.dismiss();return;}
   if(name==='capture'){
    if(!this.popup.isVisible()||!translation.snapshot().offerCapture)return;
    try{await this.capture();}
    catch(error){translation.update({error:String(error.message||error).slice(0,300)});}
    return;
   }
   if(name==='continue'){
    const {awaitingContinuation,phase}=translation.snapshot();
    if(awaitingContinuation)this.cancelOCR();
    translation.setContinuation(!awaitingContinuation);
    if(awaitingContinuation&&phase==='idle')void translation.retry();
    return;
   }
   if(name==='copy'){const state=translation.snapshot();if(state.phase!=='done'||!state.text)throw Error('翻译尚未完成');await clipboard.writeText(state.text);return;}
   if(name==='retry'){void translation.retry();return;}
   throw Error('未知翻译操作');
  });
  ipcMain.handle('yuki:capture-image',event=>{this.guard(event,this.overlay);return {image:this.captureImage.toDataURL(),...this.captureImage.getSize()};});
  ipcMain.handle('yuki:capture-region',async(event,region)=>{
   this.guard(event,this.overlay);
   if(region===null){const restore=this.restoreOnCancel;this.closeOverlay();if(restore&&this.shouldRestore())this.restorePopup();return;}
   if(!region||Object.keys(region).sort().join(',')!=='height,width,x,y'||!Object.values(region).every(Number.isFinite))throw Error('框选区域无效');
   const {x,y,width,height}=region,viewport=this.overlay.getContentBounds();
   if(x<0||y<0||width<5||height<5||x+width>viewport.width+1||y+height>viewport.height+1)throw Error('请框选屏幕内的文字区域');
   // The preview stretches to the overlay viewport. Windows can size that
   // viewport to the work area even when the capture covers the entire display.
   const size=this.captureImage.getSize(),sx=size.width/viewport.width,sy=size.height/viewport.height;
   let image=this.captureImage.crop({x:Math.floor(x*sx),y:Math.floor(y*sy),width:Math.max(1,Math.min(size.width-Math.floor(x*sx),Math.round(width*sx))),height:Math.max(1,Math.min(size.height-Math.floor(y*sy),Math.round(height*sy)))});
   const pixels=image.getSize(),scale=Math.min(3,108/pixels.height,1600/pixels.width);
   if(scale>1)image=image.resize({width:Math.round(pixels.width*scale),height:Math.round(pixels.height*scale),quality:'best'});
   const point={x:viewport.x+x+width,y:viewport.y+y+height};
   this.closeOverlay();this.cancelOCR();
   const request=new AbortController();this.ocrRequest=request;
   const generation=++this.captureGeneration,translationGeneration=translation.generation;
   const waiting=translation.snapshot().awaitingContinuation;
   const current=()=>generation===this.captureGeneration&&translationGeneration===translation.generation&&translation.enabled;
   try{
    if(waiting){translation.update({error:'',readingNext:true,offerCapture:false});this.restorePopup();}
    else{translation.update({source:'',text:'',error:'',method:'ocr',phase:'ocr',target:'',offerCapture:false});await this.show(point);}
    if(!current())return;
    const result=await ocr.recognize(image.toPNG(),{screenText:true,signal:request.signal});
    if(!current())return;
    this.ocrRequest=null;
    await translation.acceptSelection({text:result.text,...point},'ocr');
   }catch(error){
    if(!current())return;
    translation.update({...(waiting?{}:{phase:'error'}),error:String(error.message||error).slice(0,300),offerCapture:true,readingNext:false});
   }finally{if(this.ocrRequest===request)this.ocrRequest=null;}
  });
  this.captureGeneration=0;
  this.popupSize={width:420,height:360};
  this.onPointerDown=point=>this.dismissOutside(point);
  this.onNewSelection=()=>this.cancelOCR();
  this.translation.watcher?.on('pointer-down',this.onPointerDown);
  this.translation.watcher?.on('text',this.onNewSelection);
 }
 guard(event,window){if(!trusted(event,window))throw Error('拒绝未知页面的翻译请求');}
 async createPopup(){
  if(this.popup&&!this.popup.isDestroyed()){await this.popupReady;return;}
  this.popup=new this.BrowserWindow({...this.popupSize,minWidth:320,minHeight:240,show:false,frame:false,resizable:true,movable:true,maximizable:false,fullscreenable:false,skipTaskbar:true,backgroundColor:'#f7fbff',webPreferences:{...webPreferences(path.join(__dirname,'../preload/translation.cjs')),backgroundThrottling:false}});
  // Only remember a user resize. Programmatic positioning can round the size
  // at fractional display scaling, which would grow the popup on every show.
  this.popup.on('will-resize',(_event,{width,height})=>{this.popupSize={width,height};});
  const popup=this.popup;
  harden(popup);popup.setMenuBarVisibility(false);
  popup.on('closed',()=>{
   if(this.popup!==popup)return;
   this.clearPopupIdleTimer();this.popup=null;this.popupReady=null;this.gesture=null;
  });
  popup.webContents.on('render-process-gone',()=>{if(!popup.isDestroyed())popup.destroy();});
  this.popupReady=popup.loadURL('yuki://app/translation.html').catch(error=>{
   if(!popup.isDestroyed())popup.destroy();
   throw error;
  });
  await this.popupReady;
 }
 async show(point){
  this.clearPopupIdleTimer();
  const generation=this.translation.generation;
  try{await this.createPopup();}catch(error){
   if(!this.translation.enabled||generation!==this.translation.generation)return;
   await this.createPopup();
  }
  if(!this.translation.enabled||generation!==this.translation.generation||!this.popup||this.popup.isDestroyed())return;
  const logical=this.screen.screenToDipPoint({x:Math.round(point.x),y:Math.round(point.y)});
  // OCR points already use Electron's device independent coordinates.
  const at=this.translation.state.method==='ocr'?point:logical;
  const area=this.screen.getDisplayNearestPoint(at).workArea;
  this.popup.setBounds(popupBounds(at,area,this.popupSize));
  this.restorePopup();
  this.update(this.translation.snapshot());
 }
 restorePopup(){
  const popup=this.popup;
  if(!popup||popup.isDestroyed())return;
  this.clearPopupIdleTimer();
  popup.showInactive();
  // Assign the topmost level after mapping the window. Raising an inactive
  // window within its current level can leave it below the reader on Windows.
  popup.setAlwaysOnTop(true,'floating');
  if(process.platform==='win32')void this.raisePopup(popup.getNativeWindowHandle()).catch(()=>{});
 }
 update(state){if(this.popup&&!this.popup.isDestroyed())this.popup.webContents.send('yuki:translation-result',state);}
 dismissOutside(point){
  const popup=this.popup;
  if(!popup||popup.isDestroyed()||!popup.isVisible()||this.gesture)return;
  const state=this.translation.snapshot();
  if(!['done','error'].includes(state.phase)||state.awaitingContinuation)return;
  const {x,y}=this.screen.screenToDipPoint(point);
  const bounds=popup.getBounds();
  if(x<bounds.x||y<bounds.y||x>=bounds.x+bounds.width||y>=bounds.y+bounds.height)this.dismiss();
 }
 clearPopupIdleTimer(){clearTimeout(this.popupIdleTimer);this.popupIdleTimer=null;}
 cancelOCR(){
  if(!this.ocrRequest)return;
  this.captureGeneration++;this.ocrRequest.abort();this.ocrRequest=null;
 }
 dismiss(){
  this.cancelOCR();
  this.captureGeneration++;this.captureRequest?.abort();this.gesture=null;
  this.translation.cancel();this.translation.setContinuation?.(false);
  const popup=this.popup;
  if(!popup||popup.isDestroyed())return;
  popup.hide();
  if(this.popupIdleTimer)return;
  this.popupIdleTimer=setTimeout(()=>{
   this.popupIdleTimer=null;
   if(this.popup!==popup||popup.isDestroyed()||popup.isVisible()||this.translation.snapshot().awaitingContinuation)return;
   popup.destroy();
  },this.popupIdleMs);
  this.popupIdleTimer.unref();
 }
 closeOverlay(){
  const overlay=this.overlay;
  this.overlay=null;this.captureImage=null;this.restoreOnCancel=false;
  if(overlay&&!overlay.isDestroyed?.())overlay.destroy();
 }
 shouldRestore(){
  const state=this.translation.snapshot();
  return !!(this.translation.enabled&&(state.awaitingContinuation||state.offerCapture));
 }
 async screenshot(display,signal){
  if(this.captureDisplay&&this.screen.dipToScreenPoint){
   try{
    const bounds=display.bounds;
    const center={x:bounds.x+Math.floor(bounds.width/2),y:bounds.y+Math.floor(bounds.height/2)};
    const point=this.screen.dipToScreenPoint(center);
    const image=await this.captureDisplay(point,this.nativeImage,{signal});
    const size=image.getSize();
    if(!image.isEmpty()&&Math.abs(size.width-bounds.width*display.scaleFactor)<=1&&Math.abs(size.height-bounds.height*display.scaleFactor)<=1)return image;
   }catch{signal.throwIfAborted();}
  }
  signal.throwIfAborted();
  const sources=await this.desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:Math.ceil(display.size.width*display.scaleFactor),height:Math.ceil(display.size.height*display.scaleFactor)}});
  signal.throwIfAborted();
  const thumbnail=sources.find(item=>item.display_id===String(display.id))?.thumbnail;
  if(!thumbnail||thumbnail.isEmpty())throw Error('无法截取当前屏幕，请检查屏幕捕获权限');
  return thumbnail;
 }
 async capture(){
  if(!this.translation.enabled)throw Error('请先开启划线翻译模式');
  if(this.overlay||this.capturing||this.ocrRequest)return;
  this.capturing=true;
  const restore=this.shouldRestore()&&this.popup?.isVisible();
  let request;
  try{
   if(restore){this.clearPopupIdleTimer();this.popup.hide();}else this.dismiss();
   this.closeOverlay();
   const generation=this.captureGeneration;
   request=new AbortController();this.captureRequest=request;
   const display=this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());
   await new Promise(resolve=>setTimeout(resolve,100));
   if(request.signal.aborted)return;
   const image=await this.screenshot(display,request.signal);
   if(generation!==this.captureGeneration||!this.translation.enabled)return;
   const overlay=new this.BrowserWindow({...display.bounds,show:false,frame:false,resizable:false,alwaysOnTop:true,skipTaskbar:true,backgroundColor:'#102334',webPreferences:webPreferences(path.join(__dirname,'../preload/capture.cjs'))});
   this.overlay=overlay;this.captureImage=image;this.restoreOnCancel=restore;
   harden(overlay);overlay.setMenuBarVisibility(false);
   const restoreAfterClose=()=>{
    if(this.overlay!==overlay)return;
    this.closeOverlay();
    if(restore&&this.shouldRestore())this.restorePopup();
   };
   overlay.on('closed',restoreAfterClose);
   overlay.webContents.on('render-process-gone',restoreAfterClose);
   await overlay.loadURL('yuki://app/capture.html');
   if(overlay.isDestroyed())return;
   if(generation!==this.captureGeneration||!this.translation.enabled){this.closeOverlay();return;}
   overlay.show();overlay.focus();
  }catch(error){
   this.closeOverlay();
   if(request?.signal.aborted)return;
   if(restore&&this.shouldRestore())this.restorePopup();
   throw error;
  }finally{this.captureRequest=null;this.capturing=false;}
 }
 stop(){this.translation.watcher?.off('pointer-down',this.onPointerDown);this.translation.watcher?.off('text',this.onNewSelection);this.cancelOCR();this.captureGeneration++;this.captureRequest?.abort();this.clearPopupIdleTimer();this.closeOverlay();this.popup?.destroy();this.popup=null;}
}
module.exports={TranslationWindows};
