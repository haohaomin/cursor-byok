import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
// Read-only Cursor 3.33.38 method isolation; no installed app or bundle bootstrap runs.
// Usage: node <script> [workbench.desktop.main.js] [output.json]
const sourcePath=process.argv[2]??'/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js';
const source=fs.readFileSync(sourcePath,'utf8');
const sha256=crypto.createHash('sha256').update(source).digest('hex');
assert.equal(sha256,'a19a1f5bec005619293fd0d5eccc3539fb7e8dd0a0532b0dc24ff59cab85c962','Cursor artifact changed: audit methods and dependency stubs before running');
const ranges=[];
function method(startMarker,endMarker){
 const start=source.indexOf(startMarker),end=source.indexOf(endMarker,start);
 assert(start>0&&end>start);
 const text=source.slice(start,end);
 ranges.push({startMarker,start,end,sha256:crypto.createHash('sha256').update(text).digest('hex')});
 return text;
}
const dispatch=method('async _maybeDispatchBackgroundCompletions(', 'async _runGoalContinuationAction(');
const hasLive=method('_hasLiveTurn(e){', 'async runSubscriptionNotificationAction(');
const subscribe=method('_dispatchPendingCompletionsOnStatusChange(e){', '_setUpComposerResources(');
const summarize=method('async summarize(e,t){const{composerId:', 'createTranscriptBlobStore(');
class Plain {constructor(value){if(value&&typeof value==='object')Object.assign(this,value)}}
const sandbox={lUt:()=>false,P_g:()=>{},qSg:()=>'',Ll:()=>({}),ZVs:()=>false,
 $w:Plain,Z_:Plain,Qdi:Plain,Rp:Plain,C9:Plain,Boe:Plain,Y0e:Plain,Zsr:()=>false,Rgi:()=>[],si:()=> 'summary-generation',CIi:()=>({}),ff:()=>{},cy:Error};
const context=vm.createContext(sandbox);
vm.runInContext(`globalThis.Owner=class {${dispatch}${hasLive}${subscribe}};globalThis.Summary=class {${summarize}};`,context);
function fixture(){
 const data={status:'generating',isNAL:true,conversationState:{turns:[]},modelConfig:{modelName:'fixture'}};
 const handle={composerId:'probe',data},holds=[],tasks=[];let pending=false,dispatchCount=0,effect,last;
 const evaluate=()=>{if(!effect)return;const next=effect.deps.map(fn=>fn());if(next.some((v,i)=>!Object.is(v,last[i]))){last=next;effect.onChange({deps:next});}};
 const composer={getComposerHandleById:async()=>handle,getComposerData:()=>data,getComposerDataIfLoaded:()=>data,getHandleIfLoaded:()=>handle,getIsBlockingUserDecision:()=>false,loadedComposers:{getById:()=>data},updateComposerDataSetStore:(_h,fn)=>{fn((key,value)=>{data[key]=value});evaluate();}};
 const owner=new context.Owner();
 Object.assign(owner,{_composerDataService:composer,_composerUtilsService:{getHasPendingQuestionnaireAwaitingInput:()=>false},_aiService:{streamingAbortControllers:new Map()},_isBackgroundCompletionDispatchReleased:()=>false,_ownsBackgroundCompletion:()=>true,_experimentService:{checkFeatureGate:()=>true},_completionDispatchInFlightComposerIds:new Set(),_pendingAwaitTaskIdsByComposerId:new Map(),_backgroundCompletionHoldReasons:new Map(),_holdBackgroundCompletions:(_id,reason)=>holds.push(reason),_backgroundWorkService:{hasPendingCompletions:()=>pending,pull:()=>pending?[{id:'completion',source:'shell',payload:{taskId:'shell-1'}}]:[],nack:()=>{},ack:()=>{pending=false}},_buildBackgroundTaskCompletionAction:x=>x,_runBackgroundTaskCompletionAction:async()=>{dispatchCount++;return 'completed'},_commitPairedCloudChildInboxCursor:async()=>{},runIdleHooks:()=>{},cancelIdleHooks:()=>{},_reactiveStorageService:{onChangeEffectManuallyDisposed:e=>{effect=e;last=e.deps.map(fn=>fn());return {dispose(){}}}}});
 // Observe the exact native status callback without inventing manager dependencies.
 const nativeDispatch=owner._maybeDispatchBackgroundCompletions.bind(owner);
 owner._maybeDispatchBackgroundCompletions=(...args)=>{const task=nativeDispatch(...args);tasks.push(task);return task};
 owner._dispatchPendingCompletionsOnStatusChange('probe');
 let finish;const summaryGate=new Promise(resolve=>finish=resolve);
 const summary=new context.Summary();Object.assign(summary,{composerDataService:composer,storageService:{},assertConversationOnActiveDeployment:()=>{},createCheckpointHandler:()=>({}),modelConfigService:{getSelectedModelsForComposer:()=>[]},convertModelDetailsToCredentials:()=>({}),instantiationService:{},stampIdeClientCapabilities:x=>x,getStallDetectorTimeoutConfig:()=>({}),_createStallCallback:()=>{},_executionStrategy:{executeTurn:()=>summaryGate},unregisterCheckpointHandler:async()=>{}});
 const settle=async()=>{await Promise.all(tasks);await new Promise(setImmediate);};
 return {data,holds,summary,handle,settle,finish:()=>finish(),get pending(){return pending},get dispatchCount(){return dispatchCount},enqueue:async()=>{pending=true;await owner._maybeDispatchBackgroundCompletions('probe')},status:async value=>{data.status=value;evaluate();await settle()},retry:()=>owner._maybeDispatchBackgroundCompletions('probe')};
}
const results=[];
{
 const f=fixture();const run=f.summary.summarize({}, {composerId:'probe',abortController:{}});await new Promise(setImmediate);
 assert(f.data.conversationActionManager);await f.enqueue();assert.equal(f.dispatchCount,0);
 await f.status('completed');assert(f.holds.includes('live_turn'));f.finish();await run;await f.settle();
 assert.equal(f.data.conversationActionManager,undefined);assert.equal(f.data.chatGenerationUUID,undefined);
 assert.equal(f.pending,true);assert.equal(f.dispatchCount,0);
 results.push({name:'completion during summary; status settles before manager cleanup',observed:'notification remains pending after native summary finally',passed:false,expectedFailureReproduced:true});
 await f.retry();assert.equal(f.dispatchCount,1);assert.equal(f.pending,false);
 results.push({name:'explicit retry after cleanup control',passed:true});
}
{
 const f=fixture();const run=f.summary.summarize({}, {composerId:'probe',abortController:{}});await new Promise(setImmediate);await f.enqueue();
 f.finish();await run;await f.status('completed');assert.equal(f.dispatchCount,1);assert.equal(f.pending,false);
 results.push({name:'manager cleanup before final status control',passed:true});
}
{
 const f=fixture();const run=f.summary.summarize({}, {composerId:'probe',abortController:{}});await new Promise(setImmediate);await f.status('completed');f.finish();await run;await f.enqueue();
 assert.equal(f.dispatchCount,1);assert.equal(f.pending,false);results.push({name:'completion arrives after summary cleanup control',passed:true});
}
fs.writeFileSync(process.argv[3]??'/tmp/issue155-summary-native-evidence.json',JSON.stringify({cursorVersion:'3.33.38',sourcePath,sha256,ranges,results,method:'Exact native methods executed with fake composer, change-only dependency observer, queue and execution strategy; no bundle entrypoint or installed app launched',limits:['Observer dependency comparison is a stub, not the actual reactive scheduler','Status transition timing is supplied by fixture, not a captured live 3.33.38 run','Queue, completion action, execution strategy and disposal helpers are stubs','No network, real Shell, Cursor UI or provider exercised','Other dispatch entry points and timers outside these methods are not covered']},null,2)+'\n');
console.log('1 held-notification failure reproduced; 3 release controls passed');
