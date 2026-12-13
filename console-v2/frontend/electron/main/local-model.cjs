'use strict';
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const ENDPOINT='http://127.0.0.1:1236/v1';
const MODEL='qwen3.8-4b-distill';
const IDLE_TIMEOUT=5*60_000;
const START_TIMEOUT=120_000;
class LocalModel {
  constructor({root,modelFile=path.join(root,'Qwen3.8-4B-Q4_K_M.gguf'),log=()=>{},fetchImpl=fetch,spawnProcess=spawn,idleTimeout=IDLE_TIMEOUT}){
    Object.assign(this,{root,modelFile,log,fetch:fetchImpl,spawnProcess,idleTimeout});this.child=null;this.starting=null;this.stopped=false;
    this.idleUnload=false;this.activeUsers=0;this.idleTimer=null;this.stoppingChild=null;
  }
  get fileState(){
    try{
      if(!fs.statSync(path.join(this.root,'runtime/llama-server.exe'),{throwIfNoEntry:false})?.isFile())return 'runtimeMissing';
      if(this.inspectFile)return this.inspectFile();
      const file=fs.statSync(this.modelFile,{throwIfNoEntry:false});
      return !file?'missing':file.isFile()&&file.size?'installed':'corrupt';
    }catch{return 'unreadable';}
  }
  get available(){return ['installed','verified'].includes(this.fileState);}
  get fileError(){
    return ({
      runtimeMissing:'内置 Qwen 推理程序缺失，请用 Yuki 安装程序修复应用。',
      missing:'内置 Qwen 模型文件缺失，请到「AI 助手 → 模型配置」下载或导入分卷。',
      corrupt:'内置 Qwen 模型校验失败，请到「AI 助手 → 模型配置」重新下载或导入。',
      unreadable:'无法读取内置 Qwen 模型，请检查模型文件的访问权限。'
    })[this.fileState];
  }
  async ready(){
    try{const r=await this.fetch(ENDPOINT+'/models',{signal:AbortSignal.timeout(1500),redirect:'error'});if(!r.ok)return false;const data=await r.json();return data.data?.some(x=>x.id===MODEL)===true;}catch{return false;}
  }
  ensure(){
    if(this.stopped)return Promise.reject(Error('本地模型已停止'));
    if(this.starting)return this.starting;
    this.cancelIdleTimer();
    this.lastError='';
    this.starting=(async()=>{
      if(this.stoppingChild)await this.stoppingChild;
      if(this.stopped)throw Error('本地模型已停止');
      await this.start();
    })().catch(error=>{this.lastError=error.message;throw error;}).finally(()=>{this.starting=null;this.scheduleIdleUnload();});
    return this.starting;
  }
  waitUntilReady(signal){
    if(!signal)return this.ensure();
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const abort=()=>reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      this.ensure().then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
    });
  }
  setIdleUnload(enabled){
    this.idleUnload=enabled;
    this.scheduleIdleUnload();
  }
  acquire(){
    this.activeUsers++;
    this.cancelIdleTimer();
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      this.activeUsers--;
      this.scheduleIdleUnload();
    };
  }
  cancelIdleTimer(){
    clearTimeout(this.idleTimer);
    this.idleTimer=null;
  }
  scheduleIdleUnload(){
    this.cancelIdleTimer();
    if(!this.idleUnload||this.activeUsers||this.starting||this.stopped||!this.child)return;
    this.idleTimer=setTimeout(()=>{
      this.idleTimer=null;
      void this.terminateChild().catch(this.log);
    },this.idleTimeout);
    this.idleTimer.unref();
  }
  async start(){
    if(await this.ready())return;
    const issue=this.fileError;
    if(issue)throw Error(issue);
    if(this.stopped)throw Error('本地模型已停止');
    if(!this.child){
      await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',()=>reject(Error('本地模型端口 1236 被占用，请关闭占用该端口的程序后重试。')));server.listen(1236,'127.0.0.1',()=>server.close(resolve));});
      if(this.stopped)throw Error('本地模型已停止');
      const child=this.spawnProcess(path.join(this.root,'runtime/llama-server.exe'),[
        '-m',this.modelFile,'--alias',MODEL,
        '--host','127.0.0.1','--port','1236','-c','8192','-np','1','-ngl','99','--reasoning','off'
      ],{cwd:this.root,windowsHide:true,stdio:['ignore','ignore','pipe']});
      this.child=child;this.failure=null;
      child.stderr.on('data',data=>this.log('[Qwen] '+data.toString().slice(-2000)));
      child.once('error',error=>{if(this.child===child)this.failure=error;});
      child.once('close',code=>{if(this.child===child){
        this.child=null;this.cancelIdleTimer();
        if(!this.stoppingChild&&!this.stopped){
          this.failure=this.failure||Error('内置 Qwen 启动失败或意外退出（'+code+'），请在「模型配置」校验文件并重试。');
          this.lastError=this.failure.message;
        }
      }});
    }
    const deadline=Date.now()+START_TIMEOUT;
    while(Date.now()<deadline){
      if(this.stopped)throw Error('本地模型已停止');
      if(this.failure)throw this.failure;
      if(await this.ready()){this.log('项目内 Qwen 已就绪');return;}
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    this.child?.kill();throw Error('Qwen 加载超时，请检查可用内存后重试。');
  }
  async resume(){
    // A canceled startup must settle before another launch can begin.
    if(this.starting)await this.starting.catch(()=>{});
    this.stopped=false;return this.ensure();
  }
  async stop(){
    this.stopped=true;
    this.cancelIdleTimer();
    await this.terminateChild();
  }
  terminateChild(){
    if(this.stoppingChild)return this.stoppingChild;
    const child=this.child;if(!child)return Promise.resolve();
    this.stoppingChild=new Promise((resolve,reject)=>{
      const closed=()=>{clearTimeout(timer);resolve();};
      const timer=setTimeout(()=>{child.off('close',closed);reject(Error('本地模型进程未退出，请稍后重试。'));},5000);
      child.once('close',closed);
      child.kill();
    }).finally(()=>{this.stoppingChild=null;});
    return this.stoppingChild;
  }
}
module.exports={LocalModel,ENDPOINT,MODEL,START_TIMEOUT};
