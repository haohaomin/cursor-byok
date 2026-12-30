// Batch resource-group target ambiguity: open and cancel only. NEVER click Start.
async page => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const display=v=>String(v).replace(/\s+/g," ").trim();
  const norm=v=>display(v).normalize("NFKC").toLocaleLowerCase("en-US");
  const hasType=(label,type)=>norm(label).split(/[^a-z0-9_.-]+/).includes(norm(type));
  const origin=new URL(page.url()).origin,root="/__byok-api__/api";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated Vite loopback only");
  const actualTransport=[],popups=[],downloads=[],pickers=[];
  page.on("popup",p=>{popups.push("unexpected popup");void p.close()});
  page.on("download",d=>{downloads.push("unexpected download");void d.cancel()});
  page.on("filechooser",()=>pickers.push("unexpected picker"));
  await page.route("**/*",route=>{
    const u=new URL(route.request().url()),m=route.request().method();
    if(u.origin!==origin||u.pathname===root||u.pathname.startsWith(root+"/")){
      actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const b=window.batchTargetBoundary={openAttempts:0,clipboardAttempts:0};
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async readText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")}
    }});
  });
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("DOM.enable"); await cdp.send("Accessibility.enable");
  const readAX=async expression=>{
    const {result}=await cdp.send("Runtime.evaluate",{expression,returnByValue:false});
    check(!!result.objectId,"Missing actual DOM control for AX");
    const {node}=await cdp.send("DOM.describeNode",{objectId:result.objectId});
    const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:true});
    const self=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId);
    check(self&&!self.ignored,"Actual control absent from computed AX");
    return {role:self.role?.value,name:display(self.name?.value??""),description:display(self.description?.value??""),properties:self.properties??[]};
  };
  const results=[];
  try { for(const scenario of ["single","multi-distinct","multi-collision","same-group-action-collision","literal-action-collision"]){
    const boundary={transport:actualTransport.length,popups:popups.length,downloads:downloads.length,pickers:pickers.length};
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=en-US&batchTarget="+scenario+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async scenario=>{
      const f=window.managerFixture;
      const group=(type,label)=>({
        type,displayName:{"en-US":label,"zh-CN":label},add:[],import:null,canRefresh:false,canExport:false,canRemove:false,selection:null,
        actions:[{id:"synthetic-report",displayName:{"en-US":"Synthetic report","zh-CN":"合成报告"},description:null,target:"resource",destructive:false,automation:null}],
        // Same local ID/display name/count in each independently valid resource group.
        resources:[{id:"same-invented-account",displayName:"Same invented account",enabled:true,description:null,state:{status:"ready"},metrics:[],automations:{},createdAtMs:1}]
      });
      const A=group("alpha-account","Alpha resource group"),B=group("beta-account","Beta resource group"),
        X=group("alpha-account","Shared group"),Y=group("beta-account","  Shared   group  "),
        L=group("literal-account","Shared group (alpha-account)");
      const S=group("alpha-account","Alpha resource group");
      S.actions=[{...S.actions[0],id:"report-alpha"},{...S.actions[0],id:"report-beta"}];
      const T=group("literal-action","Literal action resource");
      T.actions=[{...T.actions[0],id:"literal-report",displayName:{"en-US":"Synthetic report: Alpha resource group (alpha-account/synthetic-report)","zh-CN":"合成报告字面后缀"}}];
      const U=group("unique-action","Independent resource");
      U.actions=[{...U.actions[0],id:"unique-report",displayName:{"en-US":"Independent report","zh-CN":"独立报告"}}];
      const groups=scenario==="single"?[A]:scenario==="multi-distinct"?[A,B]:scenario==="same-group-action-collision"?[S]:scenario==="literal-action-collision"?[A,B,T,U]:[X,Y,L];
      f.plugin.resources=groups;
      f.plugin.providers=groups.map(g=>({id:g.type+"-provider",pluginId:f.plugin.id,displayName:"Synthetic provider "+g.type,description:null,providerType:"openai",resourceType:g.type,hasModels:false,configured:true,models:[]}));
      const a=window.batchTargetAudit={scenario,expected:groups.flatMap(g=>g.actions.map(action=>({type:g.type,label:g.displayName["en-US"],action:action.id,count:g.resources.length}))),
        blocked:[],reads:[],startClicks:[]};
      document.addEventListener("click",event=>{
        const button=event.target instanceof Element?event.target.closest("button"):null;
        if(button?.closest('[role="dialog"]')&&button.textContent?.trim()==="Start")a.startClicks.push({trusted:event.isTrusted});
      },true);
      const prior=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||m!=="GET"){
          a.blocked.push([m,u.pathname]);return Promise.resolve(Response.json({message:"GET-only fixture forbids every operation"},{status:403}));
        }
        if(u.pathname==="/__byok-api__/api/plugins")a.reads.push({groups:f.plugin.resources.map(g=>g.type),route:location.hash});
        return prior(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      location.hash="/plugins";
    },scenario);
    const trigger=page.getByRole("button",{name:"More",exact:true});
    await trigger.waitFor();
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.batchTargetAudit;
      const s=appStore.getSnapshot(),targets=s.pluginBatches.get("fixture.manager");
      return s.pluginListRead.status==="ready"&&JSON.stringify(targets?.map(x=>({type:x.resource.type,label:x.resource.displayName["en-US"],action:x.action.id,count:x.resource.resources.length})))===JSON.stringify(a.expected);
    });
    const accepted=await page.evaluate(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.batchTargetAudit;
      const s=appStore.getSnapshot(),targets=s.pluginBatches.get("fixture.manager")??[];
      return {ready:s.pluginListRead.status==="ready",pluginPresent:s.plugins.length===1&&s.plugins[0].id==="fixture.manager",
        expected:a.expected,actual:targets.map(x=>({type:x.resource.type,label:x.resource.displayName["en-US"],action:x.action.id,count:x.resource.resources.length})),
        uniqueIdentities:new Set(targets.map(x=>x.identity)).size,reads:a.reads.length};
    });
    check(accepted.ready&&accepted.pluginPresent&&accepted.uniqueIdentities===accepted.expected.length&&
      JSON.stringify(accepted.actual)===JSON.stringify(accepted.expected),"Actual distinct batch targets not accepted");
    await trigger.click();
    const menu=page.getByRole("menu");await menu.waitFor();
    const entries=await menu.getByRole("menuitem").evaluateAll(items=>items.map((e,i)=>({domIndex:i,index:Number(e.dataset.actionIndex),label:e.textContent.trim(),disabled:e.disabled})));
    check(entries.every(e=>Number.isInteger(e.index)&&e.index>=0&&e.index<accepted.actual.length),"Unexpected non-batch menu entry");
    await page.keyboard.press("Escape");await menu.waitFor({state:"hidden"});await frames();
    const initialEscapeRestored=await trigger.evaluate(e=>e===document.activeElement);
    check(initialEscapeRestored,"Initial menu Escape did not restore More");
    const opened=[];
    for(const entry of entries){
      const expected=accepted.actual[entry.index];
      await trigger.click();await menu.waitFor();
      const item=menu.getByRole("menuitem").nth(entry.domIndex);
      await item.waitFor({timeout:2500});
      check(await item.isEnabled(),"Synthetic non-destructive batch entry not reachable");
      const current=await item.evaluate(e=>({index:Number(e.dataset.actionIndex),label:e.textContent.trim()}));
      check(current.index===entry.index&&display(current.label)===display(entry.label),"Menu target changed unexpectedly");
      const selector='[role="menu"] [role="menuitem"][data-action-index="'+current.index+'"]';
      check(await page.locator(selector).count()===1,"Ambiguous actual menu node");
      const menuAX=await readAX("document.querySelector("+JSON.stringify(selector)+")");
      check(menuAX.role==="menuitem"&&menuAX.name===display(current.label),"Computed menu name differs from actual item "+JSON.stringify(menuAX));
      // User's chosen menu item only opens its confirmation dialog; do not Start.
      await item.click({timeout:2500});
      const dialog=page.getByRole("dialog");await dialog.waitFor();await frames();
      check(await dialog.count()===1,"Expected one visible batch review dialog");
      const refs=await dialog.evaluate(el=>{
        const read=attr=>(el.getAttribute(attr)??"").split(/\s+/).filter(Boolean).map(id=>{
          const matches=[...document.querySelectorAll("[id]")].filter(n=>n.id===id);
          return {id,count:matches.length,text:matches[0]?.textContent?.trim()??null};
        });
        return {title:read("aria-labelledby"),description:read("aria-describedby")};
      });
      check(refs.title.length===1&&refs.title[0].count===1&&refs.description.length===new Set(refs.description.map(r=>r.id)).size&&refs.description.every(r=>r.count===1),"Broken dialog AX label/description references");
      const title=display(refs.title[0].text??"");
      const dialogAX=await readAX(`Array.from(document.querySelectorAll('[role="dialog"]')).find(el=>el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden")`);
      check(dialogAX.role==="dialog"&&dialogAX.name===title,"Computed dialog name differs from visible title "+JSON.stringify(dialogAX));
      const start=dialog.getByRole("button",{name:"Start",exact:true});
      const cancel=dialog.getByRole("button",{name:"Cancel",exact:true});
      const banner=dialog.getByText("Run for all 1 accounts: 0 completed, 0 failed",{exact:false});
      await start.waitFor();await banner.waitFor();
      check(await start.isEnabled()&&await cancel.isEnabled(),"Initial review should be actionable but only inspected");
      await page.waitForFunction(el=>el===document.activeElement,await cancel.elementHandle(),{timeout:2500});
      const cancelFocused=await cancel.evaluate(el=>el===document.activeElement);
      const before=await page.evaluate(()=>({blocked:window.batchTargetAudit.blocked,events:window.managerFixture.events.slice(),startClicks:window.batchTargetAudit.startClicks}));
      check(before.blocked.length===0&&before.startClicks.length===0,"A request or Start action occurred before any execution");
      const candidate={
        menuLabel:menuAX.name,title:dialogAX.name,visibleMenuLabel:display(entry.label),visibleTitle:title,menuAX,dialogAX,refs,cancelFocused,expectedType:expected.type,expectedLabel:expected.label,expectedAction:expected.action,
        count:expected.count,startAvailable:true,banner:await banner.innerText(),
        accountResultVisible:await dialog.getByText("Same invented account",{exact:true}).count()>0
      };
      await cancel.click();await dialog.waitFor({state:"hidden"});await frames();
      const after=await page.evaluate(()=>({blocked:window.batchTargetAudit.blocked,events:window.managerFixture.events.slice(),startClicks:window.batchTargetAudit.startClicks}));
      check(after.blocked.length===0&&after.startClicks.length===0,"Cancellation dispatched a non-GET operation or Start click");
      candidate.returnFocus=await trigger.evaluate(e=>e===document.activeElement);
      opened.push(candidate);
    }
    const duplicates=values=>values.filter((v,i)=>values.indexOf(v)!==i);
    const duplicateMenu=duplicates(opened.map(x=>norm(x.menuLabel))),duplicateTitles=duplicates(opened.map(x=>norm(x.title)));
    const duplicateDialogScopes=duplicates(opened.map(x=>norm(x.dialogAX.name+" | "+x.dialogAX.description)));
    const identityLabelCorrect=opened.every(x=>{
      if(scenario==="single")return x.menuLabel==="Batch Synthetic report"&&x.title==="Batch Synthetic report";
      const containsGroup=norm(x.menuLabel).includes(norm(x.expectedLabel))&&norm(x.title).includes(norm(x.expectedLabel));
      const containsAction=norm(x.menuLabel).includes("batch synthetic report")&&norm(x.title).includes("batch synthetic report");
      if(scenario==="multi-collision")return containsGroup&&containsAction&&hasType(x.menuLabel,x.expectedType)&&hasType(x.title,x.expectedType);
      if(scenario==="same-group-action-collision")return containsAction&&hasType(x.menuLabel,x.expectedAction)&&hasType(x.title,x.expectedAction);
      if(scenario==="literal-action-collision"){
        if(x.expectedAction==="unique-report")return x.menuLabel==="Batch Independent report"&&x.title==="Batch Independent report";
        return containsGroup&&containsAction&&hasType(x.menuLabel,x.expectedType)&&hasType(x.title,x.expectedType)&&hasType(x.menuLabel,x.expectedAction)&&hasType(x.title,x.expectedAction);
      }
      return containsGroup&&containsAction;
    });
    const evidence=await page.evaluate(()=>({blocked:window.batchTargetAudit.blocked,reads:window.batchTargetAudit.reads,startClicks:window.batchTargetAudit.startClicks,
      events:window.managerFixture.events.slice(),openAttempts:window.batchTargetBoundary.openAttempts,clipboardAttempts:window.batchTargetBoundary.clipboardAttempts}));
    const safe=evidence.blocked.length===0&&evidence.startClicks.length===0&&evidence.events.every(e=>e==="snapshot")&&evidence.openAttempts===0&&evidence.clipboardAttempts===0&&
      actualTransport.length===boundary.transport&&popups.length===boundary.popups&&downloads.length===boundary.downloads&&pickers.length===boundary.pickers;
    check(safe,"Actual operation, transport or unintended UI side effect occurred");
    const passed=entries.length===accepted.actual.length&&opened.length===accepted.actual.length&&
      new Set(opened.map(x=>JSON.stringify([x.expectedType,x.expectedAction]))).size===accepted.actual.length&&identityLabelCorrect&&duplicateMenu.length===0&&duplicateTitles.length===0&&duplicateDialogScopes.length===0&&initialEscapeRestored&&opened.every(x=>x.startAvailable&&x.cancelFocused&&x.returnFocus&&x.menuAX.role==="menuitem"&&x.dialogAX.role==="dialog"&&x.menuAX.name===x.visibleMenuLabel&&x.dialogAX.name===x.visibleTitle);
    results.push({scenario,passed,accepted,entries,opened,duplicateMenu,duplicateTitles,duplicateDialogScopes,initialEscapeRestored,identityLabelCorrect,evidence});
  } } finally { await cdp.detach(); }
  return {passed:results.every(r=>r.passed),results,actualTransport,popups,downloads,pickers,realAccounts:0,realActions:0,confirmedActions:0};
}
