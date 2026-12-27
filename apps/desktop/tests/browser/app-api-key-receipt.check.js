// Regression: closed synthetic App API settings, no real credential
// generated, copied, read or used. Exact fake token is an inert test marker.
async (page,{mode="candidate"}={})=>{
 const check=(ok,m)=>{if(!ok)throw Error(m)};
 check(["probe","candidate"].includes(mode),"Bad mode");
 const base=new URL("/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor",page.url());
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(base.origin),"Loopback fixture only");
 const marker="invented-noncredential-fixture";
 const nav=async(name,hash)=>{
  await page.getByRole("link",{name,exact:true}).click();
  await page.waitForURL(u=>u.hash===hash);
 };
 const card=page.getByText("应用 API",{exact:true}).locator("xpath=ancestor::section[1]");
 const key=card.locator('input[aria-label="应用 API 密钥"]');
 const save=card.getByRole("button",{name:"保存",exact:true});
 const spinner=card.getByRole("button",{name:"保存中…",exact:true});
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const results=[];
 for(const action of ["add","clear"]){
  for(const state of ["active-success","hidden-success","hidden-failure"]){
   const url=new URL(base.href);url.searchParams.set("keyReceiptCase",action+"-"+state);
   await page.goto(url.href);
   await page.getByText("Synthetic JSON fixture model",{exact:true}).waitFor();
   await page.evaluate(({action,state,marker})=>{
    const old=window.fetch;
    const p=window.keyReceiptProbe={
     saved:{enabled:false,auth_required:false,auth_method:"bearer",has_api_key:action==="clear"},
     reads:[],writes:[],parsed:[],unexpected:0,release:null
    };
    const reply=(body,status,tag)=>{
     const r=Response.json(body,{status});
     for(const reader of ["json","text"]){
      const parse=r[reader].bind(r);
      r[reader]=async()=>{const result=await parse();p.parsed.push({tag,status});return result;};
     }
     return r;
    };
    window.fetch=(input,init)=>{
     const url=new URL(input instanceof Request?input.url:input,location.href);
     if(url.pathname!=="/__byok-api__/api/settings/app-api")return old(input,init);
     const method=init?.method??(input instanceof Request?input.method:"GET");
     if(method==="GET"){
      p.reads.push(p.saved.has_api_key);
      return Promise.resolve(reply(structuredClone(p.saved),200,"read"));
     }
     if(method!=="PUT"){p.unexpected++;throw Error("Unexpected fake method");}
     const body=JSON.parse(String(init.body));
     if(Object.keys(body).sort().join("|")!=="api_key|auth_method|auth_required|enabled" || body.enabled!==false || body.auth_required!==false || body.auth_method!=="bearer" || body.api_key!==(action==="add"?marker:"")){
      p.unexpected++;throw Error("Only exact closed noncredential test request allowed");
     }
     const index=p.writes.length,status=index===0&&state==="hidden-failure"?503:200;
     p.writes.push({action,status});
     const finish=()=>{
      if(status===200)p.saved={enabled:false,auth_required:false,auth_method:"bearer",has_api_key:action==="add"};
      return reply(status===200?structuredClone(p.saved):{message:"Invented settings write failed"},status,"write"+index);
     };
     if(index===0)return new Promise(resolve=>{p.release=()=>{p.release=null;resolve(finish());};});
     return Promise.resolve(finish());
    };
   },{action,state,marker});
   await nav("系统设置","#/settings");
   await key.locator("xpath=self::input[not(@disabled)]").waitFor();
   check(await key.inputValue()==="","Never read an actual saved key");
   if(action==="add")await key.fill(marker);
   else await card.getByRole("button",{name:"清除已保存密钥",exact:true}).click();
   await save.click();await spinner.waitFor();
   await page.waitForFunction(()=>typeof window.keyReceiptProbe.release==="function");
   check(await key.isDisabled(),"Pending controls locked");
   if(state!=="active-success"){
    await nav("数据概览","#/");await card.waitFor({state:"hidden"});
    await page.waitForTimeout(700);
   }
   await page.evaluate(()=>window.keyReceiptProbe.release());
   await page.waitForFunction(()=>window.keyReceiptProbe.parsed.some(x=>x.tag==="write0"));
   await frames();
   if(state!=="active-success"){
    const reads=await page.evaluate(()=>window.keyReceiptProbe.reads.length);
    await nav("系统设置","#/settings");
    await page.waitForFunction(n=>window.keyReceiptProbe.reads.length>n,reads);
    await page.waitForFunction(()=>window.keyReceiptProbe.parsed.filter(x=>x.tag==="read").length===window.keyReceiptProbe.reads.length);
   }
   await spinner.waitFor({state:"hidden"});
   await frames();
   const observe=async()=>({
    inputEmpty:(await key.inputValue())==="",
    inventedDraftRetained:(await key.inputValue())===marker,
    inputEnabled:!await key.isDisabled(),
    saveDisabled:await save.isDisabled(),
    clearHint:await card.getByText("保存后将清除密钥。",{exact:true}).count(),
    clearCancel:await card.getByRole("button",{name:"取消清除",exact:true}).count(),
    state:await page.evaluate(()=>({hasKey:window.keyReceiptProbe.saved.has_api_key,writes:window.keyReceiptProbe.writes,unexpected:window.keyReceiptProbe.unexpected}))
   });
   const seen=await observe();
   for(const label of ["开启应用 API","要求密钥验证"])check(await card.getByRole("switch",{name:label,exact:true}).getAttribute("aria-checked")==="false","API remains off");
   check(seen.state.writes.length===1&&!seen.state.unexpected,"Only one synthetic write before explicit retry");
   const clean=(o)=>o.inputEmpty&&o.inputEnabled&&o.saveDisabled&&!o.clearHint&&!o.clearCancel&&o.state.hasKey===(action==="add");
   let correct,laterEditUsable=false;
   const verifyLaterEdit=async()=>{
    const count=await page.evaluate(()=>window.keyReceiptProbe.writes.length);
    await key.fill(marker+"-later");
    check(await key.inputValue()===marker+"-later" && await save.isEnabled(),"New unsaved invented edit must remain editable");
    await key.fill("");
    check(await save.isDisabled() && await page.evaluate(n=>window.keyReceiptProbe.writes.length===n,count),"Later draft edit/cancel must write nothing");
    laterEditUsable=true;
   };
   if(state==="hidden-failure"){
    correct=!seen.saveDisabled&&seen.state.hasKey===(action==="clear")&&(action==="add"?seen.inventedDraftRetained&&seen.inputEnabled:seen.clearHint===1&&seen.clearCancel===1);
    check(correct,"Failed receipt must preserve retryable invented draft");
    await save.click();
    await page.waitForFunction(()=>window.keyReceiptProbe.parsed.some(x=>x.tag==="write1"&&x.status===200));
    await spinner.waitFor({state:"hidden"});await frames();
    const retried=await observe();
    check(clean(retried)&&retried.state.writes.length===2,"Explicit synthetic retry must clean up only after success");
    await verifyLaterEdit();
   }else { correct=clean(seen); if(correct) await verifyLaterEdit(); }
   results.push({action,state,correct,laterEditUsable,seen});
  }
 }
 const wrong=results.filter(r=>!r.correct);
 if(mode==="candidate")check(!wrong.length&&results.every(r=>r.laterEditUsable),"Successful hidden receipt did not clear accepted draft "+JSON.stringify(wrong));
 else check(wrong.length===2&&wrong.every(r=>r.state==="hidden-success"),"Expected only the two hidden success defects");
 return {passed:true,mode,results,wrong};
}
