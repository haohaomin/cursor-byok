// Actual cached model-group UI, only held and rejected synthetic DELETEs.
// Never reach a real management endpoint, provider, account or successful deletion.
async page => {
  const cases={},records=[];
  const title="删除模型组？",id="alias:synthetic-settlement-route";
  const dialog=page.getByRole("alertdialog",{name:title,exact:true});
  const confirmation=dialog.getByRole("button",{name:"确认",exact:true});
  const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  let transportAttempts=0;
  await page.route(url=>url.pathname.startsWith("/__byok-api__/api/"),r=>{transportAttempts++;return r.abort()});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const snapshot=()=>page.evaluate(()=>{
    const dialogs=[...document.querySelectorAll('[role="alertdialog"]')].filter(d=>d.querySelector("header")?.textContent.trim()==="删除模型组？");
    const f=window.aliasSettlementProbe;
    return {hash:location.hash,dialogs:dialogs.length,visible:dialogs.filter(d=>d.getClientRects().length&&getComputedStyle(d).visibility!=="hidden").length,
      maskHit:dialogs.some(d=>d.parentElement.contains(document.elementFromPoint(20,innerHeight/2))),
      focus:dialogs.some(d=>d.contains(document.activeElement)),controls:dialogs.flatMap(d=>[...d.querySelectorAll("footer button")].map(b=>({text:b.textContent,disabled:b.disabled}))),
      localErrors:dialogs.reduce((n,d)=>n+d.querySelectorAll('[role="alert"]').length,0),
      audit:{reads:f.reads,attempts:f.attempts,bodyReads:f.bodyReads,forbidden:f.forbidden,held:!!f.release},groups:window.aliasFixture.aliases.map(a=>a.id)};
  });
  const hidden=s=>s.dialogs===0&&s.visible===0&&!s.maskHit&&!s.focus;
  const locked=s=>s.dialogs===1&&s.controls.length===2&&s.controls.every(b=>b.disabled);
  const safe=(s,n)=>s.audit.attempts.length===n&&s.audit.bodyReads===n&&s.audit.attempts.every(x=>x.status===409)&&!s.audit.held&&s.audit.forbidden===0&&s.groups.join(",")===id;
  const release=async n=>{
    await page.evaluate(()=>window.aliasSettlementProbe.release());
    await page.waitForFunction(n=>window.aliasSettlementProbe.attempts[n-1]?.status===409&&window.aliasSettlementProbe.bodyReads===n,n);
    await frames();await frames();
  };
  for(const mode of ["failed-hidden","failed-after-return-pending","failed-without-leaving"]){
    const fixture=new URL("/__byok-api__/tests/browser/aliases.html",page.url());
    fixture.searchParams.set("locale","zh-CN");fixture.searchParams.set("settlementRoute",mode);fixture.hash="/settings";
    await page.setViewportSize({width:820,height:700});
    await page.goto(fixture.href,{waitUntil:"domcontentloaded"});
    await page.getByRole("heading",{name:"设置",exact:true}).waitFor();
    await page.evaluate(id=>{
      const previous=window.fetch;const f=window.aliasFixture;
      f.aliases=[{id,display_name:"Inert held-settlement group",description:"",enabled:false,sticky:true,return_mode:"new_sessions",sort_order:0,created_at_ms:1,updated_at_ms:1,targets:[]}];
      const audit=window.aliasSettlementProbe={reads:0,attempts:[],bodyReads:0,forbidden:0,release:null};
      window.fetch=(input,init)=>{
        const path=decodeURIComponent(new URL(input instanceof Request?input.url:input,location.href).pathname);
        const method=init?.method||(input instanceof Request?input.method:"GET");
        if(method==="DELETE"&&path==="/__byok-api__/api/aliases/"+id){
          const attempt={id,status:0};audit.attempts.push(attempt);
          return new Promise(resolve=>{audit.release=()=>{
            audit.release=null;attempt.status=409;const reply=Response.json({message:"Synthetic held model-group deletion rejected"},{status:409});
            const read=reply.text.bind(reply);reply.text=async()=>{const body=await read();audit.bodyReads++;return body;};
            resolve(reply);
          }});
        }
        if(method!=="GET"){audit.forbidden++;return Promise.resolve(Response.json({message:"Unexpected fixture mutation blocked"},{status:405}));}
        if(path==="/__byok-api__/api/aliases")audit.reads++;
        return previous(input,init);
      };
      location.hash="/model-groups";
    },id);
    const row=page.locator("strong").filter({hasText:/^Inert held-settlement group$/}).locator("..");
    const remove=row.locator("button").filter({hasText:/^删除$/});
    const waitEnabled=()=>remove.locator("xpath=self::button[not(@disabled)]").waitFor();
    await remove.waitFor();await remove.click();await dialog.waitFor();
    await confirmation.click();await pending.waitFor();await page.waitForFunction(()=>!!window.aliasSettlementProbe.release);await frames();
    const before=await snapshot();let away=null,returnedPending=null,consumedHidden=false;
    if(mode!=="failed-without-leaving"){
      await page.goBack();await page.waitForFunction(()=>location.hash==="#/settings");await frames();await page.waitForTimeout(450);
      away=await snapshot();
      if(mode==="failed-after-return-pending"){
        await page.goForward();await page.waitForFunction(()=>location.hash==="#/model-groups");await row.waitFor();await pending.waitFor();await frames();
        // Let the ordinary route refresh settle before releasing the held mutation.
        await page.waitForFunction(()=>window.aliasSettlementProbe.reads>=2);await frames();returnedPending=await snapshot();
      }
    }
    await release(1);
    if(mode==="failed-hidden"){
      consumedHidden=await page.evaluate(()=>location.hash==="#/settings"&&window.aliasSettlementProbe.bodyReads===1);
      await page.waitForTimeout(100);
      await page.goForward();await page.waitForFunction(()=>location.hash==="#/model-groups");await row.waitFor();await frames();
    }
    await waitEnabled();await frames();
    const after=await snapshot();
    let fresh=false,retry=false,closed=false,freshLocalErrors=null;
    if(mode==="failed-without-leaving"){
      if(after.dialogs===1&&await confirmation.isEnabled()){
        // Explicit second retry on the uninterrupted page, still a synthetic rejected request.
        await confirmation.click();await pending.waitFor();await page.waitForFunction(()=>!!window.aliasSettlementProbe.release);
        await release(2);await waitEnabled();await frames();
        retry=await confirmation.isEnabled();await cancel.click();await dialog.waitFor({state:"hidden"});closed=true;
      }
    }else{
      // A stale confirmation is red evidence only; never submit it.
      if(after.dialogs!==0&&await dialog.isVisible()){await cancel.click();await dialog.waitFor({state:"hidden"});}
      await remove.click();await dialog.waitFor();await frames();fresh=await confirmation.isEnabled();freshLocalErrors=await dialog.getByRole("alert").count();
      await cancel.click();await dialog.waitFor({state:"hidden"});closed=true;
    }
    const final=await snapshot(),wasDeparted=mode!=="failed-without-leaving";
    cases[mode]=locked(before)&&(!away||hidden(away))&&(!returnedPending||locked(returnedPending))&&
      (mode!=="failed-hidden"||consumedHidden)&&
      (wasDeparted?(hidden(after)&&fresh&&freshLocalErrors===0):(after.dialogs===1&&after.controls.every(b=>!b.disabled)&&retry))&&
      closed&&hidden(final)&&safe(final,wasDeparted?1:2);
    records.push({mode,before,away,returnedPending,consumedHidden,after,fresh,retry,freshLocalErrors,final});
  }
  return {passed:Object.values(cases).every(Boolean)&&transportAttempts===0,cases,records,transportAttempts,
    boundary:"All DELETE requests are held and refused inside synthetic fixture; no actual service or successful deletion"};
}
