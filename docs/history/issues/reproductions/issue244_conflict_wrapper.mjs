import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
// Cursor 3.33.38 artifact probe; does not launch Cursor or execute the bundle entrypoint.
// Usage: node <script> [agent-exec-main.js] [output.json]
const sourcePath = process.argv[2] ?? '/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js';
const source = fs.readFileSync(sourcePath, 'utf8');
const sha256 = crypto.createHash('sha256').update(source).digest('hex');
assert.equal(sha256, '05dc5797edaa6d29e958fcb6822d795f444888726f57a6991a453211ec74ecef', 'Cursor artifact changed: re-audit wrapper and symbol mappings before running');
const start = source.lastIndexOf('function dte(', source.indexOf('class mte{'));
const endMarker = 'mte.CARRIERS_BY_EXEC_ID_MAX=32;';
const end = source.indexOf(endMarker, start) + endMarker.length;
assert(start > 0 && end > start);
const symbols = Object.fromEntries(['write','delete','shell','background','stream'].map(n=>[n,Symbol(n)]));
const plain = class { constructor(value) {Object.assign(this,value);} };
const context = vm.createContext({
 OM:{Ln:{symbol:symbols.write}},BM:{R:{symbol:symbols.delete}},MM:{q:{symbol:symbols.shell}},
 VM:{O:{symbol:symbols.background}},YM:{w:{symbol:symbols.stream}},Oe:{FI:plain,Ng:plain},
 Zn:{cb:()=>new Promise(()=>{})}, // Deadline stub never wins; these cases exercise successful barriers.
});
vm.runInContext(source.slice(start,end)+';globalThis.Wrapper=mte;',context);
const carrier={hookEventName:'agentStoreConflict',content:'CONFLICT_PROBE'};
function fixture({execute,peek,force}={}) {
 const events=[]; let peekCount=0;
 const drain={peek:async()=>{events.push('peek');peekCount++;return peek?await peek():{eventIds:['event-1'],carriers:[carrier]};},ack:()=>events.push('ack'),release:()=>events.push('release')};
 const inner={execute:execute??(async()=>{events.push('execute');return {ok:true};})};
 const wrapper=new context.Wrapper({get:()=>inner},()=>drain,{wakeForWrittenPath:()=>events.push('wake'),wakeExposedMounts:()=>events.push('wake')},{forceWrittenPathBeforeDrain:async()=>{events.push('barrier');return force?await force():'synced';},writeBarrierTimeoutMs:2000});
 return {events,get peekCount(){return peekCount},tool:kind=>wrapper.get({symbol:symbols[kind]})};
}
const results=[];
async function test(name,fn){await fn();results.push({name,passed:true});}
await test('write awaits barrier before notice and return',async()=>{
 let release;const gate=new Promise(r=>release=r);const f=fixture({force:()=>gate});const collector=[];let done=false;
 const pending=f.tool('write').execute({}, {path:'/store/file'}, {execId:'w',hookContextCollector:collector,deliverAgentStoreConflictNotices:true}).then(()=>done=true);
 await new Promise(setImmediate);assert.deepEqual(f.events,['execute','wake','barrier']);assert.equal(done,false);assert.equal(collector.length,0);
 release('synced');await pending;assert.deepEqual(f.events,['execute','wake','barrier','peek','ack']);assert.equal(collector[0],carrier);
});
await test('same exec ID replays cached notice without draining twice',async()=>{
 const f=fixture();for(let i=0;i<2;i++){const c=[];await f.tool('write').execute({}, {path:'/store/file'}, {execId:'same',hookContextCollector:c});assert.equal(c.length,1);}assert.equal(f.peekCount,1);
});
await test('concurrent same exec ID shares pending notice drain',async()=>{
 let release;const gate=new Promise(r=>release=r);const f=fixture({peek:()=>gate});const a=[],b=[];
 const run=c=>f.tool('write').execute({}, {path:'/store/file'}, {execId:'concurrent',hookContextCollector:c});
 const tasks=[run(a),run(b)];await new Promise(setImmediate);assert.equal(f.peekCount,1);release({eventIds:['e'],carriers:[carrier]});await Promise.all(tasks);assert.equal(a.length,1);assert.equal(b.length,1);
});
await test('explicit notice opt-out does not drain',async()=>{
 const f=fixture(),c=[];await f.tool('write').execute({}, {path:'/store/file'}, {hookContextCollector:c,deliverAgentStoreConflictNotices:false});assert.equal(f.peekCount,0);assert.equal(c.length,0);assert(f.events.includes('barrier'));
});
await test('ordinary shell drains only after generator end',async()=>{
 const f=fixture({execute:async function*(){yield {event:{case:'exit',value:{code:0}}};}}),c=[];
 const stream=f.tool('stream').execute({}, {}, {execId:'shell',hookContextCollector:c});await stream.next();assert.equal(c.length,0);await stream.next();assert.equal(c[0],carrier);assert.equal(f.peekCount,1);
});
await test('background shell sends hook before background terminal',async()=>{
 const f=fixture({execute:async function*(){yield {event:{case:'backgrounded',value:{}}};}}),c=[];
 const stream=f.tool('stream').execute({}, {}, {execId:'bg',hookContextCollector:c});
 assert.equal((await stream.next()).value.event.case,'hookContext');assert.equal((await stream.next()).value.event.case,'backgrounded');await stream.next();assert.equal(f.peekCount,1);assert.equal(c.length,1);
});
await test('failed write wakes mount but does not drain notice',async()=>{
 const f=fixture({execute:async()=>{throw Error('write failed')}}),c=[];
 await assert.rejects(f.tool('write').execute({}, {path:'/store/file'}, {hookContextCollector:c}),/write failed/);assert.deepEqual(f.events,['wake']);assert.equal(f.peekCount,0);
});
const evidence={sourcePath,sha256,characterRange:[start,end],method:'Extracted native wrapper in VM with executor/drain/clock/protobuf stubs; bundle entrypoint never executed',results,limits:['No real mounted filesystem or remote service','No timeout branch tested; timer stub remains pending','No end-to-end native Cursor or provider execution','Failed native operations skip wrapper drain; does not prove notification loss because later calls/user-message carriers may deliver it']};
fs.writeFileSync(process.argv[3] ?? '/tmp/issue244-conflict-probe.json',JSON.stringify(evidence,null,2)+'\n');
console.log(`${results.length} native wrapper cases passed`);
