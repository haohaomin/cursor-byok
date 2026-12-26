// Real overview/model details with existing synthetic demo data only;
// all non-GET requests forbidden.
async page => {
  const results=[];
  for(const metric of ["LLM 调用","Token 消耗","缓存命中率","价值估算"]){
    const fixture=new URL("/__byok-api__/tests/browser/aliases.html",page.url());
    fixture.searchParams.set("locale","zh-CN");
    fixture.searchParams.set("metric",metric);
    fixture.hash="/settings";
    await page.setViewportSize({width:1024,height:720});
    await page.goto(fixture.href,{waitUntil:"domcontentloaded",timeout:90000});
    await page.getByRole("heading",{name:"设置",exact:true}).waitFor({timeout:90000});
    await page.evaluate(()=>{
      const previous=window.fetch;
      const audit={reads:0,denied:0};
      window.syntheticUsageRoute=audit;
      window.fetch=async(input,init)=>{
        const path=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.href).pathname;
        const method=init?.method||(input instanceof Request?input.method:"GET");
        if(method!=="GET"){audit.denied++;return Response.json({message:"Read-only synthetic overview"},{status:400});}
        if(path==="/__byok-api__/api/overview")audit.reads++;
        return previous(input,init);
      };
      location.hash="/";
    });
    const open=page.getByRole("button",{name:"按模型查看："+metric,exact:true});
    const dialog=page.getByRole("dialog",{name:metric+" · 按模型统计",exact:true});
    await open.waitFor({timeout:90000});await open.click();await dialog.waitFor();
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const snapshot=()=>page.evaluate(()=>{
      const dialogs=[...document.querySelectorAll('[role="dialog"]')];
      return {hash:location.hash,dialogs:dialogs.length,visible:dialogs.filter(d=>d.getClientRects().length&&getComputedStyle(d).visibility!=="hidden").length,
        maskHit:dialogs.some(d=>d.parentElement.contains(document.elementFromPoint(20,innerHeight/2))),
        focus:document.activeElement?.closest('[role="dialog"]')?.getAttribute("role")??null,audit:window.syntheticUsageRoute};
    });
    await frames();
    const before=await snapshot();
    await page.goBack();
    await page.waitForFunction(()=>location.hash==="#/settings",null,{timeout:90000});await frames();
    const away=await snapshot();
    await page.goForward();
    await page.waitForFunction(()=>location.hash==="#/",null,{timeout:90000});await open.waitFor({timeout:90000});await frames();
    const returned=await snapshot();
    let fresh=false,closed=false;
    if(returned.dialogs===0){
      await open.click();await dialog.waitFor();fresh=await dialog.isVisible();
      await dialog.getByRole("button",{name:"关闭",exact:true}).click();await dialog.waitFor({state:"hidden"});closed=true;
    }
    results.push({metric,before,away,returned,fresh,closed,final:await snapshot()});
  }
  const invalid=results.filter(r=>r.before.dialogs!==1||r.away.dialogs!==0||r.away.visible!==0||r.away.maskHit||r.away.focus
    ||r.returned.dialogs!==0||!r.fresh||!r.closed||r.final.audit.denied!==0||r.final.audit.reads<1);
  if(invalid.length)throw Error("Model usage detail portal persists across route: "+JSON.stringify(invalid));
  return {passed:true,results};
}
