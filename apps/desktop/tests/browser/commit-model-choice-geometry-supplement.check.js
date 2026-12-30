// Candidate-positive Commit model picker visible leading-qualifier geometry. Strict synthetic GET only.
async page => {
  const boot=new URL(page.url()),origin=boot.origin;
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback source fixture required");
  check(boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="commit-model-choice-geometry-v1"&&
      !("commitStaleFixture" in window)&&!("__TAURI_INTERNALS__" in window)),
    "Actual neutral in-memory bootstrap required before app startup");
  const modes=[
    {id:"long-collision-a-b",collision:true,order:["A","B"],target:true},
    {id:"long-collision-b-a",collision:true,order:["B","A"],target:true},
    {id:"short-distinct-control",collision:false,order:["A","B"],target:false},
  ];
  const apiRoot="/__byok-api__/api";
  const boundary={network:0,pageErrors:0,consoleErrors:0,httpErrors:0,requestFailures:0,popups:0,downloads:0,pickers:0};
  // Record only counts/categories, never raw URLs, keys, AX text, or IDs.
  const guard=route=>{
    const r=route.request(),u=new URL(r.url());
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||!["GET","HEAD"].includes(r.method())||
      /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      boundary.network++;
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const onError=()=>boundary.pageErrors++;
  const onConsole=m=>{if(m.type()==="error")boundary.consoleErrors++};
  const onResponse=r=>{if(r.status()>=400)boundary.httpErrors++};
  const onRequestFailure=()=>boundary.requestFailures++;
  const onPopup=p=>{boundary.popups++;void p.close().catch(()=>{})};
  const onDownload=d=>{boundary.downloads++;void d.cancel().catch(()=>{})};
  const onPicker=()=>boundary.pickers++;
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("requestfailed",onRequestFailure);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  await page.setViewportSize({width:1100,height:900});
  let cdp=null;
  const cases=[];
  const norm=s=>String(s??"").replace(/\s+/g," ").trim();
  const compact=s=>norm(s).replace(/\s/g,"");
  const prefix="筛选项：生成模型，",uniqueLabel="Geo control（geo-c）",directLabel="直连";
  const expectedDistinct={A:"Geo A（geo-a）",B:"Geo B（geo-b）"};
  const longDisplay="Fictional route ".repeat(30).trim();
  const expectedCollision=longDisplay+"（geo-shared）";
  const frames=()=>page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  });
  try{
    await page.addInitScript(({modes,apiRoot,longDisplay})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(c=>c.id===u.searchParams.get("commitChoiceGeometry"));
      if(!mode||u.pathname!=="/__byok-api__/tests/browser/commit-stale-write.html"||
        u.hash!=="#/harness/cursor"||u.searchParams.get("locale")!=="zh-CN"||[...u.searchParams].length!==2||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected synthetic source document");
      const rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set([
        "/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
        "/overview","/llm-calls","/settings/observability","/settings/ports",
        "/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/storage/statistics",
        "/settings/proxy","/settings/tab","/settings/compaction","/settings/cursor-prompts",
        "/settings/commit","/settings/cheaper-explore","/settings/image-generation",
        "/settings/app-api","/settings/external-api"
      ]);
      const a=window.commitChoiceIdentityAudit={mode,longDisplay,bootTime:performance.timeOrigin,bootURL:u.href,seeded:false,ids:null,models:[],forbidden:[],
        denied:0,blocked:0,input:0,submit:0,privileged:0,modelReads:[],commitReads:[],
        keys:[],clicks:[],optionEnters:[],arm:null,seen:new Set(),card:null,trigger:null,
        nav:null,edit:null,cancel:null};
      const forbidden=()=>{a.privileged++;throw Error("Forbidden read-only fixture operation")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
        read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
        if(typeof window[n]==="function")window[n]=forbidden;
      const block=(e)=>{a.blocked++;e.preventDefault();e.stopImmediatePropagation()};
      const available=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&
        getComputedStyle(e).visibility!=="hidden"&&!e.closest("[inert],[aria-hidden=true]")&&
        e.disabled!==true&&e.getAttribute("aria-disabled")!=="true";
      const menu=()=>document.querySelector('[role="listbox"][aria-label="生成模型"]');
      a.tag=id=>a.ids?Object.keys(a.ids).find(k=>a.ids[k]===id)??"unexpected":"unexpected";
      const rowTag=e=>a.tag(e instanceof Element?e.closest('[role="option"][data-model-select-value]')?.dataset.modelSelectValue:null);
      a.activeTag=()=>rowTag(document.activeElement);
      a.row=tag=>[...(menu()?.querySelectorAll('[role="option"][data-model-select-value]')??[])]
        .find(e=>a.tag(e.dataset.modelSelectValue)===tag)??null;
      a.axTarget=tag=>tag==="trigger"?a.trigger:a.row(tag);
      // Real actual text nodes, never a title/ARIA-only copy. The row label
      // structure and trigger second span are the existing product DOM.
      a.geometry=tag=>{
        const control=a.axTarget(tag);
        const el=tag==="trigger"
          ?control?.querySelector(":scope > span:nth-of-type(2)")
          :control?.querySelector(":scope > span:last-child > span:last-child");
        if(!(el instanceof HTMLElement)||!el.isConnected||!el.getClientRects().length)
          return {available:false,present:false,token:null,fits:false,leading:false,fullVisible:false,clipped:false,ellipsis:false};
        const css=getComputedStyle(el),rect=el.getBoundingClientRect();
        const textNode=[...el.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.textContent?.length);
        const text=textNode?.textContent??"";
        const prefix=/^#\d+(?:\.\d+)? · /u.exec(text)?.[0]??null;
        // Prefix is generated public ordinal only. Never return arbitrary text.
        const token=prefix?prefix.slice(1,prefix.indexOf(" ")):null;
        const clipped=el.scrollWidth>el.clientWidth+1;
        const ellipsis=clipped&&css.whiteSpace==="nowrap"&&css.textOverflow==="ellipsis"&&
          ["hidden","clip"].includes(css.overflowX);
        let left=Math.max(0,rect.left+el.clientLeft),right=Math.min(innerWidth,rect.left+el.clientLeft+el.clientWidth);
        let top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);
        let paintable=css.color!=="transparent"&&!/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(css.color);
        for(let e=el;e;e=e.parentElement){
          const style=getComputedStyle(e),r=e.getBoundingClientRect();
          if(style.display==="none"||style.visibility!=="visible"||Number(style.opacity)===0||
            style.contentVisibility==="hidden"||(style.clipPath&&style.clipPath!=="none")||
            (style.clip&&style.clip!=="auto")){
            paintable=false;break;
          }
          if(["auto","scroll","hidden","clip"].includes(style.overflowX)){
            const x=r.left+e.clientLeft;
            left=Math.max(left,x);right=Math.min(right,x+e.clientWidth);
          }
          if(["auto","scroll","hidden","clip"].includes(style.overflowY)){
            const y=r.top+e.clientTop;
            top=Math.max(top,y);bottom=Math.min(bottom,y+e.clientHeight);
          }
        }
        const textRange=end=>{
          if(!textNode||end<=0)return [];
          const range=document.createRange();
          range.setStart(textNode,0);range.setEnd(textNode,end);
          return [...range.getClientRects()].filter(r=>r.width>0&&r.height>0);
        };
        const full=textRange(text.length);
        const start=textRange(prefix?.trimEnd().length??0);
        // A one-em right reserve keeps the complete ordinal outside the
        // ellipsis paint region. Merely measuring the invisible full Range
        // or using innerText is not a successful visual assertion.
        const reserve=ellipsis?Math.max(1,parseFloat(css.fontSize)||0):0;
        const fits=(ranges,margin=0)=>paintable&&right-left>margin&&bottom>top&&ranges.length>0&&
          ranges.every(r=>r.left>=left-1&&r.right<=right-margin+1&&r.top>=top-1&&r.bottom<=bottom+1);
        const contentLeft=rect.left+el.clientLeft+(parseFloat(css.paddingLeft)||0);
        const leading=css.direction==="ltr"&&start.length>0&&Math.abs(start[0].left-contentLeft)<=2;
        const centerHits=ranges=>ranges.length>0&&ranges.every(r=>{
          const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
          return !!hit&&control.contains(hit);
        });
        const visiblePrefix=!!prefix&&fits(start,reserve)&&centerHits(start);
        return {available:paintable&&!!textNode,present:!!prefix,token,
          fits:visiblePrefix,leading,fullVisible:!clipped&&fits(full)&&centerHits(full),
          clipped,ellipsis,spaceForEllipsis:ellipsis&&visiblePrefix};
      };
      const validButton=(kind,e)=>available(e)&&(
        kind==="nav"?e===a.nav&&e.tagName==="A"&&e.textContent?.trim()==="系统设置":
        kind==="edit"?e===a.edit&&a.card?.contains(e)&&e.textContent?.trim()==="编辑":
        kind==="cancel"?e===a.cancel&&a.card?.contains(e)&&e.textContent?.trim()==="取消":
        kind==="trigger"?e===a.trigger&&a.card?.contains(e)&&e.getAttribute("aria-haspopup")==="listbox":false);
      a.armButton=(kind,e)=>{
        if(a.arm||document.activeElement!==e||!validButton(kind,e))throw Error("Invalid public fixture button arm");
        a.arm={kind,node:e,key:"Enter"};
      };
      a.armMenu=(key,expected)=>{
        const current=document.activeElement,m=menu();
        if(a.arm||!m||!m.contains(current)||!available(current)||!["Home","ArrowDown","Escape","Enter"].includes(key)||
          key==="Enter"&&rowTag(current)!==expected)
          throw Error("Invalid actual menu keyboard arm");
        a.arm={kind:"menu",node:current,key,expected};
      };
      document.addEventListener("keydown",e=>{
        const arm=a.arm;
        if(!arm||!e.isTrusted||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||e.key!==arm.key||
          e.target!==arm.node||document.activeElement!==arm.node)return block(e);
        if(arm.kind==="menu"){
          if(!menu()?.contains(arm.node)||e.key==="Enter"&&rowTag(arm.node)!==arm.expected)return block(e);
          if(e.key==="Enter")a.optionEnters.push({tag:arm.expected,trusted:true});
        }else if(!validButton(arm.kind,arm.node))return block(e);
        a.keys.push({kind:arm.kind,key:e.key,trusted:true});
      },true);
      document.addEventListener("click",e=>{
        const arm=a.arm,b=e.target instanceof Element?e.target.closest("a,button"):null;
        if(!arm||arm.kind==="menu"||!e.isTrusted||e.detail!==0||b!==arm.node||!validButton(arm.kind,b))return block(e);
        a.clicks.push({kind:arm.kind,trusted:true});
      },true);
      document.addEventListener("pointerdown",block,true);
      for(const type of ["beforeinput","input","change"])
        document.addEventListener(type,e=>{a.input++;block(e)},true);
      document.addEventListener("submit",e=>{a.submit++;block(e)},true);
      for(const type of ["copy","cut","paste"])document.addEventListener(type,block,true);
      const refuse=()=>{a.denied++;return Promise.resolve(Response.json({message:"Strict synthetic GET-only boundary"},{status:403}))};
      const wrap=impl=>async function(input,init){
        const q=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(q.origin!==location.origin||method!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return refuse();
        if(rawApi.test(q.pathname)){
          if(!q.pathname.startsWith(apiRoot+"/"))return refuse();
          const path=q.pathname.slice(apiRoot.length);
          if(!allowed.has(path)||(path==="/llm-calls"?q.search!=="?limit=200":q.search!==""))return refuse();
          a.seen.add(path);
          if(path==="/settings/external-api")return Response.json({enabled:false,api_key:""});
          if(path==="/settings/app-api")return Response.json({enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false});
          if(a.seeded){
            if(path==="/models"){
              const response=Response.json(a.models);
              a.modelReads.push(response);return response;
            }
            if(path==="/channels")return Response.json({channels:[],selection:{mode:"all"}});
            if(path==="/aliases"||path==="/plugins"||path==="/aliases/metrics")return Response.json([]);
            if(path==="/settings/commit"){
              const language=new Headers(init?.headers??(input instanceof Request?input.headers:undefined)).get("accept-language");
              if(language!=="zh-CN")return refuse();
              const response=Response.json({...window.commitStaleFixture.commit});
              a.commitReads.push(response);return response;
            }
          }
        }
        return impl.call(window,input,init);
      };
      let installed=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,
        get:()=>installed,set:value=>{installed=wrap(value)}});
      a.menuSemantics=()=>{
        const m=menu(),rows=[...(m?.querySelectorAll('[role="option"][data-model-select-value]')??[])];
        // DOM-visible group headings actually preceding this row in rendered
        // list order. Group name alone is not inferred from fixture data.
        const inViewport=e=>{
          if(!m||!available(e))return false;
          const frame=m.getBoundingClientRect(),r=e.getBoundingClientRect();
          return r.height>0&&r.width>0&&r.top>=Math.max(0,frame.top)-1&&r.bottom<=Math.min(window.innerHeight,frame.bottom)+1;
        };
        const headings=[...(m?.querySelectorAll('[class*="groupLabel"],[role="heading"]')??[])].filter(inViewport);
        const group=e=>headings.filter(h=>h.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING).at(-1)?.innerText??"";
        return rows.map(e=>({tag:a.tag(e.dataset.modelSelectValue),visible:inViewport(e),text:e.innerText,
          group:group(e),selected:e.getAttribute("aria-selected")==="true",
          checked:e.querySelector('input[type="checkbox"]')?.checked===true}));
      };
      a.audit=()=>{
        const f=window.commitStaleFixture;
        return {seeded:a.seeded,denied:a.denied,blocked:a.blocked,input:a.input,submit:a.submit,privileged:a.privileged,
          modelReads:a.modelReads.map(r=>r.bodyUsed),commitReads:a.commitReads.map(r=>r.bodyUsed),
          seen:[...a.seen].sort(),keys:a.keys.slice(),clicks:a.clicks.slice(),optionEnters:a.optionEnters.slice(),
          oldWrites:f?.writes.length??-1,savedUnchanged:!!a.ids&&f?.commit.model_id===a.ids.C&&
            f?.commit.prompt==="Fictional fixed Commit prompt"&&f?.commit.prompt_locale==="zh-CN"};
      };
    },{modes,apiRoot,longDisplay});
    cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    const audit=()=>page.evaluate(()=>window.commitChoiceIdentityAudit.audit());
    const noLeak=(s,forbidden)=>{
      const v=String(s??"").toLowerCase();
      return forbidden.every(f=>!v.includes(f.toLowerCase()));
    };
    async function ax(tag){
      // Only the exact actual model option/trigger node. No raw AX values
      // or unrelated AX names/credential fields are returned or logged.
      const evaluated=await cdp.send("Runtime.evaluate",{expression:"window.commitChoiceIdentityAudit.axTarget("+JSON.stringify(tag)+")",
        objectGroup:"commit-choice-identity",returnByValue:false,silent:true});
      const id=evaluated.result.objectId;check(!!id,"Actual model option/trigger backend node required");
      try{
        const described=await cdp.send("DOM.describeNode",{objectId:id}),backendNodeId=described.node.backendNodeId;
        const tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId,fetchRelatives:true});
        const node=tree.nodes.find(n=>n.backendDOMNodeId===backendNodeId);
        check(!!node&&!node.ignored,"Actual visible nonignored AX node required");
        const byId=new Map(tree.nodes.map(n=>[n.nodeId,n])),context=[];
        let p=byId.get(node.parentId);
        for(let depth=0;p&&depth<12;depth++){
          if(["group","listbox","combobox","region"].includes(p.role?.value??"")&&p.name?.value)
            context.push([p.role.value,norm(p.name.value),norm(p.description?.value)]);
          p=byId.get(p.parentId);
        }
        return {role:node.role?.value??null,name:norm(node.name?.value),description:norm(node.description?.value),context};
      }finally{await cdp.send("Runtime.releaseObject",{objectId:id})}
    }
    async function nativeAction(loc,kind){
      await loc.focus();
      await loc.evaluate((e,kind)=>{
        const a=window.commitChoiceIdentityAudit;
        a[kind]=e;a.armButton(kind,e);
      },kind);
      await page.keyboard.press("Enter");
      await page.evaluate(()=>{window.commitChoiceIdentityAudit.arm=null});
      await frames();
    }
    async function menuKey(key,expected=null){
      await page.evaluate(({key,expected})=>window.commitChoiceIdentityAudit.armMenu(key,expected),{key,expected});
      await page.keyboard.press(key);
      await page.evaluate(()=>{window.commitChoiceIdentityAudit.arm=null});
      await frames();
    }
    for(const mode of modes){
      const here=new URL("/__byok-api__/tests/browser/commit-stale-write.html",origin);
      here.searchParams.set("locale","zh-CN");here.searchParams.set("commitChoiceGeometry",mode.id);here.hash="/harness/cursor";
      const fence={...boundary};
      await page.goto(here.href,{waitUntil:"domcontentloaded",timeout:90000});
      const nav=page.getByRole("link",{name:"系统设置",exact:true});
      await nav.waitFor({state:"visible",timeout:60000});
      await page.getByText("Fixture model before rename",{exact:true}).waitFor({timeout:60000});
      await page.waitForFunction(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot(),f=window.commitStaleFixture;
        return !!f&&!s.busy&&s.models.some(m=>m.model_hash===f.oldId)&&location.hash==="#/harness/cursor";
      },null,{timeout:60000});
      const seeded=await page.evaluate(async()=>{
        const a=window.commitChoiceIdentityAudit,f=window.commitStaleFixture;
        const bootUrl=new URL(location.href);
        if(!f||a.seeded||f.writes.length||"__TAURI_INTERNALS__" in window||a.bootTime!==performance.timeOrigin||
          a.bootURL!==bootUrl.href||bootUrl.searchParams.get("commitChoiceGeometry")!==a.mode.id||
          localStorage.getItem("cursor-byok.locale")!=="zh-CN"||location.hash!=="#/harness/cursor")
          throw Error("Invalid synthetic model seed phase");
        const baseline=f.models[0],ids={direct:""};
        for(const tag of ["A","B","C"]){
          const ordinal=a.models.length,unique=tag==="C";
          const display=unique?"Geo control":a.mode.collision?a.longDisplay:"Geo "+tag;
          const modelId=unique?"geo-c":a.mode.collision?"geo-shared":"geo-"+tag.toLowerCase();
          const m={...baseline,type:"openai",display_name:display,model_id:modelId,group_name:"Synthetic shared route",
            base_url:"https://commit-choice-"+tag.toLowerCase()+".invalid/v1/responses",use_full_url:true,
            // Required by server normalization; inert invented marker only.
            api_key:"never-call-fictional-commit-choice",openai_endpoint:"/v1/responses",tooltip_data:"Fictional distinct route",
            sort_order:ordinal,reasoning_effort:null,openai_extra_params_enabled:false,openai_extra_params:{},
            custom_headers_enabled:false,custom_headers:{},strip_images:false,anthropic_extra_params_enabled:false,anthropic_extra_params:{},
            context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
            system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",
            created_at_ms:1735689600000+ordinal,updated_at_ms:1735689600000+ordinal};
          // Exact real server normalization/hash formula for full HTTPS
          // OpenAI response URL, normalized endpoint/display/id/key.
          const requestUrl=new URL(m.base_url).href;
          const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(
            [requestUrl,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n"))));
          m.model_hash=Array.from(digest.slice(0,8),n=>n.toString(16).padStart(2,"0")).join("");
          if(!/^[0-9a-f]{16}$/.test(m.model_hash))throw Error("Invalid fictional hash");
          ids[tag]=m.model_hash;a.models.push(m);
          a.forbidden.push(m.model_hash,m.model_hash.slice(0,8),m.api_key,m.base_url,new URL(m.base_url).hostname);
        }
        if(new Set(Object.values(ids)).size!==4)throw Error("Unexpected fake ID collision");
        const [A,B,C]=a.models;
        const legitimate=A.model_hash!==B.model_hash&&A.base_url!==B.base_url&&A.group_name===B.group_name&&
          (a.mode.collision?A.model_id===B.model_id&&A.display_name===B.display_name&&
            A.display_name===a.longDisplay&&A.display_name.length>400&&A.model_id==="geo-shared":
            A.model_id!==B.model_id&&A.display_name!==B.display_name);
        a.ids=ids;f.models=a.models;f.commit={model_id:ids.C,prompt:"Fictional fixed Commit prompt",
          prompt_locale:"zh-CN",default_prompt:"Fictional built-in Commit prompt"};
        a.seeded=true;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refresh();const s=appStore.getSnapshot();
        return {legitimate,accepted:!s.busy&&s.models.length===3&&["A","B","C"].every((k,i)=>s.models[i]?.model_hash===ids[k]&&s.models[i]?.sort_order===i)&&
          s.plugins.length===0&&s.aliases.length===0,modelReadConsumed:a.modelReads.some(r=>r.bodyUsed),
          commitNotRead:a.commitReads.length===0};
      });
      check(seeded.legitimate&&seeded.accepted&&seeded.modelReadConsumed&&seeded.commitNotRead,
        "Accepted legal distinct canonical synthetic identities and no Commit read before navigation");
      // Internal memory only, never emitted. Used to reject identifier or
      // endpoint exposure in actual visible/AX text. All values fictional.
      const forbiddenValues=await page.evaluate(()=>window.commitChoiceIdentityAudit.forbidden.slice());
      await nativeAction(nav,"nav");await page.waitForURL(u=>u.hash==="#/settings");
      await page.waitForFunction(()=>window.commitChoiceIdentityAudit.commitReads.length===1&&
        window.commitChoiceIdentityAudit.commitReads[0].bodyUsed,null,{timeout:30000});
      const card=page.getByText("Commit 提交代码模型设置",{exact:true}).locator("xpath=ancestor::section[1]");
      const edit=card.getByRole("button",{name:"编辑",exact:true});
      const cancel=card.getByRole("button",{name:"取消",exact:true});
      const trigger=card.getByRole("button",{name:/^筛选项：生成模型，/});
      const menu=page.getByRole("listbox",{name:"生成模型",exact:true});
      await card.waitFor({state:"visible"});
      await card.getByText(uniqueLabel,{exact:true}).waitFor({state:"visible"});
      await card.evaluate(e=>{window.commitChoiceIdentityAudit.card=e});
      let exposureSafe=true;
      const expose=s=>{if(!noLeak(s,forbiddenValues))exposureSafe=false};
      const summary=async()=>{
        await trigger.waitFor({state:"visible"});check(await trigger.count()===1&&await trigger.getAttribute("aria-expanded")==="false","One closed actual trigger required");
        await trigger.evaluate(e=>{window.commitChoiceIdentityAudit.trigger=e});
        const visible=norm(await trigger.innerText()),computed=await ax("trigger");
        check(computed.role==="button"&&!!computed.name,"Actual closed button AX name required");
        expose(visible);expose(computed.name);expose(computed.description);expose(JSON.stringify(computed.context));
        const geometry=await page.evaluate(()=>window.commitChoiceIdentityAudit.geometry("trigger"));
        return {visible,ax:JSON.stringify([computed.name,computed.description,computed.context]),name:computed.name,geometry};
      };
      const oldSummary=(s,label)=>compact(s.visible)===compact("生成模型"+label)&&s.name===prefix+label;
      const readMenu=async expected=>{
        await menu.waitFor({state:"visible"});
        await page.waitForFunction(()=>window.commitChoiceIdentityAudit.menuSemantics().length===4,null,{timeout:30000});
        await frames();
        const rows=await page.evaluate(()=>window.commitChoiceIdentityAudit.menuSemantics());
        check(rows.length===4&&new Set(rows.map(r=>r.tag)).size===4&&["direct","A","B","C"].every(k=>rows.some(r=>r.tag===k&&r.visible)),
          "Exactly four visible real options with canonical identities");
        check(rows.filter(r=>r.selected&&r.checked).length===1&&rows.every(r=>r.selected===r.checked)&&
          rows.find(r=>r.selected)?.tag===expected,"Actual reopened single-select checked identity");
        const semantics={};
        for(const r of rows){
          const computed=await ax(r.tag);
          check(computed.role==="option"&&!!computed.name,"Actual AX option required");
          expose(r.text);expose(r.group);expose(computed.name);expose(computed.description);expose(JSON.stringify(computed.context));
          const geometry=await page.evaluate(tag=>window.commitChoiceIdentityAudit.geometry(tag),r.tag);
          semantics[r.tag]={text:norm(r.text),group:norm(r.group),name:computed.name,
            visible:JSON.stringify([norm(r.text),norm(r.group)]),
            ax:JSON.stringify([computed.name,computed.description,computed.context]),geometry};
        }
        return semantics;
      };
      const oldMenu=(s,label)=>s.text===label&&s.name===label;
      const shortGeometry=g=>g.available&&!g.present&&g.fullVisible&&!g.clipped;
      const longGeometry=(g,tag)=>g.available&&g.present&&g.token===(tag==="A"?"1":"2")&&
        g.clipped&&g.ellipsis&&g.fits&&g.leading&&g.spaceForEllipsis;
      const geometryFor=(records,target)=>["A","B"].every(tag=>
        target?longGeometry(records[tag].geometry,tag):shortGeometry(records[tag].geometry))&&
        shortGeometry(records.C.geometry)&&shortGeometry(records.direct.geometry);
      const open=async expected=>{
        await nativeAction(trigger,"trigger");
        await menu.waitFor({state:"visible"});
        await page.waitForFunction(()=>document.querySelector('[role="listbox"][aria-label="生成模型"]')?.contains(document.activeElement),null,{timeout:30000});
        return readMenu(expected);
      };
      const select=async tag=>{
        await menuKey("Home");
        await page.waitForFunction(()=>window.commitChoiceIdentityAudit.activeTag()==="direct",null,{timeout:10000});
        for(let i=0;i<4;i++){
          const active=await page.evaluate(()=>window.commitChoiceIdentityAudit.activeTag());
          if(active===tag)break;
          if(i===3)throw Error("Synthetic model keyboard navigation did not reach exact target");
          await menuKey("ArrowDown");
          await page.waitForFunction(previous=>{const actual=window.commitChoiceIdentityAudit.activeTag();return actual!=="unexpected"&&actual!==previous},active,{timeout:10000});
        }
        await menuKey("Enter",tag);await menu.waitFor({state:"hidden"});
        return summary();
      };
      await nativeAction(edit,"edit");
      const initial=await summary();
      check(oldSummary(initial,uniqueLabel),"Unique confirmed control keeps exact closed label");
      const menuInitial=await open("C");
      const directControl=oldMenu(menuInitial.direct,directLabel),uniqueControl=oldMenu(menuInitial.C,uniqueLabel);
      const menuVisibleDistinct=menuInitial.A.visible!==menuInitial.B.visible;
      const menuAxDistinct=menuInitial.A.ax!==menuInitial.B.ax;
      const selectedSummaries={};
      const reopened=[];
      let selected="C",knownMenuControls=directControl&&uniqueControl,stableMenuIdentity=true;
      const eachMenuGeometry=[geometryFor(menuInitial,mode.target)];
      const menuGeometryEvidence=[Object.fromEntries(["A","B","C","direct"].map(tag=>[tag,menuInitial[tag].geometry]))];
      for(const tag of mode.order){
        // First menu already opened; later uses the preceding reopen.
        selectedSummaries[tag]=await select(tag);selected=tag;
        const roundtrip=await open(tag);
        reopened.push(tag);
        eachMenuGeometry.push(geometryFor(roundtrip,mode.target));
        menuGeometryEvidence.push(Object.fromEntries(["A","B","C","direct"].map(k=>[k,roundtrip[k].geometry])));
        // Identity evidence is independent of the checked tick/current
        // selected state; actual names/context should remain same per option.
        stableMenuIdentity&&=["A","B","C","direct"].every(k=>
          roundtrip[k].visible===menuInitial[k].visible&&roundtrip[k].ax===menuInitial[k].ax);
        knownMenuControls&&=oldMenu(roundtrip.C,uniqueLabel)&&oldMenu(roundtrip.direct,directLabel);
      }
      const direct=await select("direct");selected="direct";
      const directRoundtrip=await open("direct");
      eachMenuGeometry.push(geometryFor(directRoundtrip,mode.target));
      menuGeometryEvidence.push(Object.fromEntries(["A","B","C","direct"].map(k=>[k,directRoundtrip[k].geometry])));
      knownMenuControls&&=oldMenu(directRoundtrip.direct,directLabel)&&oldMenu(directRoundtrip.C,uniqueLabel)&&oldSummary(direct,directLabel);
      await menuKey("Escape");await menu.waitFor({state:"hidden"});
      const afterEscape=await summary(),escapeRetains=afterEscape.visible===direct.visible&&afterEscape.ax===direct.ax;
      await nativeAction(cancel,"cancel");
      await card.getByText(uniqueLabel,{exact:true}).waitFor({state:"visible"});
      check(await trigger.count()===0,"Cancel really exits inline editor");
      await nativeAction(edit,"edit");
      const fresh=await summary(),cancelFresh=oldSummary(fresh,uniqueLabel);
      await nativeAction(cancel,"cancel");
      await card.getByText(uniqueLabel,{exact:true}).waitFor({state:"visible"});
      await frames();
      const final=await audit(),expectedEnters=[...mode.order,"direct"];
      const counts=Object.fromEntries(Object.keys(boundary).map(k=>[k,boundary[k]-fence[k]]));
      const clickKinds=final.clicks.map(c=>c.kind);
      const expectedClicks=["nav","edit","trigger","trigger","trigger","trigger","cancel","edit","cancel"];
      const functional=final.seeded&&final.savedUnchanged&&final.oldWrites===0&&final.commitReads.length===1&&
        final.commitReads[0]===true&&final.modelReads.some(Boolean)&&
        selected==="direct"&&JSON.stringify(reopened)===JSON.stringify(mode.order)&&
        JSON.stringify(final.optionEnters.map(x=>x.tag))===JSON.stringify(expectedEnters)&&final.optionEnters.every(x=>x.trusted)&&
        JSON.stringify(clickKinds)===JSON.stringify(expectedClicks)&&final.clicks.every(x=>x.trusted)&&final.keys.every(x=>x.trusted)&&
        knownMenuControls&&stableMenuIdentity&&escapeRetains&&cancelFresh;
      const safe=exposureSafe&&final.denied===0&&final.blocked===0&&final.input===0&&final.submit===0&&final.privileged===0&&
        Object.values(counts).every(n=>n===0);
      const closedVisibleDistinct=selectedSummaries.A.visible!==selectedSummaries.B.visible;
      const closedAxDistinct=selectedSummaries.A.ax!==selectedSummaries.B.ax;
      const identities={menuVisibleDistinct,menuAxDistinct,closedVisibleDistinct,closedAxDistinct};
      const allIdentities=Object.values(identities).every(Boolean);
      const shortControlsVisible=[initial,direct,afterEscape,fresh].every(record=>shortGeometry(record.geometry));
      const closedPairGeometry=["A","B"].every(tag=>mode.target
        ?longGeometry(selectedSummaries[tag].geometry,tag)
        :shortGeometry(selectedSummaries[tag].geometry));
      const allMenuGeometry=eachMenuGeometry.length===4&&eachMenuGeometry.every(Boolean);
      const coherentPrefixes=mode.target
        ?["A","B"].every(tag=>menuInitial[tag].geometry.token===selectedSummaries[tag].geometry.token)&&
          menuInitial.A.geometry.token!==menuInitial.B.geometry.token&&
          ["A","B"].every(tag=>menuInitial[tag].text.endsWith(expectedCollision)&&
            selectedSummaries[tag].visible.endsWith(expectedCollision)&&
            menuInitial[tag].name.startsWith("#"+menuInitial[tag].geometry.token+" · ")&&
            selectedSummaries[tag].name.startsWith(prefix+"#"+menuInitial[tag].geometry.token+" · "))
        :true;
      const geometryOK=allMenuGeometry&&shortControlsVisible&&closedPairGeometry&&coherentPrefixes;
      const distinctControl=mode.target||oldMenu(menuInitial.A,expectedDistinct.A)&&oldMenu(menuInitial.B,expectedDistinct.B)&&
        oldSummary(selectedSummaries.A,expectedDistinct.A)&&oldSummary(selectedSummaries.B,expectedDistinct.B);
      const targetGroupOK=menuInitial.A.group==="Synthetic shared route"&&menuInitial.B.group===menuInitial.A.group;
      // Only safe ordinal tags, geometry booleans, exact counts. This is a
      // candidate-positive geometry control, not a fresh baseline RED oracle.
      const record={scenario:mode.id,target:mode.target,
        passed:safe&&functional&&distinctControl&&allIdentities&&targetGroupOK&&geometryOK,
        identities,geometryOK,allMenuGeometry,shortControlsVisible,closedPairGeometry,coherentPrefixes,targetGroupOK,
        menuGeometry:menuGeometryEvidence,
        closedGeometry:{initial:initial.geometry,A:selectedSummaries.A.geometry,B:selectedSummaries.B.geometry,
          direct:direct.geometry,afterEscape:afterEscape.geometry,fresh:fresh.geometry},
        functional,safe,distinctControl,stableMenuIdentity,knownMenuControls,cancelFresh,escapeRetains,
        roundtripSelected:reopened,optionEnters:final.optionEnters.map(x=>x.tag),trustedClicks:final.clicks.length,
        consumedCommitGets:final.commitReads.filter(Boolean).length,consumedModelGets:final.modelReads.filter(Boolean).length,
        denied:final.denied,blocked:final.blocked,input:final.input,submit:final.submit,privileged:final.privileged,
        exposureSafe,fixtureWrites:final.oldWrites,boundary:counts};
      cases.push(record);console.log("SYNTHETIC COMMIT CHOICE GEOMETRY",JSON.stringify(record));
    }
    const controlsHealthy=cases.filter(c=>!c.target).every(c=>c.passed)&&cases.every(c=>c.functional&&c.safe);
    const complete=cases.length===modes.length&&cases.every(c=>c.passed)&&
      Object.values(boundary).every(n=>n===0);
    return {passed:complete,controlsHealthy,geometryOnly:true,
      actualGeometryPassed:cases.filter(c=>c.geometryOK).length,cases,boundary:{...boundary},
      classification:complete?"candidate-positive-visible-prefix-geometry":"candidate-geometry-or-control-failure-not-new-red"};
  }finally{
    if(cdp)await cdp.detach().catch(()=>{});
    await page.unroute("**/*",guard).catch(()=>{});
    await page.context().unroute("**/*",guard).catch(()=>{});
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("requestfailed",onRequestFailure);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
}
