async page => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback synthetic runner required");
  const endpoint="/__byok-api__/api/settings/cursor-prompts";
  const open=page.getByRole("button",{name:"编辑提示词",exact:true});
  const dialog=page.getByRole("dialog",{name:"Cursor 模式提示词",exact:true});
  const editor=dialog.getByRole("textbox",{name:"模式提示词内容",exact:true});
  const raw=page.locator('textarea[aria-label="模式提示词内容"]');
  const save=dialog.getByRole("button",{name:"保存",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const enable=dialog.getByRole("switch",{name:"启用提示词自定义注入",exact:true});
  const defaultText="Bundled agent instructions {{FAKE_MODEL_NAME}}";
  const genericFailure="保存失败"; // existing zh-CN localized key, no arbitrary diagnostic
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const isText=x=>editor.evaluate((el,expected)=>el.value===expected,x);
  const results=[];
  async function setup(visibility,resolution){
    const tag=visibility+"-"+resolution;
    const expected="Invented local prompt feedback "+tag;
    const failure="Synthetic prompt save refused "+tag;
    await page.goto(origin+"/__byok-api__/tests/browser/cursor-prompts.html?saveFeedback="+tag+"#/harness/cursor");
    await page.waitForFunction(()=>Boolean(window.promptFixture));
    await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
    await page.evaluate(({expected,failure,endpoint})=>{
      const fixture=window.promptFixture,original=window.fetch;
      const f=window.promptFeedbackProbe={reads:0,writes:[],pending:null,denied:[],toastSeen:false};
      // Only synthetic state, originally disabled. No actual source documents
      // or keys are read. The allowed body is one exact invented draft.
      fixture.settings={enabled:false,common_prefix:"",modes:{}};
      const observe=()=>{
        if([...document.querySelectorAll('[role="status"]')].some(el=>
          !el.closest('[role="dialog"]')&&el.getClientRects().length>0&&el.textContent.includes(failure)))
          f.toastSeen=true;
      };
      new MutationObserver(observe).observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true});
      const view=()=>({settings:structuredClone(fixture.settings),defaults:fixture.defaults,max_document_bytes:65536});
      window.fetch=async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const deny=()=>{
          f.denied.push({method,path:url.pathname});
          return Response.json({message:"Synthetic blocked operation"},{status:400});
        };
        if(url.origin!==location.origin)return deny();
        if(method==="GET"){
          if(url.pathname===endpoint){
            if(url.search)return deny();
            f.reads++;
            return Response.json(view());
          }
          const r=await original(input,init);
          // Keep unrelated Commit locale auto-sync from attempting a PATCH.
          if(url.pathname==="/__byok-api__/api/settings/commit"&&r.ok)
            return Response.json({...await r.json(),prompt_locale:"zh-CN"});
          return r;
        }
        if(method!=="PUT"||url.pathname!==endpoint||url.search||f.pending||f.writes.length>=2)
          return deny();
        let body;
        try{body=JSON.parse(String(init?.body));}catch{return deny();}
        if(Object.keys(body??{}).sort().join("|")!=="common_prefix|enabled|modes"||
            body.enabled!==false||body.common_prefix!==""||
            Object.keys(body.modes??{}).join("|")!=="agent"||body.modes.agent!==expected)
          return deny();
        const index=f.writes.length;
        const row={index,status:index===0?503:200,released:false,consumed:false,
          sentAt:location.hash,consumedAt:null};
        f.writes.push(row);
        return new Promise(resolve=>{
          f.pending=()=>{
            f.pending=null;row.released=true;
            if(row.status===200)fixture.settings=structuredClone(body);
            const r=Response.json(row.status===200?view():{message:failure},{status:row.status});
            for(const name of ["json","text"]){
              const parse=r[name].bind(r);
              r[name]=async()=>{
                const value=await parse();row.consumed=true;row.consumedAt=location.hash;return value;
              };
            }
            resolve(r);
          };
        });
      };
    },{expected,failure,endpoint});
    // Construct legitimate browser history before the modal opens. No click
    // on inert background navigation while the editor is open.
    await page.getByRole("link",{name:"系统设置",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/settings");
    await open.locator("xpath=self::button[not(@disabled)]").waitFor();
    await open.click();await dialog.waitFor();
    check(await isText(defaultText)&&await enable.getAttribute("aria-checked")==="false",
      "Expected invented default agent document, customization disabled");
    await editor.fill(expected);
    check(await isText(expected)&&await save.isEnabled(),"Valid invented unsaved document expected");
    return {tag,expected,failure};
  }
  const inspect=expected=>page.evaluate(expected=>{
    const f=window.promptFeedbackProbe,s=window.promptFixture.settings;
    return {reads:f.reads,writes:f.writes.map(x=>({...x})),pending:f.pending!==null,
      denied:f.denied.slice(),toastSeen:f.toastSeen,closed:s.enabled===false,
      savedExpected:s.modes.agent===expected,savedDefault:!Object.hasOwn(s.modes,"agent"),
      fixtureWrites:window.promptFixture.saves.length};
  },expected);
  async function waitWrite(n){
    await page.waitForFunction(n=>window.promptFeedbackProbe.writes.length===n&&
      typeof window.promptFeedbackProbe.pending==="function",n);
  }
  async function release(i){
    await page.evaluate(()=>window.promptFeedbackProbe.pending());
    await page.waitForFunction(i=>window.promptFeedbackProbe.writes[i]?.consumed===true,i);
    await frames();
  }
  async function noOutsideNotice(text){
    // Rely on natural timer/dismissal only. The browser runner should retain
    // observed notification status; never click/hide/remove a toast manually.
    const observed=await page.waitForFunction(()=>window.promptFeedbackProbe.toastSeen,undefined,{timeout:7000})
      .then(()=>true,()=>false);
    await page.waitForFunction(text=>![...document.querySelectorAll('[role="status"]')].some(el=>
      !el.closest('[role="dialog"]')&&el.getClientRects().length>0&&el.textContent.includes(text)),
      text,{timeout:12000});
    await frames();
    return {expectedDiagnostic:text,observed,naturallyGone:observed,visibleNow:false};
  }
  async function activeDraft(expected){
    await dialog.waitFor({state:"visible"});
    await save.locator("xpath=self::button[not(@disabled)]").waitFor();
    check(await editor.isEnabled()&&await cancel.isEnabled()&&await isText(expected)&&
      await enable.getAttribute("aria-checked")==="false","Failure lost/locked the invented draft");
  }
  async function visibleCount(locator){
    const n=await locator.count();
    let count=0;
    for(let i=0;i<n;i++)if(await locator.nth(i).isVisible())count++;
    return count;
  }
  async function errorState(failure){
    // Generic localized local feedback and original diagnostic are distinct.
    // For baseline, recognize any genuine visible local failure cue and avoid
    // fabricating a RED merely because the text/ARIA differs. This valid
    // invented draft cannot trigger the existing oversized-doc blocker; any
    // otherwise unexpected visible alert is recorded as ambiguous/adequate
    // evidence, not used as proof that feedback is missing.
    const genericVisible=(await visibleCount(dialog.getByText(genericFailure,{exact:false})))>0;
    const genericAlertVisible=(await visibleCount(dialog.getByRole("alert").filter({hasText:genericFailure})))>0;
    const rawDiagnosticVisible=(await visibleCount(dialog.getByText(failure,{exact:false})))>0;
    const otherFailureCueVisible=(await visibleCount(dialog.getByText(/保存.*失败|保存未成功|提交.*失败|无法保存|保存出错|请求失败|未保存修改|save failed|save refused|save error|could not save|failed to save/i)))>0;
    const visibleAlertCount=await visibleCount(dialog.getByRole("alert"));
    const failureStatusCount=await visibleCount(dialog.getByRole("status").filter({hasText:/失败|不可用|未保存|failed|refused|error|unavailable/i}));
    const anyLocalFailure=genericVisible||genericAlertVisible||rawDiagnosticVisible||otherFailureCueVisible||visibleAlertCount>0||failureStatusCount>0;
    // Only booleans/counts; do not return local arbitrary diagnostic text.
    return {genericVisible,genericAlertVisible,rawDiagnosticVisible,otherFailureCueVisible,
      visibleAlertCount,failureStatusCount,anyLocalFailure,
      privacySafeGeneric:genericVisible&&genericAlertVisible&&!rawDiagnosticVisible};
  }

  for(const visibility of ["active","fully-hidden"]){
    for(const resolution of ["retry","cancel"]){
      const {tag,expected,failure}=await setup(visibility,resolution);
      await save.click();await waitWrite(1);
      const busy=dialog.getByRole("button",{name:"处理中…",exact:true});
      await busy.waitFor();
      check(await busy.isDisabled()&&await editor.isDisabled(),"Pending save must lock the draft");
      let inactive=null;
      if(visibility==="fully-hidden"){
        await page.goBack({waitUntil:"commit"});
        await page.waitForURL(u=>u.hash==="#/harness/cursor");
        await dialog.waitFor({state:"hidden"});
        await page.waitForTimeout(700);await frames();
        inactive={hash:new URL(page.url()).hash,dialogVisible:await dialog.isVisible(),rawDom:await raw.count()};
        check(!inactive.dialogVisible&&inactive.rawDom===0,"Actual inactive dialog draft DOM must retire");
      }
      await release(0);
      const failed=await inspect(expected);
      check(failed.writes.length===1&&failed.writes[0].status===503&&
        failed.writes[0].consumed&&failed.closed&&failed.savedDefault&&!failed.savedExpected,
        "Exact rejected receipt must not update the synthetic saved document");
      if(visibility==="fully-hidden")
        check(failed.writes[0].consumedAt==="#/harness/cursor","503 not consumed during the hidden visit");
      else check(failed.writes[0].consumedAt==="#/settings","503 not consumed during active edit");
      const notification=await noOutsideNotice(failure);
      // If a hidden Activity does not produce a global toast, record absence
      // instead of claiming one expired. In active mode preserve old toast
      // behavior; local persisted evidence is still independently required.
      if(visibility==="active")
        check(notification.observed,"Expected existing active failure notification");
      if(visibility==="fully-hidden"){
        check(new URL(page.url()).hash==="#/harness/cursor"&&!await dialog.isVisible(),
          "Hidden failure must not reopen on the unrelated route");
        await page.goForward({waitUntil:"commit"});
        await page.waitForURL(u=>u.hash==="#/settings");await frames();
      }
      await activeDraft(expected);
      const persistent=await errorState(failure);
      // A visible local message would already communicate the failure even
      // without a role=alert. Do not invent absence solely from ARIA.
      const actualGap=!persistent.anyLocalFailure;
      let resolutionEvidence;
      if(resolution==="retry"){
        await save.click();await waitWrite(2);
        await busy.waitFor();
        check(await busy.isDisabled()&&await editor.isDisabled(),"Explicit retry lock");
        const oldDuringRetry=await errorState(failure);
        await release(1);await dialog.waitFor({state:"hidden"});
        const confirmed=await inspect(expected);
        check(confirmed.writes.length===2&&confirmed.writes[1].status===200&&
          confirmed.writes[1].consumed&&confirmed.savedExpected&&confirmed.closed,
          "One explicit retry must accept exact invented draft, still disabled");
        await open.locator("xpath=self::button[not(@disabled)]").waitFor();
        await open.click();await dialog.waitFor();
        check(await isText(expected)&&!await editor.isDisabled(),"Fresh editor should show confirmed fake contents");
        const fresh=await errorState(failure);
        check(!fresh.anyLocalFailure,"Successful retry error leaked to a fresh session");
        await cancel.click();await dialog.waitFor({state:"hidden"});
        resolutionEvidence={retryAccepted:true,oldErrorDuringRetry:oldDuringRetry,fresh};
      } else{
        await cancel.click();await dialog.waitFor({state:"hidden"});
        await open.locator("xpath=self::button[not(@disabled)]").waitFor();
        await open.click();await dialog.waitFor();
        check(await isText(defaultText)&&!await editor.isDisabled(),"Cancel persisted fictional draft");
        const fresh=await errorState(failure);
        check(!fresh.anyLocalFailure,"Canceled visit error leaked to new session");
        await cancel.click();await dialog.waitFor({state:"hidden"});
        resolutionEvidence={canceledDraft:true,fresh};
      }
      const audit=await inspect(expected);
      check(audit.denied.length===0&&audit.fixtureWrites===0&&audit.closed&&!audit.pending&&
        audit.writes.length===(resolution==="retry"?2:1),"Unexpected operation or implicit write");
      results.push({tag,visibility,resolution,inactive,notification,failed,persistent,actualGap,
        resolutionEvidence,audit,operabilityControlsPassed:true,
        // Product candidate retains a localized generic alert, and must not
        // copy the exact arbitrary diagnostic into that local retained state.
        // If baseline already conveys failure, do not force a new fix.
        passed:persistent.privacySafeGeneric});
    }
  }
  return {passed:results.every(x=>x.passed),actualGapCount:results.filter(x=>x.actualGap).length,
    results,syntheticOnly:true,realPromptWrites:0,actualProviderCalls:0};
}
