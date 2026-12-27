// Native-mode export URL inspection only; no export contents, real opener, or file.
// All app API responses are synthetic in page memory; actual API transport denied.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin, activePort=Number(new URL(origin).port);
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&activePort>0,"Isolated loopback runtime required");
  const prefix="/__byok-api__/api";
  const exportPath="/plugins/fixture.export/resources/fictional-account/export";
  const bridgePath="/desktop/open-external-url";
  const expected=origin+prefix+exportPath;
  let actualDownloads=0,actualTransport=[];
  page.on("download",d=>{actualDownloads++;void d.cancel()});
  await page.route("**/__byok-api__/api/**",route=>{
    const u=new URL(route.request().url()),m=route.request().method();
    if(u.origin===origin&&m==="GET"&&u.pathname===prefix+"/settings/theme.js"){
      return route.fulfill({contentType:"text/javascript",body:'document.documentElement.dataset.themePreference="default-dark";'});
    }
    actualTransport.push([m,u.pathname]);return route.abort("blockedbyclient");
  });
  await page.addInitScript(({activePort,prefix,exportPath,bridgePath})=>{
    const mode=new URLSearchParams(location.search).get("exportOriginCase");
    const native=mode!=="web-error";
    const savedPort=mode==="native-match"?activePort:activePort===32001?32002:32001;
    const audit=window.exportOriginAudit={mode,native,savedPort,portReads:0,portReleases:[],bridge:[],webReads:[],blocked:[],nativeCalls:[],nativeBlocked:[],openAttempts:0,downloadAttempts:0};
    localStorage.setItem("cursor-byok.locale","zh-CN");
    window.open=()=>{audit.openAttempts++;return null};
    const originalAnchorClick=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(this.hasAttribute("download")||this.href.startsWith("blob:")){audit.downloadAttempts++;return}
      return originalAnchorClick.call(this);
    };
    if(native){
      Object.defineProperty(navigator,"userAgent",{configurable:true,get:()=>"Macintosh"});
      Object.defineProperty(window,"isTauri",{value:true,configurable:true});
      Object.defineProperty(window,"__TAURI_INTERNALS__",{configurable:true,value:{
        async invoke(command){
          audit.nativeCalls.push(command);
          if(command==="plugin:updater|check"||command==="check_portable_update")return null;
          audit.nativeBlocked.push(command);throw Error("Fixture blocked native action");
        }
      }});
    }
    const account={id:"fictional-row",displayName:"Invented placeholder",enabled:true,description:null,state:{status:"ready"},metrics:[],automations:{},createdAtMs:0};
    const plugin={id:"fixture.export",name:"Synthetic export card",version:"0.0",author:null,icon:"data:image/svg+xml,%3Csvg/%3E",providers:[],resources:[{
      type:"fictional-account",displayName:{"zh-CN":"测试账号"},add:[],import:null,canRefresh:false,canExport:true,canRemove:false,selection:null,actions:[],resources:[account],
    }]};
    const safeReads={
      "/models":[],"/aliases":[],"/aliases/settings":{},"/aliases/metrics":[],
      "/overview":{metrics:{},model_usage:[],token_usage_series:[],token_usage_granularity:"day"},
      "/settings/observability":{detailed:false},
      "/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
      "/harness/cursor/status":{settings_applied:false},
      "/plugins/runtime":{state:"ready",version:"fixture"},"/plugins":[plugin],
      "/channels":{channels:[],selection:{mode:"all"}},"/llm-calls":[],
    };
    const ports=()=>Response.json({proxy_port:32000,service_port:savedPort});
    const realFetch=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const u=new URL(input instanceof Request?input.url:input,location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin===location.origin&&!u.pathname.startsWith(prefix+"/")&&method==="GET")return realFetch(input,init);
      if(u.origin===location.origin&&u.pathname.startsWith(prefix+"/")){
        const endpoint=u.pathname.slice(prefix.length);
        if(method==="GET"&&endpoint==="/settings/ports"){
          audit.portReads++;
          if(mode==="native-pending")return new Promise(resolve=>audit.portReleases.push(()=>resolve(ports())));
          if(mode==="native-port-failed")return Promise.resolve(Response.json({message:"Synthetic port read unavailable"},{status:503}));
          return Promise.resolve(ports());
        }
        if(method==="POST"&&endpoint===bridgePath&&native){
          const b=JSON.parse(String(init?.body??"{}"));
          if(Object.keys(b).length===1&&typeof b.url==="string"){
            const status=mode==="native-opener-retry"&&audit.bridge.length===0?503:204;
            // Record only the URL, never visit it or call the real bridge.
            audit.bridge.push({url:b.url,status});
            return Promise.resolve(status===204?new Response(null,{status}):Response.json({message:"Synthetic opener refused"},{status}));
          }
        }
        if(method==="GET"&&endpoint===exportPath&&!native){
          audit.webReads.push({url:u.href,status:503});
          // No attachment or account data is produced; only an invented error.
          return Promise.resolve(Response.json({message:"Synthetic export refused"},{status:503}));
        }
        if(method==="GET"&&Object.hasOwn(safeReads,endpoint))return Promise.resolve(Response.json(safeReads[endpoint]));
      }
      audit.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Fixture blocked unexpected operation"},{status:403}));
    };
  },{activePort,prefix,exportPath,bridgePath});
  const results=[];
  for(const mode of ["native-match","native-different","native-pending","native-port-failed","native-opener-retry","web-error"]){
    const transportStart=actualTransport.length,downloadStart=actualDownloads;
    await page.goto(origin+"/__byok-api__/?exportOriginCase="+mode+"#/plugins",{waitUntil:"domcontentloaded"});
    const opener=page.getByRole("button",{name:"更多",exact:true});
    const menuItem=page.getByRole("menuitem",{name:"批量导出",exact:true});
    await opener.waitFor();
    const pending=mode==="native-pending",failed=mode==="native-port-failed",web=mode==="web-error",retry=mode==="native-opener-retry";
    await page.waitForFunction(()=>Boolean(window.exportOriginAudit?.portReads));
    await page.waitForFunction(async ({pending,failed})=>{
      // This source fixture is served from Vite against the actual current app.
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot(),a=window.exportOriginAudit;
      return pending?s.ports.service_port===0&&a.portReleases.length>0:
        failed?s.ports.service_port===0&&!s.busy:s.ports.service_port===a.savedPort;
    },{pending,failed});
    const publishedPort=await page.evaluate(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      return appStore.getSnapshot().ports.service_port;
    });
    const clickExport=async()=>{
      await opener.click();await menuItem.waitFor();
      check(await menuItem.isEnabled(),"Explicit export must remain available in the fixture");
      await menuItem.click();
    };
    await clickExport();
    await page.waitForFunction(web=>web?window.exportOriginAudit.webReads.length===1:window.exportOriginAudit.bridge.length===1,web);
    await frames();
    if(pending){
      // The already valid runtime address must be usable before the settings
      // read settles. Release the fake configuration only after export intent.
      await page.evaluate(()=>{const a=window.exportOriginAudit;for(const finish of a.portReleases.splice(0))finish();});
    }
    if(retry){
      await page.getByRole("status").filter({hasText:"Synthetic opener refused"}).waitFor();
      await page.evaluate(()=>location.hash="/calls");
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await page.evaluate(()=>location.hash="/plugins");await opener.waitFor();await frames();
      check(await page.evaluate(()=>window.exportOriginAudit.bridge.length)===1,"Unrequested opener replay after route reentry");
      await clickExport();
      await page.waitForFunction(()=>window.exportOriginAudit.bridge.length===2);
    }
    if(web)await page.getByRole("status").filter({hasText:"Synthetic export refused"}).waitFor();
    await frames();
    const evidence=await page.evaluate(()=>{
      const a=window.exportOriginAudit;
      return {mode:a.mode,native:a.native,savedPort:a.savedPort,portReads:a.portReads,bridge:a.bridge,webReads:a.webReads,blocked:a.blocked,nativeBlocked:a.nativeBlocked,openAttempts:a.openAttempts,downloadAttempts:a.downloadAttempts};
    });
    const safe=evidence.blocked.length===0&&evidence.nativeBlocked.length===0&&evidence.openAttempts===0&&evidence.downloadAttempts===0&&actualTransport.length===transportStart&&actualDownloads===downloadStart;
    check(safe,"Fixture attempted actual network/native/download operation");
    const expectedBridge=retry?[{url:expected,status:503},{url:expected,status:204}]:[{url:expected,status:204}];
    const passed=web?evidence.bridge.length===0&&JSON.stringify(evidence.webReads)===JSON.stringify([{url:expected,status:503}]):
      evidence.webReads.length===0&&JSON.stringify(evidence.bridge)===JSON.stringify(expectedBridge);
    results.push({mode,passed,publishedPort,activePort,expected,evidence,realDownloads:0,realExports:0,realOpeners:0});
  }
  return {passed:results.every(r=>r.passed),results,realDownloads:0,realExports:0,realOpeners:0,actualTransport};
}
