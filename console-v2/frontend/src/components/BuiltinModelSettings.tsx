import {useEffect,useRef,useState} from 'react';
import {host} from '../host';
import type {BuiltinModelAction,BuiltinModelStatus,ModelConfigSnapshot} from '../host/types';
import {Toggle} from './SettingControls';

function describe(state:BuiltinModelStatus,enabled:boolean){
  if(state.activity==='starting')return '正在启动本机推理服务…';
  if(state.activity){
    const label=state.activity==='download'?'下载与校验':state.activity==='verify'?'校验模型文件':'合并与校验分卷';
    return label+' · '+state.percent+'%';
  }
  if(state.file==='runtimeMissing')return '本机推理程序缺失，请用 Yuki 安装程序修复应用。';
  if(state.file==='unreadable')return '模型文件无法读取，请检查访问权限。';
  if(state.file==='missing'||state.file==='corrupt'){
    if(!state.canInstall)return '模型或安装清单缺失，请运行安装程序并勾选本地模型。';
    if(state.running)return '请先在「设置 → 通用」中关闭内置模型，再修复文件。';
    return (state.file==='corrupt'?'文件校验失败。':'尚未安装。')+'下载约 2.8 GB，完成后在本机运行。';
  }
  const installed=state.file==='verified'?'校验通过':'已安装';
  return installed+' · '+(!enabled?'已关闭':state.error?'启动失败':state.running?'运行中':'待机，使用时自动加载');
}

type Options={compact?:boolean;disabled?:boolean;onChange?:(config:ModelConfigSnapshot)=>void};
export function BuiltinModelSettings({compact,disabled,onChange}:Options){
  const [config,setConfig]=useState<ModelConfigSnapshot>(),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const onChanged=useRef(onChange);
  onChanged.current=onChange;
  const state=config?.builtinStatus,enabled=config?.builtinEnabled===true;
  const pending=!!config?.builtinImporting||!!state?.activity;
  const locked=!!disabled||!config||!!busy||pending||config.secretUnavailable||config.configUnavailable;
  const needsFiles=state?.file==='missing'||state?.file==='corrupt';
  const installed=state?.file==='installed'||state?.file==='verified';
  const refresh=useRef(0);
  useEffect(()=>{
    if(!host?.modelConfig||busy)return;
    let live=true;
    const read=async()=>{
      const id=++refresh.current;
      try{
        const next=await host?.modelConfig?.();
        if(!live||id!==refresh.current||!next)return;
        setConfig(next);
        if(pending&&!next.builtinImporting&&!next.builtinStatus?.activity)onChanged.current?.(next);
      }catch{if(live)setError('无法读取内置模型状态。');}
    };
    if(!config)void read();
    const timer=pending?setInterval(()=>void read(),700):undefined;
    const focus=()=>void read();
    window.addEventListener('focus',focus);
    return()=>{live=false;clearInterval(timer);window.removeEventListener('focus',focus);};
  },[pending,busy,!!config]);

  async function perform(action:BuiltinModelAction|'enable'|'disable'|'idle'|'refresh'){
    refresh.current++;
    setBusy(action);setError('');
    try{
      const next=await (action==='enable'||action==='disable'?host?.builtinModelSet?.(action==='enable'):
        action==='idle'?host?.builtinIdleUnloadSet?.(!config?.builtinIdleUnload):
        action==='refresh'?host?.modelConfig?.():host?.builtinModelAction?.(action));
      if(!next)return;
      setConfig(next);
      if(!next.builtinImporting&&!next.builtinStatus?.activity)onChanged.current?.(next);
    }catch(reason){
      setError(String(reason instanceof Error?reason.message:reason).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,''));
      const next=await host?.modelConfig?.().catch(()=>null);
      if(next)setConfig(next);
    }finally{setBusy('');}
  }
  const detail=busy==='enable'?'正在启动本机推理服务…':busy==='disable'?'正在关闭内置模型…':state?describe(state,enabled):'正在检查模型文件…';
  const warning=error||config?.builtinImportError||(!pending&&installed&&state?.error);
  const row=<>
    {state&&<div className="setting-row builtin-model-row">
      <span><strong>内置 Qwen</strong><small role="status">{detail}</small>
        {state.activity&&state.activity!=='starting'&&<span className="app-update-progress"><progress aria-label="内置模型进度" max={100} value={state.percent}/></span>}
      </span>
      <div className="builtin-model-actions">
        {pending&&state.activity!=='starting'&&<button type="button" className="button secondary" disabled={!!busy} onClick={()=>void perform('cancel')}>取消</button>}
        {!pending&&needsFiles&&state.canInstall&&!state.running&&<>
          <button type="button" className="button secondary" disabled={locked} title="从 Hugging Face 下载约 2.8 GB，校验通过后启用本机推理。保留已选用的其他模型。" onClick={()=>void perform('download')}>{state.file==='corrupt'?'重新下载':'下载并启用'}</button>
          <button type="button" className="text-link" disabled={locked} title="选择包含当前版本 part01 和 part02 的文件夹，自动合并并校验。" onClick={()=>void perform('import')}>导入分卷</button>
        </>}
        {!pending&&installed&&(compact&&!enabled||!!state.error)&&<button type="button" className="button secondary" disabled={locked} onClick={()=>void perform('enable')}>{enabled?'重新启动':'启用'}</button>}
        {!pending&&installed&&state.canInstall&&<button type="button" className="text-link" disabled={locked} title="在本机校验整个模型文件。若文件损坏，将提供修复入口。" onClick={()=>void perform('verify')}>校验文件</button>}
      </div>
    </div>}
    {warning&&<p role="alert" className="save-error">{warning}</p>}
    {!config&&error&&<button className="text-link" type="button" onClick={()=>void perform('refresh')}>重新检查</button>}
  </>;
  if(compact)return row;
  return <section className="content-section">
    <h2>内置模型与性能</h2>
    {row}
    <Toggle label="启用内置模型" description="开启后可在 AI 助手中选用本地 Qwen，关闭时停止 Yuki 启动的推理进程。" checked={enabled} disabled={locked||!host?.builtinModelSet||!enabled&&!!state&&!installed} pending={busy==='enable'||busy==='disable'} onChange={value=>void perform(value?'enable':'disable')}/>
    <Toggle label="空闲时释放模型内存" description="内置模型空闲 5 分钟后释放内存，下次使用时自动加载，首次响应可能稍慢。" checked={!!config?.builtinIdleUnload} disabled={locked||!enabled||!host?.builtinIdleUnloadSet} pending={busy==='idle'} onChange={()=>void perform('idle')}/>
  </section>;
}
