const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Writable}=require('node:stream');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {createMainLogger}=require('../main/logging.cjs');

function setup(t,options={}){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-log-test-'));
  const file=path.join(folder,'logs/yuki.log');
  const stdout=new Writable({write(_chunk,_encoding,done){done();}});
  const stderr=new Writable({write(_chunk,_encoding,done){done();}});
  const logger=createMainLogger({file,stdout,stderr,...options});
  t.after(async()=>{await logger.dispose();fs.rmSync(folder,{recursive:true,force:true});});
  return {file,stdout,stderr,logger};
}

test('GUI logs survive unavailable terminals and retain the original IPC error',async t=>{
  let writes=0;
  const terminal=new Writable({write(_chunk,_encoding,done){writes++;done(new Error('unavailable'));}});
  const {file,logger}=setup(t,{stdout:terminal,stderr:terminal});
  logger.console.error('Error occurred in handler for yuki:request:',new Error('宠物尚未连接'));
  logger.console.log('still responsive');
  assert.equal(writes,0);
  await logger.flush();
  assert.match(fs.readFileSync(file,'utf8'),/宠物尚未连接/);
  assert.match(fs.readFileSync(file,'utf8'),/still responsive/);
});

test('asynchronous EPIPE during mirrored diagnostics does not crash or retry the pipe',async t=>{
  let writes=0;
  const terminal=new Writable({write(_chunk,_encoding,done){
    writes++;setImmediate(()=>done(Object.assign(new Error('broken pipe'),{code:'EPIPE'})));
  }});
  const {file,logger}=setup(t,{mirror:true,stderr:terminal});
  logger.console.error('original request rejection');
  await new Promise(resolve=>terminal.once('error',resolve));
  logger.console.error('subsequent request rejection');
  assert.equal(writes,1);
  await logger.flush();
  const text=fs.readFileSync(file,'utf8');
  assert.match(text,/original request rejection/);
  assert.match(text,/terminal pipe closed \(EPIPE\)/);
  assert.match(text,/subsequent request rejection/);
});

test('unrelated stream errors are not silently suppressed',t=>{
  const {stdout}=setup(t);
  const failure=Object.assign(new Error('unexpected failure'),{code:'ENOSPC'});
  assert.throws(()=>stdout.emit('error',failure),error=>error===failure);
});

test('log rotation caps the three active files and preserves a pre-upgrade oversized log',async t=>{
  const {file,logger}=setup(t,{maxFileBytes:500});
  const folder=path.dirname(file);
  fs.mkdirSync(folder);
  const legacy='原有诊断日志\n'.repeat(100);
  fs.writeFileSync(file,legacy);
  for(let i=0;i<24;i++)logger.log(`diagnostic ${i}: ${'雪'.repeat(40)}`);
  await logger.flush();
  const names=fs.readdirSync(folder);
  const archived=names.filter(name=>name.startsWith('yuki.log.legacy-'));
  assert.equal(archived.length,1);
  assert.equal(fs.readFileSync(path.join(folder,archived[0]),'utf8'),legacy);
  assert.deepEqual(names.filter(name=>!archived.includes(name)).sort(),['yuki.log','yuki.log.1','yuki.log.2']);
  for(const name of ['yuki.log','yuki.log.1','yuki.log.2'])assert.ok(fs.statSync(path.join(folder,name)).size<=500);
  assert.match(fs.readFileSync(file,'utf8'),/diagnostic 23: /);
  assert.doesNotMatch(fs.readFileSync(`${file}.2`,'utf8'),/diagnostic 0: /);
});

test('repeated diagnostics and write bursts keep bounded storage and report omissions',async t=>{
  const {file,logger}=setup(t,{maxPendingBytes:500});
  for(let i=0;i<25;i++)logger.log('repeat me\nwith stack context');
  await logger.flush();
  for(let i=0;i<25;i++)logger.log(`burst ${i}: ${'雪'.repeat(50)}`);
  await logger.flush();
  const contents=fs.readFileSync(file,'utf8');
  assert.equal(contents.match(/with stack context/g)?.length,1);
  assert.match(contents,/Suppressed 24 repeated diagnostics/);
  assert.match(contents,/Omitted \d+ diagnostics while the log writer was busy/);
  assert.match(contents,/burst 0: /);
  assert.doesNotMatch(contents,/burst 24: /);
});

test('a real child keeps working after its parent closes stdout and stderr',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-closed-pipes-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const file=path.join(folder,'yuki.log');
  const child=fork(path.join(__dirname,'logging-fixture.cjs'),[file],{stdio:['ignore','pipe','pipe','ipc']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const exit=once(child,'exit');
  const [ready]=await once(child,'message');
  assert.equal(ready,'ready');
  child.stdout.destroy();child.stderr.destroy();
  child.send('write');
  const [code,signal]=await exit;
  assert.equal(signal,null);
  assert.equal(code,0);
  const text=fs.readFileSync(file,'utf8');
  assert.match(text,/original IPC rejection/);
  assert.match(text,/EPIPE/);
  assert.match(text,/after pipe closure/);
});
