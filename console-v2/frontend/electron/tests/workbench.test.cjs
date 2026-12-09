'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {WorkbenchConfig}=require('../main/workbench-config.cjs');

test('new profiles have the shared persona while existing saved choices win',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-persona-'));
 try{
  const file=path.join(dir,'workbench.json');
  const config=new WorkbenchConfig(file);
  assert.match(config.snapshot().persona,/电子世界/);
  assert.equal(config.snapshot().memory,'');
  config.write(config.validate({persona:'我的人设',memory:'我的本机记忆'}));
  const restored=new WorkbenchConfig(file).snapshot();
  assert.equal(restored.persona,'我的人设');
  assert.equal(restored.memory,'我的本机记忆');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
const {validate}=require('../shared/protocol.cjs');
test('workbench config persists allowed appearance and memory without exposing arbitrary fields',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-workbench-'));
 try{const file=path.join(dir,'workbench.json'),c=new WorkbenchConfig(file);
 c.write(c.validate({theme:'dark',memory:'喜欢茉莉花茶',shortcuts:{console:'CommandOrControl+Alt+J'}}));
 assert.equal(new WorkbenchConfig(file).snapshot().memory,'喜欢茉莉花茶');
 assert.equal(c.value.shortcuts.console,'Control+Alt+J');
 assert.throws(()=>c.validate({theme:'wrong'}));assert.throws(()=>c.validate({memory:'x'.repeat(6001)}));
 assert.throws(()=>c.validate({shortcuts:{console:c.value.shortcuts.capture}}));
 assert.throws(()=>c.validate({apiKey:'secret'}));assert.throws(()=>c.validate({reduced:1}));
 const snapshot=c.snapshot();snapshot.shortcuts.console='broken';assert.notEqual(c.value.shortcuts.console,'broken');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('UI, corner placement and temporary focus use bounded sidecar commands',()=>{
 assert.doesNotThrow(()=>validate('set_focus',{enabled:true}));
 assert.doesNotThrow(()=>validate('set_focus',{enabled:true,phase:'break',remaining:300}));
 assert.throws(()=>validate('set_focus',{enabled:'true'}));assert.throws(()=>validate('set_focus',{enabled:true,quiet:true}));
 assert.throws(()=>validate('set_focus',{enabled:true,phase:'idle'}));
 assert.throws(()=>validate('set_focus',{enabled:true,remaining:86401}));
 assert.throws(()=>validate('set_focus',{enabled:true,remaining:1.5}));
 assert.doesNotThrow(()=>validate('go_corner',{}));assert.throws(()=>validate('go_corner',{x:10}));
 assert.doesNotThrow(()=>validate('configure_ui',{theme:'mist',bubble:'light',reduced:true,translation:false}));
 assert.throws(()=>validate('configure_ui',{theme:'mist',bubble:'light',reduced:true,translation:'false'}));
});
test('global shortcut preferences accept function keys and combinations without Ctrl or Alt',()=>{
 const config=new WorkbenchConfig('');
 const saved=config.validate({shortcuts:{console:'F8',visibility:'Shift+F9'}});
 assert.equal(saved.shortcuts.console,'F8');
 assert.equal(saved.shortcuts.visibility,'Shift+F9');
 assert.equal(saved.shortcuts.translation,'Control+Alt+T');
 for(const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'){
  assert.equal(config.validate({shortcuts:{console:letter}}).shortcuts.console,letter);
 }
 assert.throws(()=>config.validate({shortcuts:{console:'A',capture:'a'}}),/重复/);
 assert.throws(()=>config.validate({shortcuts:{console:'1'}}),/单键/);
 assert.throws(()=>config.validate({shortcuts:{console:'F12'}}),/Windows/);
 assert.throws(()=>config.validate({shortcuts:{console:'Shift'}}),/有效/);
 assert.throws(()=>config.validate({shortcuts:{console:'Alt+Ctrl+F8',capture:'Control+Alt+f8'}}),/重复/);
});
test('companion preferences and window commands stay bounded',()=>{
 for(const key of ['focus_companion','focus_click_through','autonomous_windows','relationship_memory'])
  assert.doesNotThrow(()=>validate('set_preference',{key,value:true}));
 assert.throws(()=>validate('set_preference',{key:'relationship_memory',value:'yes'}));
 for(const name of ['reset_companion_memory','perch_window','stop_window_perch']){
  assert.doesNotThrow(()=>validate(name,{}));
  assert.throws(()=>validate(name,{x:10}));
 }
 for(const kind of ['thinking','working','waiting','done','error'])
  assert.doesNotThrow(()=>validate('desktop_event',{kind,text:'工具状态'}));
 assert.throws(()=>validate('desktop_event',{kind:'unknown',text:'工具状态'}));
});

test('removed patrol commands stay unavailable',()=>{
 assert.throws(()=>validate('patrol_once',{}),/不支持/);
 assert.throws(()=>validate('stop_patrol',{}),/不支持/);
});
