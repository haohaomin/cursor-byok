async page=>{
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html#/harness/cursor",page.url());
  check(["127.0.0.1","localhost","[::1]"].includes(entry.hostname),"Local synthetic fixture only");
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const toolbar=page.locator('button[aria-label="刷新"]');
  const enabled=()=>toolbar.locator("xpath=self::button[not(@disabled)]");
  const originalName="Synthetic JSON fixture model",newName="Fixture newly confirmed model";
  const freshName="Fixture newly confirmed call",retiredName="Fixture retired slow call";
  const samples=[];
  for(const mode of ["old-success","old-failure","ordinary"]){
    const url=new URL(entry);url.searchParams.set("callRefreshCase",mode);
    await page.goto(url.href);
    await page.getByText(originalName,{exact:true}).waitFor();await enabled().waitFor();
    const callsLink=page.locator('a[href="#/calls"]');
    const cursorLink=page.locator('a[href="#/harness/cursor"]');
    await callsLink.click();await page.waitForURL(u=>u.hash==="#/calls");await frames();
    await page.evaluate(({mode,newName,freshName,retiredName})=>{
      const prior=window.fetch,root="/__byok-api__/api";
      const probe=window.fixtureCallRefreshProbe={mode,models:0,globalNext:false,calls:[],completed:[],writes:[],held:null,consumed:false};
      const row=(id,displayName)=>({
        alias:null,call_kind:"cursor_official",route:"cursor_official",call_id:id,run_id:"fixture",conversation_id:"fixture",
        provider_call_index:0,model_hash:null,provider_type:"fixture",provider_url:"",request_type:"fixture",request_url:"",
        model_id:"fixture",display_name:displayName,reasoning_effort:null,fast:null,status:"success",finish_reason:null,
        created_at_ms:0,ttfb_ms:null,ttft_ms:null,ttfr_ms:null,duration_ms:null,input_tokens:null,output_tokens:null,
        total_tokens:null,cache_read_tokens:null,cache_write_tokens:null,reasoning_tokens:null,message_count:0,tool_count:0,
        http_status:null,error_kind:null,error_message:null,detailed:false,
      });
      const fresh=row("fixture-fresh-call",freshName),retired=row("fixture-retired-call",retiredName);
      window.fetch=async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(url.origin!==location.origin||method!=="GET"){probe.writes.push([method,url.pathname]);throw Error("Only synthetic same-origin reads are allowed")}
        const path=url.pathname;
        if(path===root+"/models"){
          probe.models++;probe.globalNext=true;probe.completed.push(path);
          const fake={...window.modelJsonDraftFixture.model,display_name:newName};
          return Response.json([fake]);
        }
        if(path===root+"/llm-calls"){
          const global=probe.globalNext;probe.globalNext=false;
          probe.calls.push(global?"manual":"poll");
          if(global&&probe.mode!=="ordinary"){
            if(probe.held)throw Error("Unexpected duplicate manual hold");
            return new Promise(resolve=>{
              probe.held=()=>{
                probe.held=null;
                const response=probe.mode==="old-success" ? Response.json([retired]) : Response.json({message:"Fixture obsolete call read unavailable"},{status:503});
                for(const method of ["json","text"]){const consume=response[method].bind(response);response[method]=async()=>{const result=await consume();probe.consumed=true;return result}}
                resolve(response);
              };
            });
          }
          return Response.json([fresh]);
        }
        const response=await prior(input,init);
        probe.completed.push(path);return response;
      };
    },{mode,newName,freshName,retiredName});
    const snap=()=>page.evaluate(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot(),p=window.fixtureCallRefreshProbe;
      return {busy:s.busy,models:s.models.map(m=>m.display_name),calls:s.calls.map(c=>c.call_id),callsRead:s.callsRead,
        error:s.error,held:p.held!==null,consumed:p.consumed,modelReads:p.models,reads:[...p.calls],
        completed:[...p.completed],writes:[...p.writes]};
    });
    await enabled().waitFor();await toolbar.click();
    await page.waitForFunction(()=>window.fixtureCallRefreshProbe.models===1&&window.fixtureCallRefreshProbe.calls.includes("manual"));
    if(mode!=="ordinary"){
      check((await snap()).held,"The original global call GET must really be held");
      await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
      await page.getByText(freshName,{exact:true}).waitFor();
      await page.waitForFunction(()=>{
        const completed=window.fixtureCallRefreshProbe.completed;
        const root="/__byok-api__/api";
        return ["/models","/overview","/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins/runtime","/channels","/aliases","/aliases/settings","/plugins"].every(x=>completed.includes(root+x));
      });
      await frames();
      const before=await snap(),toolbarEnabled=await toolbar.isEnabled();
      check(before.held&&before.callsRead==="ready"&&before.calls.includes("fixture-fresh-call")&&before.reads.includes("poll"),"The newer real Calls poll must already publish");
      await cursorLink.click();
      await page.waitForURL(u=>u.hash==="#/harness/cursor");
      // A cached route can reconnect before its virtual rows have been laid out.
      // Observe the actual model while the old receipt is still held.
      await page.getByRole("heading",{name:"Cursor",exact:true}).waitFor({state:"visible",timeout:5000});
      const readyBeforeWait=await snap();
      check(readyBeforeWait.held&&!readyBeforeWait.consumed,"Old Calls receipt was not held before waiting on the visible cached model route");
      const modelLabel=page.getByText(newName,{exact:true});
      const waitStarted=await page.evaluate(()=>performance.now());
      let shownWhileHeld=false;
      try {
        await modelLabel.waitFor({state:"visible",timeout:5000});
        shownWhileHeld=true;
      } catch(error) {
        if(error?.name!=="TimeoutError")throw error;
        await page.getByText(originalName,{exact:true}).waitFor({state:"visible",timeout:5000});
      }
      const visibleReceipt=await (shownWhileHeld?modelLabel:page.getByText(originalName,{exact:true})).evaluate(el=>({
        text:el.textContent,visible:el.isConnected&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden",
        held:typeof window.fixtureCallRefreshProbe.held==="function",consumed:window.fixtureCallRefreshProbe.consumed
      }));
      const waitMs=await page.evaluate(start=>performance.now()-start,waitStarted),beforeRelease=await snap();
      check(visibleReceipt.visible&&visibleReceipt.held&&!visibleReceipt.consumed&&beforeRelease.held&&!beforeRelease.consumed,
        "The actual model label must be observed while the old Calls receipt is still unconsumed");
      await page.evaluate(()=>window.fixtureCallRefreshProbe.held());
      await page.waitForFunction(()=>window.fixtureCallRefreshProbe.consumed);
      await enabled().waitFor();await page.getByText(newName,{exact:true}).waitFor();await frames();
      const done=await snap();
      const preserved=done.calls.includes("fixture-fresh-call")&&!done.calls.includes("fixture-retired-call")&&done.callsRead==="ready"&&done.error===null;
      await callsLink.click();await page.waitForURL(u=>u.hash==="#/calls");await page.getByText(freshName,{exact:true}).waitFor();
      const after=await snap();
      const good=toolbarEnabled&&!before.busy&&before.models.includes(newName)&&shownWhileHeld&&beforeRelease.held&&preserved&&after.writes.length===0;
      samples.push({mode,passed:good,before,toolbarEnabled,shownWhileHeld,visibleReceipt,waitMs,beforeRelease,preserved,done,after});
    }else{
      await enabled().waitFor();await page.getByText(freshName,{exact:true}).waitFor();
      await cursorLink.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");await page.getByText(newName,{exact:true}).waitFor();
      const done=await snap();samples.push({mode,passed:done.models.includes(newName)&&done.calls.includes("fixture-fresh-call")&&!done.busy&&done.writes.length===0,done});
    }
  }
  return {passed:samples.every(x=>x.passed),samples};
}
