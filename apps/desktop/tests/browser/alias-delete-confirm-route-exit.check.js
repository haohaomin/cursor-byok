// One inert model group, actual browser Back/Forward. No confirmation,
// simulated deletion, model test, live backend or other mutation.
async page => {
  const fixture=new URL("/__byok-api__/tests/browser/aliases.html",page.url());
  fixture.searchParams.set("locale","zh-CN");fixture.hash="/settings";
  await page.setViewportSize({width:820,height:700});
  await page.goto(fixture.href,{waitUntil:"domcontentloaded",timeout:90000});
  await page.getByRole("heading",{name:"设置",exact:true}).waitFor({timeout:90000});
  await page.evaluate(()=>{
    const prior=window.fetch;
    const f=window.aliasFixture;
    const audit={reads:0,denied:0};
    window.aliasConfirmAbandon=audit;
    f.aliases=[{id:"alias:synthetic-route",display_name:"Inert model group",description:"",enabled:false,sticky:true,
      return_mode:"new_sessions",sort_order:0,created_at_ms:1,updated_at_ms:1,targets:[]}];
    window.fetch=async(input,init)=>{
      const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.href);
      const method=init?.method ?? (input instanceof Request?input.method:"GET");
      if(method!=="GET"){audit.denied++;return Response.json({message:"Read-only synthetic fixture"},{status:400});}
      if(url.pathname==="/__byok-api__/api/aliases")audit.reads++;
      return prior(input,init);
    };
    location.hash="/model-groups";
  });
  const row=page.getByText("Inert model group",{exact:true}).locator("..");
  const remove=row.locator("button").filter({hasText:/^删除$/});
  await remove.waitFor({timeout:90000});
  const dialog=page.getByRole("alertdialog",{name:"删除模型组？",exact:true});
  const snapshot=()=>page.evaluate(()=>{
    const dialogs=[...document.querySelectorAll('[role="alertdialog"]')];
    return {hash:location.hash,dialogs:dialogs.length,visible:dialogs.filter(d=>d.getClientRects().length&&getComputedStyle(d).visibility!=="hidden").length,
      maskHit:dialogs.some(d=>d.parentElement.contains(document.elementFromPoint(20,innerHeight/2))),
      focus:document.activeElement?.closest('[role="alertdialog"]')?.getAttribute("role")??null,
      controls:dialogs.map(d=>[...d.querySelectorAll("footer button")].map(b=>({text:b.textContent,disabled:b.disabled}))),
      audit:window.aliasConfirmAbandon,groups:window.aliasFixture.aliases.map(a=>a.id)};
  });
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await remove.click();await dialog.waitFor();await frames();
  const before=await snapshot();
  await page.goBack();await page.waitForFunction(()=>location.hash==="#/settings",null,{timeout:90000});await frames();
  const away=await snapshot();
  await page.goForward();await page.waitForFunction(()=>location.hash==="#/model-groups",null,{timeout:90000});await frames();
  const returned=await snapshot();
  let fresh=false,cancelled=false;
  if(returned.dialogs===0){
    await remove.click();await dialog.waitFor();
    fresh=await dialog.getByRole("button",{name:"确认",exact:true}).isEnabled();
    await dialog.getByRole("button",{name:"取消",exact:true}).click();await dialog.waitFor({state:"hidden"});
    cancelled=(await snapshot()).dialogs===0;
  }
  const final=await snapshot();
  const result={before,away,returned,fresh,cancelled,final};
  if(before.dialogs!==1||before.focus!=="alertdialog"||away.dialogs!==0||away.visible!==0||away.maskHit||away.focus
    ||returned.dialogs!==0||!fresh||!cancelled||final.audit.denied!==0||final.groups.join(",")!=="alias:synthetic-route")
    throw new Error("Abandoned alias delete confirmation survives: "+JSON.stringify(result));
  return {passed:true,...result};
}
