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
  constructor({root,log=()=>{},fetchImpl=fetch,spawnProcess=spawn,idleTimeout=IDLE_TIMEOUT}){
    Object.assign(this,{root,log,fetch:fetchImpl,spawnProcess,idleTimeout});this.child=null;this.starting=null;this.stopped=false;
    this.idleUnload=false;this.activeUsers=0;this.idleTimer=null;this.stoppingChild=null;
  }
  get available(){return fs.existsSync(path.join(this.root,'runtime/llama-server.exe'))&&fs.existsSync(path.join(this.root,'Qwen3.8-4B-Q4_K_M.gguf'));}
  async ready(){
    try{const r=await this.fetch(ENDPOINT+'/models',{signal:AbortSignal.timeout(1500),redirect:'error'});if(!r.ok)return false;const data=await r.json();return data.data?.some(x=>x.id===MODEL)===true;}catch{return false;}
  }
  ensure(){
    if(this.stopped)return Promise.reject(Error('本地模型已停止'));
    if(this.starting)return this.starting;
    this.cancelIdleTimer();
    this.starting=(async()=>{
      if(this.stoppingChild)await this.stoppingChild;
      if(this.stopped)throw Error('本地模型已停止');
      await this.start();
    })().finally(()=>{this.starting=null;this.scheduleIdleUnload();});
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
    if(!this.available)throw Error('项目内的 Qwen 模型或推理运行库缺失，请恢复 local-model/qwen 目录。');
    if(this.stopped)throw Error('本地模型已停止');
    if(!this.child){
      await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',()=>reject(Error('本地模型端口 1236 被占用，请关闭占用该端口的程序后重试。')));server.listen(1236,'127.0.0.1',()=>server.close(resolve));});
      if(this.stopped)throw Error('本地模型已停止');
      const child=this.spawnProcess(path.join(this.root,'runtime/llama-server.exe'),[
        '-m',path.join(this.root,'Qwen3.8-4B-Q4_K_M.gguf'),'--alias',MODEL,
        '--host','127.0.0.1','--port','1236','-c','8192','-np','1','-ngl','99','--reasoning','off'
      ],{cwd:this.root,windowsHide:true,stdio:['ignore','ignore','pipe']});
      this.child=child;this.failure=null;
      child.stderr.on('data',data=>this.log('[Qwen] '+data.toString().slice(-2000)));
      child.once('error',error=>{if(this.child===child)this.failure=error;});
      child.once('close',code=>{if(this.child===child){this.child=null;this.cancelIdleTimer();this.failure=this.failure||Error('Qwen 进程已退出（'+code+'），请查看 Yuki 日志。');}});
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
