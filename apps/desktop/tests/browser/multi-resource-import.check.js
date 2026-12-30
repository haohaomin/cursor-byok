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
    const b=window.multiImportBoundary={pickers:[],selected:null,openAttempts:0,clipboardAttempts:0};
    const click=HTMLInputElement.prototype.click;
    const record=input=>{
      b.selected=input;
      b.pickers.push({accept:input.accept,multiple:input.multiple,connected:input.isConnected,disabled:input.disabled});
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
  for(const scenario of ["single","multi","reverse","interactive","one-after-exclusions","none"]){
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
      const groups=scenario==="single"?[A]:scenario==="multi"||scenario==="interactive"?[A,C,B]:
        scenario==="reverse"?[B,C,A]:scenario==="one-after-exclusions"?[C,B]:[C];
      f.plugin.resources=groups;f.plugin.providers=[];
      const a=window.multiImportAudit={scenario,specs,eligible:groups.filter(g=>g.import).map(g=>({type:g.type,label:g.displayName["zh-CN"],accept:g.import.accept.join(","),multiple:g.import.multiple})),
        reads:[],writes:[],receipts:[],blocked:[],pending:null,betaAttempts:0};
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
          a.writes.push({type,exact,files:Array.isArray(body)?body.length:0,payloadKind:Object.keys(specs).find(k=>JSON.stringify(body)===JSON.stringify(specs[k].files.map(x=>({name:x.name,content:x.content})))),route:location.hash});
          if(!exact){a.receipts.push({type,status:422});return Response.json({message:"Synthetic wrong group payload"},{status:422})}
          const target=f.plugin.resources.find(g=>g.type===type&&g.import);
          if(!target){a.receipts.push({type,status:404});return Response.json({message:"Synthetic unavailable group"},{status:404})}
          if(type==="beta-account"&&scenario==="multi"&&++a.betaAttempts===1){
            await new Promise(resolve=>{a.pending=()=>{a.pending=null;resolve()}});
            a.receipts.push({type,status:503});
            return Response.json({message:"Synthetic Beta import failed"},{status:503});
          }
          const id="fixture-imported-"+type;
          if(!target.resources.some(r=>r.id===id))target.resources.push({id,displayName:"Invented imported row "+type,enabled:true,description:null,state:{status:"ready"},metrics:[],automations:{},createdAtMs:1});
          a.receipts.push({type,status:200});
          return Response.json({added:1,updated:0,warnings:[],modelSyncError:null});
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
    const before=()=>page.evaluate(()=>{const a=window.multiImportAudit,b=window.multiImportBoundary;return {writes:a.writes,receipts:a.receipts,blocked:a.blocked,pickers:b.pickers,openAttempts:b.openAttempts,clipboardAttempts:b.clipboardAttempts,pending:a.pending!==null}});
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
    const emit=async(type,n)=>{
      await page.evaluate(type=>{
        const a=window.multiImportAudit,b=window.multiImportBoundary,input=b.selected;
        if(!input||!input.isConnected||input.disabled)throw Error("No actual enabled selected synthetic input");
        const dt=new DataTransfer();
        for(const f of a.specs[type].files)dt.items.add(new File([f.content],f.name,{type:f.mime}));
        input.files=dt.files;
        input.dispatchEvent(new Event("change",{bubbles:true}));
      },type);
      await page.waitForFunction(n=>window.multiImportAudit.writes.length===n,n);
    };
    const inputCleared=()=>page.evaluate(()=>{const input=window.multiImportBoundary.selected;return Boolean(input&&input.value===""&&input.files.length===0)});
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
    let betaRetry=null,writeCount=0;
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
      await emit(intended.type,++writeCount);
      let heldLock=null;
      const held=await page.evaluate(()=>typeof window.multiImportAudit.pending==="function");
      if(held){
        await page.waitForFunction(()=>typeof window.multiImportAudit.pending==="function");
        await menu.click();await page.getByRole("menu").waitFor();
        const lock=await page.getByRole("menuitem").evaluateAll(nodes=>nodes.filter(e=>e.textContent.includes("导入")).map(e=>({label:e.textContent.trim(),disabled:e.disabled})));
        const primaryLock=page.getByRole("button",{name:/正在导入|批量导入/});
        heldLock={entries:lock,primaryDisabled:await primaryLock.count()===1&&await primaryLock.isDisabled(),writes:(await before()).writes.length};
        await page.keyboard.press("Escape");await frames();
        await page.evaluate(()=>window.multiImportAudit.pending());
      }
      await page.waitForFunction(n=>window.multiImportAudit.receipts.length===n,writeCount);
      const first=await page.evaluate(()=>window.multiImportAudit.receipts.at(-1));
      if(first.status===503)await page.getByRole("status").filter({hasText:"Synthetic Beta import failed"}).waitFor();
      else if(first.status===200){
        await page.getByRole("status").filter({hasText:"导入完成：新增 1，更新 0"}).first().waitFor();
        await page.waitForFunction(async type=>{
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");const s=appStore.getSnapshot();
          return s.pluginListRead.status==="ready"&&s.plugins.find(p=>p.id==="fixture.manager")?.resources.find(g=>g.type===type)?.resources.some(r=>r.id==="fixture-imported-"+type);
        },first.type);
      }else if(first.status===422)await page.getByRole("status").filter({hasText:"Synthetic wrong group payload"}).waitFor();
      else if(first.status===404)await page.getByRole("status").filter({hasText:"Synthetic unavailable group"}).waitFor();
      await frames();await frames();
      const cleared=await inputCleared(),write=await page.evaluate(()=>window.multiImportAudit.writes.at(-1));
      observations.push({label,intended:intended.type,picked,pickerCorrect,write,receipt:first,cleared,heldLock});
      if(held&&first.status===503){
        const priorWrites=writeCount;
        await menu.click();const retryEntry=page.getByRole("menuitem",{name:label,exact:true});await retryEntry.waitFor();
        const retryPicked=await pick(retryEntry);
        await emit(intended.type,++writeCount);
        await page.waitForFunction(n=>window.multiImportAudit.receipts.length===n,writeCount);
        await page.getByRole("status").filter({hasText:"导入完成：新增 1，更新 0"}).first().waitFor();
        await page.waitForFunction(async()=>{
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");const s=appStore.getSnapshot();
          return s.pluginListRead.status==="ready"&&s.plugins.find(p=>p.id==="fixture.manager")?.resources.find(g=>g.type==="beta-account")?.resources.some(r=>r.id==="fixture-imported-beta-account");
        });
        await frames();await frames();
        const finished=await page.evaluate(()=>{const a=window.multiImportAudit;return {write:a.writes.at(-1),receipt:a.receipts.at(-1),count:a.writes.length}});
        betaRetry={explicit:true,retryPicked,pickerCorrect:checkPicker(retryPicked,intended),
          oneRetry:finished.count===priorWrites+1,write:finished.write,receipt:finished.receipt,cleared:await inputCleared()};
      }
    }
    await frames();await frames();
    const evidence=await before();
    const actualTypes=observations.map(x=>x.write.type).sort(),expectedTypes=expected.map(x=>x.type).sort();
    const expectedWrites=expected.length+(scenario==="multi"?1:0);
    const labelsCorrect=expected.length===0?labels.length===0:expected.length===1?labels[0]==="批量导入":
      observations.every(x=>x.label.includes(expected.find(g=>g.type===x.intended)?.label??"__wrong_group__"));
    const targetsCorrect=observations.every(x=>x.pickerCorrect&&x.write.exact&&x.write.type===x.intended&&x.cleared&&
      x.receipt.status===(scenario==="multi"&&x.intended==="beta-account"?503:200));
    const lock=observations.find(x=>x.intended==="beta-account")?.heldLock;
    const retryCorrect=scenario!=="multi"||Boolean(lock&&lock.entries.length===expected.length&&lock.entries.every(x=>x.disabled)&&lock.primaryDisabled&&
      betaRetry?.explicit&&betaRetry.pickerCorrect&&betaRetry.oneRetry&&betaRetry.write.type==="beta-account"&&betaRetry.write.exact&&betaRetry.receipt.status===200&&betaRetry.cleared);
    const safe=evidence.blocked.length===0&&!evidence.pending&&evidence.openAttempts===0&&evidence.clipboardAttempts===0&&
      actualTransport.length===boundary.transport&&actualPickers.length===boundary.pickers&&downloads.length===boundary.downloads&&popups.length===boundary.popups;
    check(safe,"Unexpected actual transport/picker/clipboard/download or unknown request");
    const passed=primaryCorrect&&labelsCorrect&&labels.length===expected.length&&targetsCorrect&&retryCorrect&&
      JSON.stringify(actualTypes)===JSON.stringify(expectedTypes)&&evidence.writes.length===expectedWrites;
    results.push({scenario,passed,expected,labels,primaryCorrect,primaryEvidence,observations,betaRetry,evidence});
  }
  return {passed:results.every(r=>r.passed),results,actualTransport,actualPickers,downloads,popups,realAccounts:0,realFiles:0,realImports:0};
}
