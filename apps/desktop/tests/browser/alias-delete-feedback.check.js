// Actual cached model-group page, with two rejected synthetic
// DELETE receipts; no successful deletion, real data, provider or API service.
async page => {
  const fixture=new URL("/__byok-api__/tests/browser/aliases.html?locale=zh-CN#/settings",page.url());
  const id="alias:synthetic-delete-feedback";
  const firstError="Synthetic model-group deletion refused";
  const retryError="Synthetic retry refused";
  const displayName="Inert model group for feedback";
  let transportAttempts=0;
  await page.route(url=>url.pathname.startsWith("/__byok-api__/api/"),route=>{transportAttempts++;return route.abort()});
  await page.setViewportSize({width:820,height:700});
  await page.goto(fixture.href,{waitUntil:"domcontentloaded"});
  await page.getByRole("heading",{name:"设置",exact:true}).waitFor();
  await page.evaluate(({id,displayName,firstError,retryError})=>{
    const previous=window.fetch;
    window.aliasFixture.aliases=[{id,display_name:displayName,description:"",enabled:false,sticky:true,
      return_mode:"new_sessions",sort_order:0,created_at_ms:1,updated_at_ms:1,targets:[]}];
    const audit=window.aliasFeedbackProbe={attempts:[],bodyReads:0,forbidden:0,reads:0,release:null};
    const reply=(attempt,status,message)=>{
      attempt.status=status;
      const response=Response.json({message},{status});
      const read=response.text.bind(response);
      response.text=async()=>{const body=await read();audit.bodyReads++;return body;};
      return response;
    };
    window.fetch=(input,init)=>{
      const method=init?.method||(input instanceof Request?input.method:"GET");
      const path=decodeURIComponent(new URL(input instanceof Request?input.url:input,location.href).pathname);
      if(method==="DELETE"&&path==="/__byok-api__/api/aliases/"+id){
        const attempt={id,status:0};audit.attempts.push(attempt);
        if(audit.attempts.length===1)return Promise.resolve(reply(attempt,503,firstError));
        if(audit.attempts.length===2)return new Promise(resolve=>{audit.release=()=>{audit.release=null;resolve(reply(attempt,409,retryError));};});
        audit.forbidden++;return Promise.resolve(Response.json({message:"Unexpected additional attempt blocked"},{status:405}));
      }
      if(method!=="GET"){audit.forbidden++;return Promise.resolve(Response.json({message:"Unexpected fixture mutation blocked"},{status:405}));}
      if(path==="/__byok-api__/api/aliases")audit.reads++;
      return previous(input,init);
    };
    location.hash="/model-groups";
  },{id,displayName,firstError,retryError});
  const row=page.locator("strong").filter({hasText:/^Inert model group for feedback$/}).locator("..");
  const remove=row.locator("button").filter({hasText:/^删除$/});
  const dialog=page.getByRole("alertdialog",{name:"删除模型组？",exact:true});
  const yes=dialog.getByRole("button",{name:"确认",exact:true});
  const no=dialog.getByRole("button",{name:"取消",exact:true});
  const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const rawAudit=()=>page.evaluate(()=>({attempts:window.aliasFeedbackProbe.attempts,bodyReads:window.aliasFeedbackProbe.bodyReads,
    reads:window.aliasFeedbackProbe.reads,forbidden:window.aliasFeedbackProbe.forbidden,held:!!window.aliasFeedbackProbe.release,
    groups:window.aliasFixture.aliases.map(a=>a.id)}));
  const snapshot=async message=>{
    const dom=await page.evaluate(message=>{
      const d=[...document.querySelectorAll('[role="alertdialog"]')].find(el=>el.querySelector('header')?.textContent.trim()==='删除模型组？');
      const alerts=[...document.querySelectorAll('[role="alert"]')].filter(e=>e.textContent.trim()===message);
      return {dialog:!!d,focused:!!d&&d.contains(document.activeElement),alerts:alerts.map(e=>{
        const b=e.getBoundingClientRect(),hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);
        return {inside:!!d&&d.contains(e),hit:!!hit&&e.contains(hit),rect:b.width>0&&b.height>0,
          inert:!!e.closest('[inert]'),ariaHidden:!!e.closest('[aria-hidden="true"]')};
      })};
    },message);
    // Browser AX tree, not just a DOM/ARIA selector. Only return matches of
    // the inert synthetic error text and their role ancestry.
    const cdp=await page.context().newCDPSession(page);
    let ax;
    try{
      const {nodes}=await cdp.send("Accessibility.getFullAXTree");
      const byId=new Map(nodes.map(n=>[n.nodeId,n]));
      ax=nodes.filter(n=>!n.ignored&&[n.name?.value,n.value?.value].some(s=>typeof s==="string"&&s.includes(message)))
        .map(n=>{
          const roles=[];const seen=new Set();let cur=n;
          while(cur&&!seen.has(cur.nodeId)){seen.add(cur.nodeId);roles.push(cur.role?.value||"");cur=byId.get(cur.parentId);}
          return {role:n.role?.value||"",localAlert:roles.includes("alert")&&roles.includes("alertdialog"),roles};
        });
    }finally{await cdp.detach();}
    return {dom,ax,localAlertAX:ax.some(x=>x.localAlert),
      totalVisibleRole:await page.getByRole("alert").filter({hasText:message}).count(),
      localRole:await dialog.getByRole("alert").filter({hasText:message}).count(),audit:await rawAudit()};
  };
  const waitError=async n=>{
    await page.waitForFunction(n=>window.aliasFeedbackProbe.bodyReads===n,n);
    // The visible enabled confirm proves the active failed operation settled.
    // Do not wait for an error element: its absence is itself a red result.
    await yes.locator("xpath=self::button[not(@disabled)]").waitFor();
    await frames();
  };
  const good=s=>s.dom.dialog&&s.dom.focused&&s.dom.alerts.length===1&&s.dom.alerts[0].inside&&s.dom.alerts[0].hit&&s.dom.alerts[0].rect&&
    !s.dom.alerts[0].inert&&!s.dom.alerts[0].ariaHidden&&s.localAlertAX&&s.localRole===1;
  const checks={},observations={};
  await remove.waitFor();await remove.click();await dialog.waitFor();
  checks.initialLocalErrorFree=await dialog.getByRole("alert").count()===0;
  await yes.click();await waitError(1);
  observations.first=await snapshot(firstError);
  checks.firstFailureInsideConfirmation=good(observations.first)&&await yes.isEnabled();
  await yes.click();await page.waitForFunction(()=>!!window.aliasFeedbackProbe.release);
  await pending.waitFor();await frames();
  observations.pending=await snapshot(firstError);
  checks.retryLocksBothAndRetiresPreviousError=await pending.isDisabled()&&await no.isDisabled()&&observations.pending.dom.alerts.length===0&&
    observations.pending.audit.attempts.length===2&&observations.pending.audit.held;
  await page.evaluate(()=>window.aliasFeedbackProbe.release());
  await waitError(2);
  observations.retry=await snapshot(retryError);
  observations.previousAfterRetry=await snapshot(firstError);
  checks.newFailureReplacesFirst=good(observations.retry)&&observations.previousAfterRetry.dom.alerts.length===0&&await yes.isEnabled();
  await no.click();await dialog.waitFor({state:"hidden"});
  checks.cancelRetainsGroup=await row.isVisible()&&(await rawAudit()).attempts.length===2;
  observations.closed=await snapshot(retryError);
  checks.cancelPreservesPageFeedback=observations.closed.dom.alerts.length===1&&!observations.closed.dom.alerts[0].inside&&
    observations.closed.dom.alerts[0].hit&&observations.closed.totalVisibleRole===1;
  await remove.click();await dialog.waitFor();await frames();
  observations.fresh=await snapshot(retryError);
  checks.freshConfirmationDoesNotReannounceOldError=observations.fresh.dom.alerts.length===0&&
    await dialog.getByRole("alert").count()===0&&await yes.isEnabled();
  await no.click();await dialog.waitFor({state:"hidden"});
  const end=await rawAudit();
  checks.onlyTwoRejectedFakeReceiptsNoMutation=end.attempts.map(x=>x.status).join(",")==="503,409"&&end.bodyReads===2&&end.forbidden===0&&
    end.groups.join(",")===id&&!end.held&&transportAttempts===0;
  return {passed:Object.values(checks).every(Boolean),checks,observations,end,transportAttempts,
    boundary:"Actual Chromium DOM, hit testing, focus and AX tree; only two rejected synthetic DELETEs, no successful or real deletion"};
}
