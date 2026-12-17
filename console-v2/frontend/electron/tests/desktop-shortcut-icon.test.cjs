'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {syncDesktopShortcutIcon}=require('../main/desktop-shortcut-icon.cjs');

test('desktop updates change only the icon of shortcuts to this copy of Yuki',t=>{
  const desktop=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-icons-'));
  t.after(()=>fs.rmSync(desktop,{recursive:true,force:true}));
  const common=path.join(desktop,'public');
  fs.mkdirSync(common);
  const target=path.join(desktop,'Yuki Desktop','yuki.exe');
  const mine=path.join(desktop,'Yuki · 雪.lnk'),other=path.join(desktop,'old.lnk');
  const shared=path.join(common,'Renamed.LNK'),broken=path.join(desktop,'broken.lnk');
  const links=new Map([
    [mine,{target:target.toUpperCase(),icon:'frozen.ico',iconIndex:0}],
    [shared,{target,icon:'frozen.ico',iconIndex:0}],
    [other,{target:path.join(desktop,'older','yuki.exe'),icon:'active.ico',iconIndex:0}],
  ]);
  for(const name of [...links.keys(),broken])fs.writeFileSync(name,'');
  const writes=[],errors=[];
  const shell={
    readShortcutLink(file){if(file===broken)throw Error('broken shortcut');return links.get(file);},
    writeShortcutLink(file,mode,options){
      writes.push({file,mode,options});
      Object.assign(links.get(file),options);
      return true;
    },
  };
  const set=icon=>syncDesktopShortcutIcon({shell,folders:[desktop,common],target,icon,log:error=>errors.push(error)});
  set('active.ico');
  set('active.ico');
  set('frozen.ico');
  assert.deepEqual(writes,['active.ico','frozen.ico'].flatMap(icon=>
    [mine,shared].map(file=>({file,mode:'update',options:{icon,iconIndex:0}}))));
  assert.equal(links.get(other).icon,'active.ico');
  assert.deepEqual(errors,[]);
});

test('a missing desktop or a failed shortcut write cannot block shutdown',t=>{
  const desktop=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-icons-'));
  t.after(()=>fs.rmSync(desktop,{recursive:true,force:true}));
  fs.writeFileSync(path.join(desktop,'Yuki.lnk'),'');
  const errors=[],target=path.join(desktop,'yuki.exe');
  const shell={readShortcutLink:()=>({target,icon:'active.ico'}),writeShortcutLink:()=>false};
  syncDesktopShortcutIcon({shell,folders:[path.join(desktop,'missing'),desktop],target,icon:'frozen.ico',log:e=>errors.push(e)});
  assert.equal(errors.length,1);
});
