// Read-only synthetic descriptor publication. Never invoke/delete a resource.
async page=>{
 const check=(ok,m)=>{if(!ok)throw Error(m)};
 const origin=new URL(page.url()).origin;
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback fixture only");
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const results=[];
 for(const mode of ["whole-group-other-remains","whole-last-group","same-group-empty","ordinary-cancel"]){
  await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&deleteGroupFocus="+mode+"#/calls",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>Boolean(window.managerFixture));
  await page.evaluate(mode=>{
   const f=window.managerFixture,old=f.plugin.resources[0];
   old.canRefresh=false;
   if(mode==="whole-group-other-remains"){
    const other={...structuredClone(old),type:"synthetic-other",displayName:{"zh-CN":"其他模拟资源","en-US":"Other synthetic resources"},
     resources:[],actions:[],selection:null,canRefresh:false,add:[]};
    f.plugin.resources.push(other);
   }
   const previous=window.fetch;
   window.deleteGroupFocusAudit={forbidden:[],published:[]};
   window.fetch=(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href);
    const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
    if(u.origin!==location.origin||method!=="GET"){
     window.deleteGroupFocusAudit.forbidden.push([method,u.pathname]);
     throw Error("No writes in synthetic group removal fixture");
    }
    if(u.pathname==="/__byok-api__/api/plugins"){
     window.deleteGroupFocusAudit.published.push(f.plugin.resources.map(x=>x.type));
    }
    return previous(input,init);
   };
   location.hash="/plugins";
  },mode);
  const managerButton=page.getByRole("button",{name:"账号管理",exact:true});
  await managerButton.waitFor();
  await page.evaluate(async()=>{
   const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
   await appStore.refreshPlugins();
  });
  await page.waitForFunction(async()=>{
   const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
   const s=appStore.getSnapshot();
   return s.pluginListRead.status==="ready"&&s.plugins.some(p=>p.id==="fixture.manager"&&p.resources.some(r=>r.type==="account"));
  });
  await managerButton.click();
  const manager=page.getByRole("dialog",{name:/^Account refresh fixture/});
  await manager.waitFor();
  const managerNode=await manager.elementHandle();
  const group=manager.getByRole("group",{name:"测试账号",exact:true});
  const headingNode=await group.evaluateHandle(el=>document.getElementById(el.getAttribute("aria-labelledby")));
  const row=group.getByText("Account a",{exact:true}).locator("../..");
  const opener=row.getByRole("button",{name:"删除",exact:true});
  const openerNode=await opener.elementHandle();
  check(!!managerNode&&!!openerNode,"Missing connected manager or opener");
  check(await headingNode.evaluate(el=>!!el?.isConnected&&el.tabIndex===-1&&el.textContent==="测试账号"),"Persistent resource label missing before removal");
  await opener.focus();await page.keyboard.press("Enter");
  const confirm=page.getByRole("alertdialog",{name:"删除账号",exact:true});
  await confirm.waitFor();await frames();
  check(await managerNode.evaluate(el=>el.inert),"Covered manager was not inert while confirmation is top");
  check(await confirm.getByRole("button",{name:"删除",exact:true}).evaluate(el=>el===document.activeElement),"Explicit confirmation focus precondition");
  let publication=null;
  if(mode==="ordinary-cancel"){
   await confirm.getByRole("button",{name:"取消",exact:true}).click();await confirm.waitFor({state:"hidden"});
  }else {
   publication=await page.evaluate(async mode=>{
    const f=window.managerFixture;
    if(mode==="same-group-empty"){
     const r=f.plugin.resources.find(x=>x.type==="account");
     r.resources=[];if(r.selection)r.selection.resourceId=null;
    }else{
     f.plugin.resources=f.plugin.resources.filter(x=>x.type!=="account");
    }
    const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
    await appStore.refreshPlugins();
    const s=appStore.getSnapshot(),current=s.plugins.find(p=>p.id==="fixture.manager");
    return {read:s.pluginListRead.status,present:!!current,resources:current?.resources.map(r=>({type:r.type,ids:r.resources.map(x=>x.id)}))};
   },mode);
   check(publication.present&&publication.read==="ready","Plugin descriptor did not remain authoritatively available");
   if(mode==="same-group-empty")check(publication.resources.some(r=>r.type==="account"&&r.ids.length===0),"Empty original group control did not publish");
   else check(!publication.resources.some(r=>r.type==="account"),"Group disappearance not actually published");
   await frames();await frames();await page.waitForTimeout(350);
  }
  const stillSameManager=await managerNode.evaluate(el=>el.isConnected&&el.getClientRects().length>0);
  check(stillSameManager,"Manager was unexpectedly retired instead of only resource group");
  const initial=await page.evaluate(({manager,heading,opener})=>{
   const active=document.activeElement;
   const visibleConfirm=[...document.querySelectorAll('[role="alertdialog"]')].some(el=>el.getClientRects().length>0);
   return {title:manager.querySelector("header")?.textContent,managerInert:manager.inert,visibleConfirm,
    openerConnected:opener.isConnected,headingConnected:!!heading?.isConnected,
    focusedManager:active===manager,focusInsideManager:manager.contains(active),
    focusedOpener:active===opener,focusedHeading:active===heading,focusTag:active?.tagName,
    visibleSourceError:[...manager.querySelectorAll('[role="alert"]')].some(el=>el.getClientRects().length>0&&el.textContent.includes("来源不可用"))};
  },{manager:managerNode,heading:headingNode,opener:openerNode});
  const expectedTitle=mode==="whole-last-group"?"Account refresh fixture 模型管理":"Account refresh fixture 账号管理";
  check(initial.title===expectedTitle,"Expected manager title state: "+JSON.stringify(initial));
  const lostGroup=mode.startsWith("whole-");
  if(lostGroup)check(!initial.headingConnected,"Target label was not actually detached");
  if(mode==="same-group-empty")check(initial.headingConnected&&!initial.openerConnected,"Same-group empty fallback precondition");
  const focusCorrect=mode==="ordinary-cancel"?initial.focusedOpener:
   mode==="same-group-empty"?initial.focusedHeading:initial.focusInsideManager&&!initial.focusedOpener;
  const correct=!initial.managerInert&&!initial.visibleConfirm&&focusCorrect
   &&(mode==="ordinary-cancel"?!initial.visibleSourceError:initial.visibleSourceError);
  // Older baseline may still show stale prompt. Harmless Cancel lets us
  // finish all cases without manufacturing a destructive request.
  if(await confirm.isVisible()){
   await confirm.getByRole("button",{name:"取消",exact:true}).click();
   await confirm.waitFor({state:"hidden"});
  }
  await frames();
  await page.keyboard.press("Tab");await frames();
  const tabInside=await managerNode.evaluate(el=>el.contains(document.activeElement));
  const audit=await page.evaluate(()=>window.deleteGroupFocusAudit);
  check(tabInside&&audit.forbidden.length===0,"Tab escaped manager or fixture attempted a write");
  results.push({mode,correct,publication,initial,tabInside,audit});
  await Promise.all([managerNode.dispose(),headingNode.dispose(),openerNode.dispose()]);
 }
 return {passed:results.every(r=>r.correct),results,realAccounts:0};
}
