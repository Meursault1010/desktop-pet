'use strict';
// The clock and the scheduler are injected, so every case below moves time without waiting.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {WorkbenchTimers}=require('../main/workbench-timers.cjs');

const START=1_800_000_000_000;

function fixture(t,overrides={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yuki-timers-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let clock=START;
  const notes=[],scheduled=[];
  const service=new WorkbenchTimers({
    file:path.join(dir,'workbench-timers.json'),
    notify:text=>notes.push(text),
    now:()=>clock,
    setTimeoutImpl:(fn,ms)=>{const item={fn,ms};scheduled.push(item);return item;},
    clearTimeoutImpl:item=>{const index=scheduled.indexOf(item);if(index>=0)scheduled.splice(index,1);},
    ...overrides,
  });
  const at=value=>{clock=value;return service;};
  const advanceTo=value=>{clock=value;return service.advance();};
  return {dir,service,notes,scheduled,at,advanceTo,clock:()=>clock};
}

test('a focus session completes once, counts itself and hands over to the break',t=>{
  const {service,notes,scheduled,advanceTo}=fixture(t);
  service.apply({focus:{mode:'focus',duration:25,breakDuration:5,end:START+60000,remaining:60}});
  assert.equal(scheduled.length,1,'one wake-up is scheduled for the nearest deadline');
  assert.equal(scheduled[0].ms,60050);
  const fired=advanceTo(START+60001);
  assert.equal(fired.length,1);
  assert.match(fired[0].text,/这段专注完成了。休息5分钟/);
  assert.equal(service.focus.completed,1);
  assert.equal(service.focus.mode,'break');
  assert.equal(service.focus.end,null);
  assert.equal(service.focus.remaining,300);
  assert.deepEqual(notes,[fired[0].text]);
  // Nothing is left to fire, so the same deadline never repeats.
  assert.deepEqual(advanceTo(START+70000),[]);
  assert.equal(service.focus.completed,1);
});

for(const resume of ['wake','restart']){
  test(`after ${resume}, a focus session counts on its local deadline date`,t=>{
    const midnight=new Date(2026,11,16).getTime();
    for(const [offset,expected] of [[0,1],[-60000,0]]){
      const {service,dir,notes,at}=fixture(t);
      at(midnight-120000).apply({focus:{end:midnight+offset}});
      service.suspend();
      at(midnight+600000);
      const file=path.join(dir,'workbench-timers.json');
      const active=resume==='wake'?service:new WorkbenchTimers({file,now:service.now,notify:service.notify});
      if(resume==='wake')active.wake();
      else active.advance();
      assert.equal(active.focus.mode,'break');
      assert.equal(active.focus.completedDate,'2026-12-16');
      assert.equal(active.focus.completed,expected);
      assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).focus.completed,expected);
      assert.deepEqual(active.advance(),[]);
      assert.equal(notes.length,1);
      active.stop();
    }
  });
}

test('todo reminders fire once each and a stale patch cannot re-arm them',t=>{
  const {service,notes,at,advanceTo}=fixture(t);
  const due=new Date(START+1000).toISOString();
  service.apply({todos:[{id:'a',text:'交周报',due,done:false},{id:'b',text:'买牛奶',due:'',done:false}]});
  const first=advanceTo(START+1001);
  assert.equal(first.length,1);
  assert.equal(first[0].text,'待办提醒：交周报');
  assert.deepEqual(notes,['待办提醒：交周报']);
  assert.deepEqual(advanceTo(START+2000),[]);
  // The renderer keeps editing the whole list; the fired flag survives because the time is unchanged.
  const next=service.apply({todos:[{id:'a',text:'交周报',due,done:false},{id:'b',text:'买牛奶',due:'',done:true}]});
  assert.equal(next.todos.find(item=>item.id==='a').notified,true);
  assert.deepEqual(advanceTo(START+3000),[]);
  // Moving the deadline is a fresh intent and re-arms the reminder.
  service.apply({todos:[{id:'a',text:'交周报',due:new Date(START+9000).toISOString(),done:false}]});
  assert.equal(service.todos.find(item=>item.id==='a').notified,false);
  assert.equal(advanceTo(START+9001)[0].text,'待办提醒：交周报');
  assert.deepEqual(at(START+9500).advance(),[],'and it fires exactly once');
});

test('rest reminders stay quiet during a focus session and resume right after it',t=>{
  const {service,advanceTo}=fixture(t);
  service.apply({health:{enabled:true,minutes:50,next:START+5000}});
  service.apply({focus:{mode:'focus',duration:1,breakDuration:5,end:START+20000,remaining:60}});
  assert.deepEqual(advanceTo(START+6000),[],'no rest nag while the timer is running');
  assert.equal(service.health.next,START+5000);
  const fired=advanceTo(START+20001);
  assert.deepEqual(fired.map(event=>event.kind),['focus','rest'],'the handover and the overdue rest both land');
  assert.equal(service.health.next,START+20001+50*60000);
});

test('resume catches up tasks and focus in one audible card without replaying rest',t=>{
  const {service,notes,at}=fixture(t);
  service.apply({todos:[{id:'a',text:'取快递',due:new Date(START+60000).toISOString(),done:false}]});
  service.apply({health:{enabled:true,minutes:50,next:START+120000}});
  service.apply({focus:{mode:'focus',duration:1,breakDuration:5,end:START+180000,remaining:60}});
  service.suspend();
  const fired=at(START+600000).wake();
  assert.deepEqual(fired.map(event=>event.kind),['focus','todo']);
  assert.equal(service.todos[0].notified,true);
  assert.ok(service.health.next>START+600000,'the missed rest is pushed out without a nag');
  assert.deepEqual(notes,['睡眠期间有 1 项待办到期：取快递（专注已完成）']);
  assert.equal(service.focus.completed,1);
  assert.equal(at(START+600001).advance().length,0,'nothing fires twice on the way back');
});

test('power events summarize a long overdue queue once, preserve future deadlines and persist delivery',t=>{
  const powerMonitor=new (require('node:events').EventEmitter)();
  const cards=[];
  const {service,scheduled,at,dir}=fixture(t,{powerMonitor,notify:(text,kind)=>cards.push({text,kind})});
  service.start();
  service.apply({todos:[5,4,3,2,1,0,20].map(n=>({id:String(n),done:n===0,text:'项目'+n,due:new Date(START+n*1000).toISOString()}))});
  powerMonitor.emit('suspend');
  assert.equal(scheduled.length,0);
  at(START+10000);
  powerMonitor.emit('resume');
  powerMonitor.emit('resume');
  assert.deepEqual(cards,[{kind:'todo',text:'睡眠期间有 5 项待办到期：项目1、项目2、项目3 等'}]);
  assert.deepEqual(scheduled.map(s=>s.ms),[10050]);
  const reopened=new WorkbenchTimers({file:path.join(dir,'workbench-timers.json'),now:()=>START+10000});
  assert.deepEqual(reopened.advance(),[]);
  assert.equal(reopened.todos.filter(item=>item.notified).length,5);
  assert.equal(at(START+20001).advance()[0].text,'待办提醒：项目20');
  service.stop();
  assert.equal(powerMonitor.listenerCount('resume'),0);
});

test('a missed rest timer alone is quietly rescheduled and broadcast once',t=>{
  let changes=0;
  const {service,notes,at}=fixture(t,{changed:()=>changes++});
  service.apply({health:{enabled:true,minutes:30,next:START+100}});
  service.suspend();
  at(START+60000).wake();
  assert.equal(service.health.next,START+31*60000);
  assert.equal(changes,1);
  assert.deepEqual(notes,[]);
});

test('a restart keeps absolute deadlines and continues by the real clock',t=>{
  const {dir,service}=fixture(t);
  service.apply({todos:[{id:'a',text:'接孩子',due:new Date(START+3600000).toISOString(),done:false}]});
  service.apply({focus:{mode:'focus',duration:25,breakDuration:5,end:START+7200000,remaining:1500}});
  const reopened=new WorkbenchTimers({file:path.join(dir,'workbench-timers.json'),notify:()=>{},now:()=>START+7200001,setTimeoutImpl:()=>({}),clearTimeoutImpl:()=>{}});
  assert.equal(reopened.todos.length,1,'the list survives the restart');
  assert.equal(reopened.todos[0].due,new Date(START+3600000).toISOString());
  assert.deepEqual(reopened.advance().map(event=>event.kind).sort(),['focus','todo'],'an elapsed session and an overdue todo are both caught once');
  assert.equal(reopened.focus.completed,1);
  assert.equal(reopened.focus.end,null);
  assert.deepEqual(reopened.advance(),[],'and neither of them repeats');
});

test('startup arms restored reminders even if the workbench never opens',t=>{
  const {dir,service,at,scheduled,notes}=fixture(t);
  service.apply({todos:[{id:'a',text:'还书',due:new Date(START+1000).toISOString()}]});
  service.stop();
  at(START+2000);
  const reopened=new WorkbenchTimers({file:path.join(dir,'workbench-timers.json'),now:service.now,
    setTimeoutImpl:service.setTimeoutImpl,clearTimeoutImpl:service.clearTimeoutImpl,notify:service.notify});
  reopened.start();
  assert.equal(scheduled.length,1);
  assert.equal(scheduled[0].ms,50);
  scheduled.shift().fn();
  assert.deepEqual(notes,['待办提醒：还书']);
  assert.equal(scheduled.length,1);
  reopened.stop();
});

test('only one wake-up is armed at a time and it always points at the nearest deadline',t=>{
  const {service,scheduled}=fixture(t);
  service.apply({todos:[{id:'far',text:'远',due:new Date(START+90000).toISOString(),done:false}]});
  assert.equal(scheduled[0].ms,90050);
  service.apply({todos:[{id:'far',text:'远',due:new Date(START+90000).toISOString(),done:false},{id:'near',text:'近',due:new Date(START+5000).toISOString(),done:false}]});
  assert.equal(scheduled.length,1,'re-arming replaces the old timer');
  assert.equal(scheduled[0].ms,5050);
  service.apply({todos:[],health:{enabled:false}});
  const midnight=new Date(START);
  midnight.setHours(24,0,0,0);
  assert.equal(scheduled.length,1,'only the daily reset remains scheduled');
  assert.equal(scheduled[0].ms,midnight.getTime()-START+50);
});

test('individual todo edits keep other rows and only a changed deadline re-arms a reminder',t=>{
  const {service,advanceTo}=fixture(t);
  const due=new Date(START+1000).toISOString();
  const a=service.changeTodo({kind:'add',text:'交周报',due}).todos[0];
  const b=service.changeTodo({kind:'add',text:'买牛奶',due:''}).todos[1];
  advanceTo(START+1001);
  const updated=service.changeTodo({kind:'update',id:b.id,done:true});
  assert.deepEqual(updated.todos.map(item=>[item.id,item.done,item.notified]),[[a.id,false,true],[b.id,true,false]]);
  const newDue=new Date(START+3000).toISOString();
  const rescheduled=service.changeTodo({kind:'update',id:a.id,due:newDue});
  assert.equal(rescheduled.todos[0].notified,false);
  assert.equal(rescheduled.todos[1].done,true);
  assert.equal(advanceTo(START+3001).length,1);
});

test('bad patches are rejected and out-of-range numbers fall back',t=>{
  const {service}=fixture(t);
  assert.throws(()=>service.apply({focus:{},extra:1}),/计时状态无效/);
  assert.throws(()=>service.apply({todos:'nope'}),/待办列表无效/);
  assert.throws(()=>service.apply({todos:[{id:'a',text:'   ',due:'',done:false}]}),/待办内容不能为空/);
  // The sliders must not be able to poison the store, so nonsense numbers fall back silently.
  const safe=service.apply({focus:{duration:9999,breakDuration:-4,completed:-2},health:{minutes:0,enabled:'yes'}});
  assert.equal(safe.focus.duration,25);
  assert.equal(safe.focus.breakDuration,5);
  assert.equal(safe.focus.completed,0);
  assert.equal(safe.health.minutes,50);
  assert.equal(safe.health.enabled,false);
  const clamped=service.apply({focus:{end:START+9999999999}});
  assert.equal(clamped.focus.end,START+21600000,'a far future end is clamped to six hours');
});
