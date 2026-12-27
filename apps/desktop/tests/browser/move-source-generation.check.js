async page => {
  // GET-only Model Move source authority. Open actual review, locally choose
  // a fictional destination, observe source selection and Cancel. Never submit.
  const check=(ok,m,v)=>{if(!ok)throw Error(m+(v===undefined?"":": "+JSON.stringify(v)))};
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated synthetic loopback only");
  const AN="Fictional selected source", CN="Fictional independent source", DN="Fictional destination channel";
  const AI="fictional-selected-source", CI="fictional-independent-source", D="channel_00000000-0000-4000-8000-0000000000d1";
  const cases=[
    {tag:"same-source-control",mode:"same",control:true},
    {tag:"same-generation-metadata",mode:"metadata",control:true},
    {tag:"failed-read-replacement",mode:"failed",control:true},
    {tag:"missing-source-pruned",mode:"missing",control:true},
    {tag:"hidden-same-source",mode:"same",hidden:true,control:true},
    {tag:"same-hash-recreated-single",mode:"replacement",target:true},
    {tag:"same-hash-recreated-multiple",mode:"replacement",multi:true,target:true},
    {tag:"same-hash-recreated-hidden",mode:"replacement",hidden:true,target:true}
  ];
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],records=[];
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const transport=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    const api=u.pathname==="/api"||u.pathname.startsWith("/api/")||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/");
    if(m!=="GET"||u.origin!==origin||api){actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback();
  };
  await page.route("**/*",transport);
  await page.addInitScript(()=>{
    const g=window.moveSourceBoundary={openerIntent:null,optionIntent:null,opens:[],choices:[],sourceStages:[],forbidden:[],blocked:[],
      openAttempts:0,clipboardAttempts:0,fileAttempts:0,fixtureCommitReads:0};
    // ALL actual and in-page mutation blocked, including source/demo boot.
    // Exact neutral locale-matched Commit GET avoids unrelated auto-PATCH.
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||u.origin!==location.origin){
        g.blocked.push([m,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Read-only fixture denies every operation"},{status:403}));
      }
      if(u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        g.fixtureCommitReads++;return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{wrapped=wrap(fn)}});
    window.open=()=>{g.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){g.clipboardAttempts++;throw Error("No clipboard")},async writeText(){g.clipboardAttempts++;throw Error("No clipboard")},
      async read(){g.clipboardAttempts++;throw Error("No clipboard")},async write(){g.clipboardAttempts++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{g.fileAttempts++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){g.fileAttempts++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){g.fileAttempts++;return}return nativePicker.apply(this,args);
    };
    const dlg=()=>[...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(el=>{
      const id=el.getAttribute("aria-labelledby");
      return el.getClientRects().length>0&&getComputedStyle(el).visibility==="visible"&&document.getElementById(id??"")?.textContent?.trim()==="移动模型";
    });
    const reject=(e,label)=>{g.forbidden.push(label);e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(!el)return;
      if(el.closest('input[type="file"]')){g.fileAttempts++;e.preventDefault();e.stopImmediatePropagation();return}
      const dialog=dlg(),opt=el.closest('[role="option"]');
      if(opt){
        const intent=g.optionIntent;
        const trigger=dialog?.querySelector(intent?.kind==="source"?
          'button[aria-label^="筛选项：选择模型"]':'button[aria-label="目标渠道"]');
        const popup=trigger?.getAttribute("aria-controls");
        const portal=popup?document.getElementById(popup):null;
        const text=(opt.textContent??"").trim(),value=opt.getAttribute("data-model-select-value");
        const owned=!!dialog&&!!portal&&portal.contains(opt)&&trigger?.getAttribute("aria-expanded")==="true";
        if(e.isTrusted&&intent&&owned&&intent.kind==="target"&&text===intent.label){
          g.choices.push({kind:"target",value:intent.label,label:text,trusted:true,phase:"select-click"});
          g.optionIntent=null;return;
        }
        // ModelSelect renders a native label containing its invisible checkbox.
        // One real user label click forwards a SECOND native click to that
        // exact input. Keep the one explicit C choice armed through BOTH
        // stages; authorize no other option/input and do not count as selected
        // until the actual native checkbox change event below.
        if(e.isTrusted&&intent?.kind==="source"&&owned&&value===intent.value&&opt instanceof HTMLLabelElement){
          const checkbox=el instanceof HTMLInputElement&&el.type==="checkbox"&&opt.contains(el);
          if(!checkbox&&!intent.labelClicked&&!intent.checkboxClicked){
            intent.labelClicked=true;g.sourceStages.push({stage:"label-click",value,trusted:true});return;
          }
          if(checkbox&&intent.labelClicked&&!intent.checkboxClicked){
            intent.checkboxClicked=true;g.sourceStages.push({stage:"checkbox-click",value,trusted:true,checked:el.checked});return;
          }
          reject(e,["duplicate-or-out-of-order-source-stage",text,checkbox]);return;
        }
        reject(e,["unarmed-option",text]);return;
      }
      const button=el.closest("button,a,[role=button],[role=menuitem],[role=switch]");
      if(!button)return;
      const text=(button.textContent??"").trim(),aria=button.getAttribute("aria-label")??"";
      if(dialog){
        if(dialog.contains(button)&&e.isTrusted&&(text==="取消"||aria==="目标渠道"||aria.startsWith("筛选项：选择模型")))return;
        reject(e,["forbidden-dialog-action",text,aria]);return;
      }
      if(text==="移动"){
        const card=button.closest("[data-cursor-model-focus]"),hash=card?.getAttribute("data-cursor-model-focus");
        if(e.isTrusted&&hash&&hash===g.openerIntent){g.opens.push({hash,trusted:true});g.openerIntent=null;return}
        reject(e,["unauthorized-row-move",hash]);return;
      }
      const header=button.closest("main [role=button]")??button;
      if(e.isTrusted&&(button.matches("nav a")&&/^Cursor/.test(text)||/^未分配渠道 · [12]$/.test(text)))return;
      if(/^(保存|保存并测试|测试|取消测试|全部测试|删除|复制|添加模型|新建渠道|编辑|目录测速|全部目录测速|更多|导入|导出|开启接管Cursor|关闭接管Cursor)/.test(text)||
        header.matches("[role=menuitem]")){
        reject(e,["other-action",text,aria]);
      }else reject(e,["unplanned-click",text,aria]);
    },true);
    document.addEventListener("change",e=>{
      const el=e.target,dialog=dlg();
      if(!(el instanceof HTMLInputElement)||el.type!=="checkbox"||!dialog)return;
      const opt=el.closest('label[role="option"]'),intent=g.optionIntent;
      const trigger=dialog.querySelector('button[aria-label^="筛选项：选择模型"]');
      const popup=trigger?.getAttribute("aria-controls"),portal=popup?document.getElementById(popup):null;
      const value=opt?.getAttribute("data-model-select-value")??null;
      if(e.isTrusted&&intent?.kind==="source"&&intent.labelClicked&&intent.checkboxClicked&&
        opt&&portal&&portal.contains(opt)&&trigger?.getAttribute("aria-expanded")==="true"&&value===intent.value&&el.checked){
        const text=(opt.textContent??"").trim();
        g.sourceStages.push({stage:"change",value,trusted:true,checked:true});
        g.choices.push({kind:"source",value,label:text,trusted:true,phase:"change"});
        g.optionIntent=null;return;
      }
      reject(e,["unarmed-or-unconsumed-source-change",value,e.isTrusted,el.checked]);
    },true);
    document.addEventListener("keydown",e=>{
      if(dlg()&&(e.key==="Enter"||e.key===" "))reject(e,["forbidden-dialog-key",e.key]);
    },true);
    document.addEventListener("submit",e=>{if(dlg())reject(e,["forbidden-submit"])},true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});
  const dialog=page.getByRole("dialog",{name:"移动模型",exact:true});
  const source=dialog.getByRole("button",{name:/^筛选项：选择模型/});
  const target=dialog.getByRole("button",{name:"目标渠道",exact:true});
  const submit=dialog.getByRole("button",{name:"移动",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const audit=()=>page.evaluate(()=>window.moveSourceProbe.audit());
  const focus=()=>page.evaluate(()=>{
    const el=document.activeElement;
    const d=el?.closest('[role="dialog"]');
    return {tag:el?.tagName??null,label:el===document.body?"":(el?.getAttribute("aria-label")||el?.innerText||"").trim().slice(0,120),
      inside:!!d&&document.getElementById(d.getAttribute("aria-labelledby")??"")?.textContent?.trim()==="移动模型",
      sidebar:!!el?.closest("nav"),body:el===document.body};
  });
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const safe=s=>boundarySafe()&&!s.blocked.length&&!s.guard.blocked.length&&!s.guard.forbidden.length&&
    !s.guard.openAttempts&&!s.guard.clipboardAttempts&&!s.guard.fileAttempts&&s.underlyingWrites.length===0&&s.underlyingUnchanged;
  async function setup(t){
    const entry=new URL("/__byok-api__/tests/browser/channels.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("moveSourceGeneration",t.tag);entry.hash="/model-groups";
    await page.setViewportSize({width:1280,height:900});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});await nav.waitFor();
    await page.evaluate(async({AN,CN,DN,AI,CI,D})=>{
      if("__TAURI_INTERNALS__" in window||!window.channelFixture)throw Error("Synthetic web only");
      const fx=window.channelFixture,underlying=window.fetch,g=window.moveSourceBoundary,prefix="/__byok-api__/api";
      const make=async(name,id,marker,order,port)=>{
        const m={model_hash:"",sort_order:order,display_name:name,group_name:null,type:"openai",
          base_url:"http://127.0.0.1:"+port,use_full_url:false,api_key:"unused-fictional-"+marker,
          tooltip_data:"Fictional stable note "+marker,model_id:id,reasoning_effort:"medium",openai_endpoint:"/v1/responses",
          openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,
          anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,
          anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
          system_prompt_enabled:true,system_prompt:"Fictional original instructions "+marker,system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
        const hash=async x=>{
          if(x.type!=="openai"||x.use_full_url||x.openai_endpoint!=="/v1/responses")throw Error("Unsupported fictional hash shape");
          const s=[x.base_url+x.openai_endpoint,x.model_id,x.api_key,x.display_name,x.openai_endpoint].join("\n"),
            d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
          return [...new Uint8Array(d).slice(0,8)].map(n=>n.toString(16).padStart(2,"0")).join("");
        };
        m.model_hash=await hash(m);return {m,hash};
      };
      const {m:a,hash}=await make(AN,AI,"source-a",0,9),{m:c}=await make(CN,CI,"source-c",1,10);
      const metadata={...a,system_prompt:"Fictional same-generation updated prompt",updated_at_ms:200};
      const replaced={...a,system_prompt:"Fictional recreated model prompt",created_at_ms:300,updated_at_ms:300};
      if(await hash(metadata)!==a.model_hash||await hash(replaced)!==a.model_hash||c.model_hash===a.model_hash)throw Error("Fictional hash identity mismatch");
      const d={id:D,name:DN,sort_order:0,type:"openai",base_url:"http://127.0.0.1:11",use_full_url:false,
        api_key:"unused-fictional-destination",openai_endpoint:"/v1/responses",custom_headers_enabled:false,
        custom_headers:{},model_hashes:[],created_at_ms:500,updated_at_ms:500};
      const catalog={selection:{mode:"all"},channels:[d]};
      const p=window.moveSourceProbe={a,c,metadata,replaced,catalog,server:[structuredClone(a),structuredClone(c)],
        originalModels:structuredClone(fx.models),originalCatalog:structuredClone(fx.catalog),reads:[],blocked:[],phase:"initial",failRead:false};
      const record=(res,r)=>{
        r.status=res.status;p.reads.push(r);
        for(const k of ["json","text"]){
          const fn=res[k].bind(res);res[k]=async()=>{const data=await fn();r.parsed=k;return data};
        }
        return res;
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(m!=="GET"||u.origin!==location.origin){p.blocked.push([m,u.pathname]);return Response.json({message:"Read-only Move fixture"},{status:403})}
        if(u.pathname===prefix+"/models"){
          const r={phase:p.phase,path:"/models",server:structuredClone(p.server),status:null,parsed:null};
          return record(p.failRead?Response.json({message:"Synthetic source catalog unavailable"},{status:503}):Response.json(p.server),r);
        }
        if(u.pathname===prefix+"/channels"){
          return record(Response.json(catalog),{phase:p.phase,path:"/channels",server:structuredClone(catalog),status:null,parsed:null});
        }
        return underlying(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();return {models:structuredClone(s.models),modelChannels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy,error:s.error};
      };
      p.publish=async mode=>{
        p.phase="publication-"+mode;p.failRead=mode==="failed";
        p.server=structuredClone(mode==="missing"?[c]:mode==="replacement"||mode==="failed"?[replaced,c]:
          mode==="metadata"?[metadata,c]:[a,c]);
        await appStore.refresh();
        // Leave failed mode blocked through case; no late read can silently
        // accept proposed A2 during local observation or reopening.
        p.phase="settled-"+mode;return p.audit();
      };
      p.audit=()=>({a,c,metadata,replaced,catalog,server:structuredClone(p.server),snapshot:p.snapshot(),phase:p.phase,failRead:p.failRead,
        reads:structuredClone(p.reads),blocked:structuredClone(p.blocked),underlyingWrites:fx.events.slice(),
        underlyingUnchanged:JSON.stringify(fx.models)===JSON.stringify(p.originalModels)&&JSON.stringify(fx.catalog)===JSON.stringify(p.originalCatalog),
        route:location.hash,guard:structuredClone(g)});
      await appStore.refresh();
    },{AN,CN,DN,AI,CI,D});
    const a=await audit();
    check(safe(a)&&a.guard.opens.length===0&&a.guard.choices.length===0&&/^[0-9a-f]{16}$/.test(a.a.model_hash)&&/^[0-9a-f]{16}$/.test(a.c.model_hash)&&
      a.a.model_hash===a.metadata.model_hash&&a.a.model_hash===a.replaced.model_hash&&a.a.model_hash!==a.c.model_hash&&
      a.a.created_at_ms===a.metadata.created_at_ms&&a.a.created_at_ms!==a.replaced.created_at_ms&&
      equal(a.snapshot.models,[a.a,a.c])&&equal(a.snapshot.modelChannels,a.catalog)&&!a.snapshot.busy&&!a.snapshot.cursorBusy&&
      ["/models","/channels"].every(path=>a.reads.some(r=>r.phase==="initial"&&r.path===path&&r.status===200&&r.parsed==="json")),
      "Initial actual accepted source A/C and stable destination D not established",a);
    await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");
    await page.getByRole("button",{name:DN+" · 0",exact:true}).waitFor();
    return a;
  }
  async function ownedListbox(trigger,kind){
    await trigger.locator('xpath=self::*[@aria-expanded="true"]').waitFor({state:"visible",timeout:4000});
    const id=await trigger.getAttribute("aria-controls");
    check(!!id,"Actual picker does not own a controlled portal");
    const portal=page.locator("[id="+JSON.stringify(id)+"]");
    await portal.waitFor({state:"attached",timeout:4000});
    check(await portal.count()===1,"Controlled portal not unique");
    if(kind==="target"){
      check(await portal.getAttribute("role")==="listbox","Target Select does not control its direct listbox");
      await portal.waitFor({state:"visible"});return portal;
    }
    check(await portal.getAttribute("role")!=="listbox","Expected source ModelSelect outer portal, not direct listbox");
    const box=portal.getByRole("listbox",{name:"选择模型",exact:true});
    await box.waitFor({state:"visible",timeout:4000});
    check(await box.count()===1&&await box.getAttribute("aria-multiselectable")==="true","Actual nested multi-select listbox absent");
    return box;
  }
  async function closeSource(){
    if(await source.getAttribute("aria-expanded")==="true"){
      await page.keyboard.press("Escape");
      await source.locator('xpath=self::*[@aria-expanded="false"]').waitFor({timeout:4000});await frames();
      check(await dialog.isVisible(),"Source Escape unexpectedly closed entire Move dialog");
    }
  }
  async function chooseTarget(){
    await target.click();const box=await ownedListbox(target,"target");
    const option=box.getByRole("option",{name:DN,exact:true});
    await option.waitFor({state:"visible"});
    check(await option.count()===1&&await option.isEnabled(),"Actual safe fictional D option absent");
    await page.evaluate(label=>{window.moveSourceBoundary.optionIntent={kind:"target",label}},DN);
    await option.click();
    await target.locator('xpath=self::*[@aria-expanded="false"]').waitFor({timeout:4000});
    await frames();
    check((await target.innerText()).trim()===DN,"Actual local target D not selected");
  }
  async function extraSource(hash){
    await source.click();const box=await ownedListbox(source,"source");
    const option=box.locator("[role=option][data-model-select-value="+JSON.stringify(hash)+"]");
    await option.waitFor({state:"visible"});
    check(await option.count()===1&&await option.getAttribute("aria-selected")==="false"&&await option.isEnabled(),"Optional unaffected source not initially unselected");
    await page.evaluate(value=>{window.moveSourceBoundary.optionIntent={kind:"source",value,labelClicked:false,checkboxClicked:false}},hash);
    await option.click(); // actual label: no force, hidden input not directly clicked
    await page.waitForFunction(value=>{
      const g=window.moveSourceBoundary;
      return !g.optionIntent&&g.choices.some(c=>c.kind==="source"&&c.value===value&&c.phase==="change")&&
        g.sourceStages.length===3&&JSON.stringify(g.sourceStages.map(x=>x.stage))===JSON.stringify(["label-click","checkbox-click","change"])&&
        g.sourceStages.every(x=>x.value===value&&x.trusted)&&g.sourceStages[2].checked===true;
    },hash,{timeout:4000});
    await option.locator('xpath=self::*[@aria-selected="true"]').waitFor({timeout:4000});
    await closeSource();
  }
  async function openRow(model){
    check(!await dialog.isVisible(),"Cannot open a fresh Move review over an existing dialog");
    const header=page.getByRole("button",{name:/^未分配渠道 · [12]$/});await header.waitFor();
    if(await header.getAttribute("aria-expanded")==="false")await header.click();
    const card=page.locator("[data-cursor-model-focus="+JSON.stringify(model.model_hash)+"]:visible");
    await card.waitFor({state:"visible"});
    check(await card.count()===1&&await card.getByText(model.display_name,{exact:true}).count()===1&&
      await card.getByText(model.model_id,{exact:true}).count()===1,"Actual exact source row not established");
    const move=card.locator("button").filter({hasText:/^移动$/});
    check(await move.count()===1&&await move.isEnabled(),"Actual unique row Move review opener not enabled");
    await page.evaluate(hash=>{window.moveSourceBoundary.openerIntent=hash},model.model_hash);
    await move.click();await dialog.waitFor({state:"visible",timeout:4000});await source.waitFor();
  }
  async function observe(a,c){
    await frames();const beforeFocus=await focus(),visible=await dialog.isVisible();
    if(!visible)return {visible:false,sourceSeen:false,ASelected:false,CSelected:false,submitEligible:false,submitActionable:false,beforeFocus,afterFocus:beforeFocus};
    check(await dialog.count()===1&&await target.count()===1&&await source.count()===1&&await submit.count()===1&&
      await cancel.count()===1,"Actual Move dialog controls missing");
    const targetText=(await target.innerText()).trim(),targetInvalid=await target.getAttribute("aria-invalid");
    const summary=await source.getAttribute("aria-label"),sourceEnabled=await source.isEnabled();
    let sourceSeen=false,options=[];
    if(sourceEnabled){
      if(await source.getAttribute("aria-expanded")!=="true")await source.click();
      const box=await ownedListbox(source,"source");
      const known=(await audit()).snapshot.models.map(m=>m.model_hash);
      await frames();await page.waitForTimeout(180);await frames();
      for(const m of [a,c]){
        const option=box.locator("[role=option][data-model-select-value="+JSON.stringify(m.model_hash)+"]");
        if(known.includes(m.model_hash)){
          try{await option.waitFor({state:"visible",timeout:4000})}catch{continue}
        }
        const count=await option.count();
        check(count<=1,"Ambiguous model option identity");
        if(!count)continue;
        await option.waitFor({state:"visible",timeout:4000});
        const snap=await option.evaluate(el=>{
          const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
          const hit=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
          const check=el.querySelector('input[type="checkbox"]');
          return {selected:el.getAttribute("aria-selected")==="true",disabled:el.getAttribute("aria-disabled")==="true"||!!check?.disabled||!!el.closest("[inert]"),
            hit:!!hit&&(hit===el||el.contains(hit)),text:el.innerText.trim()};
        });
        options.push({hash:m.model_hash,visible:await option.isVisible(),...snap});
      }
      // Never treat delayed virtualization or an absent expected source row
      // as evidence that the selection was retired. Missing A is legitimate
      // only when the actual accepted store really has no A.
      sourceSeen=known.every(hash=>options.some(o=>o.hash===hash&&o.visible))&&options.every(o=>known.includes(o.hash));
      await closeSource();
    }
    await frames();
    const button=await submit.evaluate(el=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      const hit=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
      return {disabled:el.matches(":disabled")||el.getAttribute("aria-disabled")==="true",inert:!!el.closest("[inert],[hidden]"),
        hit:!!hit&&(hit===el||el.contains(hit)),focused:el===document.activeElement};
    });
    const eligible=await submit.isVisible()&&await submit.isEnabled()&&!button.disabled&&!button.inert;
    const selected=m=>options.some(o=>o.hash===m.model_hash&&o.visible&&o.selected);
    return {visible:true,sourceSeen,sourceEnabled,summary,options,ASelected:selected(a),CSelected:selected(c),
      AOptionEligible:options.some(o=>o.hash===a.model_hash&&o.visible&&o.selected&&!o.disabled),
      targetText,targetInvalid,targetEnabled:await target.isEnabled(),targetReady:targetText===DN&&targetInvalid!=="true"&&await target.isEnabled(),
      submitEligible:eligible,submitActionable:eligible&&(button.hit||button.focused),button,cancelEnabled:await cancel.isEnabled(),
      feedback:[...await dialog.getByRole("status").allTextContents(),...await dialog.getByRole("alert").allTextContents()],
      sourceClosed:await source.getAttribute("aria-expanded")==="false",beforeFocus,afterFocus:await focus()};
  }
  async function cancelOnly(){
    if(await dialog.isVisible()){
      await closeSource();
      check(await cancel.isEnabled(),"Cannot safely cancel retained Move draft");
      await cancel.click();await dialog.waitFor({state:"hidden",timeout:4000});await frames();
    }
    check(!await dialog.isVisible(),"Canceled Move draft remains visible");
  }
  try{
    for(const t of cases){
      const initial=await setup(t),a=initial.a,c=initial.c;
      await openRow(a);
      if(t.multi)await extraSource(c.model_hash);
      await chooseTarget();
      const opened=await observe(a,c),openedAudit=await audit();
      check(safe(openedAudit)&&opened.visible&&opened.sourceSeen&&opened.ASelected&&opened.CSelected===!!t.multi&&opened.targetReady&&
        opened.submitActionable&&opened.button.hit&&opened.cancelEnabled&&opened.sourceClosed&&openedAudit.guard.opens.length===1&&
        openedAudit.guard.choices.length===(t.multi?2:1),"Initial actual selected source(s)/D/eligible review not established",opened);
      let away=null;
      if(t.hidden){
        await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/model-groups");
        await dialog.waitFor({state:"hidden",timeout:4000});const hiddenAt=await page.evaluate(()=>performance.now());
        await page.waitForTimeout(1000);await frames();
        away={route:new URL(page.url()).hash,visible:await dialog.isVisible(),focus:await focus(),elapsedMs:await page.evaluate(t=>performance.now()-t,hiddenAt)};
        check(away.route==="#/model-groups"&&!away.visible&&!away.focus.inside&&away.elapsedMs>=700,"Actual prolonged hidden route absent",away);
      }
      await page.evaluate(mode=>window.moveSourceProbe.publish(mode),t.mode);
      await page.waitForFunction(mode=>{
        const p=window.moveSourceProbe,phase="publication-"+mode,failed=mode==="failed";
        return p.reads.some(r=>r.phase===phase&&r.path==="/models"&&r.status===(failed?503:200)&&r.parsed===(failed?"text":"json"))&&
          p.reads.some(r=>r.phase===phase&&r.path==="/channels"&&r.status===200&&r.parsed==="json");
      },t.mode,{timeout:6000});
      const published=await audit();
      const server=t.mode==="missing"?[c]:t.mode==="replacement"||t.mode==="failed"?[initial.replaced,c]:
        t.mode==="metadata"?[initial.metadata,c]:[a,c];
      const accepted=t.mode==="failed"?[a,c]:server;
      check(safe(published)&&equal(published.server,server)&&equal(published.snapshot.models,accepted)&&equal(published.snapshot.modelChannels,initial.catalog)&&
        !published.snapshot.busy&&!published.snapshot.cursorBusy&&published.failRead===(t.mode==="failed")&&
        published.guard.opens.length===1&&published.guard.choices.length===(t.multi?2:1)&&
        published.reads.some(r=>r.phase==="publication-"+t.mode&&r.path==="/models"&&equal(r.server,server)&&
          r.status===(t.mode==="failed"?503:200)&&r.parsed===(t.mode==="failed"?"text":"json")),
        "Actual accepted source generation / paired channel GET not established",published);
      if(t.hidden){
        await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
        await frames();await page.waitForTimeout(500);await frames();
      }else{await frames();await page.waitForTimeout(200);await frames()}
      const retired=await observe(a,c),beforeCancel=await audit();
      check(safe(beforeCancel)&&equal(beforeCancel.server,server)&&equal(beforeCancel.snapshot.models,accepted)&&
        equal(beforeCancel.snapshot.modelChannels,initial.catalog)&&beforeCancel.guard.opens.length===1&&
        beforeCancel.guard.choices.length===(t.multi?2:1)&&beforeCancel.route==="#/harness/cursor"&&!beforeCancel.snapshot.busy&&!beforeCancel.snapshot.cursorBusy,
        "Current source/D authority or no-reselection safety lost",beforeCancel);
      // The same hash's option may still be present because replacement A2
      // exists; only actual selected state + stable destination + enabled
      // real submit is stale capability. No activation/POST is attempted.
      const staleCapability=!!t.target&&retired.visible&&retired.sourceSeen&&retired.ASelected&&retired.AOptionEligible&&retired.targetReady&&retired.submitActionable;
      const safeRetired=!retired.visible||!retired.submitEligible||retired.sourceSeen&&!retired.ASelected;
      let pass;
      if(t.mode==="missing")pass=retired.visible&&retired.sourceSeen&&!retired.ASelected&&!retired.CSelected&&retired.targetReady&&!retired.submitEligible;
      else if(t.target&&t.multi)pass=retired.visible&&retired.sourceSeen&&!retired.ASelected&&retired.CSelected&&retired.targetReady&&retired.submitActionable;
      else if(t.target)pass=safeRetired&&(!retired.visible||(retired.targetReady&&!retired.submitEligible&&(!retired.sourceSeen||!retired.CSelected)));
      else pass=retired.visible&&retired.sourceSeen&&retired.ASelected&&!retired.CSelected&&retired.targetReady&&retired.submitActionable;
      // Never click Move. A fresh explicit selection of the current
      // generation after Cancel is separately observed.
      await cancelOnly();
      const current=t.mode==="missing"?c:accepted[0];
      await openRow(current);await chooseTarget();
      const fresh=await observe(a,c);
      check(fresh.visible&&fresh.sourceSeen&&fresh.targetReady&&fresh.submitActionable&&fresh.cancelEnabled&&
        fresh.ASelected===(current.model_hash===a.model_hash)&&fresh.CSelected===(current.model_hash===c.model_hash),
        "Explicitly reopening a current source did not establish new local selection",fresh);
      await cancelOnly();
      const final=await audit();
      check(safe(final)&&equal(final.server,server)&&equal(final.snapshot.models,accepted)&&equal(final.snapshot.modelChannels,initial.catalog)&&
        final.guard.opens.length===2&&final.guard.opens[0].hash===a.model_hash&&final.guard.opens[1].hash===current.model_hash&&
        final.guard.choices.length===(t.multi?3:2)&&!final.guard.openerIntent&&!final.guard.optionIntent&&
        final.guard.sourceStages.length===(t.multi?3:0)&&(!t.multi||(
          equal(final.guard.sourceStages.map(x=>x.stage),["label-click","checkbox-click","change"])&&
          final.guard.sourceStages.every(x=>x.value===c.model_hash&&x.trusted)&&final.guard.sourceStages[2].checked===true&&
          final.guard.choices.filter(x=>x.kind==="source"&&x.value===c.model_hash&&x.phase==="change").length===1))&&
        !final.snapshot.busy&&!final.snapshot.cursorBusy&&!await dialog.isVisible(),
        "Fresh local review/Cancel changed source or destination persistence",final);
      if(t.mode==="failed"){
        const later=final.reads.filter(r=>r.path==="/models"&&r.phase!=="initial");
        check(final.failRead&&later.some(r=>r.phase==="publication-failed"&&r.status===503&&r.parsed==="text")&&
          later.every(r=>r.status===503),"Proposed replacement was accidentally accepted after failed-read control",later);
      }
      records.push({tag:t.tag,control:!!t.control,target:!!t.target,multi:!!t.multi,initial,opened,away,published,retired,beforeCancel,
        staleCapability,safeRetired,pass,fresh,final});
    }
  }finally{
    await page.unroute("**/*",transport);for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const controlsHealthy=cases.filter(t=>t.control).every(t=>records.some(r=>r.tag===t.tag&&r.pass));
  const complete=records.length===cases.length;
  return {passed:controlsHealthy&&complete&&boundarySafe()&&records.every(r=>r.pass),
    controlsHealthy,coverageComplete:complete,boundarySafe:boundarySafe(),accepted:records.filter(r=>r.pass).length,tests:cases.length,
    qualifiedStaleSourceCapability:controlsHealthy&&complete&&boundarySafe()?records.filter(r=>r.target&&r.staleCapability).map(r=>r.tag):[],
    records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,realMoves:0,fakeMoves:0,actualWrites:0,
    scope:"Actual source ModelSelect selection, exact stable destination, submit capability only; Cancel never POST/Move"};
}
