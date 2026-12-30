// Real application modals, Chromium AX + browser focus challenges only.
// Never activate a background control or destructive confirmation. All routes
// are existing local synthetic fixtures. The runner must block all actual API,
// external traffic, non-GET network and downloads.
async page => {
  const u=new URL(page.url()), origin=u.origin;
  const check=(ok,why,e)=>{if(!ok)throw Error(why+(e===undefined?"":": "+JSON.stringify(e)))};
  check(u.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(u.hostname),"Loopback fixture only");
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const ax=await page.context().newCDPSession(page);
  await ax.send("Accessibility.enable");
  const results=[];
  const guard=()=>page.evaluate(()=>{
    const prior=window.fetch.bind(window);
    window.backgroundModalAudit={denied:[]};
    window.fetch=(input,init)=>{
      const url=new URL(input instanceof Request? input.url:input,location.href);
      const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(method!=="GET"||url.origin!==location.origin){
        window.backgroundModalAudit.denied.push([method,url.pathname]);
        return Promise.resolve(Response.json({message:"Inert read-only fixture"}, {status:405}));
      }
      return prior(input,init);
    };
  });
  const focusable=n=>Boolean(n?.properties?.some(p=>p.name==="focusable"&&p.value?.value===true));
  const currentRoute=()=>page.evaluate(()=>location.hash);
  const inside=dialog=>dialog.evaluate(el=>el.contains(document.activeElement));
  async function target(locator,name,role,targetName){
    const handle=await locator.elementHandle();check(handle,"Missing actual background element "+name);
    const {nodes}=await ax.send("Accessibility.getFullAXTree");
    const matches=nodes.filter(n=>!n.ignored&&n.backendDOMNodeId&&n.role?.value===role&&n.name?.value===targetName);
    check(matches.length===1&&focusable(matches[0]),"Expected exact single initially exposed AX action "+name,{matches:matches.length});
    return {name,handle,id:matches[0].backendDOMNodeId,role,targetName};
  }
  async function readTarget(t) {
    const {nodes}=await ax.send("Accessibility.getFullAXTree");
    const full=nodes.find(n=>n.backendDOMNodeId===t.id);
    const p=await ax.send("Accessibility.getPartialAXTree",{backendNodeId:t.id,fetchRelatives:false});
    const partial=p.nodes.find(n=>n.backendDOMNodeId===t.id)??null;
    const dom=await t.handle.evaluate(el=>({connected:el.isConnected,visible:el.getClientRects().length>0,
      inert:!!el.closest("[inert]"),active:el===document.activeElement}));
    check(dom.connected&&dom.visible,"Background target was replaced/hidden; not an isolation witness", {name:t.name,dom});
    return {name:t.name,exposed:Boolean(full&&!full.ignored),focusable:focusable(full),presentInFull:!!full,
      partialIgnored:partial?.ignored??null,partialFocusable:focusable(partial),dom};
  }
  async function rememberBackground(opener,openerLabel) {
    const nav=page.getByRole("link",{name:"数据概览",exact:true});
    await nav.waitFor();await opener.waitFor();
    return [await target(nav,"main nav","link","数据概览"),await target(opener,"page opener","button",openerLabel)];
  }
  async function openWithKeyboard(opener,background){
    await page.waitForFunction(el=>!el.disabled,background[1].handle);
    await opener.focus();
    check(await background[1].handle.evaluate(el=>el===document.activeElement),"Opener not focused");
    await page.keyboard.press("Enter");await frame();
  }
  async function challenge(top,background,route) {
    check(await inside(top),"Expected top modal owns keyboard focus before challenge");
    const samples=[];
    for(const t of background){
      const before=await readTarget(t);
      // Browser programmatic focus challenge, akin to #426, excluding any
      // click or activation. It is not a claim about native screen readers.
      await t.handle.evaluate(el=>el.focus({preventScroll:true}));
      const escaped=await t.handle.evaluate(el=>document.activeElement===el);
      const remained=await inside(top);
      check(await currentRoute()===route,"Unrequested route change");
      // Existing document-level Tab trap must restore/restrict focus even
      // on the old baseline when programmatic focus escaped.
      await page.keyboard.press("Tab");await frame();
      const tabInside=await inside(top);
      if(!tabInside)await top.focus(); // test recovery, not counted as product pass
      samples.push({...before,escaped,remained,tabInside});
    }
    return samples;
  }
  async function restored(background){
    const after=await Promise.all(background.map(readTarget));
    return {after,returned:await background[1].handle.evaluate(el=>document.activeElement===el),
      exposed:after.every(s=>s.exposed&&s.focusable)};
  }
  const stagePass=s=>s.every(x=>!x.exposed&&!x.focusable&&!x.escaped&&x.remained&&x.tabInside);
  const qualified=s=>s.some(x=>x.exposed&&x.focusable&&x.escaped);

  try {
    for(const mode of ["alias-model-select","model-select","nested-plugin-confirm"]){
      const fixture=mode==="alias-model-select"?"aliases.html":mode==="model-select"?"model-system-prompt.html":"plugin-manager.html";
      const start=mode==="alias-model-select"?"/model-groups":mode==="model-select"?"/harness/cursor":"/calls";
      await page.setViewportSize({width:1100,height:720});
      await page.goto(origin+"/__byok-api__/tests/browser/"+fixture+"?locale=zh-CN#"+start);
      await page.getByRole("link",{name:"数据概览",exact:true}).waitFor();
      if(mode==="nested-plugin-confirm"){
        await page.waitForFunction(()=>!!window.managerFixture);
        await page.evaluate(()=>{for(const group of window.managerFixture.plugin.resources)group.canRefresh=false});
      }
      await guard();
      if(mode==="nested-plugin-confirm"){
        const published=await page.evaluate(async()=>{
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
          await appStore.refreshPlugins();
          const state=appStore.getSnapshot();
          return state.pluginListRead.status==="ready"&&state.plugins.length===1&&state.plugins[0].resources.every(group=>!group.canRefresh);
        });
        check(published,"Fixture must accept the non-refreshable directory before opening the manager");
        await page.getByRole("link",{name:"插件配置",exact:true}).click();
        await page.waitForURL(url=>url.hash==="#/plugins");
      }
      let opener,openerLabel,title;
      if(mode==="alias-model-select"){
        openerLabel="新建模型组";title="编辑模型组";opener=page.getByRole("button",{name:openerLabel,exact:true});
      }else if(mode==="model-select"){
        await page.getByText("Prompt fixture",{exact:true}).waitFor();
        openerLabel="编辑";title="编辑模型";
        opener=page.getByText("Prompt fixture",{exact:true}).locator("..").getByRole("button",{name:openerLabel,exact:true});
      }else{
        openerLabel="账号管理";title=null;opener=page.getByRole("button",{name:openerLabel,exact:true});
      }
      await opener.waitFor();const background=await rememberBackground(opener,openerLabel);
      const route=await currentRoute();
      await openWithKeyboard(opener,background);
      const dialog=title?page.getByRole("dialog",{name:title,exact:true}):page.getByRole("dialog");
      await dialog.waitFor();
      await page.waitForFunction(()=>!!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'));
      const parentSamples=await challenge(dialog,background,route);
      let control=false,retained=true,lowerControl=true,topSamples=[];
      if(mode==="alias-model-select"){
        const name=dialog.getByRole("textbox",{name:"模型组名称",exact:true});
        await name.fill("Synthetic unsaved background witness");
        const trigger=dialog.getByRole("button",{name:"筛选项：选择模型，未选择模型",exact:true});
        await trigger.focus();await page.keyboard.press("Enter");
        const list=page.getByRole("listbox",{name:"选择模型",exact:true});await list.waitFor();
        const portalInside=await list.evaluate(el=>el.contains(document.activeElement)&&!el.closest("[inert]"));
        await page.keyboard.press("ArrowDown");
        const arrowInside=await list.evaluate(el=>el.contains(document.activeElement));
        await page.keyboard.press("Escape");await list.waitFor({state:"hidden"});await frame();
        control=portalInside&&arrowInside&&await dialog.isVisible()&&await trigger.evaluate(el=>el===document.activeElement);
        retained=await name.inputValue()==="Synthetic unsaved background witness";
      }else if(mode==="model-select"){
        const trigger=dialog.getByRole("button",{name:"模型类型",exact:true});
        const before=await trigger.innerText();
        await trigger.focus();await page.keyboard.press("ArrowDown");
        const list=page.getByRole("listbox");await list.waitFor();
        const usable=await list.evaluate(el=>!el.closest("[inert]")&&el.getClientRects().length>0);
        await page.keyboard.press("Escape");await list.waitFor({state:"hidden"});await frame();
        control=usable&&await dialog.isVisible()&&await trigger.evaluate(el=>el===document.activeElement);
        retained=(await trigger.innerText())===before;
      }else{
        const row=dialog.getByText("Account b",{exact:true}).locator("..").locator("..");
        const del=row.getByRole("button",{name:"删除",exact:true});
        const delHandle=await del.elementHandle();check(delHandle,"Missing synthetic review opener");
        await del.focus();await page.keyboard.press("Enter"); // open review ONLY
        const alert=page.getByRole("alertdialog");await alert.waitFor();
        await page.waitForFunction(()=>!!document.activeElement?.closest("[role=alertdialog]"));
        topSamples=await challenge(alert,background,route);
        // Existing #426 lower layer focus exclusion remains mandatory.
        // Use DOM locator because lower role may be absent from AX by design.
        const lower=page.locator('[role="dialog"][aria-modal="true"]');
        const lowerInert=await lower.evaluate(el=>el.inert);
        await lower.locator('[role="switch"]').first().evaluate(el=>el.focus({preventScroll:true}));
        lowerControl=lowerInert&&await inside(alert);
        await page.keyboard.press("Escape");await alert.waitFor({state:"hidden"});await frame();
        control=await dialog.isVisible()&&await delHandle.evaluate(el=>el===document.activeElement);
      }
      // Close only the actual existing dialog via keyboard; never submit.
      if(!await inside(dialog))await dialog.focus();
      await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});await frame();
      const after=await restored(background);
      const audit=await page.evaluate(mode=>{
        const denied=window.backgroundModalAudit.denied;
        if(mode==="alias-model-select")return {denied,changes:window.aliasFixture.aliases.length};
        if(mode==="model-select")return {denied,changes:window.modelPromptFixture.saves.length};
        return {denied,changes:window.managerFixture.events.filter(e=>e!=="snapshot").length,
          accounts:window.managerFixture.plugin.resources[0].resources.length};
      },mode);
      check(audit.denied.length===0&&audit.changes===0&&(mode!=="nested-plugin-confirm"||audit.accounts===3),"Read-only fixture observed unexpected action",audit);
      const passed=stagePass(parentSamples)&&stagePass(topSamples)&&control&&retained&&lowerControl&&after.returned&&after.exposed;
      results.push({mode,passed,qualifiedRed:qualified(parentSamples)||qualified(topSamples),parentSamples,topSamples,control,retained,lowerControl,after,audit});
    }
  }finally{await ax.detach()}
  return {passed:results.every(r=>r.passed),qualifiedRed:results.some(r=>r.qualifiedRed),results,
    boundary:"Browser AX and DOM focus, no native AT claim; synthetic GET only; no activation of background or destructive controls"};
}
