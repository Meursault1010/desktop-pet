import {SortableGroup} from './SortableGroup';
import {useEffect,useState} from 'react';
import {Check,Power} from 'lucide-react';
import {host} from '../host';
import {defaults} from '../bridge';
import type {usePetController} from '../usePetController';
import type {Workbench} from '../useWorkbench';
import type {Appearance} from '../workbenchPreferences';
import {Toggle} from './SettingControls';
import {AppUpdateSettings} from './AppUpdateSettings';
import {GithubStarSettings} from './GithubStarSettings';

export function GeneralSettings({pet,work,buttonHints,onButtonHintsChange,onReset,onExit}:{pet:ReturnType<typeof usePetController>;work:Workbench;buttonHints:boolean;onButtonHintsChange:(enabled:boolean)=>void;onReset:()=>void;onExit:()=>void}){
  const pref=pet.state?.preferences??defaults,disabled=!pet.connected;
  return <SortableGroup scope="general-panels">
    <section key="companion" className="content-section">
      <h2>陪伴与启动</h2>
      <SortableGroup scope="general-companion">
        <Toggle key="显示雪" label="显示雪" description="显示或隐藏桌面宠物" checked={pet.state?.visible??false} disabled={disabled} onChange={visible=>void pet.act('set_visible',{visible})}/>
        <Toggle key="拖放即时吸附" label="拖放即时吸附" description="拖到边框或图标附近，松手即时停靠" checked={pref.auto_snap} disabled={disabled} onChange={v=>void pet.setPreference('auto_snap',v)}/>
        <Toggle key="按钮悬停说明" label="按钮悬停说明" description="悬停显示操作提示" checked={buttonHints} onChange={onButtonHintsChange}/>
        <Toggle key="开机自启" label="开机自启" description="登录 Windows 时启动" checked={work.data.autostart??false} disabled={!host||!!work.busy} onChange={v=>void work.action('autostart',v)}/>
      </SortableGroup>
    </section>
    <BuiltinModelSettings key="builtin-model"/>
    <section key="data" className="content-section">
      <h2>应用与数据</h2>
      <SortableGroup scope="general-data">
        <AppUpdateSettings key="update"/>
        <GithubStarSettings key="github-star"/>
        <div key="reset" className="setting-row"><span><strong>恢复宠物默认偏好</strong><small>不删除待办</small></span><button className="button secondary" disabled={disabled} onClick={onReset}>恢复默认</button></div>
        <div key="exit" className="setting-row"><span><strong>退出 Yuki</strong><small>保存设置并退出宠物和工作台</small></span><button className="button secondary" disabled={!host} onClick={onExit}><Power size={15}/>退出 Yuki</button></div>
        <details key="connection"><summary>连接与配置位置</summary><p>宿主：{host?.kind||'浏览器预览'}</p><code>{pet.state?.config_path||'连接真实宠物后显示'}</code></details>
      </SortableGroup>
    </section>
  </SortableGroup>;
}
export function ThemeSettings({appearance,onChange}:{appearance:Appearance;onChange:(a:Appearance)=>void}){return <section className="content-section"><h2>主题与动态</h2><SortableGroup scope="theme-entries"><div key="themes" className="theme-gallery">{(['light','mist','dark'] as const).map((t,i)=><button key={t} className={appearance.theme===t?'selected':''} aria-pressed={appearance.theme===t} onClick={()=>onChange({...appearance,theme:t})}><span className={'theme-swatch '+t}><i/><b/><em/></span><strong>{['雪白','银雾','星夜'][i]}{appearance.theme===t&&<Check size={14}/>}</strong><small>{['明亮清晰','柔和银蓝','低亮灰蓝'][i]}</small></button>)}</div><Toggle key="减少动态" label="减少动态" description="关闭环境动态，简化过渡；同时遵循系统设置" checked={appearance.reduced} onChange={v=>onChange({...appearance,reduced:v})}/><Toggle key="舒缓节奏" label="舒缓节奏" description="放慢界面过渡，不改变桌宠动作速度" checked={appearance.slow} onChange={v=>onChange({...appearance,slow:v})}/></SortableGroup></section>;}
export function ShortcutSettings(){
 const [config,setConfig]=useState<Record<string,string>>({});
 const [message,setMessage]=useState('');
 useEffect(()=>{
  void host?.workbenchConfig?.().then(c=>{
   setConfig(c.shortcuts);
   if(c.shortcutStatus&&Object.keys(c.shortcutStatus).length<4)setMessage('部分快捷键注册失败，请检查冲突或换一个按键。');
  }).catch(e=>setMessage(String(e)));
 },[]);
 return <section className="content-section">
  <h2>快捷键</h2>
  <p className="muted">支持单按字母、功能键或使用组合键。单字母是全局快捷键，输入该字母时也会触发。冲突时保留原快捷键。</p>
  <SortableGroup scope="shortcut-entries">
   {Object.entries({console:'打开工作台',visibility:'显示 / 隐藏雪',translation:'划词翻译',capture:'OCR 框选'}).map(([id,name])=>
    <label className="setting-row" key={id}>
     <span><strong>{name}</strong><small>选中后按下新的快捷键</small></span>
     <input aria-label={name+'快捷键'} value={config[id]||''} placeholder="尚未设置" readOnly disabled={!host?.workbenchSet}
      onKeyDown={async e=>{
       if(e.key==='Tab'||e.nativeEvent.isComposing)return;
       e.preventDefault();
       if(e.repeat||['Control','Alt','Shift','Meta'].includes(e.key))return;
       const key=e.code.startsWith('Key')?e.code.slice(3):e.code.startsWith('Digit')?e.code.slice(5):e.key;
       const value=[e.ctrlKey?'Control':'',e.altKey?'Alt':'',e.shiftKey?'Shift':'',e.metaKey?'Super':'',key].filter(Boolean).join('+');
       try{
        const c=await host?.workbenchSet?.({shortcuts:{[id]:value}});
        if(c)setConfig(c.shortcuts);
        setMessage(name+'快捷键已注册');
       }catch(err){setMessage(String(err));}
      }}/>
    </label>)}
  </SortableGroup>
  <p role="status" className="muted">{message}</p>
 </section>;
}
export function MemorySettings(){const [persona,setPersona]=useState(''),[memory,setMemory]=useState(''),[message,setMessage]=useState('');useEffect(()=>{void host?.workbenchConfig?.().then(c=>{setPersona(c.persona||'');setMemory(c.memory||'');}).catch(e=>setMessage(String(e)));},[]);return <section className="content-section"><h2>雪的人设与长期记忆</h2><p className="muted">只保存你明确写下的内容，不自动记录剪贴板与使用轨迹。下一轮聊天生效；云端模式也会发送这些内容。</p><form className="settings-form" onSubmit={async e=>{e.preventDefault();try{await host?.workbenchSet?.({persona,memory});setMessage('人设与记忆已保存，下一轮对话生效');}catch(err){setMessage(String(err));}}}><SortableGroup scope="memory-entries"><label key="persona">补充人设<textarea value={persona} maxLength={3000} onChange={e=>setPersona(e.target.value)} placeholder="温柔、有自己的小想法，保持自然交流…"/></label><label key="memory">需要长期记住的事<textarea value={memory} maxLength={6000} onChange={e=>setMemory(e.target.value)} placeholder="写下称呼、偏好或约定。"/></label></SortableGroup><button className="button primary" disabled={!host?.workbenchSet}>保存人设与记忆</button><p role="status" className="muted">{message}</p></form></section>;}
export function BubbleSettings(){const [style,setStyle]=useState('mist'),[message,setMessage]=useState('');useEffect(()=>{void host?.workbenchConfig?.().then(c=>setStyle(c.bubble||'mist')).catch(e=>setMessage(String(e)));},[]);return <section className="content-section"><h2>交谈气泡</h2><div className={'bubble-sample '+style}>你忙你的，我就在这里。</div><div className="segmented">{['light','mist','dark'].map((v,i)=><button key={v} className={style===v?'selected':''} aria-pressed={style===v} disabled={!host?.workbenchSet} onClick={async()=>{try{await host?.workbenchSet?.({bubble:v as 'light'|'mist'|'dark'});setStyle(v);setMessage('已应用到桌面聊天气泡');}catch(e){setMessage(String(e));}}}>{['雪白','冰蓝','星夜'][i]}</button>)}</div>{message&&<p className="muted">{message}</p>}</section>;}

export function BuiltinModelSettings(){
  const [enabled,setEnabled]=useState(false),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [importing,setImporting]=useState(false);
  const [idleUnload,setIdleUnload]=useState(false);
  const [savingIdleUnload,setSavingIdleUnload]=useState(false);
  useEffect(()=>{
    let live=true,timer:ReturnType<typeof setTimeout>;
    async function read(){
      try{
        const c=await host?.modelConfig?.();
        if(!live||!c)return;
        setEnabled(c.builtinEnabled===true);setLoaded(true);setImporting(c.builtinImporting===true);
        setIdleUnload(c.builtinIdleUnload===true);
        if(c.builtinImportError)setError(c.builtinImportError);
        if(c.builtinImporting)timer=setTimeout(()=>void read(),600);
      }catch{if(live){setImporting(false);setError('无法读取内置模型状态。');}}
    }
    void read();
    return()=>{live=false;clearTimeout(timer);};
  },[]);
  async function change(value:boolean){
    if(!host?.builtinModelSet)return;
    setBusy(true);setError('');setMessage('');
    try{const c=await host.builtinModelSet(value);setEnabled(c.builtinEnabled===true);if(!value||c.builtinEnabled)setMessage(value?'内置模型已开启':'内置模型已关闭，已停止 Yuki 启动的推理进程');}
    catch(e){setError(String(e instanceof Error?e.message:e));const c=await host.modelConfig?.().catch(()=>null);if(c)setEnabled(c.builtinEnabled===true);}
    finally{setBusy(false);}
  }
  async function changeIdleUnload(value:boolean){
    if(!host?.builtinIdleUnloadSet)return;
    setSavingIdleUnload(true);setError('');setMessage('');
    try{
      const config=await host.builtinIdleUnloadSet(value);
      setIdleUnload(config.builtinIdleUnload===true);
    }catch(error){
      setError(error instanceof Error?error.message:String(error));
    }finally{
      setSavingIdleUnload(false);
    }
  }
  return <section className="content-section">
    <h2>内置模型与性能</h2>
    <Toggle label="启用内置模型" description="启用本地 Qwen 模型。首次使用时可选择模型分卷所在文件夹。" checked={enabled} disabled={!loaded||busy||importing||savingIdleUnload||!host?.builtinModelSet} onChange={v=>void change(v)}/>
    <Toggle label="空闲时释放模型内存" description="内置模型空闲 5 分钟后释放内存，下次使用时自动加载，首次响应可能稍慢。" checked={idleUnload} disabled={!loaded||!enabled||busy||importing||savingIdleUnload||!host?.builtinIdleUnloadSet} pending={savingIdleUnload} onChange={v=>void changeIdleUnload(v)}/>
    {(busy||importing)&&<p role="status" className="muted">{importing?'正在合并、校验或启动内置模型…':enabled?'正在停止模型…':'正在准备模型，首次开启可能需要一些时间…'}</p>}
    {error&&<p role="alert" className="save-error">{error}</p>}
    {message&&<p role="status" className="muted">{message}</p>}
  </section>;
}
