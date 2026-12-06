'use strict';
const fs=require('node:fs');
const path=require('node:path');
const personaPreset=require('./persona-preset.json');
const defaults={theme:'mist',bubble:'mist',reduced:false,particles:true,buttonHints:true,...personaPreset,shortcuts:{console:'Control+Alt+Y',visibility:'Control+Alt+H',translation:'Control+Alt+T',capture:'Control+Alt+O'}};
const shortcutModifiers=new Map([
 ['ctrl','Control'],['control','Control'],['alt','Alt'],['shift','Shift'],
 ['commandorcontrol','Control'],['cmdorctrl','Control'],['altgr','AltGr'],
 ['super','Super'],['meta','Super'],['win','Super'],
]);

function normalizeShortcut(value){
 if(typeof value!=='string'||value.length>80)throw Error('快捷键格式无效');
 const parts=value.split('+').map(part=>part.trim());
 const key=parts.pop();
 const modifiers=parts.map(part=>shortcutModifiers.get(part.toLowerCase()));
 if(!key||shortcutModifiers.has(key.toLowerCase())||modifiers.includes(undefined)||new Set(modifiers).size!==modifiers.length)throw Error('请按下一个有效的快捷键');
 if(!modifiers.length&&!/^(?:[A-Z]|F(?:[1-9]|1[013-9]|2[0-4]))$/i.test(key))throw Error('单键支持 A 至 Z 和 F1 至 F24，F12 由 Windows 保留');
 return [...['Control','Alt','AltGr','Shift','Super'].filter(modifier=>modifiers.includes(modifier)),key].join('+');
}
class WorkbenchConfig{
 constructor(file){this.file=file;this.value=structuredClone(defaults);try{this.value=this.validate(JSON.parse(fs.readFileSync(file,'utf8')));}catch{}}
 snapshot(){return structuredClone(this.value);}
 validate(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!Object.hasOwn(defaults,k)))throw Error('工作台设置无效');
  const v={...this.value,...input,shortcuts:{...this.value.shortcuts,...input.shortcuts}};
  if(!['light','mist','dark'].includes(v.theme)||!['light','mist','dark'].includes(v.bubble)||typeof v.reduced!=='boolean'||typeof v.particles!=='boolean'||typeof v.buttonHints!=='boolean')throw Error('主题设置无效');
  if(typeof v.persona!=='string'||v.persona.length>3000||typeof v.memory!=='string'||v.memory.length>6000)throw Error('人设或记忆内容过长');
  if(input.shortcuts!==undefined&&(!input.shortcuts||typeof input.shortcuts!=='object'||Array.isArray(input.shortcuts)||Object.keys(input.shortcuts).some(k=>!Object.hasOwn(defaults.shortcuts,k))))throw Error('快捷键设置无效');
  for(const id of Object.keys(v.shortcuts))v.shortcuts[id]=normalizeShortcut(v.shortcuts[id]);
  const values=Object.values(v.shortcuts);if(new Set(values.map(s=>s.toLowerCase())).size!==values.length)throw Error('快捷键不能重复');return v;
 }
 write(value){fs.mkdirSync(path.dirname(this.file),{recursive:true});const temp=this.file+'.tmp';fs.writeFileSync(temp,JSON.stringify(value,null,2),'utf8');fs.renameSync(temp,this.file);this.value=value;return this.snapshot();}
}
module.exports={WorkbenchConfig,defaults};
