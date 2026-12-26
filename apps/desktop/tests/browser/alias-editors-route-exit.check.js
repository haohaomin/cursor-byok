// Inert model-group/settings drafts, actual browser Back/Forward.
// Never save a draft or call any backend/model. All non-GET requests rejected.
async page => {
  const results=[];
  const scenarios=[
    {kind:"existing",draft:"Unsaved synthetic rename",initial:"Inert existing group"},
    {kind:"new",draft:"Unsaved synthetic new group",initial:""},
    {kind:"settings",draft:"900",initial:"600"},
  ];
  for(const scenario of scenarios){
    const fixture=new URL("/__byok-api__/tests/browser/aliases.html",page.url());
    fixture.searchParams.set("locale","zh-CN");
    fixture.searchParams.set("case",scenario.kind);
    fixture.hash="/settings";
    await page.setViewportSize({width:820,height:700});
    await page.goto(fixture.href,{waitUntil:"domcontentloaded",timeout:90000});
    await page.getByRole("heading",{name:"设置",exact:true}).waitFor({timeout:90000});
    await page.evaluate(()=>{
      const previous=window.fetch;
      window.aliasFixture.aliases=[{id:"alias:synthetic-editor-route",display_name:"Inert existing group",
        description:"",enabled:false,sticky:true,return_mode:"new_sessions",sort_order:0,
        created_at_ms:1,updated_at_ms:1,targets:[]}];
      const audit={reads:0,denied:0};
      window.aliasEditorsRouteAudit=audit;
      window.fetch=async(input,init)=>{
        const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.href);
        const method=init?.method||(input instanceof Request?input.method:"GET");
        if(method!=="GET"){audit.denied++;return Response.json({message:"Read-only synthetic draft"}, {status:400});}
        if(url.pathname.startsWith("/__byok-api__/api/aliases"))audit.reads++;
        return previous(input,init);
      };
      location.hash="/model-groups";
    });
    const row=page.getByText("Inert existing group",{exact:true}).locator("..");
    await row.waitFor({timeout:90000});
    const settingsEditor=scenario.kind==="settings";
    const title=settingsEditor?"模型组设置":"编辑模型组";
    const dialog=page.getByRole("dialog",{name:title,exact:true});
    const field=settingsEditor
      ? dialog.getByRole("spinbutton",{name:"授权失败冷却（秒）",exact:false})
      : dialog.getByRole("textbox",{name:"模型组名称",exact:true});
    if(scenario.kind==="existing")await row.locator("button").filter({hasText:/^编辑$/}).click();
    else await page.getByRole("button",{name:settingsEditor?"模型组设置":"新建模型组",exact:true}).click();
    await dialog.waitFor({timeout:90000});
    if(await field.inputValue()!==scenario.initial)throw Error("Unexpected synthetic initial draft "+scenario.kind);
    await field.fill(scenario.draft);
    const initialDraft=await field.inputValue();
    const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const snapshot=()=>page.evaluate(()=>{
      const dialogs=[...document.querySelectorAll('[role="dialog"]')];
      return {hash:location.hash,dialogs:dialogs.length,visible:dialogs.filter(d=>d.getClientRects().length&&getComputedStyle(d).visibility!=="hidden").length,
        maskHit:dialogs.some(d=>d.parentElement.contains(document.elementFromPoint(20,innerHeight/2))),
        focus:document.activeElement?.closest('[role="dialog"]')?.getAttribute("role")??null,
        audit:window.aliasEditorsRouteAudit,
        persisted:{groups:window.aliasFixture.aliases.map(a=>[a.id,a.display_name]),authorization:window.aliasFixture.settings.authorization_seconds}};
    });
    await frames();
    const before=await snapshot();
    await page.goBack();
    await page.waitForFunction(()=>location.hash==="#/settings",null,{timeout:90000});
    await frames();
    const away=await snapshot();
    await page.goForward();
    await page.waitForFunction(()=>location.hash==="#/model-groups",null,{timeout:90000});
    await dialog.waitFor({timeout:90000});
    await frames();
    const returned=await snapshot();
    const returnedDraft=await field.inputValue();
    await dialog.getByRole("button",{name:"取消",exact:true}).click();
    await dialog.waitFor({state:"hidden"});
    const end=await snapshot();
    results.push({kind:scenario.kind,expected:scenario.draft,initialDraft,returnedDraft,before,away,returned,end});
  }
  const invalid=results.filter(r=>r.before.dialogs!==1||r.away.dialogs!==0||r.away.visible!==0||r.away.maskHit||r.away.focus
    ||r.returned.dialogs!==1||r.initialDraft!==r.expected||r.returnedDraft!==r.expected||r.end.dialogs!==0
    ||r.end.audit.denied!==0||JSON.stringify(r.end.persisted.groups)!==JSON.stringify([["alias:synthetic-editor-route","Inert existing group"]])
    ||r.end.persisted.authorization!==600);
  if(invalid.length)throw Error("Inactive alias editor still owns a portal or lost its draft: "+JSON.stringify(invalid));
  return {passed:true,results};
}
