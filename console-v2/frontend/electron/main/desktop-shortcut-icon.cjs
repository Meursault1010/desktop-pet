'use strict';
const fs=require('node:fs');
const path=require('node:path');

const samePath=(a,b)=>!!a&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();

// Windows can end the process as soon as session-end returns. Keep the
// shortcut write synchronous and update only this installation's existing links.
function syncDesktopShortcutIcon({shell,folders,target,icon,log}){
  for(const folder of new Set(folders)){
    if(!folder)continue;
    let entries;
    try{entries=fs.readdirSync(folder,{withFileTypes:true});}
    catch(error){if(error.code!=='ENOENT')log('读取桌面快捷方式失败：'+error.message);continue;}
    for(const entry of entries){
      if(!entry.isFile()||!entry.name.toLowerCase().endsWith('.lnk'))continue;
      const file=path.join(folder,entry.name);
      let shortcut;
      try{shortcut=shell.readShortcutLink(file);}catch{continue;}
      if(!samePath(shortcut.target,target))continue;
      if(samePath(shortcut.icon,icon)&&shortcut.iconIndex===0)continue;
      try{
        if(!shell.writeShortcutLink(file,'update',{icon,iconIndex:0}))log('更新桌面快捷方式图标失败');
      }catch(error){log('更新桌面快捷方式图标失败：'+error.message);}
    }
  }
}
module.exports={syncDesktopShortcutIcon};
