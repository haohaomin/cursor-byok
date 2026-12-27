// Multi-resource import reachability: no actual picker, local file, or account.
// Selected Files are created only in browser memory; every import is a fake response.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin,root="/__byok-api__/api";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated Vite loopback only");
  const actualTransport=[],actualPickers=[],downloads=[],popups=[];
  page.on("filechooser",()=>actualPickers.push("unexpected actual picker"));
  page.on("download",d=>{downloads.push("unexpected download");void d.cancel()});
  page.on("popup",p=>{popups.push("unexpected popup");void p.close()});
  await page.route("**/*",route=>{
    const u=new URL(route.request().url()),m=route.request().method();
    if(u.origin!==origin||u.pathname===root||u.pathname.startsWith(root+"/")){
      actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const b=window.multiImportBoundary={pickers:[],selected:null,openAttempts:0,clipboardAttempts:0,ids:new WeakMap(),nodes:new Map(),nextInputId:0};
    const click=HTMLInputElement.prototype.click;
    const record=input=>{
      b.selected=input;
      let inputId=b.ids.get(input);
      if(inputId===undefined){
        inputId=++b.nextInputId;b.ids.set(input,inputId);b.nodes.set(inputId,input);
      }
      // Actual native input object identity in the browser, not an array
      // position or displayed label. Strong references are test-only.
      b.pickers.push({inputId,accept:input.accept,multiple:input.multiple,connected:input.isConnected,disabled:input.disabled});
    };
    HTMLInputElement.prototype.click=function(){
      if(this.type==="file"){record(this);return}
      return click.call(this);
    };
    const show=HTMLInputElement.prototype.showPicker;
    if(show)HTMLInputElement.prototype.showPicker=function(){
      if(this.type==="file"){record(this);return}
      return show.call(this);
    };
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async readText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")}
    }});
  });
  const results=[];
  for(const scenario of ["single","multi","reverse","interactive","one-after-exclusions","none","route-pending"]){
    const boundary={transport:actualTransport.length,pickers:actualPickers.length,downloads:downloads.length,popups:popups.length};
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&multiImportScenario="+scenario+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async scenario=>{
      const f=window.managerFixture,g=f.plugin.resources[0],root="/__byok-api__/api";
      const specs={
        "alpha-account":{label:"Alpha 资源组",accept:".json",multiple:true,files:[
          {name:"fixture-alpha-one.json",mime:"application/json",content:'{"fixture":"alpha-one"}'},
          {name:"fixture-alpha-two.json",mime:"application/json",content:'{"fixture":"alpha-two"}'}]},
        "beta-account":{label:"Beta 资源组",accept:".txt",multiple:false,files:[
          {name:"fixture-beta-only.txt",mime:"text/plain",content:"fixture-beta-in-memory-only"}]}
      };
      const group=(type,label,canImport)=>({...structuredClone(g),type,displayName:{"zh-CN":label},canExport:false,canRefresh:false,
        canRemove:false,selection:null,resources:[],actions:[],add:[],
        import:canImport?{displayName:{"zh-CN":"合成导入 "+label},description:null,accept:[specs[type].accept],multiple:specs[type].multiple}:null});
      const A=group("alpha-account",specs["alpha-account"].label,true),B=group("beta-account",specs["beta-account"].label,true),
        C=group("unavailable-account","Unavailable 资源组",false);
      if(scenario==="interactive")A.add=[{id:"fixture-unused-login",type:"oauth2.authorization-code",displayName:"Unused synthetic login",description:null}];
      const groups=scenario==="single"?[A]:scenario==="multi"||scenario==="interactive"||scenario==="route-pending"?[A,C,B]:
        scenario==="reverse"?[B,C,A]:scenario==="one-after-exclusions"?[C,B]:[C];
      f.plugin.resources=groups;f.plugin.providers=[];
      const a=window.multiImportAudit={scenario,specs,eligible:groups.filter(g=>g.import).map(g=>({type:g.type,label:g.displayName["zh-CN"],accept:g.import.accept.join(","),multiple:g.import.multiple})),
        reads:[],writes:[],receipts:[],blocked:[],pending:null,betaAttempts:0,emission:null,noticeLeaks:[]};
      // The entire session is fictional. Observe only whether a notification
      // includes an invented filename/content; never copy its whole text or any
      // file payload into the audit.
      const markers=Object.entries(specs).flatMap(([type,s])=>s.files.flatMap(file=>[
        {type,kind:"filename",marker:file.name},{type,kind:"content",marker:file.content}
      ]));
      const observe=()=>{
        const notices=[...document.querySelectorAll('[role="status"],[role="alert"]')].filter(el=>el.getClientRects().length>0);
        for(const marker of markers)if(notices.some(el=>el.textContent.includes(marker.marker))&&
          !a.noticeLeaks.some(x=>x.type===marker.type&&x.kind===marker.kind)){
          a.noticeLeaks.push({type:marker.type,kind:marker.kind});
        }
      };
      new MutationObserver(observe).observe(document.documentElement,{attributes:true,childList:true,subtree:true,characterData:true});
      const prior=window.fetch;
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&method==="POST"&&u.pathname.startsWith(root+"/plugins/fixture.manager/resources/")&&u.pathname.endsWith("/import")){
          const type=u.pathname.slice((root+"/plugins/fixture.manager/resources/").length,-"/import".length);
          if(!Object.hasOwn(specs,type)){a.blocked.push([method,u.pathname]);return Response.json({message:"Invalid synthetic target"},{status:403})}
          let body;try{body=JSON.parse(String(init?.body??""))}catch{}
          const expected=specs[type].files.map(x=>({name:x.name,content:x.content}));
          const exact=JSON.stringify(body)===JSON.stringify(expected);
          // Only the two invented file payloads may enter the in-memory fake.
          const known=Object.values(specs).some(s=>JSON.stringify(body)===JSON.stringify(s.files.map(x=>({name:x.name,content:x.content}))));
          if(!known){a.blocked.push([method,u.pathname,"unexpected memory payload"]);return Response.json({message:"Fixture blocks unknown payload"},{status:403})}
          const emission=a.emission;a.emission=null;
          a.writes.push({type,exact,files:Array.isArray(body)?body.length:0,payloadKind:Object.keys(specs).find(k=>JSON.stringify(body)===JSON.stringify(specs[k].files.map(x=>({name:x.name,content:x.content})))),route:location.hash,
            inputId:emission?.inputId??null,inputType:emission?.type??null});
          const reply=(status,body)=>{
            const receipt={type,status,consumed:false,consumedAt:null};a.receipts.push(receipt);
            const response=Response.json(body,{status});
            for(const name of ["json","text"]){
              const parse=response[name].bind(response);
              response[name]=async()=>{const value=await parse();receipt.consumed=true;receipt.consumedAt=location.hash;return value};
            }
            return response;
          };
          if(!exact)return reply(422,{message:"Synthetic wrong group payload"});
          const target=f.plugin.resources.find(g=>g.type===type&&g.import);
          if(!target)return reply(404,{message:"Synthetic unavailable group"});
          if(type==="beta-account"&&["multi","route-pending"].includes(scenario)&&++a.betaAttempts===1){
            await new Promise(resolve=>{a.pending=()=>{a.pending=null;resolve()}});
            return reply(503,{message:"Synthetic Beta import failed"});
          }
          const id="fixture-imported-"+type;
          if(!target.resources.some(r=>r.id===id))target.resources.push({id,displayName:"Invented imported row "+type,enabled:true,description:null,state:{status:"ready"},metrics:[],automations:{},createdAtMs:1});
          return reply(200,{added:1,updated:0,warnings:[],modelSyncError:null});
        }
        if(u.origin!==location.origin||method!=="GET"){
          a.blocked.push([method,u.pathname]);return Response.json({message:"Fixture forbids all unrelated operations"},{status:403});
        }
        if(u.pathname===root+"/plugins")a.reads.push({groups:f.plugin.resources.map(g=>g.type)});
        return prior(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      location.hash="/plugins";
    },scenario);
    const menu=page.getByRole("button",{name:"更多",exact:true});
    await menu.waitFor();
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.multiImportAudit;
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.manager");
      return s.pluginListRead.status==="ready"&&JSON.stringify(p?.resources.filter(g=>g.import).map(g=>({type:g.type,label:g.displayName["zh-CN"],accept:g.import.accept.join(","),multiple:g.import.multiple})))===JSON.stringify(a.eligible);
    });
    const a0=await page.evaluate(()=>window.multiImportAudit.eligible);
    const expected=a0;
    const primary=page.getByRole("button",{name:/批量导入/});
    const add=page.getByRole("button",{name:"添加账号",exact:true});
    const before=()=>page.evaluate(()=>{const a=window.multiImportAudit,b=window.multiImportBoundary;return {writes:a.writes,receipts:a.receipts,blocked:a.blocked,pickers:b.pickers,openAttempts:b.openAttempts,clipboardAttempts:b.clipboardAttempts,pending:a.pending!==null,noticeLeaks:a.noticeLeaks.slice()}});
    const inventory=async()=>{
      await menu.click();await page.getByRole("menu").waitFor();
      const labels=(await page.getByRole("menuitem").allTextContents()).map(t=>t.trim()).filter(t=>t.includes("导入"));
      await page.keyboard.press("Escape");await frames();return labels;
    };
    const pick=async(control)=>{
      const previous=await page.evaluate(()=>window.multiImportBoundary.pickers.length);
      await control.click();
      await page.waitForFunction(n=>window.multiImportBoundary.pickers.length===n+1,previous);
      return page.evaluate(()=>window.multiImportBoundary.pickers.at(-1));
    };
    const checkPicker=(picked,e)=>Boolean(e&&picked.connected&&!picked.disabled&&picked.accept===e.accept&&picked.multiple===e.multiple);
    const emit=async(type,n,inputId)=>{
      await page.evaluate(({type,inputId})=>{
        const a=window.multiImportAudit,b=window.multiImportBoundary,input=b.selected;
        if(!input||!input.isConnected||input.disabled||b.ids.get(input)!==inputId)
          throw Error("No exact enabled selected synthetic input");
        if(a.emission!==null)throw Error("Prior synthetic emission not consumed");
        const dt=new DataTransfer();
        for(const f of a.specs[type].files)dt.items.add(new File([f.content],f.name,{type:f.mime}));
        input.files=dt.files;
        a.emission={type,inputId};
        input.dispatchEvent(new Event("change",{bubbles:true}));
      },{type,inputId});
      await page.waitForFunction(n=>window.multiImportAudit.writes.length===n,n);
    };
    const inputState=id=>page.evaluate(id=>{
      const input=window.multiImportBoundary.nodes.get(id);
      return {inputId:id,exists:!!input,connected:!!input?.isConnected,
        valueEmpty:input?.value==="",filesEmpty:input?.files.length===0};
    },id);
    const waitCleared=async id=>{
      // Never clear/reset in test code. Inspect the actual originally selected
      // input object, even if a route refresh detached that DOM node.
      const cleared=await page.waitForFunction(id=>{
        const input=window.multiImportBoundary.nodes.get(id);
        return Boolean(input&&input.value===""&&input.files.length===0);
      },id,{timeout:4000}).then(()=>true,()=>false);
      return {...await inputState(id),cleared};
    };
    const labels=await inventory(),observations=[];
    let primaryEvidence=null,primaryCorrect=false;
    if(scenario==="interactive"){
      primaryCorrect=await add.isVisible()&&(await primary.count())===0;
    }else if(expected.length===0){
      primaryCorrect=(await primary.count())===0;
    }else{
      await primary.waitFor();
      const label=await primary.innerText();
      const picked=await pick(primary); // No file is selected for this primary-arm check.
      primaryEvidence={label,picked};
      primaryCorrect=(expected.length===1?label.trim()==="批量导入":label.includes(expected[0].label))&&checkPicker(picked,expected[0]);
      check((await before()).writes.length===0,"Picker-only primary action unexpectedly submitted an import");
    }
    let betaRetry=null,routeEvidence=null,writeCount=0;
    for(const label of labels){
      // The old generic entry is still safely exercised against the first
      // synthetic target; missing additional group labels remain a real failure.
      const intended=expected.find(g=>label.includes(g.label))??(label==="批量导入"?expected[0]:null);
      check(Boolean(intended),"Unrecognized synthetic menu label: "+label);
      await menu.click();
      const entry=page.getByRole("menuitem",{name:label,exact:true});
      await entry.waitFor();check(await entry.count()===1&&await entry.isEnabled(),"Import entry not uniquely reachable");
      const picked=await pick(entry);
      const pickerCorrect=checkPicker(picked,intended);
      await emit(intended.type,++writeCount,picked.inputId);
      let heldLock=null;
      const held=await page.evaluate(()=>typeof window.multiImportAudit.pending==="function");
      if(held){
        await page.waitForFunction(()=>typeof window.multiImportAudit.pending==="function");
        await menu.click();await page.getByRole("menu").waitFor();
        const lock=await page.getByRole("menuitem").evaluateAll(nodes=>nodes.filter(e=>e.textContent.includes("导入")).map(e=>({label:e.textContent.trim(),disabled:e.disabled})));
        const primaryLock=page.getByRole("button",{name:/正在导入|批量导入/});
        heldLock={entries:lock,primaryDisabled:await primaryLock.count()===1&&await primaryLock.isDisabled(),writes:(await before()).writes.length};
        await page.keyboard.press("Escape");await frames();
        if(scenario==="route-pending"&&intended.type==="beta-account"){
          const beforeAway=await before();
          // Use actual prebuilt browser history, not a click on covered or
          // cached navigation. Wait beyond the Activity transition.
          await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/calls");
          await menu.waitFor({state:"hidden"});await page.waitForTimeout(700);await frames();
          const hidden=await before();
          check(hidden.pending&&hidden.writes.length===beforeAway.writes.length&&hidden.pickers.length===beforeAway.pickers.length,
            "Route departure must neither import nor open any picker");
          // Republish a fictional reordered directory while the old B input
          // operation is in flight; no actual file or additional write.
          const publication=await page.evaluate(async()=>{
            const f=window.managerFixture;
            const groups=f.plugin.resources;
            f.plugin.resources=["beta-account","unavailable-account","alpha-account"].map(type=>groups.find(g=>g.type===type));
            const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
            await appStore.refreshPlugins();
            const s=appStore.getSnapshot();
            return {route:location.hash,status:s.pluginListRead.status,
              order:s.plugins.find(p=>p.id==="fixture.manager")?.resources.map(g=>g.type)};
          });
          check(publication.route==="#/calls"&&publication.status==="ready"&&
            publication.order?.join(",")==="beta-account,unavailable-account,alpha-account",
            "Actual store did not publish reordered invented groups while away");
          routeEvidence={beforeAway:{writes:beforeAway.writes.length,pickers:beforeAway.pickers.length},
            hidden:{route:publication.route,writes:hidden.writes.length,pickers:hidden.pickers.length},
            publication,oldInputId:picked.inputId};
        }
        await page.evaluate(()=>window.multiImportAudit.pending());
      }
      await page.waitForFunction(n=>window.multiImportAudit.receipts.length===n&&window.multiImportAudit.receipts[n-1].consumed,writeCount);
      const first=await page.evaluate(()=>window.multiImportAudit.receipts.at(-1));
      if(first.status===503&&scenario!=="route-pending")await page.getByRole("status").filter({hasText:"Synthetic Beta import failed"}).waitFor();
      else if(first.status===200){
        await page.getByRole("status").filter({hasText:"导入完成：新增 1，更新 0"}).first().waitFor();
        await page.waitForFunction(async type=>{
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");const s=appStore.getSnapshot();
          return s.pluginListRead.status==="ready"&&s.plugins.find(p=>p.id==="fixture.manager")?.resources.find(g=>g.type===type)?.resources.some(r=>r.id==="fixture-imported-"+type);
        },first.type);
      }else if(first.status===422)await page.getByRole("status").filter({hasText:"Synthetic wrong group payload"}).waitFor();
      else if(first.status===404)await page.getByRole("status").filter({hasText:"Synthetic unavailable group"}).waitFor();
      await frames();await frames();
      const reset=await waitCleared(picked.inputId),write=await page.evaluate(()=>window.multiImportAudit.writes.at(-1));
      observations.push({label,intended:intended.type,picked,pickerCorrect,write,receipt:first,cleared:reset.cleared,reset,heldLock});
      if(routeEvidence&&scenario==="route-pending"&&held&&first.status===503){
        const settledAway=await before();
        routeEvidence.settledAway={route:new URL(page.url()).hash,receipt:first,reset,
          writes:settledAway.writes.length,pickers:settledAway.pickers.length,pending:settledAway.pending};
        // The exact old B input must already be empty before reentry, whether
        // still connected or detached by an actual Activity/descriptor render.
        await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/plugins");
        await menu.waitFor();await frames();
        const returnedLabels=await inventory();
        const returnedPrimary=await primary.innerText();
        const primaryPick=await pick(primary); // first-group action now names B, no selection
        const alpha=expected.find(g=>g.type==="alpha-account"),beta=expected.find(g=>g.type==="beta-account");
        const alphaLabel=returnedLabels.find(l=>l.includes(alpha.label)),betaLabel=returnedLabels.find(l=>l.includes(beta.label));
        let alphaPick=null,betaPick=null;
        if(alphaLabel&&betaLabel){
          await menu.click();alphaPick=await pick(page.getByRole("menuitem",{name:alphaLabel,exact:true}));
          await menu.click();betaPick=await pick(page.getByRole("menuitem",{name:betaLabel,exact:true}));
        }
        const returned=await before();
        routeEvidence.returned={route:new URL(page.url()).hash,labels:returnedLabels,primaryLabel:returnedPrimary,
          primaryPick,alphaPick,betaPick,writes:returned.writes.length,pending:returned.pending,
          oldInput:await inputState(picked.inputId),
          bound:returnedPrimary.includes(beta.label)&&checkPicker(primaryPick,beta)&&
            !!alphaPick&&!!betaPick&&checkPicker(alphaPick,alpha)&&checkPicker(betaPick,beta)&&
            alphaPick.inputId!==betaPick.inputId&&primaryPick.inputId===betaPick.inputId};
      }
      if(held&&first.status===503){
        const priorWrites=writeCount;
        await menu.click();const retryEntry=page.getByRole("menuitem",{name:label,exact:true});await retryEntry.waitFor();
        const retryPicked=await pick(retryEntry);
        await emit(intended.type,++writeCount,retryPicked.inputId);
        await page.waitForFunction(n=>window.multiImportAudit.receipts.length===n&&window.multiImportAudit.receipts[n-1].consumed,writeCount);
        await page.getByRole("status").filter({hasText:"导入完成：新增 1，更新 0"}).first().waitFor();
        await page.waitForFunction(async()=>{
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");const s=appStore.getSnapshot();
          return s.pluginListRead.status==="ready"&&s.plugins.find(p=>p.id==="fixture.manager")?.resources.find(g=>g.type==="beta-account")?.resources.some(r=>r.id==="fixture-imported-beta-account");
        });
        await frames();await frames();
        const finished=await page.evaluate(()=>{const a=window.multiImportAudit;return {write:a.writes.at(-1),receipt:a.receipts.at(-1),count:a.writes.length}});
        const retryReset=await waitCleared(retryPicked.inputId);
        betaRetry={explicit:true,retryPicked,pickerCorrect:checkPicker(retryPicked,intended),
          sameNodeWithinCurrentVisit:retryPicked.inputId===(scenario==="route-pending"?routeEvidence?.returned?.betaPick?.inputId:picked.inputId),
          oneRetry:finished.count===priorWrites+1,write:finished.write,receipt:finished.receipt,
          cleared:retryReset.cleared,reset:retryReset};
      }
    }
    await frames();await frames();
    const evidence=await before();
    const actualTypes=observations.map(x=>x.write.type).sort(),expectedTypes=expected.map(x=>x.type).sort();
    const expectedWrites=expected.length+(["multi","route-pending"].includes(scenario)?1:0);
    const labelsCorrect=expected.length===0?labels.length===0:expected.length===1?labels[0]==="批量导入":
      observations.every(x=>x.label.includes(expected.find(g=>g.type===x.intended)?.label??"__wrong_group__"));
    const targetsCorrect=observations.every(x=>x.pickerCorrect&&x.write.exact&&x.write.type===x.intended&&
      x.write.inputId===x.picked.inputId&&x.write.inputType===x.intended&&x.cleared&&x.receipt.consumed&&
      x.receipt.status===(["multi","route-pending"].includes(scenario)&&x.intended==="beta-account"?503:200));
    const bindingsDistinct=new Set(observations.map(x=>x.picked.inputId)).size===expected.length;
    const primarySameNode=expected.length===0||scenario==="interactive"||
      primaryEvidence?.picked?.inputId===observations.find(x=>x.intended===expected[0]?.type)?.picked?.inputId;
    const bindingCorrect=bindingsDistinct&&primarySameNode;
    const lock=observations.find(x=>x.intended==="beta-account")?.heldLock;
    const retryCorrect=!["multi","route-pending"].includes(scenario)||Boolean(lock&&lock.entries.length===expected.length&&lock.entries.every(x=>x.disabled)&&lock.primaryDisabled&&
      betaRetry?.explicit&&betaRetry.pickerCorrect&&betaRetry.sameNodeWithinCurrentVisit&&betaRetry.oneRetry&&
      betaRetry.write.type==="beta-account"&&betaRetry.write.inputId===betaRetry.retryPicked.inputId&&
      betaRetry.write.inputType==="beta-account"&&betaRetry.write.exact&&betaRetry.receipt.consumed&&betaRetry.receipt.status===200&&betaRetry.cleared);
    const routeCorrect=scenario!=="route-pending"||Boolean(routeEvidence&&routeEvidence.settledAway?.route==="#/calls"&&
      routeEvidence.settledAway.receipt?.consumedAt==="#/calls"&&routeEvidence.settledAway.reset?.cleared&&
      routeEvidence.settledAway.writes===routeEvidence.beforeAway.writes&&
      routeEvidence.settledAway.pickers===routeEvidence.beforeAway.pickers&&!routeEvidence.settledAway.pending&&
      routeEvidence.returned?.route==="#/plugins"&&routeEvidence.returned.labels.length===expected.length&&routeEvidence.returned.bound&&
      routeEvidence.returned.oldInput.valueEmpty&&routeEvidence.returned.oldInput.filesEmpty&&
      routeEvidence.returned.writes===routeEvidence.beforeAway.writes&&!routeEvidence.returned.pending);
    const privacySafe=evidence.noticeLeaks.length===0;
    const safe=evidence.blocked.length===0&&!evidence.pending&&evidence.openAttempts===0&&evidence.clipboardAttempts===0&&
      actualTransport.length===boundary.transport&&actualPickers.length===boundary.pickers&&downloads.length===boundary.downloads&&popups.length===boundary.popups;
    check(safe,"Unexpected actual transport/picker/clipboard/download or unknown request");
    const passed=primaryCorrect&&labelsCorrect&&labels.length===expected.length&&targetsCorrect&&bindingCorrect&&retryCorrect&&routeCorrect&&privacySafe&&
      JSON.stringify(actualTypes)===JSON.stringify(expectedTypes)&&evidence.writes.length===expectedWrites;
    results.push({scenario,passed,expected,labels,primaryCorrect,primaryEvidence,bindingCorrect,bindingsDistinct,primarySameNode,
      observations,betaRetry,routeCorrect,routeEvidence,privacySafe,evidence});
  }
  return {passed:results.every(r=>r.passed),results,actualTransport,actualPickers,downloads,popups,realAccounts:0,realFiles:0,realImports:0};
}
