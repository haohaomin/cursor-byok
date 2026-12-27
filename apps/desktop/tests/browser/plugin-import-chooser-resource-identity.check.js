// Browser-level import chooser identity; actual management traffic forbidden.
// A file is created only from bytes in Playwright memory, never from disk.
async page => {
 const check=(ok,m,e)=>{if(!ok)throw Error(m+(e===undefined?"":": "+JSON.stringify(e)))};
 const origin=new URL(page.url()).origin;
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback only");
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const aType="fixture-import-a",bType="fixture-import-b";
 const aName="Synthetic import A", bName="Synthetic import B";
 const fileName="synthetic-a-only.json";
 const fileContent='{"fixture":"A-only","fictional":true}';
 const results=[];
 const more=page.getByRole("button",{name:"更多",exact:true});
 async function start(mode){
  await page.setViewportSize({width:1100,height:720});
  await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&importChooserOwner="+mode+"#/plugins",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>!!window.managerFixture);
  await more.waitFor();
  await page.evaluate(async({aType,bType,aName,bName,fileName,fileContent})=>{
   const f=window.managerFixture;
   const seed=structuredClone(f.plugin.resources[0]);
   const group=(type,name,accept,multiple)=>({...structuredClone(seed),
    type,displayName:name,add:[],actions:[],canRefresh:false,canExport:false,canRemove:false,selection:null,
    import:{displayName:name,description:null,accept:[accept],multiple},resources:[]});
   f.plugin.resources=[group(aType,aName,".json",true),group(bType,bName,".txt",false)];
   // Keep a valid inert provider associated with the surviving B group.
   f.plugin.providers=[{id:"fixture-provider",pluginId:f.plugin.id,displayName:"Synthetic provider",description:null,providerType:"openai",resourceType:bType,hasModels:false,configured:false,models:[]}];
   const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
   const oldFetch=window.fetch;
   const root="/__byok-api__/api";
   const aPath=root+"/plugins/"+encodeURIComponent(f.plugin.id)+"/resources/"+encodeURIComponent(aType)+"/import";
   const bPath=root+"/plugins/"+encodeURIComponent(f.plugin.id)+"/resources/"+encodeURIComponent(bType)+"/import";
   const gets=new Set(["/models","/aliases","/aliases/settings","/aliases/metrics","/overview","/settings/observability",
    "/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins/runtime","/plugins","/channels","/llm-calls"]);
   const audit=window.importChooserIdentityAudit={
    store:appStore,requests:[],blocked:[],changes:[],reads:[],allowOne:false,
    expected:[{name:fileName,content:fileContent}],
    aPath,bPath
   };
   document.addEventListener("change",event=>{
    const input=event.target;
    if(input instanceof HTMLInputElement&&input.type==="file"){
     audit.changes.push({connected:input.isConnected,accept:input.accept,multiple:input.multiple,
      names:[...input.files??[]].map(f=>f.name),trusted:event.isTrusted});
    }
   },true);
   window.fetch=async(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href);
    const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
    if(u.origin===location.origin&&method==="GET"&&u.pathname.startsWith(root+"/")&&gets.has(u.pathname.slice(root.length))){
     const response=await oldFetch(input,init);
     audit.reads.push([u.pathname,response.status]);
     return response;
    }
    let body=null;
    if(init?.body){try{body=JSON.parse(String(init.body))}catch{}}
    if(u.origin!==location.origin||method!=="POST"||u.search||
      (u.pathname!==aPath&&u.pathname!==bPath)||!audit.allowOne||
      audit.requests.length!==0||JSON.stringify(body)!==JSON.stringify(audit.expected)){
     audit.blocked.push([method,u.pathname,body]);throw Error("Unexpected fictional operation");
    }
    audit.allowOne=false;
    const type=u.pathname===aPath?aType:bType;
    const status=type===aType?200:409;
    const receipt={type,path:u.pathname,body,status,consumed:false};
    audit.requests.push(receipt);
    const response=type===aType?
     Response.json({added:1,updated:0,warnings:[],modelSyncError:null}):
     Response.json({message:"Synthetic wrong-destination import rejected"},{status:409});
    for(const name of ["json","text"]){
     const consume=response[name].bind(response);
     response[name]=async()=>{const data=await consume();receipt.consumed=true;return data};
    }
    return response;
   };
   await appStore.refreshPlugins();
  },{aType,bType,aName,bName,fileName,fileContent});
  await frames();
 }
 const snapshot=()=>page.evaluate(()=>{
  const f=window.managerFixture,p=window.importChooserIdentityAudit;
  const plugin=p.store.getSnapshot().plugins.find(x=>x.id===f.plugin.id);
  return {groups:plugin?.resources.map(r=>({type:r.type,importable:!!r.import,accept:r.import?.accept??[]}))??[],
   requests:structuredClone(p.requests),blocked:p.blocked.slice(),changes:p.changes.slice(),reads:p.reads.slice(),
   permit:p.allowOne,hash:location.hash,
   // Model/account contents remain empty; the mock never saves anything.
   zeroAccounts:f.plugin.resources.every(r=>r.resources.length===0)};
 });
 function safe(s){
  check(s.blocked.length===0&&s.requests.length<=1&&s.zeroAccounts,
   "Unexpected synthetic transport or fake persistence",s);
 }
 async function openA(){
  await more.click();
  const menu=page.getByRole("menu");await menu.waitFor();
  // Accept the current old single generic item or a future explicit A item.
  // The original chooser's attributes below, not a name guess, prove the target.
  const named=menu.getByRole("menuitem").filter({hasText:aName});
  let item;
  if(await named.count()===1)item=named;
  else {
   item=menu.getByRole("menuitem",{name:"批量导入",exact:true});
   check(await item.count()===1,"Cannot identify a unique original A import item");
  }
  const opened=page.waitForEvent("filechooser");
  await item.click();
  const chooser=await opened;
  const element=chooser.element();
  await frames();
  const info=await element.evaluate(el=>({connected:el.isConnected,accept:el.accept,multiple:el.multiple,route:location.hash}));
  check(info.connected&&info.accept===".json"&&info.multiple&&info.route==="#/plugins",
   "Original chooser is not the intended A input",info);
  return {chooser,element,info};
 }
 async function publish(mode){
  await page.evaluate(async({mode,aType,bType})=>{
   const f=window.managerFixture,p=window.importChooserIdentityAudit;
   const a=f.plugin.resources.find(r=>r.type===aType),b=f.plugin.resources.find(r=>r.type===bType);
   if(!a||!b)throw Error("Original synthetic groups missing");
   if(mode==="reorder")f.plugin.resources=[b,a];
   if(mode==="remove")f.plugin.resources=[b];
   if(mode==="revoke"){a.import=null;f.plugin.resources=[a,b]}
   if(mode!=="control")await p.store.refreshPlugins();
  },{mode,aType,bType});
  await frames();await frames();
  const s=await snapshot();safe(s);
  const expected=mode==="reorder"?[bType,aType]:mode==="remove"?[bType]:[aType,bType];
  check(JSON.stringify(s.groups.map(g=>g.type))===JSON.stringify(expected),"Descriptor was not actually accepted",s);
  const a=s.groups.find(g=>g.type===aType),b=s.groups.find(g=>g.type===bType);
  check(b?.importable===true&&(mode==="remove"?!a:mode==="revoke"?a?.importable===false:a?.importable===true),
   "Missing intended import capability change",s);
  check(s.requests.length===0,"No file has yet been returned by its chooser",s);
  return s;
 }
 async function inputState(element){
  try{return await element.evaluate(el=>({connected:el.isConnected,accept:el.accept,multiple:el.multiple,route:location.hash}))}
  catch(error){return {connected:false,error:String(error)}}
 }
 for(const mode of ["control","reorder","remove","revoke"]){
  await start(mode);
  const initially=await snapshot();safe(initially);
  check(initially.groups[0]?.type===aType&&initially.groups[0].importable&&initially.groups[1]?.type===bType&&initially.groups[1].importable,
   "Original groups absent");
  const {chooser,element,info}=await openA();
  const publication=await publish(mode);
  const afterPublication=await inputState(element);
  if(!afterPublication.connected){
   // A stable keyed replacement may correctly detach an invalid A input.
   // Do not force setFiles on a different or disconnected element.
   const final=await snapshot();safe(final);
   check(final.requests.length===0,"Detached precondition already submitted");
   results.push({mode,eligible:false,qualifiedWrongGroup:false,staleDispatch:false,reason:"original input detached",info,publication,afterPublication,final});
   await element.dispose();
   continue;
  }
  await page.evaluate(()=>{const p=window.importChooserIdentityAudit;if(p.allowOne||p.requests.length)throw Error("No fresh file-return permit");p.allowOne=true});
  let setFilesError=null;
  try{
   // This is the exact original FileChooser and synthetic bytes, even when
   // its reused input's accept attribute has changed since opening.
   await chooser.setFiles({name:fileName,mimeType:"application/json",buffer:Buffer.from(fileContent)});
  }catch(error){setFilesError=String(error)}
  let seenChange=false;
  try{
   await page.waitForFunction(name=>window.importChooserIdentityAudit.changes.some(c=>c.connected&&c.names.length===1&&c.names[0]===name),fileName,{timeout:1800});
   seenChange=true;
  }catch(error){if(error?.name!=="TimeoutError")throw error}
  if(setFilesError||!seenChange){
   const final=await snapshot();safe(final);
   check(final.requests.length===0,"A receipt occurred despite incomplete chooser evidence",final);
   await page.evaluate(()=>window.importChooserIdentityAudit.allowOne=false);
   results.push({mode,eligible:false,qualifiedWrongGroup:false,staleDispatch:false,reason:setFilesError??"no expected file change",info,publication,afterPublication,final});
   await element.dispose();
   continue;
  }
  // A memory-backed File.text() and actual React handler should settle
  // promptly. Missing POST on an otherwise valid A case is an observable
  // behavior, not automatically the wrong-group bug; retain evidence.
  try{
   await page.waitForFunction(()=>window.importChooserIdentityAudit.requests.length===1&&window.importChooserIdentityAudit.requests[0].consumed,null,{timeout:2000});
  }catch(error){if(error?.name!=="TimeoutError")throw error}
  await frames();await page.waitForTimeout(700);
  const final=await snapshot();safe(final);
  await page.evaluate(()=>window.importChooserIdentityAudit.allowOne=false);
  const req=final.requests[0]??null;
  if(req)check(req.consumed&&JSON.stringify(req.body)===JSON.stringify([{name:fileName,content:fileContent}]),
   "Exact mock receipt/body not consumed",final);
  const qualifiedWrongGroup=!!req&&req.type===bType;
  const staleDispatch=!!req&&req.type===aType&&(mode==="remove"||mode==="revoke");
  const correct=(mode==="control"||mode==="reorder")?
   req?.type===aType&&req.status===200:final.requests.length===0;
  results.push({mode,eligible:true,correct,qualifiedWrongGroup,staleDispatch,info,publication,afterPublication,final});
  await element.dispose();
 }
 const control=results.find(r=>r.mode==="control");
 check(control?.eligible&&control.correct,"Healthy original A chooser did not work; no valid differential",control);
 const qualifiedWrongGroup=results.some(r=>r.qualifiedWrongGroup),staleDispatch=results.some(r=>r.staleDispatch);
 const inconclusive=results.filter(r=>!r.eligible).map(r=>r.mode);
 const reorder=results.find(r=>r.mode==="reorder");
 const revokedModes=results.filter(r=>r.mode==="remove"||r.mode==="revoke");
 // A detached original input is observable protection, not a returned chooser
 // event. Require the intended descriptor state and zero dispatch, and keep
 // actual chooser-return coverage separate rather than silently passing skips.
 const protectedByDetachment=revokedModes.filter(r=>!r.eligible&&r.reason==="original input detached"&&r.afterPublication.connected===false&&r.final.requests.length===0).map(r=>r.mode);
 const allModesGuarded=Boolean(reorder?.eligible&&reorder.correct&&revokedModes.length===2&&revokedModes.every(r=>r.eligible?r.correct:protectedByDetachment.includes(r.mode)));
 return {passed:!qualifiedWrongGroup&&!staleDispatch&&allModesGuarded&&results.filter(r=>r.eligible).every(r=>r.correct),
  qualifiedWrongGroup,staleDispatch,inconclusive,coverageComplete:inconclusive.length===0,protectedByDetachment,allModesGuarded,results,
  boundary:"Synthetic in-memory chooser files and only exact mock endpoints; no real POST or file",realNetworkPosts:0,realFiles:0};
}
