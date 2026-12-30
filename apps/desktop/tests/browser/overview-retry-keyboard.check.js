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
    for(const mode of ["Enter","Space","move-after-key"]){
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
        const p=window.retryKeyboardAudit={blocked:[],keys:[],clicks:[],overviewReads:[]};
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
          return old(input,init);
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
      let pass,detail;
      if(mode==="move-after-key"){
        // Genuine user moves focus by clicking the already-selected preset.
        // No range/model/time change and no additional request is allowed.
        await preset.click();await frames();
        check(await focused(preset)&&await size()===n+1,"Deliberate user focus move unexpectedly changed the query");
        await answer(n,"error");await failed();
        const retainedOnError=await focused(preset),errorFocus=await active();
        // Ordinary pointer recovery remains usable. Then move focus away
        // again during the held request and check the accepted success.
        await retry.click();await waitSize(n+2);await pending();
        await preset.click();await frames();
        check(await focused(preset)&&await size()===n+2,"Second deliberate focus move unexpectedly changed the query");
        await answer(n+1,"success");await done();
        const retainedOnSuccess=await focused(preset),successFocus=await active();
        const audit=await getAudit();
        check(audit.clicks.some(c=>c.trusted&&c.detail>0&&c.target==="重试"),"Pointer retry control was not exercised");
        pass=retainedOnError&&retainedOnSuccess;
        detail={firstPendingFocus,errorFocus,successFocus,retainedOnError,retainedOnSuccess};
      }else{
        await answer(n,"error");await failed();
        const sameControl=await focused(retry),afterFailureFocus=await active();
        if(pendingGuardObserved)check(await retry.evaluate((el,original)=>el===original,retryHandle),"Failure replaced the original pending Retry node");
        // If a real focusable unrelated control owns focus, don't activate it.
        // BODY or a noninteractive status is safe to send the same key; this
        // measures whether repetition alone dispatches another actual query.
        const directKeySent=sameControl||!afterFailureFocus.interactive;
        const beforeSecond=(await getAudit()).keys.length;
        if(directKeySent)await page.keyboard.press(startKey);
        let direct=false;
        if(directKeySent){
          try{
            await page.waitForFunction(({annual,n})=>(annual?window.annualUsageFixture.daily:window.overviewFixture.requests).length>n+1,{annual,n},{timeout:1300});
            direct=true;
          }catch(cause){
            if(cause?.name!=="TimeoutError")throw cause;
            check(await size()===n+1&&await error.isVisible()&&await retry.isVisible(),"Second-key timeout was not an unchanged retryable failure");
          }
          const log=(await getAudit()).keys.slice(beforeSecond);
          check(log.some(k=>k.trusted&&k.key===keyLabel),"Second key not observed as trusted activation",log);
        }
        const afterDirect=await size();
        check(afterDirect===n+1+(direct?1:0),"Unexpected query count after repeat key");
        if(!direct){
          // Confirm the same failed operation is still retryable but costs
          // an additional target acquisition. This is concrete efficiency,
          // not merely document.activeElement aesthetics.
          await retry.focus();check(await focused(retry),"Failed read cannot recover even after explicit refocus");
          await page.keyboard.press(startKey);
        }
        await waitSize(n+2);await pending();
        await answer(n+1,"success");await done();
        pass=sameControl&&direct;
        detail={firstPendingFocus,afterFailureFocus,sameControl,directKeySent,direct,afterDirect,
          qualifiedKeyboardLoss:!sameControl&&afterFailureFocus.body&&directKeySent&&!direct,
          extraRefocusRequired:!direct,recoveredAfterRefocus:!direct,successFocus:await active()};
      }
      const final=await queries(),audit=await getAudit();
      check(final.items.length===n+2&&final.items.slice(n-1).every(q=>q===initial.items[n-1]),"Retry changed an unchanged range/model/query or issued duplicates",{initial,final});
      if(annual)check(JSON.stringify(final.main)===JSON.stringify(initial.main),"Calendar retry repeated/changed main overview",{initial,final});
      check(!audit.blocked.length,"An actual nonGET/external operation was attempted",audit.blocked);
      const result={owner,mode,pass,pendingGuardObserved,...detail,initialQuery:initial.items[n-1],retryQueries:final.items.slice(n),audit};
      results.push(result);console.log("OVERVIEW_RETRY_KEYBOARD_CASE",JSON.stringify(result));
    }
  }
  check(!transport.length,"Real management/external transport attempted",transport);
  return {passed:results.every(r=>r.pass),qualifiedKeyboardLosses:results.filter(r=>r.qualifiedKeyboardLoss).map(r=>r.owner+"-"+r.mode),results,transport,
    scope:"Actual range and annual buttons, held invented GET failures, trusted repeat key and pointer/user-focus control; no real data or operations"};
}
