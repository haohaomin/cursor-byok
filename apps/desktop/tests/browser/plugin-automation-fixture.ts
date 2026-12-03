import "./plugin-manager-fixture";
const fixture = window.managerFixture;
const resource = fixture.plugin.resources[0];
fixture.plugin.name = "CodeBuddy action fixture";
resource.canRefresh = false;
resource.canExport = true;
resource.actions = [
  { id: "check-in", displayName: {"zh-CN":"每日签到","en-US":"Daily check-in"}, description:null, target:"resource",destructive:false, automation:{kind:"daily",defaultEnabled:true,hidden:true} },
  { id: "visible", displayName: {"zh-CN":"测试操作","en-US":"Test action"}, description:null, target:"resource",destructive:false, automation:{kind:"daily",defaultEnabled:false,hidden:false} },
];
for(let i=4;i<=12;i++) fixture.add(String(i));
fixture.actions=[];
fixture.failAutomation=false;
const original=window.fetch;
window.fetch=async (input,init)=>{
  const path=new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url,location.href).pathname;
  const automation=path.match(/\/resources\/account\/([^/]+)\/actions\/([^/]+)\/automation$/);
  if(automation && init?.method === "PUT") {
    if(fixture.failAutomation) { fixture.failAutomation=false; return Response.json({message:"Fixture automation save failed"},{status:503}); }
    const item=resource.resources.find(item=>item.id===automation[1]);
    const state={enabled:JSON.parse(String(init.body)).enabled,lastSuccessDate:null,nextAttemptAtMs:null,lastRunAtMs:null,lastRunSucceeded:null};
    item.automations[automation[2]]=state;
    return Response.json(state);
  }
  const action=path.match(/\/resources\/account\/([^/]+)\/actions\/([^/]+)$/);
  if(action && init?.method === "POST") {
    fixture.actions.push({id:action[1], action:action[2]});
    if(action[1] === "b")return Response.json({message:"Fixture check-in failed"},{status:503});
    return Response.json({title:{"zh-CN":"签到成功","en-US":"Checked in"},description:null,cards:[]});
  }
  return original(input,init);
};
