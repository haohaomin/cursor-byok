// Multi-resource export reachability with invented descriptors only.
// Native bridge records URL, Web export deliberately errors; never return an attachment.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const displayName=value=>String(value).replace(/\s+/g," ").trim();
  const normalizedName=value=>displayName(value).normalize("NFKC").toLocaleLowerCase("en-US");
  const origin=new URL(page.url()).origin,activePort=Number(new URL(origin).port);
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&activePort>0,"Isolated Vite loopback only");
  const root="/__byok-api__/api",pluginId="fixture.multi-export";
  const actualTransport=[],popupAttempts=[],downloads=[];
  page.on("popup",p=>{popupAttempts.push("unexpected popup");void p.close()});
  page.on("download",d=>{downloads.push("unexpected download");void d.cancel()});
  await page.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(u.origin===origin&&method==="GET"&&u.pathname===root+"/settings/theme.js")
      return route.fulfill({contentType:"text/javascript",body:'document.documentElement.dataset.themePreference="default-dark";'});
    if(u.origin!==origin||u.pathname===root||u.pathname.startsWith(root+"/")){
      actualTransport.push([method,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(({activePort,root,pluginId})=>{
    const params=new URLSearchParams(location.search),mode=params.get("fixtureMode"),scenario=params.get("fixtureScenario"),locale=params.get("fixtureLocale")??"zh-CN";
    const native=mode==="native";
    const a=window.multiExportAudit={mode,scenario,locale,native,webReads:[],bridges:[],dispatches:[],blocked:[],nativeCalls:[],nativeBlocked:[],
      openAttempts:0,clipboardAttempts:0,downloadAttempts:0};
    localStorage.setItem("cursor-byok.locale",locale);
    window.open=()=>{a.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(){a.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async readText(){a.clipboardAttempts++;throw Error("Fixture forbids clipboard")}
    }});
    const anchorClick=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(this.hasAttribute("download")||this.href.startsWith("blob:")){a.downloadAttempts++;return}
      return anchorClick.call(this);
    };
    if(native){
      Object.defineProperty(navigator,"userAgent",{configurable:true,get:()=>"Macintosh"});
      Object.defineProperty(window,"isTauri",{value:true,configurable:true});
      Object.defineProperty(window,"__TAURI_INTERNALS__",{configurable:true,value:{
        async invoke(command){
          a.nativeCalls.push(command);
          if(command==="plugin:updater|check"||command==="check_portable_update")return null;
          a.nativeBlocked.push(command);throw Error("Fixture blocks every other native command");
        }
      }});
    }
    const group=(type,zhName,enName,canExport,contains)=>({
      type,displayName:{"zh-CN":zhName,"en-US":enName},add:[],import:null,actions:[],canRefresh:false,canExport,canRemove:false,selection:null,
      resources:contains?[{id:"invented-"+type,displayName:"Invented placeholder "+type,enabled:true,description:null,
        state:{status:"ready"},metrics:[],automations:{},createdAtMs:1}]:[]
    });
    const A=group("alpha-account","Alpha 资源组","Alpha resource group",true,true),B=group("beta-account","Beta 资源组","Beta resource group",true,true),
      C=group("blocked-account","Blocked 资源组","Blocked resource group",false,true),D=group("empty-account","Empty 资源组","Empty resource group",true,false),
      X=group("alpha-account","共享组","Shared group",true,true),Y=group("beta-account","  共享组  ","  Shared   group  ",true,true),
      L=group("literal-account","共享组 (alpha-account)","Shared group (alpha-account)",true,true);
    const groups=scenario==="single"?[A]:scenario==="multi"?[A,C,B,D]:
      scenario==="reverse"?[D,B,C,A]:scenario==="one-after-exclusions"?[C,D,B]:scenario==="collision"?[X,Y,L]:[C,D];
    const plugin={id:pluginId,name:"Synthetic multi-resource export",version:"0.0",author:null,
      icon:"data:image/svg+xml,%3Csvg/%3E",providers:[],resources:groups};
    a.eligible=groups.filter(g=>g.canExport&&g.resources.length>0).map(g=>({type:g.type,label:g.displayName[locale]}));
    const paths=new Map([A,B,C,D,L].map(g=>[root+"/plugins/"+pluginId+"/resources/"+g.type+"/export",g.type]));
    const safeReads={
      "/models":[],"/aliases":[],"/aliases/settings":{},"/aliases/metrics":[],
      "/overview":{metrics:{},model_usage:[],token_usage_series:[],token_usage_granularity:"day"},
      "/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:activePort},
      "/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
      "/harness/cursor/status":{settings_applied:false},"/plugins/runtime":{state:"ready",version:"fixture"},
      "/plugins":[plugin],"/channels":{channels:[],selection:{mode:"all"}},"/llm-calls":[]
    };
    const realFetch=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin===location.origin&&method==="GET"&&!u.pathname.startsWith(root+"/")&&u.pathname!==root)return realFetch(input,init);
      if(u.origin===location.origin&&method==="GET"&&paths.has(u.pathname)){
        const type=paths.get(u.pathname);
        a.webReads.push({type,url:u.href,status:503});
        a.dispatches.push({type,url:u.href,status:503,mechanism:"web"});
        // No backup or account content. This invented status only proves target reachability.
        return Promise.resolve(Response.json({message:"Synthetic export refused "+type},{status:503}));
      }
      if(u.origin===location.origin&&method==="POST"&&u.pathname===root+"/desktop/open-external-url"){
        let b;try{b=JSON.parse(String(init?.body??"{}"))}catch{}
        if(b&&Object.keys(b).length===1&&typeof b.url==="string"){
          let target;try{target=new URL(b.url)}catch{}
          if(target&&target.protocol==="http:"&&target.hostname==="127.0.0.1"&&paths.has(target.pathname)){
            // Never follow this address; only inspect the would-be native target.
            a.bridges.push({type:paths.get(target.pathname),url:b.url,status:204});
            a.dispatches.push({type:paths.get(target.pathname),url:b.url,status:204,mechanism:"native"});
            return Promise.resolve(new Response(null,{status:204}));
          }
        }
      }
      if(u.origin===location.origin&&method==="GET"&&u.pathname.startsWith(root+"/")&&Object.hasOwn(safeReads,u.pathname.slice(root.length)))
        return Promise.resolve(Response.json(safeReads[u.pathname.slice(root.length)]));
      a.blocked.push([method,u.hostname,u.pathname]);return Promise.resolve(Response.json({message:"Fixture rejects unrelated operations"},{status:403}));
    };
  },{activePort,root,pluginId});
  const results=[];
  const cases=[...["web","native"].flatMap(mode=>["single","multi","reverse","one-after-exclusions","none"].map(scenario=>({mode,scenario,locale:"zh-CN"}))),
    {mode:"web",scenario:"single",locale:"en-US"},
    {mode:"native",scenario:"multi",locale:"en-US"},
    {mode:"web",scenario:"collision",locale:"en-US"}];
  for(const {mode,scenario,locale} of cases){
      const boundary={transport:actualTransport.length,popups:popupAttempts.length,downloads:downloads.length};
      await page.goto(origin+"/__byok-api__/?fixtureMode="+mode+"&fixtureScenario="+scenario+"&fixtureLocale="+locale+"#/plugins",{waitUntil:"domcontentloaded"});
      const english=locale==="en-US",exportLabel=english?"Bulk export":"批量导出";
      const menu=page.getByRole("button",{name:english?"More":"更多",exact:true});
      await menu.waitFor();
      // Verify real appStore accepted the exact invented capability set before inspecting the menu.
      await page.waitForFunction(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.multiExportAudit;
        const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.multi-export");
        return s.pluginListRead.status==="ready"&&JSON.stringify(p?.resources.filter(g=>g.canExport&&g.resources.length>0).map(g=>({type:g.type,label:g.displayName[a.locale]})))===JSON.stringify(a.eligible);
      });
      const accepted=await page.evaluate(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.multiExportAudit;
        const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.multi-export");
        return {status:s.pluginListRead.status,eligible:p?.resources.filter(g=>g.canExport&&g.resources.length>0).map(g=>({type:g.type,label:g.displayName[a.locale]}))??null,expected:a.eligible};
      });
      check(accepted.status==="ready"&&JSON.stringify(accepted.eligible)===JSON.stringify(accepted.expected),"Actual synthetic directory publication not accepted");
      const expected=accepted.expected;
      const inventory=async()=>{
        await menu.click();
        await page.getByRole("menu").waitFor();
        return (await page.getByRole("menuitem").allTextContents()).map((raw,index)=>({index,raw,label:displayName(raw),normalized:normalizedName(raw)})).filter(x=>english?x.normalized.includes("export"):x.label.includes("导出"));
      };
      const entries=await inventory(),labels=entries.map(x=>x.label),observed=[];
      const normalizedLabels=entries.map(x=>x.normalized),duplicateLabels=normalizedLabels.filter((x,i)=>normalizedLabels.indexOf(x)<i);
      // Inspect actual baseline affordances too; a generic first-group-only
      // menu is a valid recorded failure, not a fixture locator timeout.
      await page.keyboard.press("Escape");await frames();
      for(const entry of entries){
        const {label,index}=entry;
        await menu.click();await page.getByRole("menu").waitFor();
        // Use the actual index only to inspect a duplicate-label RED safely;
        // duplicate normalized accessible names are independently a failure.
        const item=page.getByRole("menu").getByRole("menuitem").nth(index);
        try{
          await item.waitFor({timeout:2500});
          await page.waitForFunction(({index,label})=>{
            const el=document.querySelectorAll('[role="menu"] [role="menuitem"]')[index];
            return el&&String(el.textContent).replace(/\s+/g," ").trim()===label&&!el.disabled&&el.getAttribute("aria-disabled")!=="true";
          },{index,label},{timeout:2500});
        }catch(cause){
          if(cause.name!=="TimeoutError")throw cause;
          observed.push({label,index,enabled:false,reason:"persistent disabled or missing export action",receipt:null});
          await page.keyboard.press("Escape");await frames();continue;
        }
        if(!await item.isEnabled()){
          observed.push({label,index,enabled:false,reason:"export action stayed disabled",receipt:null});
          await page.keyboard.press("Escape");await frames();continue;
        }
        const before=await page.evaluate(()=>{const a=window.multiExportAudit;return a.bridges.length+a.webReads.length});
        try{
          await item.click({timeout:2500});
          await page.waitForFunction(n=>window.multiExportAudit.dispatches.length>=n+1,before,{timeout:2500});
        }catch(cause){
          if(cause.name!=="TimeoutError")throw cause;
          observed.push({label,index,enabled:false,reason:"trusted click or synthetic dispatch did not complete in time",receipt:null});
          await page.keyboard.press("Escape");await frames();continue;
        }
        await frames();await frames();
        const dispatched=await page.evaluate(n=>window.multiExportAudit.dispatches.slice(n),before);
        const receipt=dispatched[0];
        if(receipt.mechanism==="web")await page.getByRole("status").filter({hasText:"Synthetic export refused "+receipt.type}).waitFor();
        observed.push({label,index,enabled:true,receipt,dispatchCount:dispatched.length});
      }
      await frames();await frames();
      const a=await page.evaluate(()=>window.multiExportAudit);
      const receipts=observed.filter(x=>x.receipt!==null),targetSet=receipts.map(x=>x.receipt.type).sort(),expectedSet=expected.map(x=>x.type).sort();
      const countCorrect=labels.length===expected.length&&observed.length===labels.length&&observed.every(x=>x.enabled);
      const collisionBases=expected.filter(g=>expected.filter(other=>normalizedName(other.label)===normalizedName(g.label)).length>1).map(g=>g.type);
      const labelsCorrect=expected.length===0?labels.length===0:expected.length===1?labels[0]===exportLabel:
        duplicateLabels.length===0&&receipts.every(x=>{
          const g=expected.find(g=>g.type===x.receipt.type);if(!g)return false;
          const label=normalizedName(x.label);
          return label.includes(normalizedName(g.label))&&(!collisionBases.includes(g.type)||label.includes(normalizedName(g.type)));
        });
      const receiptsCorrect=receipts.every(x=>x.dispatchCount===1&&x.receipt.mechanism===mode&&
        x.receipt.url===origin+root+"/plugins/"+pluginId+"/resources/"+x.receipt.type+"/export"&&x.receipt.status===(mode==="web"?503:204));
      const mechanismCorrect=mode==="web"?a.bridges.length===0&&a.webReads.length===expected.length:
        a.webReads.length===0&&a.bridges.length===expected.length;
      const boundarySafe=a.blocked.length===0&&a.nativeBlocked.length===0&&a.openAttempts===0&&a.clipboardAttempts===0&&a.downloadAttempts===0&&
        actualTransport.length===boundary.transport&&popupAttempts.length===boundary.popups&&downloads.length===boundary.downloads;
      check(boundarySafe,"Unexpected actual transport/opener/clipboard/download or unrelated operation");
      const passed=countCorrect&&labelsCorrect&&receiptsCorrect&&mechanismCorrect&&JSON.stringify(targetSet)===JSON.stringify(expectedSet);
      results.push({mode,scenario,locale,passed,accepted,labels,duplicateLabels,collisionBases,observed,audit:a});
  }
  return {passed:results.every(r=>r.passed),results,actualTransport,popupAttempts,downloads,realAccounts:0,realExports:0,realFiles:0};
}
