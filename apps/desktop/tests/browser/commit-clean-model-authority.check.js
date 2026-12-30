// Actual inline Commit model editor. Only fictional model IDs and fake 409s.
async page => {
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  const initialURL=new URL(page.url()),origin=initialURL.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback source fixture required");
  check(initialURL.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="commit-clean-model-authority-v1"&&
      !("commitStaleFixture" in window)&&!("__TAURI_INTERNALS__" in window)),
    "Actual in-memory neutral bootstrap marker required before any app/demo navigation");
  const apiRoot="/__byok-api__/api",endpoint=apiRoot+"/settings/commit";
  const labels={A:"Synthetic Commit model Alpha（fixture-commit-alpha）",
    B:"Synthetic Commit model Beta（fixture-commit-beta）",direct:"直连",unavailable:"模型不可用"};
  const prefix="筛选项：生成模型，", errorText="Synthetic Commit model preference rejected";
  const cases=[
    {id:"clean-alpha-to-beta",initial:"A",remote:"B",local:null,target:true},
    {id:"clean-direct-to-alpha",initial:"direct",remote:"A",local:null,target:true},
    {id:"clean-alpha-to-direct",initial:"A",remote:"direct",local:null,target:true},
    {id:"clean-unchanged-alpha",initial:"A",remote:"A",local:null,target:false},
    {id:"explicit-beta-over-remote-direct",initial:"A",remote:"direct",local:"B",target:false},
    {id:"explicit-direct-over-remote-beta",initial:"A",remote:"B",local:"direct",target:false},
    {id:"unchanged-authority-server-unavailable",initial:"A",remote:"A",local:null,target:false,unavailable:true},
    {id:"acceptance-witness-only",initial:"A",remote:"B",local:null,target:false,witness:true},
  ];
  const transport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);
  const guard=async route=>{
    const r=route.request(),u=new URL(r.url());
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||r.method()!=="GET"||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      transport.push({method:r.method(),kind:u.origin!==origin?"external":"actual-api-or-write",path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.context().route("**/*",guard);
  await page.route("**/*",guard);
  const card=page.getByText("Commit 提交代码模型设置",{exact:true}).locator("xpath=ancestor::section[1]");
  const edit=card.getByRole("button",{name:"编辑",exact:true});
  const save=card.getByRole("button",{name:"保存",exact:true});
  const cancel=card.getByRole("button",{name:"取消",exact:true});
  const trigger=card.getByRole("button",{name:/^筛选项：生成模型，/});
  const menu=page.getByRole("listbox",{name:"生成模型",exact:true});
  const frames=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
  const actualChoice=async()=>{
    const aria=await trigger.getAttribute("aria-label");
    return Object.keys(labels).find(k=>aria===prefix+labels[k])??"unexpected";
  };
  const audit=()=>page.evaluate(()=>{
    const p=window.commitCleanModelAuthority,f=window.commitStaleFixture;
    return {
      phase:p.phase,reads:p.reads.map(x=>({...x})),writes:p.writes.map(x=>({...x})),denied:p.denied.slice(),
      modelReads:p.modelReads,editClicks:p.editClicks,menuClicks:p.menuClicks,optionChanges:p.optionChanges,
      trustedOptionChanges:p.trustedOptionChanges,optionActivations:p.optionActivations.map(x=>({...x})),promptActions:p.promptActions,saveClicks:p.saveClicks,
      trustedSaveClicks:p.trustedSaveClicks,cancelClicks:p.cancelClicks,unexpectedCardClicks:p.unexpectedCardClicks,
      oldFixtureWrites:f.writes.length,savedMatchesRemote:f.commit.model_id===p.ids[p.remote],
      promptUnchanged:f.commit.prompt===p.fixedPrompt&&f.commit.prompt_locale==="zh-CN",
    };
  });
  const waitRead=async(n,phase)=>{
    await page.waitForFunction(({n,phase})=>window.commitCleanModelAuthority.reads[n-1]?.consumed===true&&
      window.commitCleanModelAuthority.reads[n-1]?.phase===phase,{n,phase},{timeout:30000});
    await frames();check((await audit()).reads.length===n,"Exactly one consumed Commit read per visit");
  };
  const checkConfirmedCard=async expected=>{
    // The non-editing card is the actual production view, not a draft.
    await card.getByText(labels[expected],{exact:true}).waitFor({state:"attached",timeout:30000});
    for(const other of Object.keys(labels).filter(k=>k!==expected))
      check(await card.getByText(labels[other],{exact:true}).count()===0,"Ambiguous/non-current confirmed model label");
  };
  const results=[];
  try{
    for(const c of cases){
      const beforeSafety=[transport.length,popups.length,downloads.length,pickers.length,pageErrors.length,consoleErrors.length,httpErrors.length];
      const entry=new URL("/__byok-api__/tests/browser/commit-stale-write.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("commitCleanModelAuthority",c.id);entry.hash="/harness/cursor";
      await page.setViewportSize({width:1100,height:900});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
      await page.getByRole("link",{name:"系统设置",exact:true}).waitFor({timeout:60000});
      await page.getByText("Fixture model before rename",{exact:true}).waitFor({timeout:60000});
      await page.waitForFunction(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot(),f=window.commitStaleFixture;
        return !!f&&!s.busy&&s.models.some(m=>m.model_hash===f.oldId)&&location.hash==="#/harness/cursor";
      },null,{timeout:60000});
      const seed=await page.evaluate(async({initial,remote,unavailable,errorText,endpoint,apiRoot})=>{
        const f=window.commitStaleFixture,prior=window.fetch;
        if(!f||"__TAURI_INTERNALS__" in window||location.hash!=="#/harness/cursor"||
          localStorage.getItem("cursor-byok.locale")!=="zh-CN")throw Error("Isolated existing Chinese source demo required");
        const base=f.models[0],models=[],ids={direct:""};
        for(const [tag,name] of [["A","Alpha"],["B","Beta"]]){
          const suffix=name.toLowerCase(),m={...base,type:"openai",display_name:"Synthetic Commit model "+name,
            model_id:"fixture-commit-"+suffix,base_url:"https://commit-model-fixture.invalid/v1/responses",use_full_url:true,
            api_key:"inert-fictional-commit-model-"+suffix,openai_endpoint:"/v1/responses",tooltip_data:"Synthetic only, never callable",
            group_name:null,sort_order:models.length,reasoning_effort:null,openai_extra_params_enabled:false,openai_extra_params:{},
            custom_headers_enabled:false,custom_headers:{},strip_images:false,anthropic_extra_params_enabled:false,anthropic_extra_params:{},
            context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
            system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",created_at_ms:1735689600000+models.length,updated_at_ms:1735689600000+models.length};
          const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(
            [m.base_url,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n"))));
          m.model_hash=Array.from(digest.slice(0,8),n=>n.toString(16).padStart(2,"0")).join("");
          if(!/^[0-9a-f]{16}$/.test(m.model_hash))throw Error("Invalid synthetic model hash");
          ids[tag]=m.model_hash;models.push(m);
        }
        if(ids.A===ids.B)throw Error("Synthetic fixture model collision");
        f.models=models;
        const fixedPrompt="Synthetic unchanged Commit prompt";
        f.commit={model_id:ids[initial],prompt:fixedPrompt,prompt_locale:"zh-CN",default_prompt:"Synthetic built-in Commit prompt"};
        const p=window.commitCleanModelAuthority={
          ids,initial,remote,phase:"initial",fixedPrompt,unavailableTest:!!unavailable,serverRemoved:false,
          reads:[],writes:[],denied:[],modelReads:0,editClicks:0,menuClicks:0,optionChanges:0,trustedOptionChanges:0,optionActivations:[],
          promptActions:0,saveClicks:0,trustedSaveClicks:0,cancelClicks:0,unexpectedCardClicks:0,
        };
        const tag=id=>Object.keys(ids).find(k=>ids[k]===id)??"unexpected";
        const commitCard=e=>{
          const section=e instanceof Element?e.closest("section"):null;
          return !!section&&!!section.querySelector("header")?.textContent.includes("Commit 提交代码模型设置");
        };
        document.addEventListener("click",e=>{
          if(!(e.target instanceof Element))return;
          // Capture actual trusted activation while the portaled option is
          // still attached. React handles checkbox change from click and can
          // close/unmount the menu before native change reaches document.
          const row=e.target.closest('[role="option"][data-model-select-value]');
          const list=row?.closest('[role="listbox"][aria-label="生成模型"]');
          if(row&&list){
            p.optionActivations.push({model:tag(row.getAttribute("data-model-select-value")),
              trusted:e.isTrusted,inputTarget:e.target instanceof HTMLInputElement});
            return;
          }
          const b=e.target.closest("button");
          if(!b||!commitCard(b))return;
          const text=(b.textContent??"").trim(),aria=b.getAttribute("aria-label")??"";
          if(text==="编辑")p.editClicks++;
          else if(aria.startsWith("筛选项：生成模型，"))p.menuClicks++;
          else if(text==="保存"){p.saveClicks++;if(e.isTrusted)p.trustedSaveClicks++;}
          else if(text==="取消")p.cancelClicks++;
          else if(text==="提示词设置")p.promptActions++;
          else p.unexpectedCardClicks++;
        },true);
        document.addEventListener("change",e=>{
          if(!(e.target instanceof HTMLInputElement))return;
          const row=e.target.closest('[role="option"]'),list=row?.closest('[role="listbox"][aria-label="生成模型"]');
          if(!row||!list)return;
          p.optionChanges++;if(e.isTrusted)p.trustedOptionChanges++;
        },true);
        const track=(res,rec,reader)=>{
          const fn=res[reader].bind(res);
          res[reader]=async(...args)=>{const data=await fn(...args);rec.consumed=true;return data};
          return res;
        };
        const block=(why,method,path)=>{p.denied.push({why,method,path});return Response.json({message:"Synthetic operation blocked"},{status:403})};
        window.fetch=async(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
          const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin)return block("external",method,u.pathname);
          if(/^\/api(?:\/|$)/.test(u.pathname))return block("unexpected raw API path",method,u.pathname);
          if(u.pathname===endpoint&&!u.search){
            const language=new Headers(init?.headers??(input instanceof Request?input.headers:undefined)).get("accept-language");
            if(language!=="zh-CN")return block("unexpected language",method,u.pathname);
            if(method==="GET"){
              const response={...f.commit},rec={phase:p.phase,status:200,model:tag(response.model_id),
                promptUnchanged:response.prompt===p.fixedPrompt,consumed:false};
              p.reads.push(rec);return track(Response.json(response),rec,"json");
            }
            if(method==="PATCH"){
              let body;try{body=JSON.parse(String(init?.body))}catch{return block("invalid body",method,u.pathname)}
              const selection=tag(body?.model_id);
              if(!body||Object.keys(body).join(",")!=="model_id"||selection==="unexpected"||
                p.phase!=="return"||location.hash!=="#/settings"||p.saveClicks!==1||p.trustedSaveClicks!==1||
                p.writes.length!==0||p.reads.length!==2||!p.reads[1].consumed)
                return block("non-whitelisted virtual model patch",method,u.pathname);
              const missing=p.unavailableTest&&p.serverRemoved&&selection==="A"&&!f.models.some(m=>m.model_hash===ids.A);
              if(p.unavailableTest&&!missing)return block("unavailable control wrong target",method,u.pathname);
              const rec={status:409,model:selection,exactKeys:true,unavailable:missing,consumed:false};
              p.writes.push(rec);
              // Deliberately reject every mock write; f.commit is never mutated.
              return track(Response.json(missing?{code:"commit_model_unavailable",message:"Missing synthetic Commit model"}:
                {message:errorText},{status:409}),rec,"text");
            }
            return block("unexpected Commit method",method,u.pathname);
          }
          if(method!=="GET")return block("non-GET outside exact mock",method,u.pathname);
          if(u.pathname===apiRoot+"/models")p.modelReads++;
          return prior(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refresh();
        const s=appStore.getSnapshot();
        return {actualCanonicalPair:!s.busy&&s.models.length===2&&["A","B"].every(k=>s.models.some(m=>m.model_hash===ids[k])),
          reads:p.reads.length,distinct:ids.A!==ids.B};
      },{initial:c.initial,remote:c.remote,unavailable:!!c.unavailable,errorText,endpoint,apiRoot});
      check(seed.actualCanonicalPair&&seed.distinct&&seed.reads===0,"Actual accepted two canonical model rows and no Commit read before navigation");
      await page.getByRole("link",{name:"系统设置",exact:true}).click();await page.waitForURL(u=>u.hash==="#/settings");
      await waitRead(1,"initial");await checkConfirmedCard(c.initial);
      await edit.click();await trigger.waitFor();
      check(await actualChoice()===c.initial&&await trigger.getAttribute("aria-expanded")==="false","Clean editor must start current and closed");
      if(c.local){
        await trigger.click();await menu.waitFor();
        await menu.getByRole("option",{name:labels[c.local],exact:true}).click();
        await menu.waitFor({state:"hidden"});await frames();
        check(await actualChoice()===c.local&&await trigger.getAttribute("aria-expanded")==="false","Actual independent explicit model selection");
      }
      const beforeLeave=await audit();
      const expectedLocal=c.local??c.initial;
      console.log("SYNTHETIC COMMIT MODEL PREDEPARTURE",JSON.stringify({mode:c.id,
        editClicks:beforeLeave.editClicks,menuClicks:beforeLeave.menuClicks,optionChanges:beforeLeave.optionChanges,
        trustedOptionChanges:beforeLeave.trustedOptionChanges,optionActivations:beforeLeave.optionActivations,
        actualChoice:await actualChoice(),saveClicks:beforeLeave.saveClicks}));
      check(beforeLeave.reads[0].model===c.initial&&beforeLeave.reads[0].promptUnchanged&&beforeLeave.saveClicks===0&&
        beforeLeave.writes.length===0&&beforeLeave.promptActions===0&&beforeLeave.editClicks===1&&
        (c.local?beforeLeave.menuClicks===1&&beforeLeave.optionActivations.length>=1&&beforeLeave.optionActivations.length<=2&&
          beforeLeave.optionActivations.every(x=>x.trusted&&x.model===c.local)&&
          beforeLeave.optionChanges<=1&&beforeLeave.trustedOptionChanges===beforeLeave.optionChanges:
          beforeLeave.menuClicks===0&&beforeLeave.optionChanges===0&&beforeLeave.optionActivations.length===0),
        "Genuine clean versus explicit pre-departure intent");
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await card.waitFor({state:"hidden"});await page.waitForTimeout(700);await frames();
      check(!await card.isVisible()&&!await menu.isVisible()&&new URL(page.url()).hash==="#/harness/cursor",
        "Complete real hidden Activity and closed picker");
      await page.evaluate(()=>{
        const f=window.commitStaleFixture,p=window.commitCleanModelAuthority;
        if(location.hash!=="#/harness/cursor"||p.reads.length!==1||p.writes.length!==0||p.phase!=="initial")
          throw Error("Incorrect remote fixture phase");
        // No prompt or model catalogue change. Only a separately confirmed
        // selected model preference (all target IDs are valid) changes.
        f.commit={...f.commit,model_id:p.ids[p.remote]};p.phase="return";
      });
      await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/settings");
      await waitRead(2,"return");await trigger.waitFor();await page.waitForTimeout(350);await frames();
      const afterRead=await audit();
      check(afterRead.reads[1].model===c.remote&&afterRead.reads[1].consumed&&afterRead.reads[1].promptUnchanged&&
        afterRead.savedMatchesRemote&&afterRead.promptUnchanged&&afterRead.writes.length===0&&
        afterRead.optionChanges===beforeLeave.optionChanges&&JSON.stringify(afterRead.optionActivations)===JSON.stringify(beforeLeave.optionActivations)&&
        afterRead.menuClicks===beforeLeave.menuClicks&&afterRead.saveClicks===0&&
        await trigger.getAttribute("aria-expanded")==="false","Two exact current reads and no new user edit after real return");
      const pairStillPresent=await page.evaluate(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),p=window.commitCleanModelAuthority,s=appStore.getSnapshot();
        return !s.busy&&s.models.length===2&&["A","B"].every(k=>s.models.some(m=>m.model_hash===p.ids[k]));
      });
      check(pairStillPresent,"Both model identities still actually available before submission");
      const actualBeforeSave=await actualChoice(),expectedChoice=c.local??c.remote;
      const saveEnabled=await save.isEnabled();
      let clicked=false,noWrite=false,refusalSeen=false,unavailableRefresh=false;
      if(c.unavailable){
        check(actualBeforeSave==="A"&&saveEnabled&&c.initial===c.remote,"Old #137 unchanged-authority guard control must still be saveable");
        await page.evaluate(()=>{
          const p=window.commitCleanModelAuthority,f=window.commitStaleFixture;
          if(p.remote!=="A"||p.initial!=="A"||p.reads.length!==2)throw Error("Not unchanged confirmed model");
          // After the actual return GET accepted the same config, change only
          // the mock server catalogue. The visible appStore catalogue is stale
          // until the original special 409 refresh is triggered.
          f.models=f.models.filter(m=>m.model_hash!==p.ids.A);p.serverRemoved=true;
        });
      }
      if(!c.witness){
        if(saveEnabled){
          await save.click();clicked=true;
          await page.waitForFunction(()=>{
            const p=window.commitCleanModelAuthority;
            const section=[...document.querySelectorAll("section")].find(e=>e.querySelector("header")?.textContent.includes("Commit 提交代码模型设置"));
            const btn=section?.querySelector('button[aria-label^="筛选项：生成模型，"]');
            return p.writes[0]?.consumed===true||!btn;
          },null,{timeout:12000});
          await frames();
          const afterClick=await audit();
          if(afterClick.writes.length){
            const msg=c.unavailable?"所选模型不可用，请重新选择。":errorText;
            await page.getByText(msg,{exact:true}).first().waitFor({state:"visible",timeout:5000});
            refusalSeen=true;
            check(await trigger.isVisible(),"Rejected fictional model patch must retain inline editor");
            if(c.unavailable){
              await page.waitForFunction(async()=>{
                const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),p=window.commitCleanModelAuthority,s=appStore.getSnapshot();
                return !s.busy&&!s.models.some(m=>m.model_hash===p.ids.A)&&s.models.some(m=>m.model_hash===p.ids.B);
              },null,{timeout:30000});
              await frames();
              check(await save.isDisabled()&&await actualChoice()==="unavailable","Original unavailable rejection must refresh catalogue and block the unavailable old choice");
              unavailableRefresh=(await audit()).modelReads>afterRead.modelReads;
              check(unavailableRefresh,"No actual synthetic catalogue refresh on special 409");
            }else check(await actualChoice()===actualBeforeSave,"Rejected generic patch unexpectedly replaced submitted draft");
          }else{
            noWrite=!await trigger.isVisible();
            check(noWrite,"No fake write and editor still open after enabled Save; cannot classify as no-op");
          }
        }else noWrite=true;
      }
      const beforeCancel=await audit();
      check(beforeCancel.denied.length===0&&beforeCancel.oldFixtureWrites===0&&beforeCancel.savedMatchesRemote&&
        beforeCancel.promptUnchanged&&beforeCancel.promptActions===0&&beforeCancel.unexpectedCardClicks===0&&
        beforeCancel.saveClicks===(clicked?1:0)&&beforeCancel.trustedSaveClicks===(clicked?1:0)&&
        beforeCancel.menuClicks===beforeLeave.menuClicks&&beforeCancel.optionChanges===beforeLeave.optionChanges&&
        JSON.stringify(beforeCancel.optionActivations)===JSON.stringify(beforeLeave.optionActivations),
        "Exact model-only user interactions, no prompt/real mutation");
      // Critical accepted-view witness: Cancel (or clean no-op already closed)
      // exposes actual confirmed PROD card and reopening reflects its value.
      // There are exactly two GETs and every virtual PATCH was rejected, hence
      // the newer view can only originate from the already-consumed return GET.
      // The witness-only paired run independently proves the same lifecycle
      // without clicking Save at all.
      if(await trigger.isVisible()){await cancel.click();await trigger.waitFor({state:"hidden"});}
      const expectedConfirmed=c.unavailable?"unavailable":c.remote;
      await checkConfirmedCard(expectedConfirmed);
      await edit.click();await trigger.waitFor();
      const reopenedCurrent=await actualChoice()===expectedConfirmed;
      check(reopenedCurrent,"Cancel/reopen did not expose the actual accepted model configuration");
      if(c.unavailable)check(await save.isDisabled(),"Unavailable confirmed model must remain unavailable on reopen");
      await cancel.click();await trigger.waitFor({state:"hidden"});await frames();
      const final=await audit();
      const afterSafety=[transport.length,popups.length,downloads.length,pickers.length,pageErrors.length,consoleErrors.length,httpErrors.length];
      const safe=afterSafety.every((n,i)=>n===beforeSafety[i])&&final.denied.length===0&&final.oldFixtureWrites===0&&
        final.reads.length===2&&final.reads.every(r=>r.consumed&&r.status===200&&r.promptUnchanged)&&
        final.savedMatchesRemote&&final.promptUnchanged&&final.promptActions===0&&
        JSON.stringify(final.optionActivations)===JSON.stringify(beforeLeave.optionActivations)&&
        final.optionChanges===beforeLeave.optionChanges&&final.writes.length===beforeCancel.writes.length&&final.writes.length<=1&&final.writes.every(w=>w.status===409&&w.exactKeys&&w.consumed)&&
        (c.unavailable?unavailableRefresh:final.modelReads===afterRead.modelReads);
      check(safe,"Unexpected actual transport/read/write or error invalidates fixture");
      const mock=final.writes[0]??null;
      const accepted=afterRead.reads[1].model===c.remote&&reopenedCurrent&&safe;
      const passed=c.witness?accepted&&!mock&&final.saveClicks===0:
        c.unavailable?accepted&&actualBeforeSave==="A"&&!!mock&&mock.unavailable&&mock.model==="A"&&refusalSeen&&unavailableRefresh:
        accepted&&actualBeforeSave===expectedChoice&&((!!mock&&!mock.unavailable&&mock.model===expectedChoice&&refusalSeen)||
          (c.target&&noWrite&&!mock));
      const staleQualified=c.target&&accepted&&safe&&c.initial!==c.remote&&c.local===null&&
        afterRead.menuClicks===0&&afterRead.optionChanges===0&&afterRead.optionActivations.length===0&&actualBeforeSave===expectedLocal&&
        !!mock&&!mock.unavailable&&mock.model===c.initial&&mock.model!==c.remote&&refusalSeen;
      const row={mode:c.id,target:c.target,witness:!!c.witness,unavailableControl:!!c.unavailable,accepted,reopenedCurrent,
        actualBeforeSave,expectedChoice,initial:c.initial,remote:c.remote,saveEnabled,clicked,noWrite,mock,refusalSeen,
        unavailableRefresh,menuClicks:final.menuClicks,optionChanges:final.optionChanges,optionActivations:final.optionActivations,saveClicks:final.saveClicks,
        initialRead:final.reads[0],returnRead:final.reads[1],passed,staleQualified,safe,realOperations:0};
      results.push(row);console.log("SYNTHETIC COMMIT MODEL CLEAN AUTHORITY",JSON.stringify(row));
    }
    check(results.length===cases.length,"Every independent case required");
    const controlsHealthy=results.filter(r=>!r.target).every(r=>r.passed&&r.safe);
    const boundarySafe=[transport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0)&&results.every(r=>r.safe);
    const qualifiedStale=controlsHealthy&&boundarySafe?results.filter(r=>r.staleQualified).map(r=>r.mode):[];
    const summary={passed:boundarySafe&&controlsHealthy&&results.every(r=>r.passed),cases:results.length,
      passedCases:results.filter(r=>r.passed).length,controlsHealthy,boundarySafe,qualifiedStale,results,
      totalAcceptedMockGets:results.reduce((n,r)=>n+Number(r.initialRead.consumed)+Number(r.returnRead.consumed),0),
      totalRejectedMockPatches:results.filter(r=>r.mock).length,actualTransport:transport.length,
      popups:popups.length,downloads:downloads.length,pickers:pickers.length,pageErrors:pageErrors.length,
      consoleErrors:consoleErrors.length,httpErrors,realOperations:0};
    console.log("COMMIT-MODEL-CLEAN-AUTHORITY-SUMMARY",JSON.stringify(summary));return summary;
  }finally{
    await page.unroute("**/*",guard);
    await page.context().unroute("**/*",guard);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
