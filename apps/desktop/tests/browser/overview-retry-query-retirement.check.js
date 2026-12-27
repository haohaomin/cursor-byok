// Actual range and annual read retries. All responses invented GET fixtures.
// No real metrics, provider calls, writes, native IPC, saved account or downloads.
async page => {
  const origin=new URL(page.url()).origin;
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error("Use isolated loopback fixture only");
  const check=(ok,why,details)=>{if(!ok)throw Error(why+(details===undefined?"":": "+JSON.stringify(details)))};
  const transport=[];
  await page.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url());
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||
      !["GET","HEAD"].includes(req.method())||u.pathname.startsWith("/__byok-api__/api/"))){
      transport.push([req.method(),u.pathname]);return route.abort();
    }
    return route.continue();
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  const waitMetric=value=>page.getByRole("region",{name:"调用统计",exact:true})
    .getByRole("button",{name:"按模型查看：LLM 调用",exact:true})
    .getByText(String(value),{exact:true}).waitFor({state:"visible"});
  const getAudit=()=>page.evaluate(()=>window.retryKeyboardAudit);
  // Date is fixed solely so equality of the unchanged relative preset query
  // measures a genuine same-range retry rather than wall-clock drift.
  await page.clock.setFixedTime(new Date("2026-12-18T00:00:00.000Z"));
  await page.setViewportSize({width:1100,height:900});
  for(const owner of ["range","annual"]){
    for(const mode of (owner==="range"?["query-replaced","query-aba"]:["query-replaced"])){
      const annual=owner==="annual";
      const url=new URL(annual?"/__byok-api__/tests/browser/annual-usage.html":"/__byok-api__/tests/browser/overview.html",origin);
      url.searchParams.set("retryKeyboard",owner+"-"+mode);url.hash="/";
      await page.goto(url.href,{waitUntil:"domcontentloaded"});
      await page.waitForFunction(annual=>Boolean(annual?window.annualUsageFixture:window.overviewFixture),annual);
      await waitMetric(9);
      await page.waitForFunction(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        return !appStore.getSnapshot().busy;
      });
      await frames();await waitMetric(9);
      await page.evaluate(annual=>{
        if("__TAURI_INTERNALS__" in window||!(annual?window.annualUsageFixture:window.overviewFixture))throw Error("Use only the real synthetic web fixture");
        const old=window.fetch;
        const p=window.retryKeyboardAudit={blocked:[],keys:[],clicks:[],overviewReads:[],receipts:[]};
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input,location.href);
          const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin||method!=="GET"){
            p.blocked.push([method,u.pathname]);
            return Promise.resolve(Response.json({message:"Unexpected operation denied in GET-only fixture"},{status:403}));
          }
          if(u.pathname==="/__byok-api__/api/overview"&&u.searchParams.has("start_ms")){
            p.overviewReads.push({query:u.search,daily:u.searchParams.has("bucket_ms")});
          }
          const matched=u.pathname==="/__byok-api__/api/overview"&&u.searchParams.has("start_ms")&&
          ((u.searchParams.get("bucket_ms")==="86400000")===annual);
          const idx=matched?(annual?window.annualUsageFixture.daily:window.overviewFixture.requests).length:-1;
          return Promise.resolve(old(input,init)).then(response=>{if(matched)p.receipts.push({index:idx,response});return response});
        };
        const identity=node=>node===document.body?"BODY":
          node instanceof HTMLButtonElement?node.textContent?.trim()||"button":node instanceof Element?node.tagName:"NONE";
        document.addEventListener("keydown",e=>{
          if(e.key==="Enter"||e.key===" ")p.keys.push({key:e.key,target:identity(e.target),trusted:e.isTrusted});
        },true);
        document.addEventListener("click",e=>{
          const b=e.target instanceof Element?e.target.closest("button"):null;
          if(b)p.clicks.push({target:identity(b),trusted:e.isTrusted,detail:e.detail});
        },true);
        if(!annual)window.overviewFixture.hold=true;
      },annual);
      const region=annual?page.getByRole("region",{name:"过去一年的 Token 用量",exact:true}):page;
      const retry=region.getByRole("button",{name:"重试",exact:true});
      const loading=region.getByRole("status").filter({hasText:annual?"正在加载…":"正在加载概览…"});
      const error=region.getByRole("alert").filter({hasText:annual?"Fixture calendar unavailable":"Fixture overview unavailable"});
      const metrics=page.getByRole("region",{name:"调用统计",exact:true});
      const chart=annual?region.getByRole("img",{name:"过去一年的 Token 用量日历",exact:true}):null;
      const preset=page.getByRole("button",{name:annual?"近一个月":"近1小时",exact:true});
      const queries=()=>page.evaluate(annual=>{
        const f=annual?window.annualUsageFixture:window.overviewFixture;
        return {items:(annual?f.daily:f.requests).map(item=>item.query),main:annual?f.main.slice():null};
      },annual);
      const size=async()=>(await queries()).items.length;
      const waitSize=async n=>{
        await page.waitForFunction(({annual,n})=>(annual?window.annualUsageFixture.daily:window.overviewFixture.requests).length>=n,{annual,n});
        await frames();
        check(await size()===n,"Expected exactly one new held query, not duplicate",{owner,mode,n,found:await size()});
      };
      const answer=(index,value)=>page.evaluate(({annual,index,value})=>{
        if(annual)window.annualUsageFixture.daily[index].respond(value==="error"?"error":"full");
        else window.overviewFixture.requests[index].respond(value==="error"?"error":7);
      },{annual,index,value});
      const focused=async locator=>await locator.count()===1&&await locator.evaluate(el=>el===document.activeElement);
      const active=()=>page.evaluate(()=>{
        const e=document.activeElement;
        return {tag:e?.tagName??null,body:e===document.body,
          text:e instanceof HTMLButtonElement?e.textContent?.trim()??null:null,
          interactive:e instanceof Element&&Boolean(e.closest('button,a,input,textarea,select,[role="button"],[role="link"],[role="menuitem"],[role="textbox"]'))};
      });
      const pending=async()=>{
        await loading.waitFor({state:"visible"});
        await page.waitForTimeout(250);await frames();
        check(await error.count()===0,"Stale failure shown during a confirmed pending retry");
        if(annual){await waitMetric(9);check(await chart.count()===0,"Annual pending showed unqueried/old data")}
        else check(await metrics.count()===0,"Range pending displayed stale/unfiltered metrics");
      };
      const failed=async()=>{await error.waitFor({state:"visible"});await retry.waitFor({state:"visible"});
        check(await retry.isEnabled()&&await retry.getAttribute("aria-disabled")!=="true","Failed query has no usable retry control");
        if(annual){await waitMetric(9);check(await chart.count()===0,"Failed annual read showed stale chart")}
        else check(await metrics.count()===0,"Failed range read displayed stale metrics");
        await frames();
      };
      const done=async()=>{
        if(annual){await chart.waitFor({state:"visible"});await waitMetric(9)}
        else await waitMetric(7);
        await frames();check(await error.count()===0&&await loading.count()===0,"Successful retry did not clear old error/pending state");
      };
      // For annual use its already-held initial daily response. For main
      // switch away from the warm monthly preset to one hour under hold.
      let n;
      if(annual){
        await page.waitForFunction(()=>window.annualUsageFixture.daily.length>0);
        await frames();await page.waitForTimeout(120);n=await size();
      }else{
        const previous=await size();
        await preset.click();await waitSize(previous+1);n=previous+1;
      }
      check(await preset.getAttribute("aria-pressed")==="true","Expected active preset for same-selection user-focus control");
      await pending();check(await size()===n,"Initial request changed while held");
      check(await retry.count()===0,"An ordinary initial read must not expose an old Retry control");
      const initial=await queries();
      await answer(n-1,"error");await failed();
      // Focus setup only. The actual activation and any subsequent activation
      // are trusted browser key actions, never a DOM click or state mutation.
      await retry.focus();check(await focused(retry),"Initial real retry control cannot receive keyboard focus");
      const retryHandle=await retry.elementHandle();
      check(retryHandle,"Missing original Retry node");
      const startKey=mode==="Space"?"Space":"Enter";
      const keyLabel=startKey==="Space"?" ":"Enter";
      const beforeKey=(await getAudit()).keys.length;
      await page.keyboard.press(startKey);await waitSize(n+1);await pending();
      const firstPendingFocus=await active();
      const auditAfterFirst=await getAudit();
      check(auditAfterFirst.keys.slice(beforeKey).some(k=>k.trusted&&k.key===keyLabel&&k.target==="重试"),"First retry was not trusted keyboard activation",auditAfterFirst.keys);
      check(auditAfterFirst.clicks.some(c=>c.trusted&&c.detail===0&&c.target==="重试"),"First retry did not use the control's trusted keyboard click");
      let pendingGuardObserved=false;
      if(await retry.isVisible()){
        check(await retry.evaluate((el,original)=>el===original,retryHandle),"Retry node was replaced during pending");
        check(await retry.getAttribute("aria-disabled")==="true"&&await retry.getAttribute("aria-busy")==="true","Pending retry is not marked busy/disabled");
        check(await retryHandle.evaluate(el=>el===document.activeElement),"Pending retry lost the original node's focus");
        await page.keyboard.press(startKey);
        const box=await retry.boundingBox();check(box,"Pending retry has no real pointer target");
        await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
        await page.waitForTimeout(250);await frames();
        check(await size()===n+1,"Pending keyboard or pointer repeated a held GET");
        check(await retryHandle.evaluate(el=>el.isConnected&&el===document.activeElement),"Pending retry focus changed during repeat input");
        pendingGuardObserved=true;
      }
      const receipt=async index=>{
        await page.waitForFunction(i=>window.retryKeyboardAudit.receipts.some(x=>x.index===i&&x.response.bodyUsed),index);
        await page.waitForTimeout(250);await frames();
      };
      const noOld=async()=>{
        await loading.waitFor({state:"visible"});await frames();
        return await retry.count()===0&&await error.count()===0&&!(await active()).text?.includes("重试");
      };
      const oldQuery=initial.items[n-1];
      let afterReplace=true,afterABA=true,reentryNoOld=true,finalIndex=n+1;
      if(mode==="route-away"){
        await page.getByRole("link",{name:"系统设置",exact:true}).click();
        await page.getByRole("button",{name:"界面语言",exact:true}).waitFor();
        check(await retry.count()===0,"Old Retry still visible on unrelated route");
        await answer(n,"error");await receipt(n);
        await page.getByRole("link",{name:"数据概览",exact:true}).click();
        await waitSize(n+2);
        reentryNoOld=await noOld();
      }else{
        if(annual){
          await page.getByRole("button",{name:"自定义",exact:true}).click();
          const filter=page.getByRole("dialog",{name:"自定义概览筛选",exact:true});
          await filter.getByRole("button",{name:"筛选项：模型，全部",exact:true}).click();
          await page.getByRole("option",{name:"GPT-5.2",exact:true}).click();
          await page.keyboard.press("Escape");
          await filter.getByRole("button",{name:"应用",exact:true}).click();
          await waitMetric(7);
        }else await page.getByRole("button",{name:"近一周",exact:true}).click();
        await waitSize(n+2);
        check((await queries()).items[n+1]!==oldQuery,"Replacement query was not distinct");
        afterReplace=await noOld();
        if(mode==="query-aba"){
          await preset.click();await waitSize(n+3);
          check((await queries()).items[n+2]===oldQuery,"ABA did not restore original query");
          afterABA=await noOld();
          finalIndex=n+2;
          await answer(n+1,"error");await receipt(n+1);
        }
        await answer(n,"error");await receipt(n);
      }
      const afterOldError=await noOld();
      await answer(finalIndex,"success");
      if(annual){await chart.waitFor({state:"visible"});await waitMetric(mode==="route-away"?9:7)}
      else await waitMetric(7);
      await frames();
      check(await error.count()===0&&await loading.count()===0,"Current success did not clear loading/error");
      const audit=await getAudit();
      check(!audit.blocked.length,"Unexpected nonGET/external operation");
      const result={owner,mode,pass:afterReplace&&afterABA&&reentryNoOld&&afterOldError,pendingGuardObserved,afterReplace,afterABA,reentryNoOld,afterOldError,finalQuery:(await queries()).items[finalIndex]};
      results.push(result);console.log("RETRY_RETIRE_CASE",JSON.stringify(result));
    }
  }
  check(!transport.length,"Real management/external transport attempted",transport);
  return {passed:results.every(r=>r.pass),results,transport};
}
