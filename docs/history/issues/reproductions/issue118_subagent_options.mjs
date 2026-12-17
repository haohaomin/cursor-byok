import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
// Read-only Cursor 3.33.38 submission-function probe; no app or bundle entrypoint runs.
// Usage: node <script> [workbench.desktop.main.js] [output.json]
const path=process.argv[2]??'/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js';
const source=fs.readFileSync(path,'utf8');
const sha256=crypto.createHash('sha256').update(source).digest('hex');
assert.equal(sha256,'a19a1f5bec005619293fd0d5eccc3539fb7e8dd0a0532b0dc24ff59cab85c962','Cursor artifact changed: re-audit function dependencies before running');
const start=source.indexOf('function pyh('),end=source.indexOf('function FTl(',start);
assert(start>0&&end>start);
const typeMatch=source.match(/D0a=(\[[^\]]+\])/);assert(typeMatch);
const types=JSON.parse(typeMatch[1]);assert.deepEqual(types,['explore']);
class Plain {constructor(value){Object.assign(this,value)}}
const context=vm.createContext({D0a:types,uXe:Plain,Vy:Plain,qT:Plain});
vm.runInContext(source.slice(start,end)+';globalThis.submit=pyh;',context);
const results=[];
for(const fast of [undefined,false,true]){
 const params=[{id:'reasoning',value:'high'},...(fast===undefined?[]:[{id:'fast',value:String(fast)}])];
 const resolverCalls=[];
 const output=context.submit({overrides:{explore:{mode:'model',modelConfig:{selectedModels:[{modelId:'configured-child',parameters:params}],maxMode:true}}},resolveModelParametersForSubmission:(...args)=>{resolverCalls.push(args);return params;}});
 assert.deepEqual(JSON.parse(JSON.stringify(output)),[{subagentType:'explore',selection:{case:'model',value:{modelId:'configured-child',maxMode:true,parameters:params}}}]);
 assert.deepEqual(resolverCalls,[['configured-child',params,true]]);
 results.push({fast:fast??'absent',passed:true});
}
const record={cursorVersion:'3.33.38',path,sha256,characterRange:[start,end],supportedOverrideTypes:types,method:'Extracted pyh/myh in VM; protobuf classes and parameter resolver stubbed. No bundle entrypoint or client UI executed.',results,limits:['Resolver is a stub: does not validate model catalog parameter defaults','No parent Task to child Run construction exercised','No live Cursor or provider execution']};
fs.writeFileSync(process.argv[3]??'/tmp/issue118-native-evidence.json',JSON.stringify(record,null,2)+'\n');
console.log('3 native submission cases passed');
