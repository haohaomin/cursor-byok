// Independent multi-import label collision probe. Only invented browser-memory Files.
// The actual picker and all API/external transport are denied.
async page => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const displayName=v=>String(v).replace(/\s+/g," ").trim();
  const normalize=v=>displayName(v).normalize("NFKC").toLocaleLowerCase("en-US");
  const hasType=(label,type)=>normalize(label).split(/[^a-z0-9_.-]+/).includes(normalize(type));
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
    const b=window.importCollisionBoundary={pickers:[],selected:null,openAttempts:0,clipboardAttempts:0};
    const record=input=>{
      b.selected=input;b.pickers.push({accept:input.accept,multiple:input.multiple,connected:input.isConnected,disabled:input.disabled});
    };
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(){if(this.type==="file"){record(this);return}return click.call(this)};
    const show=HTMLInputElement.prototype.showPicker;
    if(show)HTMLInputElement.prototype.showPicker=function(){if(this.type==="file"){record(this);return}return show.call(this)};
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async readText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")}
    }});
  });
  const results=[];
  for(const scenario of ["single-en","collision-en"]){
    const boundary={transport:actualTransport.length,pickers:actualPickers.length,downloads:downloads.length,popups:popups.length};
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=en-US&importCollision="+scenario+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async scenario=>{
      const f=window.managerFixture,g=f.plugin.resources[0],root="/__byok-api__/api";
      const specs={
        "alpha-account":{label:"Shared group",accept:".json",multiple:true,files:[
          {name:"fixture-alpha-one.json",mime:"application/json",content:'{"fixture":"alpha"}'},
          {name:"fixture-alpha-two.json",mime:"application/json",content:'{"fixture":"alpha-two"}'}]},
        "beta-account":{label:"  Shared   group  ",accept:".txt",multiple:false,files:[
          {name:"fixture-beta.txt",mime:"text/plain",content:"fixture-beta-memory-only"}]},
        "literal-account":{label:"Shared group (alpha-account)",accept:".yaml",multiple:false,files:[
          {name:"fixture-literal.yaml",mime:"text/yaml",content:"fixture: literal"}]}
      };
      const types=scenario==="single-en"?["alpha-account"]:["alpha-account","beta-account","literal-account"];
      f.plugin.providers=[];
      f.plugin.resources=types.map(type=>({
        ...structuredClone(g),type,displayName:{"en-US":specs[type].label,"zh-CN":specs[type].label},
        canExport:false,canRefresh:false,canRemove:false,selection:null,resources:[],actions:[],add:[],
        import:{displayName:{"en-US":"Synthetic import "+type},description:null,accept:[specs[type].accept],multiple:specs[type].multiple}
      }));
      const a=window.importCollisionAudit={specs,expected:types.map(type=>({type,label:specs[type].label,accept:specs[type].accept,multiple:specs[type].multiple})),
        writes:[],receipts:[],blocked:[],reads:[]};
      const prior=window.fetch;
      const payloadFor=type=>specs[type].files.map(x=>({name:x.name,content:x.content}));
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const start=root+"/plugins/fixture.manager/resources/";
        if(u.origin===location.origin&&m==="POST"&&u.pathname.startsWith(start)&&u.pathname.endsWith("/import")){
          const type=u.pathname.slice(start.length,-"/import".length);
          let body;try{body=JSON.parse(String(init?.body??""))}catch{}
          const kind=types.find(k=>JSON.stringify(body)===JSON.stringify(payloadFor(k)));
          if(!types.includes(type)||!kind){a.blocked.push([m,u.pathname,"unknown synthetic target or payload"]);return Promise.resolve(Response.json({message:"Fixture rejects unknown memory payload"},{status:403}))}
          const exact=kind===type;
          a.writes.push({type,payloadKind:kind,exact,files:body.length,route:location.hash});
          if(!exact){a.receipts.push({type,status:422});return Promise.resolve(Response.json({message:"Synthetic wrong stable group"},{status:422}))}
          const target=f.plugin.resources.find(r=>r.type===type&&r.import);
          if(!target)throw Error("Synthetic target unexpectedly unavailable");
          const id="imported-fixture-"+type;
          target.resources=[{id,displayName:"Invented imported marker "+type,enabled:true,description:null,state:{status:"ready"},metrics:[],automations:{},createdAtMs:1}];
          a.receipts.push({type,status:200});
          return Promise.resolve(Response.json({added:1,updated:0,warnings:[],modelSyncError:null}));
        }
        if(u.origin!==location.origin||m!=="GET"){
          a.blocked.push([m,u.pathname]);return Promise.resolve(Response.json({message:"Fixture forbids all unrelated operations"},{status:403}));
        }
        if(u.pathname===root+"/plugins")a.reads.push({groups:f.plugin.resources.map(r=>r.type)});
        return prior(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      location.hash="/plugins";
    },scenario);
    const menu=page.getByRole("button",{name:"More",exact:true});
    await menu.waitFor();
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.importCollisionAudit;
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.manager");
      return s.pluginListRead.status==="ready"&&JSON.stringify(p?.resources.filter(g=>g.import).map(g=>({type:g.type,label:g.displayName["en-US"],accept:g.import.accept.join(","),multiple:g.import.multiple})))===JSON.stringify(a.expected);
    });
    const expected=await page.evaluate(()=>window.importCollisionAudit.expected);
    const primary=page.getByRole("button",{name:/Bulk import/i});
    const getAudit=()=>page.evaluate(()=>{const a=window.importCollisionAudit,b=window.importCollisionBoundary;return {writes:a.writes,receipts:a.receipts,blocked:a.blocked,reads:a.reads,pickers:b.pickers,openAttempts:b.openAttempts,clipboardAttempts:b.clipboardAttempts}});
    const pick=async control=>{
      const before=await page.evaluate(()=>window.importCollisionBoundary.pickers.length);
      await control.click({timeout:2500});
      await page.waitForFunction(n=>window.importCollisionBoundary.pickers.length===n+1,before,{timeout:2500});
      return page.evaluate(()=>window.importCollisionBoundary.pickers.at(-1));
    };
    const typeForPicker=picked=>{
      const matching=expected.filter(x=>x.accept===picked.accept&&x.multiple===picked.multiple);
      return matching.length===1?matching[0].type:null;
    };
    await primary.waitFor();
    const primaryLabel=displayName(await primary.innerText());
    const primaryPick=await pick(primary);
    const primaryType=typeForPicker(primaryPick);
    const primaryCorrect=primaryType===expected[0].type&&primaryPick.connected&&!primaryPick.disabled&&
      (expected.length===1?primaryLabel==="Bulk import":normalize(primaryLabel).includes(normalize(expected[0].label))&&hasType(primaryLabel,expected[0].type));
    check((await getAudit()).writes.length===0,"Picker-only primary action unexpectedly submitted import");
    await menu.click();await page.getByRole("menu").waitFor();
    const entries=(await page.getByRole("menuitem").allTextContents()).map((raw,index)=>({index,label:displayName(raw),normalized:normalize(raw)})).filter(x=>x.normalized.includes("import"));
    const normalizedLabels=entries.map(e=>e.normalized),duplicates=normalizedLabels.filter((x,i)=>normalizedLabels.indexOf(x)<i);
    await page.keyboard.press("Escape");await frames();
    const observations=[];
    for(const entry of entries){
      await menu.click();await page.getByRole("menu").waitFor();
      const control=page.getByRole("menu").getByRole("menuitem").nth(entry.index);
      try{
        await control.waitFor({timeout:2500});
        await page.waitForFunction(({index,label})=>{
          const e=document.querySelectorAll('[role="menu"] [role="menuitem"]')[index];
          return e&&String(e.textContent).replace(/\s+/g," ").trim()===label&&!e.disabled&&e.getAttribute("aria-disabled")!=="true";
        },{index:entry.index,label:entry.label},{timeout:2500});
      }catch(cause){
        if(cause.name!=="TimeoutError")throw cause;
        observations.push({...entry,correct:false,reason:"persistent missing/disabled entry",picked:null,inferredType:null,receipt:null});
        await page.keyboard.press("Escape");await frames();continue;
      }
      // Identify the selected group by its unique actual picker attrs, not by
      // an ambiguous display-name substring. Check the real POST target independently.
      const picked=await pick(control),type=typeForPicker(picked);
      if(!type||!picked.connected||picked.disabled){
        observations.push({...entry,correct:false,reason:"unrecognized selected picker",picked,inferredType:type,receipt:null});continue;
      }
      const expectedGroup=expected.find(g=>g.type===type);
      const labelCorrect=expected.length===1?entry.label==="Bulk import":
        normalize(entry.label).includes(normalize(expectedGroup.label))&&hasType(entry.label,type);
      const before=(await getAudit()).writes.length;
      await page.evaluate(type=>{
        const a=window.importCollisionAudit,input=window.importCollisionBoundary.selected;
        if(!input||!input.isConnected||input.disabled)throw Error("Missing enabled selected synthetic input");
        const dt=new DataTransfer();
        for(const f of a.specs[type].files)dt.items.add(new File([f.content],f.name,{type:f.mime}));
        input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));
      },type);
      await page.waitForFunction(n=>window.importCollisionAudit.receipts.length>=n+1,before,{timeout:2500});
      const returned=await page.evaluate(n=>{const a=window.importCollisionAudit;return {writes:a.writes.slice(n),receipts:a.receipts.slice(n)}},before);
      const receipt=returned.receipts[0],write=returned.writes[0];
      if(receipt.status===200){
        await page.waitForFunction(type=>Boolean(window.managerFixture.plugin.resources.find(g=>g.type===type)?.resources.some(r=>r.id==="imported-fixture-"+type)),receipt.type);
        await page.getByRole("status").filter({hasText:"Import finished: 1 added, 0 updated"}).first().waitFor();
        await page.waitForFunction(async type=>{
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");const s=appStore.getSnapshot();
          return s.pluginListRead.status==="ready"&&s.plugins.find(p=>p.id==="fixture.manager")?.resources.find(g=>g.type===type)?.resources.some(r=>r.id==="imported-fixture-"+type);
        },receipt.type);
      }else if(receipt.status===422)await page.getByRole("status").filter({hasText:"Synthetic wrong stable group"}).waitFor();
      await frames();await frames();
      const cleared=await page.evaluate(()=>{const i=window.importCollisionBoundary.selected;return Boolean(i&&i.value===""&&i.files.length===0)});
      const correct=labelCorrect&&returned.writes.length===1&&returned.receipts.length===1&&write?.type===type&&write.payloadKind===type&&write.exact&&receipt.status===200&&cleared;
      observations.push({...entry,picked,inferredType:type,labelCorrect,receipt,write,cleared,correct});
    }
    await frames();await frames();
    const evidence=await getAudit();
    const targetTypes=observations.filter(x=>x.receipt).map(x=>x.receipt.type).sort(),expectedTypes=expected.map(x=>x.type).sort();
    const safe=evidence.blocked.length===0&&evidence.openAttempts===0&&evidence.clipboardAttempts===0&&
      actualTransport.length===boundary.transport&&actualPickers.length===boundary.pickers&&downloads.length===boundary.downloads&&popups.length===boundary.popups;
    check(safe,"Actual transport/picker/clipboard/download or unexpected mock operation");
    const passed=primaryCorrect&&duplicates.length===0&&entries.length===expected.length&&observations.length===entries.length&&observations.every(x=>x.correct)&&
      JSON.stringify(targetTypes)===JSON.stringify(expectedTypes)&&evidence.writes.length===expected.length;
    results.push({scenario,passed,expected,primaryLabel,primaryPick,primaryType,primaryCorrect,entries,duplicates,observations,evidence});
  }
  return {passed:results.every(r=>r.passed),results,actualTransport,actualPickers,downloads,popups,realAccounts:0,realFiles:0,realImports:0};
}
