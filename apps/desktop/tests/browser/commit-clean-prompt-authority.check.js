// Actual Commit prompt editor + cached history; closed fictional management only.
async page => {
  const check = (ok, why) => { if (!ok) throw Error("Fixture precondition: " + why); };
  const initialURL = new URL(page.url()), origin=initialURL.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Strict isolated loopback Vite origin");
  check(initialURL.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="commit-clean-prompt-authority-v2" &&
      !("commitStaleFixture" in window) && !("__TAURI_INTERNALS__" in window)),
    "Actual in-memory neutral bootstrap marker required before any app/demo navigation");
  const apiRoot = "/__byok-api__/api", endpoint = apiRoot + "/settings/commit";
  const D = "Synthetic built-in Commit prompt", A = "Synthetic previous custom Commit prompt",
    B = "Synthetic newly confirmed custom Commit prompt", L = "Synthetic deliberately typed Commit draft",
    X = "Synthetic temporary edit before literal built-in", errorText = "Synthetic Commit preference submission rejected";
  const modelLabel = "Synthetic Commit authority model（fixture-commit-public）";
  const tag = value => value === "" ? "blank" : value === D ? "default-literal" :
    value === A ? "old-custom" : value === B ? "new-custom" : value === L ? "local-custom" :
    value === X ? "temporary" : "unexpected";
  const cases = [
    { id: "clean-builtin-to-custom", initial: "", remote: B, local: "none", target: true },
    { id: "clean-custom-to-custom", initial: A, remote: B, local: "none", target: true },
    { id: "clean-custom-to-builtin", initial: A, remote: "", local: "none", target: true },
    { id: "clean-unchanged-builtin", initial: "", remote: "", local: "none", target: false },
    { id: "explicit-reset-retained", initial: A, remote: B, local: "reset", target: false },
    { id: "explicit-typed-default-retained", initial: "", remote: B, local: "literal-default", target: false },
    { id: "explicit-custom-retained", initial: A, remote: B, local: "custom", target: false },
  ];
  const transport = [], popups = [], downloads = [], pickers = [], pageErrors = [], consoleErrors = [], httpErrors = [];
  const onPopup = p => { popups.push(true); void p.close().catch(() => {}); };
  const onDownload = d => { downloads.push(true); void d.cancel().catch(() => {}); };
  const onPicker = () => pickers.push(true);
  const onPageError = e => pageErrors.push(String(e));
  const onConsole = m => { if (m.type() === "error") consoleErrors.push(m.text()); };
  const onResponse = r => { if (r.status() >= 400) httpErrors.push({status:r.status(),path:new URL(r.url()).pathname}); };
  page.on("popup", onPopup); page.on("download", onDownload); page.on("filechooser", onPicker);
  page.on("pageerror", onPageError); page.on("console", onConsole); page.on("response", onResponse);
  const guard = async route => {
    const r = route.request(), u = new URL(r.url());
    // All actual management HTTP (including GET), all non-GET and external
    // transport are forbidden. The production UI calls the in-document mock.
    if (!["data:","blob:"].includes(u.protocol) && (u.origin !== origin || r.method() !== "GET" ||
        /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))) {
      transport.push({kind:u.origin !== origin ? "external" : "actual-api-or-write",method:r.method(),path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.context().route("**/*", guard);
  await page.route("**/*", guard);
  const card = page.getByText("Commit 提交代码模型设置", { exact: true }).locator("xpath=ancestor::section[1]");
  const open = card.getByRole("button", { name: "提示词设置", exact: true });
  const dialog = page.getByRole("dialog", { name: "提示词设置", exact: true });
  const prompt = dialog.getByRole("textbox", { name: "提交信息提示词", exact: true });
  const raw = page.locator('textarea[aria-label="提交信息提示词"]');
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const reset = dialog.getByRole("button", { name: "恢复默认", exact: true });
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const audit = () => page.evaluate(() => {
    const p = window.commitCleanAuthority, f = window.commitStaleFixture;
    return {
      phase:p.phase, reads:p.reads.map(x=>({...x})), writes:p.writes.map(x=>({...x})),
      denied:p.denied.slice(), inputEvents:p.inputEvents, resetClicks:p.resetClicks,
      saveClicks:p.saveClicks, cancelClicks:p.cancelClicks, unexpectedDialogClicks:p.unexpectedDialogClicks,
      trustedSaveClicks:p.trustedSaveClicks, trustedResetClicks:p.trustedResetClicks,
      oldFixtureWrites:f.writes.length, savedIsRequestedRemote:f.commit.prompt === p.remote && f.commit.model_id === "",
      confirmedLocale:f.commit.prompt_locale, readAuthorityIsFictional:p.canonicalSeed,
    };
  });
  const waitConsumedRead = async (n, phase) => {
    await page.waitForFunction(({n,phase}) => window.commitCleanAuthority.reads[n-1]?.consumed === true &&
      window.commitCleanAuthority.reads[n-1]?.phase === phase, {n,phase}, {timeout:30000});
    await frames();
    const s = await audit();
    check(s.reads.length === n && s.reads[n-1].status === 200, "Exact one accepted-read response per visit");
  };
  const results = [];
  try {
    for (const c of cases) {
      const beforeSafety = [transport.length,popups.length,downloads.length,pickers.length,pageErrors.length,consoleErrors.length,httpErrors.length];
      const entry = new URL("/__byok-api__/tests/browser/commit-stale-write.html", origin);
      entry.searchParams.set("locale", "zh-CN");
      entry.searchParams.set("commitCleanAuthority", c.id);
      entry.hash = "/harness/cursor";
      await page.setViewportSize({width:1100,height:900});
      await page.goto(entry.href, {waitUntil:"domcontentloaded", timeout:90000});
      await page.getByRole("link", {name:"系统设置",exact:true}).waitFor({timeout:60000});
      await page.getByText("Fixture model before rename", {exact:true}).waitFor({timeout:60000});
      // Finish the actual old fixture's initial aggregate read before publishing
      // a new canonical fictional model. Setup is real GET-only appStore wiring,
      // not a direct write to the production store or any configuration service.
      await page.waitForFunction(async () => {
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const f=window.commitStaleFixture,s=appStore.getSnapshot();
        return !!f && !s.busy && s.models.some(m=>m.model_hash===f.oldId) && location.hash==="#/harness/cursor";
      }, null, {timeout:60000});
      const seed = await page.evaluate(async ({initial,remote,D,A,B,L,X,errorText,endpoint,apiRoot}) => {
        const f=window.commitStaleFixture, prior=window.fetch;
        if(!f || "__TAURI_INTERNALS__" in window || location.hash!=="#/harness/cursor" ||
            localStorage.getItem("cursor-byok.locale")!=="zh-CN") throw Error("Existing isolated zh-CN source fixture required");
        // Canonical backend-shaped API model identity. The key/URL are invented
        // public inert markers in page memory only, never printed or sent.
        const m={...f.models[0],type:"openai",display_name:"Synthetic Commit authority model",
          model_id:"fixture-commit-public",base_url:"https://commit-fixture.invalid/v1/responses",
          use_full_url:true,api_key:"inert-fictional-commit-authority-marker",openai_endpoint:"/v1/responses",
          tooltip_data:"Synthetic only, never callable",group_name:null,sort_order:0,reasoning_effort:null,
          openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},
          strip_images:false,anthropic_extra_params_enabled:false,anthropic_extra_params:{},
          context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,
          anthropic_thinking_effort:null,thinking_budget_tokens:null,
          system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",created_at_ms:1735689600000,updated_at_ms:1735689600000};
        if(!crypto.subtle) throw Error("Loopback secure context digest unavailable");
        const parts=[m.base_url,m.model_id,m.api_key,m.display_name,m.openai_endpoint];
        const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(parts.join("\n"))));
        m.model_hash=Array.from(digest.slice(0,8),n=>n.toString(16).padStart(2,"0")).join("");
        if(!/^[0-9a-f]{16}$/.test(m.model_hash)) throw Error("Invalid synthetic canonical model hash");
        f.models=[m];
        f.commit={model_id:m.model_hash,prompt:initial,prompt_locale:"zh-CN",default_prompt:D};
        const label=value=>value===""?"blank":value===D?"default-literal":value===A?"old-custom":
          value===B?"new-custom":value===L?"local-custom":value===X?"temporary":"unexpected";
        const p=window.commitCleanAuthority={
          phase:"initial",remote,model:m.model_hash,canonicalSeed:true,reads:[],writes:[],denied:[],
          inputEvents:0,resetClicks:0,saveClicks:0,cancelClicks:0,unexpectedDialogClicks:0,trustedSaveClicks:0,trustedResetClicks:0,
        };
        const identify=(e)=>e instanceof HTMLElement && !!e.closest('[role="dialog"]') &&
          !!e.closest('[role="dialog"]').querySelector('textarea[aria-label="提交信息提示词"]');
        document.addEventListener("input", e=>{
          if(e.target instanceof HTMLTextAreaElement&&e.target.getAttribute("aria-label")==="提交信息提示词"&&identify(e.target))p.inputEvents++;
        },true);
        document.addEventListener("click", e=>{
          if(!(e.target instanceof Element))return;
          const b=e.target.closest("button");
          if(!b||!identify(b))return;
          const text=(b.textContent??"").trim();
          if(text==="恢复默认"){p.resetClicks++;if(e.isTrusted)p.trustedResetClicks++;}
          else if(text==="保存"){p.saveClicks++;if(e.isTrusted)p.trustedSaveClicks++;}
          else if(text==="取消")p.cancelClicks++;
          else p.unexpectedDialogClicks++;
        },true);
        const track=(res,rec,reader)=>{
          const fn=res[reader].bind(res);
          res[reader]=async (...args)=>{const result=await fn(...args);rec.consumed=true;return result;};
          return res;
        };
        const blocked=(why,method,path)=>{p.denied.push({why,method,path});return Response.json({message:"Synthetic operation blocked"},{status:403});};
        window.fetch=async (input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
          const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin)return blocked("external",method,u.pathname);
          if(/^\/api(?:\/|$)/.test(u.pathname))return blocked("unexpected raw API path",method,u.pathname);
          if(u.pathname===endpoint && !u.search){
            const language=new Headers(init?.headers??(input instanceof Request?input.headers:undefined)).get("accept-language");
            if(language!=="zh-CN")return blocked("unexpected language",method,u.pathname);
            if(method==="GET"){
              const snapshot={...f.commit};
              const rec={phase:p.phase,status:200,model:snapshot.model_id===""?"direct":snapshot.model_id===p.model?"fixture":"unexpected",
                prompt:label(snapshot.prompt),consumed:false};
              p.reads.push(rec);
              return track(Response.json(snapshot),rec,"json");
            }
            if(method==="PATCH"){
              let body;
              try{body=JSON.parse(String(init?.body));}catch{return blocked("invalid patch body",method,u.pathname);}
              // Exact one explicit user Save; no automatic locale write, no model
              // field, and no unknown content. 409 rejects, never mutates f.commit.
              if(!body||Object.keys(body).sort().join(",")!=="prompt,prompt_locale"||
                  body.prompt_locale!=="zh-CN"||!["",D,A,B,L].includes(body.prompt)||
                  p.phase!=="return"||location.hash!=="#/settings"||
                  p.saveClicks!==1||p.trustedSaveClicks!==1||p.writes.length!==0||
                  p.reads.length!==2||!p.reads[1].consumed)
                return blocked("non-whitelisted fake patch",method,u.pathname);
              const rec={status:409,prompt:label(body.prompt),locale:body.prompt_locale,exactKeys:true,consumed:false};
              p.writes.push(rec);
              return track(Response.json({message:errorText},{status:409}),rec,"text");
            }
            return blocked("unexpected Commit method",method,u.pathname);
          }
          if(method!=="GET")return blocked("non-GET outside exact fake Commit patch",method,u.pathname);
          return prior(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refresh();
        const s=appStore.getSnapshot();
        return {acceptedModel:!s.busy && s.models.some(x=>x.model_hash===p.model && x.display_name===m.display_name),
          noRealProvider:true,fixtureHashFormat:/^[0-9a-f]{16}$/.test(p.model),initialCommitReads:p.reads.length};
      }, {initial:c.initial,remote:c.remote,D,A,B,L,X,errorText,endpoint,apiRoot});
      check(seed.acceptedModel && seed.fixtureHashFormat && seed.initialCommitReads===0, "Actual accepted canonical marker model before Settings");
      await page.getByRole("link", {name:"系统设置",exact:true}).click();
      await page.waitForURL(u=>u.hash==="#/settings");
      await waitConsumedRead(1, "initial");
      await card.getByText(modelLabel,{exact:true}).waitFor({state:"attached"});
      await open.click(); await dialog.waitFor();
      const oldDisplay=c.initial||D;
      check(await prompt.evaluate((el,expected)=>el.value===expected,oldDisplay), "Old confirmed prompt shown in actual editor");
      const oldAudit=await audit();
      check(oldAudit.reads[0].model==="fixture"&&oldAudit.reads[0].prompt===tag(c.initial)&&
        oldAudit.inputEvents===0&&oldAudit.resetClicks===0&&oldAudit.saveClicks===0&&oldAudit.writes.length===0,
        "Opening alone must not count as user edit or mutation");
      let explicitBody;
      if(c.local==="reset"){
        await reset.click();explicitBody="";
      }else if(c.local==="literal-default"){
        await prompt.fill(X);await prompt.fill(D);explicitBody=D;
      }else if(c.local==="custom"){
        await prompt.fill(L);explicitBody=L;
      }
      const beforeLeaveDisplay=explicitBody===undefined?oldDisplay:(explicitBody||D);
      check(await prompt.evaluate((el,expected)=>el.value===expected,beforeLeaveDisplay), "Chosen local control draft not shown");
      const beforeLeave=await audit();
      check(beforeLeave.writes.length===0&&beforeLeave.saveClicks===0&&
        (c.local==="none"?beforeLeave.inputEvents===0&&beforeLeave.resetClicks===0:
         c.local==="reset"?beforeLeave.inputEvents===0&&beforeLeave.resetClicks===1&&beforeLeave.trustedResetClicks===1:
         beforeLeave.inputEvents>0&&beforeLeave.resetClicks===0),"Actual explicit vs clean intent evidence");
      // Same document, genuine browser history into cached Cursor and return.
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await dialog.waitFor({state:"hidden"});await page.waitForTimeout(700);await frames();
      check(!await dialog.isVisible()&&await raw.count()===0&&new URL(page.url()).hash==="#/harness/cursor",
        "Complete hidden Activity required, no live Commit dialog");
      await page.evaluate(({remote,D})=>{
        const p=window.commitCleanAuthority,f=window.commitStaleFixture;
        if(location.hash!=="#/harness/cursor"||p.reads.length!==1||p.writes.length!==0||p.phase!=="initial")
          throw Error("Wrong hidden setup state before simulated external confirmation");
        // Separate legal already-confirmed server view. Direct selection is valid
        // and changes solely to expose accepted view in actual card DOM.
        f.commit={model_id:"",prompt:remote,prompt_locale:"zh-CN",default_prompt:D};
        p.phase="return";
      }, {remote:c.remote,D});
      await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/settings");
      await waitConsumedRead(2,"return");await dialog.waitFor();
      // Critical acceptance witness, not network-only: actual card's confirmed
      // model changes from canonical model label to Direct, while catalog stays
      // stable and the real same old prompt editor has returned.
      await card.getByText("直连",{exact:true}).waitFor({state:"attached",timeout:30000});
      check(await card.getByText(modelLabel,{exact:true}).count()===0,"Old confirmed model label still present, new view not accepted");
      const stillCanonical=await page.evaluate(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),p=window.commitCleanAuthority;
        const s=appStore.getSnapshot();return s.models.some(m=>m.model_hash===p.model&&m.display_name==="Synthetic Commit authority model");
      });
      const afterRead=await audit();
      const accepted=stillCanonical && afterRead.reads.length===2&&afterRead.reads[1].consumed&&
        afterRead.reads[1].model==="direct"&&afterRead.reads[1].prompt===tag(c.remote)&&afterRead.savedIsRequestedRemote;
      check(accepted&&afterRead.writes.length===0&&afterRead.saveClicks===0&&
        afterRead.inputEvents===beforeLeave.inputEvents&&afterRead.resetClicks===beforeLeave.resetClicks,
        "Actual accepted warm read with unchanged user intent required");
      const actualBeforeSave=await prompt.evaluate((el,vals)=>{
        const v=el.value;return v===vals.D?"default-literal":v===vals.A?"old-custom":v===vals.B?"new-custom":
          v===vals.L?"local-custom":v===""?"blank":"unexpected";
      },{D,A,B,L});
      const expectedBody=explicitBody===undefined?c.remote:explicitBody;
      const expectedDisplay=expectedBody||D;
      const shouldShowLatest=actualBeforeSave===tag(expectedDisplay);
      const saveEnabled=await save.isEnabled();
      let clicked=false, refusalSeen=false, cleanNoWrite=false;
      if(saveEnabled){
        // This exact trusted real click is the only whitelisted mock PATCH.
        await save.click();clicked=true;
        await page.waitForFunction(()=>{
          const p=window.commitCleanAuthority;
          const activeDialog=[...document.querySelectorAll('[role="dialog"]')].find(el=>el.querySelector('textarea[aria-label="提交信息提示词"]'));
          return p.writes[0]?.consumed===true||!activeDialog||activeDialog.getClientRects().length===0;
        },null,{timeout:12000});
        await frames();
        const afterClick=await audit();
        if(afterClick.writes.length){
          await page.getByText(errorText,{exact:true}).first().waitFor({state:"visible",timeout:5000});
          refusalSeen=true;
          check(await dialog.isVisible(),"Rejected mock patch must not close the editor");
        }else{
          cleanNoWrite=!await dialog.isVisible();
          check(cleanNoWrite,"No mock write and no closed/no-op editor; cannot classify");
        }
      }else cleanNoWrite=true;
      const beforeCancel=await audit();
      check(beforeCancel.denied.length===0&&beforeCancel.oldFixtureWrites===0&&beforeCancel.savedIsRequestedRemote&&
        beforeCancel.unexpectedDialogClicks===0&&beforeCancel.saveClicks===(clicked?1:0)&&beforeCancel.trustedSaveClicks===(clicked?1:0)&&
        beforeCancel.inputEvents===beforeLeave.inputEvents&&beforeCancel.resetClicks===beforeLeave.resetClicks,
        "Only explicit local actions and nonmutating mock write permitted");
      // Independent second accepted-view witness: Cancel/reopen the same card,
      // no new GET, and actually open a current editor from accepted view.
      if(await dialog.isVisible()){await cancel.click();await dialog.waitFor({state:"hidden"});}
      await open.click();await dialog.waitFor();
      const reopenedCurrent=await prompt.evaluate((el,expected)=>el.value===expected,c.remote||D);
      check(reopenedCurrent,"Cancel/reopen must prove current accepted prompt, not raw mocked response");
      await cancel.click();await dialog.waitFor({state:"hidden"});await frames();
      const final=await audit();
      const afterSafety=[transport.length,popups.length,downloads.length,pickers.length,pageErrors.length,consoleErrors.length,httpErrors.length];
      const safe=afterSafety.every((n,i)=>n===beforeSafety[i])&&final.denied.length===0&&final.oldFixtureWrites===0&&
        final.reads.length===2&&final.reads.every(r=>r.consumed&&r.status===200)&&final.confirmedLocale==="zh-CN"&&
        final.savedIsRequestedRemote&&final.readAuthorityIsFictional&&final.writes.length===beforeCancel.writes.length&&
        final.writes.length<=1&&final.writes.every(w=>w.status===409&&w.exactKeys&&w.consumed&&w.locale==="zh-CN");
      check(safe,"Any actual network/API, real action, extra read/write or browser error invalidates the fixture");
      const mock=final.writes[0]??null;
      const expectedPatch=tag(expectedBody);
      const correctPatch=!!mock&&refusalSeen&&mock.prompt===expectedPatch;
      // Old #166 unchanged built-in and all explicit intent controls must
      // still send the expected literal once. Clean changed-authority targets
      // may instead safely no-op/disable, but may not present stale text.
      const passed=accepted&&reopenedCurrent&&shouldShowLatest&&
        (correctPatch||(c.target&&cleanNoWrite&&!mock));
      const staleQualified=c.target&&accepted&&safe&&reopenedCurrent&&c.local==="none"&&
        afterRead.inputEvents===0&&afterRead.resetClicks===0&&actualBeforeSave===tag(oldDisplay)&&
        !!mock&&refusalSeen&&mock.prompt===tag(c.initial)&&mock.prompt!==expectedPatch;
      const item={mode:c.id,target:c.target,accepted,reopenedCurrent,actualBeforeSave,expectedDisplay:tag(expectedDisplay),
        expectedPatch,saveEnabled,clicked,cleanNoWrite,mock,refusalSeen,passed,staleQualified,safe,
        initialRead:final.reads[0],returnRead:final.reads[1],inputEvents:final.inputEvents,
        restoreClicks:final.resetClicks,saveClicks:final.saveClicks,realOperations:0};
      results.push(item);
      console.log("SYNTHETIC COMMIT CLEAN AUTHORITY",JSON.stringify(item));
    }
    check(results.length===cases.length,"All seven scenarios required");
    const controlsHealthy=results.filter(r=>!r.target).every(r=>r.passed&&r.safe);
    const boundarySafe=[transport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0)&&results.every(r=>r.safe);
    const qualifiedStale=controlsHealthy&&boundarySafe?results.filter(r=>r.staleQualified).map(r=>r.mode):[];
    const summary={passed:boundarySafe&&controlsHealthy&&results.every(r=>r.passed),cases:results.length,
      passedCases:results.filter(r=>r.passed).length,controlsHealthy,boundarySafe,qualifiedStale,results,
      actualTransport:transport.length,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,realOperations:0,
      totalAcceptedMockGets:results.reduce((n,r)=>n+Number(r.initialRead.consumed)+Number(r.returnRead.consumed),0),
      totalRejectedMockPatches:results.filter(r=>r.mock).length};
    console.log("COMMIT-CLEAN-AUTHORITY-SUMMARY",JSON.stringify(summary));return summary;
  }finally{
    await page.unroute("**/*",guard);
    await page.context().unroute("**/*",guard);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
