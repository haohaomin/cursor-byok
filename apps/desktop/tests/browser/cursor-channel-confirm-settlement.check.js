// Actual Cursor route with deliberately inert fixture data. The only synthetic
// DELETE request is captured in window.fetch and returns an error. All network
// transports under the management API and every other non-GET are blocked.
async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Use only local fixture origin");
  const id="inert-failed-channel-confirmation";
  const path="/__byok-api__/api/channels/"+id;
  const message="Synthetic channel delete refusal";
  let transport=0;
  await page.route(url=>url.pathname.startsWith("/__byok-api__/api/"),route=>{transport++;return route.abort()});
  const records=[],frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  for(const mode of ["failed-while-hidden","failed-after-return-pending","failed-without-leaving"]){
    const url=new URL("/__byok-api__/tests/browser/channels.html?locale=zh-CN#/model-groups",origin);
    url.searchParams.set("confirmationSettlement",mode);
    await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:90000});
    await page.setViewportSize({width:1100,height:860});
    await page.getByRole("navigation").getByRole("link",{name:/^Cursor/}).waitFor();
    await page.evaluate(async ({id,path,message})=>{
      if("__TAURI_INTERNALS__" in window||!window.channelFixture)throw Error("Must use repository Web-only fixture");
      window.channelFixture.catalog={selection:{mode:"all"},channels:[{
        id,name:"Inert channel review",type:"openai",base_url:"https://fixture.invalid/channel",api_key:"fictional-not-credential",
        use_full_url:false,openai_endpoint:"/v1/responses",custom_headers_enabled:false,custom_headers:{},sort_order:0,
        model_hashes:[],created_at_ms:1,updated_at_ms:1
      }]};
      const original=window.fetch,probe=window.cursorChannelSettlement={attempts:[],settled:[],forbidden:[],release:null};
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method||(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin){probe.forbidden.push([method,u.origin]);return Promise.resolve(Response.json({message:"External request refused"},{status:403}));}
        if(method==="DELETE"&&u.pathname===path&&u.search===""){
          probe.attempts.push(id);
          if(probe.attempts.length!==1){probe.forbidden.push(["unexpected repeat",id]);return Promise.resolve(Response.json({message:"No repeated deletion allowed"},{status:403}));}
          return new Promise(resolve=>{probe.release=()=>{probe.release=null;probe.settled.push(503);resolve(Response.json({message},{status:503}));};});
        }
        if(method==="GET"&&u.pathname==="/__byok-api__/api/settings/commit")return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Synthetic default"}));
        if(method!=="GET"){probe.forbidden.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Every other write blocked"},{status:403}));}
        return original(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refresh();
    },{id,path,message});
    await page.getByRole("navigation").getByRole("link",{name:/^Cursor/}).click();
    await page.waitForURL(u=>u.hash==="#/harness/cursor");
    const channel=page.getByRole("button",{name:"Inert channel review · 0",exact:true});
    const open=channel.locator("../..").getByRole("button",{name:"删除渠道",exact:true});
    const dialog=page.getByRole("alertdialog",{name:"删除渠道",exact:true});
    const confirm=dialog.getByRole("button",{name:"删除",exact:true});
    const cancel=dialog.getByRole("button",{name:"取消",exact:true});
    const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
    const audit=()=>page.evaluate(()=>({attempts:window.cursorChannelSettlement.attempts,settled:window.cursorChannelSettlement.settled,
      forbidden:window.cursorChannelSettlement.forbidden,held:!!window.cursorChannelSettlement.release,
      channels:window.channelFixture.catalog.channels.map(c=>c.id)}));
    await open.click();await dialog.waitFor();await confirm.click();
    await page.waitForFunction(()=>typeof window.cursorChannelSettlement.release==="function");
    check(await pending.isDisabled()&&await cancel.isDisabled(),"Synthetic pending operation is locked");
    let returnedPending=false,consumedAway=false;
    if(mode!=="failed-without-leaving"){
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/model-groups");
      await page.waitForTimeout(500);await frames();
      check(await dialog.count()===0&&await channel.count()===0,"Route must truly detach before releasing");
    }
    const backToCursor=async()=>{await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");await channel.waitFor();await frames()};
    if(mode==="failed-after-return-pending"){
      await backToCursor();
      returnedPending=await dialog.isVisible()&&await pending.isDisabled()&&await cancel.isDisabled();
      check(returnedPending,"Return with pending request must remain locked");
    }
    await page.evaluate(()=>window.cursorChannelSettlement.release());
    const feedback=page.getByText(message,{exact:true}).first();
    await feedback.waitFor({timeout:10000});await frames();
    await page.waitForFunction(async()=>{const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");return !appStore.getSnapshot().cursorBusy});
    if(mode==="failed-while-hidden"){
      consumedAway=new URL(page.url()).hash==="#/model-groups"&&await feedback.isVisible();
      await page.waitForTimeout(300);
      await backToCursor();
    }
    const stale=await dialog.isVisible(),retry=stale&&await confirm.isEnabled();
    if(stale){await cancel.click();await dialog.waitFor({state:"hidden"})}
    // User can review the untouched synthetic channel again, but we never
    // submit a second DELETE. The fresh review is closed explicitly.
    await open.click();await dialog.waitFor();const fresh=await confirm.isEnabled();
    await cancel.click();await dialog.waitFor({state:"hidden"});
    const final=await audit();
    check(final.attempts.length===1&&final.attempts[0]===id&&final.settled.join()==="503"&&
      final.channels.includes(id)&&!final.forbidden.length&&!final.held&&fresh,"Synthetic audit mismatch: "+JSON.stringify(final));
    records.push({mode,returnedPending,consumedAway,stale,retry,fresh,final});
  }
  console.log("SYNTHETIC CHANNEL CONFIRMATION SETTLEMENT",JSON.stringify({records,transport}));
  check(transport===0&&records[0].consumedAway&&!records[0].stale&&records[1].returnedPending&&!records[1].stale&&records[2].stale&&records[2].retry,
    "Abandoned channel confirmation restored after consumed failure: "+JSON.stringify({records,transport}));
  return {passed:true,records,transport,realOperations:0};
}
