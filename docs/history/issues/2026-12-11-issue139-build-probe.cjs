const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),crypto=require('crypto');
const file='/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js';
const source=fs.readFileSync(file,'utf8');
assert.equal(crypto.createHash('sha256').update(source).digest('hex'),'73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9','probe requires the recorded Cursor 3.34.8 bundle');
const a=source.indexOf('async acceptPlan(e,t,i,n,r)'),b=source.indexOf('async acceptPlanByUri',a);
const method=source.slice(a,b);
const modeStart=source.indexOf('function t$('),modeEnd=source.indexOf('function Y5t(',modeStart);
const enumAt=source.indexOf('"agent.v1.AgentMode"');
const enumText=source.slice(enumAt,enumAt+800);
const ES={};for(const m of enumText.matchAll(/no:(\d+),name:"[A-Z_]+",localName:"([A-Z_]+)"/g))ES[m[2]]=Number(m[1]);
assert.equal(ES.AGENT,1);assert.equal(ES.MULTITASK,7);
const full='---\nname: Approved build\ntodos:\n  - id: implement\n    status: pending\n---\n# Approved build\nUse the current plan body.\n';
const results=[];
(async()=>{
for(const test of [{name:'nal_agent',nal:true,mode:'agent'},{name:'nal_multitask',nal:true,mode:'multitask'},{name:'normal_agent',nal:false,mode:'agent'},{name:'nal_blocking_question',nal:true,mode:'agent',blocking:true}]){
 let actions=[],events=[];
 const sandbox={ES,Za:()=>true,Cke:()=> 'Approved build',ng:s=>s.split('\n'),li:()=> 'new-kickoff',Ui:{HUMAN:1},ke:{ASK_QUESTION:2},eS:class{constructor(x){Object.assign(this,x)}},cNe:class{constructor(x){Object.assign(this,x)}}};
 const call=vm.runInNewContext(modeStart>=0?`${source.slice(modeStart,modeEnd)};({${method}}).acceptPlan`: '',sandbox);
 const handle={data:{composerId:'isolated-conversation',isNAL:test.nal,unifiedMode:'plan',modelConfig:{modelName:'test-model'},conversationActionManager:{submitConversationAction:async a=>{events.push('manager');actions.push(a)}}}};
 const receiver={
 _loadPlanExecutionData:async()=>({fullPlanContent:full,nonCompletedTodos:[{id:'implement',status:'pending'}],planContent:'# Approved build\nUse the current plan body.',planName:'Approved build',planTodos:[{id:'implement',status:'pending'}]}),
 getPlanExecutionConfigForExecution:()=>({modelName:'test-model'}),
 _composerDataService:{getComposerBubble:()=>({type:1,isPlanExecution:true}),getToolFormer:()=>({pendingDecisions:()=>({pendingDecisions:test.blocking?{q:{blocking:true,clientSideTool:2}}:{}})}),updateComposerData:(h,p)=>Object.assign(h.data,p),updateComposerBubble:()=>{}},
 _analyticsService:{trackEvent:()=>{}},_buildPlanExecutionPrompt:()=> 'Execute approved plan',_storageService:{},
 _composerChatService:{admitOrbitAirlockLocalTurn:()=>undefined,submitChatMaybeAbortCurrent:async(id,prompt,opts)=>{events.push('submit');actions.push(opts.conversationActionOverride)}},
 _planStorageService:{getRegistryEntry:async()=>({id:'plan-id'}),registerBuild:async()=>events.push('register')},markPlanBuildActive:()=>{},
 _composerContextService:{addContext:()=>{}},firePlanUpdateForUri:async()=>{},_composerViewsService:{triggerScrollToBottom:()=>{},focus:()=>{}},setupAutoOpenReviewPaneAfterFirstEdit:()=>{}
 };
 await call.call(receiver,handle,{toString:()=> 'file:///workspace/.cursor/plans/approved.plan.md'},'existing-kickoff','manual',{unifiedMode:test.mode});
 assert.equal(actions.length,1);const action=actions[0];assert.equal(action.action.case,'executePlanAction');
 assert.equal(action.action.value.planFileContent,full);assert.equal(action.action.value.executionMode,ES[test.mode==='multitask'?'MULTITASK':'AGENT']);assert.equal(action.action.value.kickoffMessageId,'existing-kickoff');
 assert.equal(events.at(-1),test.nal&&!test.blocking?'manager':'submit');
 results.push({scenario:test.name,events,action:JSON.parse(JSON.stringify(action)),result:'passed'});
}
const output={client_version:JSON.parse(fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/package.json')).version,bundle_sha256:crypto.createHash('sha256').update(source).digest('hex'),method_offset_utf16:a,method_sha256:crypto.createHash('sha256').update(method).digest('hex'),scope:'Extracted installed acceptPlan method; isolated vm with stubbed services and message constructors; no actual UI or network',results};
fs.writeFileSync('/tmp/issue139-native-build-evidence.json',JSON.stringify(output,null,2)+'\n');console.log(JSON.stringify({version:output.client_version,passed:results.length,results:results.map(r=>({scenario:r.scenario,events:r.events}))}));
})().catch(e=>{console.error(e);process.exitCode=1});
