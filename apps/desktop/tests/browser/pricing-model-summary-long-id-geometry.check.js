async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const boot = new URL(page.url()), origin = boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) &&
    boot.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(() => document.documentElement.dataset.fixtureBootstrap === "pricing-model-group-summary-long-id-v1"),
    "Fresh exact neutral read-only bootstrap required");
  const apiRoot = "/__byok-api__/api";
  const normalize = value => String(value ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim();
  const literal = value => String(value ?? "").replace(/\s+/gu, " ").trim();
  // Each case computes genuine canonical model hashes from its fictional inputs
  // within the page. This list is used only to scrub (never label) output.
  const allFixtureHashes = [];
  const expectedOutputs = ["7", "9", "11"];
  const actualTransport = [], popups = [], downloads = [], pickers = [], pageErrors = [], consoleErrors = [], httpErrors = [], requestFailures = [], results = [];
  const hasUnsafeMarker = value => /INERT_SYNTHETIC_PLACEHOLDER_|pricing-identity-fixture\.invalid/i.test(String(value ?? ""));
  const safeString = value => {
    let result = normalize(value);
    for (const hash of allFixtureHashes) result = result.replace(new RegExp(hash, "giu"), "[fixture-hash]");
    return result.replace(/INERT_SYNTHETIC_PLACEHOLDER_\d+/gi, "[fixture-key]")
      .replace(/(?:https?:\/\/)?pricing-identity-fixture\.invalid(?:\/[^\s]*)?/gi, "[fixture-url]");
  };
  // Scrub the same fictional hashes/markers without compatibility folding;
  // exact public protocol ID and displayed qualifier remain auditable.
  const safeLiteral = value => {
    let result = literal(value);
    for (const hash of allFixtureHashes) result = result.replace(new RegExp(hash, "giu"), "[fixture-hash]");
    return result.replace(/INERT_SYNTHETIC_PLACEHOLDER_\d+/gi,"[fixture-key]")
      .replace(/(?:https?:\/\/)?pricing-identity-fixture\.invalid(?:\/[^\s]*)?/gi,"[fixture-url]");
  };
  const onPopup = p => {popups.push("unexpected popup");void p.close().catch(()=>{})};
  const onDownload = d => {downloads.push("unexpected download");void d.cancel().catch(()=>{})};
  const onPicker = () => pickers.push("unexpected chooser");
  const onPageError = () => pageErrors.push("unexpected page error");
  const onConsole = m => {if(m.type()==="error") consoleErrors.push("unexpected console error")};
  const onHttp = r => {if(r.status()>=400) httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  const onFail = r => requestFailures.push({method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null});
  page.on("popup", onPopup);page.on("download", onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onHttp);page.on("requestfailed",onFail);
  const guard = async route => {
    const req = route.request(), u = new URL(req.url());
    if (req.method() !== "GET" || (!["data:","blob:"].includes(u.protocol) &&
        (u.origin !== origin || /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))) {
      actualTransport.push({ method: req.method(), kind: u.origin !== origin ? "external" : "loopback-api-or-write" });
      return route.abort("blockedbyclient");
    }
    // Preserve the outer strict runner's independent transport audit.
    await route.fallback();
  };
  await page.context().route("**/*", guard);await page.route("**/*", guard);
  await page.addInitScript(()=>{
    const boot=new URL(location.href);
    const a=window.pricingIdentityBoundary={bootMode:boot.searchParams.get("pricingSummaryLong"),bootTime:performance.timeOrigin,
      denied:[],blocked:[],ready:false,title:null,fetchAssignments:0,clicks:[],inputEvents:[],inputArm:null,
      submissions:0,openCalls:0,clipboardCalls:0,fileCalls:0};
    const prefix="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/settings/pricing","/settings/model-pricing",
      "/harness/cursor/status","/plugins","/plugins/runtime","/settings/theme","/settings/desktop","/settings/commit",
      "/settings/tab","/settings/proxy","/settings/external-api","/settings/app-api","/settings/cursor-prompts",
      "/settings/compaction","/settings/compaction/prompt-files","/settings/image-generation","/settings/storage/statistics",
      "/settings/cheaper-explore"]);
    const refuse=(m,u,why)=>{a.denied.push({method:m,path:u.pathname,why});
      return Promise.resolve(Response.json({message:"Strict synthetic GET-only price identity fixture"},{status:403}))};
    const guard=impl=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||
        (input instanceof Request&&input.body!==null))return refuse(m,u,"transport");
      if(raw.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return refuse(m,u,"raw API");
        const p=u.pathname.slice(prefix.length);
        if(!allowed.has(p))return refuse(m,u,"unknown or operation GET");
        if(p==="/llm-calls"&&u.search!=="?limit=200")return refuse(m,u,"unexpected listing");
        if(p!=="/llm-calls"&&p!=="/overview"&&u.search)return refuse(m,u,"unexpected query");
        // Every wrapper, including before old fixture installs, sees a fixed
        // nonempty fictional prompt, so no legacy locale reconciliation write.
        if(p==="/settings/commit"){
          const requested=new Headers(init?.headers??(input instanceof Request?input.headers:undefined)).get("accept-language");
          const locale=requested==="zh-CN"?"zh-CN":"en-US";
          return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:locale,default_prompt:"FIXTURE ONLY"}));
        }
      }
      return impl.call(window,input,init);
    };
    let current=guard(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,
      set:impl=>{a.fetchAssignments++;current=guard(impl)}});
    const stop=(e,why)=>{a.blocked.push({kind:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    const pricingCard=el=>el?.closest("section")?.querySelector(":scope > header > div")?.textContent?.trim()===a.title;
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target.closest("button"):null;
      const label=el?.textContent?.trim();
      const edit=label===a.editLabel,cancel=label===a.cancelLabel;
      if(!(a.ready&&location.hash==="#/settings"&&e.isTrusted&&el&&!el.disabled&&pricingCard(el)&&(edit||cancel))){
        stop(e,"Only exact real pricing Edit or Cancel");return;
      }
      a.clicks.push({action:edit?"edit":"cancel",trusted:e.isTrusted});
    },true);
    document.addEventListener("keydown",e=>{
      if(e.key==="Enter"||e.key===" ")stop(e,"No keyboard activation or submission");
    },true);
    document.addEventListener("input",e=>{
      const el=e.target,arm=a.inputArm;
      if(!(a.ready&&e.isTrusted&&arm&&!arm.used&&el===arm.node&&el instanceof HTMLInputElement&&
        el.type==="number"&&pricingCard(el)&&el.value==="12.75")){
        stop(e,"Only exact harmless middle-row local draft input");return;
      }
      arm.used=true;a.inputEvents.push({trusted:e.isTrusted,middleOutput:true});
    },true);
    document.addEventListener("submit",e=>{a.submissions++;stop(e,"No submit")},true);
    window.open=()=>{a.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){a.clipboardCalls++;throw Error("No clipboard")},async writeText(){a.clipboardCalls++;throw Error("No clipboard")},
      async read(){a.clipboardCalls++;throw Error("No clipboard")},async write(){a.clipboardCalls++;throw Error("No clipboard")}
    }});
    for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,n,{configurable:true,value:async()=>{a.fileCalls++;throw Error("No picker")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){a.fileCalls++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){a.fileCalls++;return}return picker.apply(this,args);
    };
  });
  const clean=()=>[actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,requestFailures].every(x=>x.length===0);
  // Existing control labels are exact frozen 7ac locale-catalog values.
  // Long model IDs are existing public protocol identifiers, not translated.
  const languages = [
    { locale: "zh-CN", title: "Token 定价", edit: "编辑", cancel: "取消", save: "保存",
      output: "输出", shared: "合成共享定价模型", unique: "合成独立定价模型" },
    { locale: "en-US", title: "Token pricing", edit: "Edit", cancel: "Cancel", save: "Save",
      output: "Output", shared: "Synthetic shared pricing model", unique: "Synthetic distinct pricing model" },
  ];
  const cases = languages.map(language => ({ ...language, mode: "long-distinct-public-model-id" }));
  const frames = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
  });
  const tokens = value => normalize(value).toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  try {
    for (const language of cases) {
      const publicIds = ["LongModel"+"Q".repeat(80)+"A", "LongModel"+"Q".repeat(80)+"B", "synthetic-distinct-model"];
      check(publicIds[0].length===90&&publicIds[1].length===90&&new Set(publicIds).size===3,
        "Two distinct legal long public IDs, shorter ordinary control");
      const begin = [actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,requestFailures].map(x=>x.length);
      const entry = new URL("/__byok-api__/tests/browser/pricing-atomic.html", origin);
      entry.searchParams.set("pricingSummaryLong", language.locale + "-" + language.mode);
      entry.hash = "/calls";
      await page.setViewportSize({ width: 820, height: 558 });
      await page.goto(entry.href, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(async()=>{
        if(!window.atomicPricingFixture)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const s=appStore.getSnapshot();
        return !s.busy&&s.callsRead==="ready"&&s.calls.some(c=>c.call_id==="mock-call-001");
      },null,{timeout:30000});
      await frames();
      const setup = await page.evaluate(async ({ publicIds, language, apiRoot }) => {
        const f=window.atomicPricingFixture,b=window.pricingIdentityBoundary,u=new URL(location.href);
        const mode=language.locale+"-"+language.mode;
        if(!f||!b||u.pathname!=="/__byok-api__/tests/browser/pricing-atomic.html"||u.hash!=="#/calls"||
          u.searchParams.get("pricingSummaryLong")!==mode||[...u.searchParams].length!==1||b.bootMode!==mode||
          b.bootTime!==performance.timeOrigin||b.ready||b.denied.length||b.blocked.length||b.fetchAssignments<2||
          f.writes.length||f.pending.length||window.pricingIdentityAudit||"__TAURI_INTERNALS__" in window)
          throw Error("Not a fresh clean isolated pricing fixture");
        const prior=window.fetch.bind(window);
        // Construct full normalized legal OpenAI Responses model records, not
        // ad hoc seed copies. The server requires nonempty tooltip_data and
        // computes the first 8 bytes of SHA-256 over these exact identity parts.
        const makeModel=async i=>{
          const model={model_hash:"",model_id:publicIds[i],display_name:i<2?language.shared:language.unique,
            group_name:null,sort_order:i+1,type:"openai",
            base_url:"https://pricing-identity-fixture.invalid/virtual-"+(i+1),
            use_full_url:false,api_key:"INERT_SYNTHETIC_PLACEHOLDER_"+(i+1),
            tooltip_data:"Fictional pricing identity tooltip "+(i+1),reasoning_effort:"medium",openai_endpoint:"/v1/responses",
            custom_headers_enabled:false,custom_headers:{},strip_images:false,openai_extra_params_enabled:false,openai_extra_params:{},
            anthropic_extra_params_enabled:false,anthropic_extra_params:{},
            context_window_tokens:4096,max_completion_tokens:512,anthropic_max_tokens:null,anthropic_thinking_effort:null,
            thinking_budget_tokens:null,system_prompt_enabled:false,system_prompt:"",system_prompt_position:"after",
            created_at_ms:1000+i,updated_at_ms:1000+i};
          const url=new URL(model.base_url);
          // These bases have no trailing version path; exact Rust append rule.
          if(url.pathname.endsWith("/")||/\/v\d+$/.test(url.pathname))throw Error("Unexpected fictional request path");
          url.pathname+=model.openai_endpoint;
          const canonical=[url.toString(),model.model_id,model.api_key,model.display_name,model.openai_endpoint].join("\n");
          const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical));
          model.model_hash=[...new Uint8Array(hash).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
          return model;
        };
        const fakeModels=await Promise.all([0,1,2].map(makeModel));
        const hashes=fakeModels.map(m=>m.model_hash);
        if(new Set(hashes).size!==3||!hashes.every(h=>/^[0-9a-f]{16}$/.test(h))||
          fakeModels[0].display_name!==fakeModels[1].display_name||!fakeModels.every(m=>m.tooltip_data.trim().length>0))
          throw Error("Illegal synthetic model descriptors");
        const pricing = {
          global: { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 },
          // Server write_model_pricing serializes overrides by canonical hash.
          // Rate assignment remains bound to original model row index.
          models: hashes.map((model_hash, i) => ({
            model_hash, input_per_million: 1.25 + i, output_per_million: 7 + i * 2,
            cache_read_per_million: 0.1 + i, cache_write_per_million: 1.5 + i,
          })).sort((a,b)=>a.model_hash<b.model_hash?-1:a.model_hash>b.model_hash?1:0),
        };
        f.state = structuredClone(pricing);
        const a = window.pricingIdentityAudit = { gets: [], receipts: [], denied: [], expectedPricing: structuredClone(pricing),
          clicks: { edit: 0, cancel: 0, save: 0, other: 0, untrusted: 0 } };
        document.addEventListener("click", event => {
          const button = event.target instanceof Element ? event.target.closest("button") : null;
          const section = button?.closest("section");
          if (!button || section?.querySelector(":scope > header > div")?.textContent?.trim() !== language.title) return;
          const label = button.textContent?.trim();
          if (label === language.edit) a.clicks.edit++;
          else if (label === language.cancel) a.clicks.cancel++;
          else if (label === language.save) a.clicks.save++;
          else a.clicks.other++;
          if (!event.isTrusted) a.clicks.untrusted++;
        }, true);
        window.fetch = (input, init) => {
          const u = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input, location.href);
          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          if (u.origin !== location.origin || method !== "GET" || !u.pathname.startsWith(apiRoot + "/") ||
              /\/(?:export|actions|discover|test|open-external-url|import)(?:\/|$)/u.test(u.pathname)) {
            a.denied.push({ method, kind: u.origin === location.origin ? "forbidden-loopback" : "external" });
            return Promise.resolve(Response.json({ message: "Synthetic pricing fixture blocks this operation" }, { status: 403 }));
          }
          const path = u.pathname.slice(apiRoot.length);
          a.gets.push(path);
          if (path === "/models" || path === "/settings/token-pricing") {
            const response=Response.json(structuredClone(path==="/models"?fakeModels:pricing)),entry={path,response,parsed:0};
            const json=response.json.bind(response);
            response.json=async(...args)=>{const value=await json(...args);entry.parsed++;return value};
            a.receipts.push(entry);return Promise.resolve(response);
          }
          // Use a fixed synthetic nonempty prompt. No locale synchronization PATCH should be generated.
          if (path === "/settings/commit") return Promise.resolve(Response.json({
            model_id: "", prompt: "FIXTURE ONLY", prompt_locale: language.locale === "zh-CN" ? "zh-CN" : "en-US",
            default_prompt: "FIXTURE ONLY",
          }));
          return prior(input, init);
        };
        const { setLocalePreference } = await import("/__byok-api__/src/i18n/store.ts");
        setLocalePreference(language.locale);
        const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refresh();
        const snap = appStore.getSnapshot();
        const correctModels=JSON.stringify(snap.models)===JSON.stringify(fakeModels);
        const correctPricing=JSON.stringify(snap.pricing)===JSON.stringify(pricing.global)&&
          JSON.stringify(snap.modelPricing)===JSON.stringify(pricing.models);
        const modelReceipt=a.receipts.some(r=>r.path==="/models"&&r.parsed===1&&r.response.bodyUsed);
        const pricingReceipt=a.receipts.some(r=>r.path==="/settings/token-pricing"&&r.parsed===1&&r.response.bodyUsed);
        const noFixtureWrites=f.writes.length===0&&f.pending.length===0&&b.denied.length===0&&b.blocked.length===0;
        if(!correctModels||!correctPricing||!modelReceipt||!pricingReceipt||!noFixtureWrites)
          throw Error("No actual accepted normalized catalogue and pricing receipt");
        b.title=language.title;b.editLabel=language.edit;b.cancelLabel=language.cancel;b.ready=true;
        return {hashes,correctModels,correctPricing,modelReceipt,pricingReceipt,noFixtureWrites};
      }, { publicIds, language, apiRoot });
      const hashes=setup.hashes; allFixtureHashes.push(...hashes);
      check(setup.correctModels && setup.correctPricing && setup.modelReceipt && setup.pricingReceipt && setup.noFixtureWrites,
        "Legal synthetic descriptors/pricing actual consumed and published to real store");
      await page.locator('html[lang="' + language.locale + '"]').waitFor({ state: "attached", timeout: 60000 });
      await page.evaluate(() => { location.hash = "/settings"; });
      const card = page.getByText(language.title, { exact: true }).locator("xpath=ancestor::section[1]");
      const edit = card.getByRole("button", { name: language.edit, exact: true });
      await edit.waitFor({ state: "visible", timeout: 60000 });
      check(await edit.isEnabled(), "Confirmed synthetic pricing not editable");
      // The existing read-only override rows have span[title=model_hash]
      // and a sibling strong[title=model_id]; use that pre-existing opaque
      // identity only to pair summary and editor, NEVER as new label evidence.
      const readSavedSummary = async () => {
        const items = [];
        for (let i = 0; i < hashes.length; i++) {
          const value = card.locator('span[title="' + hashes[i] + '"]');
          check(await value.count() === 1, "Missing exact saved override price row");
          const summaryRow = value.locator("xpath=..");
          const label = summaryRow.locator(":scope > strong");
          check(await label.count() === 1, "Missing exact saved override strong label");
          await label.scrollIntoViewIfNeeded();
          await frames();
          const item = await summaryRow.evaluate((root, { hash, publicId }) => {
            const strong = root.querySelector(":scope > strong");
            const value = root.querySelector(":scope > span");
            if (!strong || !value || value.title !== hash || strong.title !== publicId ||
                root.querySelector("input,button") || root.getAttribute("role") === "group")
              throw Error("Not an exact read-only saved override row");
            // Real text Range geometry for BOTH the qualified name and the
            // existing adjacent price text, constrained by the actual row,
            // clipping ancestors and viewport. A positive rectangle or
            // innerText alone cannot prove visible identity.
            const bounds=root.getBoundingClientRect();
            const geometry=el=>{
              const clip={left:Math.max(0,bounds.left),right:Math.min(innerWidth,bounds.right),
                top:Math.max(0,bounds.top),bottom:Math.min(innerHeight,bounds.bottom)};
              let paintable=true;
              for(let node=el;node;node=node.parentElement){
                const style=getComputedStyle(node),rect=node.getBoundingClientRect();
                if(style.display==="none"||style.visibility!=="visible"||Number(style.opacity)===0||
                  style.contentVisibility==="hidden"||(style.clipPath&&style.clipPath!=="none")||
                  (style.clip&&style.clip!=="auto")||(node===el&&(style.color==="transparent"||
                  /rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(style.color))))paintable=false;
                const left=rect.left+node.clientLeft,top=rect.top+node.clientTop;
                if(/(?:auto|scroll|hidden|clip)/.test(style.overflowX)){
                  clip.left=Math.max(clip.left,left);clip.right=Math.min(clip.right,left+node.clientWidth);
                }
                if(/(?:auto|scroll|hidden|clip)/.test(style.overflowY)){
                  clip.top=Math.max(clip.top,top);clip.bottom=Math.min(clip.bottom,top+node.clientHeight);
                }
              }
              const range=document.createRange();range.selectNodeContents(el);
              const rects=[...range.getClientRects()].filter(r=>r.width>0.5&&r.height>1);
              const fits=r=>r.left>=clip.left-2&&r.right<=clip.right+2&&r.top>=clip.top-2&&r.bottom<=clip.bottom+2&&
                Math.min(r.right,clip.right)-Math.max(r.left,clip.left)>=Math.min(3,r.width)&&
                Math.min(r.bottom,clip.bottom)-Math.max(r.top,clip.top)>=Math.min(6,r.height);
              const centersHit=rects.length>0&&rects.every(r=>{
                const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y);
                return !!hit&&el.contains(hit);
              });
              return {rects,fullyVisible:paintable&&rects.length>0&&rects.every(fits)&&centersHit,
                centersHit,lines:new Set(rects.map(r=>Math.round(r.top*2)/2)).size};
            };
            const labelGeometry=geometry(strong),priceGeometry=geometry(value);
            const overlap=labelGeometry.rects.some(l=>priceGeometry.rects.some(p=>
              Math.min(l.right,p.right)-Math.max(l.left,p.left)>1&&
              Math.min(l.bottom,p.bottom)-Math.max(l.top,p.top)>1));
            const ellipsis=getComputedStyle(strong).textOverflow==="ellipsis"&&strong.scrollWidth>strong.clientWidth+1;
            return {label:strong.textContent??"",price:value.textContent??"",
              fullyVisible:labelGeometry.fullyVisible&&priceGeometry.fullyVisible,
              labelLines:labelGeometry.lines,priceLines:priceGeometry.lines,
              labelsCentered:labelGeometry.centersHit,priceCentered:priceGeometry.centersHit,
              noOverlap:!overlap,noEllipsis:!ellipsis,
              titleMatches:strong.title===publicId&&value.title===hash};
          }, {hash: hashes[i], publicId: publicIds[i]});
          const expectedPrice = "$"+(1.25+i)+" / $"+(7+2*i)+" / $"+(0.1+i)+" / $"+(1.5+i);
          check(item.titleMatches && literal(item.price)===expectedPrice,
            "Saved summary prices no longer belong to the exact fictional model");
          items.push({label:literal(item.label),price:literal(item.price),fullyVisible:item.fullyVisible,
            labelLines:item.labelLines,priceLines:item.priceLines,labelsCentered:item.labelsCentered,priceCentered:item.priceCentered,
            noOverlap:item.noOverlap,noEllipsis:item.noEllipsis,
            noNewRawIdentity:!hasUnsafeMarker(item.label)&&!hashes.some(h=>item.label.toLowerCase().includes(h.toLowerCase()))});
        }
        return items;
      };
      const summaryBefore = await readSavedSummary();
      await edit.click();
      const row = index => card.locator('[role="group"]').filter({ hasText: hashes[index] });
      const output = index => row(index).getByRole("spinbutton", { name: language.output, exact: true });
      await row(0).waitFor({ state: "visible", timeout: 60000 });
      check(await card.locator('[role="group"]').count() === 3, "Unexpected synthetic model pricing group count");
      const cdp = await page.context().newCDPSession(page);
      const witnesses = [];
      const readAX = async (expression, fetchRelatives = false) => {
        const { result } = await cdp.send("Runtime.evaluate", { expression, returnByValue: false });
        check(!!result.objectId, "Expected actual DOM node for AX");
        try {
          const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
          const { nodes } = fetchRelatives ? await cdp.send("Accessibility.getFullAXTree") :
            await cdp.send("Accessibility.getPartialAXTree", { backendNodeId: node.backendNodeId, fetchRelatives: false });
          const self = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
          check(self && !self.ignored, "Expected actual unignored AX node");
          const byId = new Map(nodes.map(n => [n.nodeId, n]));
          const ancestors = [], seen = new Set();
          for (let a = self; a && !seen.has(a.nodeId); ) {
            seen.add(a.nodeId);
            if (a.backendDOMNodeId) ancestors.push(a.backendDOMNodeId);
            a = byId.get(a.parentId) ?? nodes.find(n => n.childIds?.includes(a.nodeId));
          }
          return { backend: node.backendNodeId, role: self.role?.value,
            name: normalize(self.name?.value), literalName: literal(self.name?.value), description: normalize(self.description?.value),
            value: normalize(self.value?.value), ancestors };
        } finally { await cdp.send("Runtime.releaseObject", { objectId: result.objectId }); }
      };
      try {
        await cdp.send("DOM.enable");
        await cdp.send("Accessibility.enable");
        for (let i = 0; i < hashes.length; i++) {
          const g = row(i);
          await g.waitFor({ state: "visible", timeout: 60000 });
          check(await g.count() === 1 && await output(i).count() === 1, "Missing exact synthetic row/field");
          await g.scrollIntoViewIfNeeded();
          await frames();
          const dom = await g.evaluate((root, { expectedHash, expectedDisplay, allHashes }) => {
            const code = root.querySelector("code");
            const strong = root.querySelector("strong");
            const identity = strong?.parentElement;
            if (!code || !strong || !identity) throw Error("Synthetic row identity markup missing");
            const textNodes = [];
            const identityRect = identity.getBoundingClientRect();
            // A positive DOMRect alone is not visible: sr-only / zero opacity,
            // clip-path and overflow-hidden ancestors can leave text range boxes.
            // Text admitted here must actually fit in the visible identity area
            // and current viewport; do not count title/ARIA-only qualifiers.
            const visibleIdentityRanges = parent => {
              const clip = {left:Math.max(0, identityRect.left),top:Math.max(0,identityRect.top),
                right:Math.min(innerWidth,identityRect.right),bottom:Math.min(innerHeight,identityRect.bottom)};
              for (let a = parent; a; a = a.parentElement) {
                const style = getComputedStyle(a), rect = a.getBoundingClientRect();
                if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
                    Number(style.opacity) === 0 || style.contentVisibility === "hidden" ||
                    (style.clipPath && style.clipPath !== "none") || (style.clip && style.clip !== "auto")) return null;
                const left = rect.left + a.clientLeft, top = rect.top + a.clientTop;
                if (/(?:auto|scroll|hidden|clip)/.test(style.overflowX)) {
                  clip.left = Math.max(clip.left, left); clip.right = Math.min(clip.right, left + a.clientWidth);
                }
                if (/(?:auto|scroll|hidden|clip)/.test(style.overflowY)) {
                  clip.top = Math.max(clip.top, top); clip.bottom = Math.min(clip.bottom, top + a.clientHeight);
                }
              }
              return clip;
            };
            const walker = document.createTreeWalker(identity, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const parent = node.parentElement;
              if (!parent || !node.textContent?.trim() || parent.closest("code,button,input,select,textarea")) continue;
              const style = getComputedStyle(parent);
              if (style.color === "transparent" || /rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(style.color)) continue;
              const clip = visibleIdentityRanges(parent);
              if (!clip || clip.right - clip.left < 3 || clip.bottom - clip.top < 6) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const lines = [...range.getClientRects()].filter(r => r.width > 0.5 && r.height > 1);
              const fits = r => {
                const w = Math.min(r.right,clip.right) - Math.max(r.left,clip.left);
                const h = Math.min(r.bottom,clip.bottom) - Math.max(r.top,clip.top);
                return r.left >= clip.left - 2 && r.right <= clip.right + 2 && r.top >= clip.top - 2 && r.bottom <= clip.bottom + 2 &&
                  w >= Math.min(3,r.width) && h >= Math.min(6,r.height);
              };
              if (lines.length && lines.every(fits)) textNodes.push(node.textContent ?? "");
            }
            const shownText = root.innerText.toLowerCase();
            const countLiteral = needle => shownText.split(needle.toLowerCase()).length - 1;
            return {
              ownVisibleHashOccurrences: countLiteral(expectedHash),
              otherVisibleHashOccurrences: allHashes.filter(hash => hash !== expectedHash).reduce((sum, hash) => sum + countLiteral(hash), 0),
              rawRole: root.getAttribute("role"),
              existingHashVisible: code.textContent?.trim() === expectedHash && !!code.getClientRects().length &&
                getComputedStyle(code).visibility !== "hidden",
              displayPresent: strong.textContent?.includes(expectedDisplay) === true,
              literalStrong: strong.textContent ?? "",
              visibleSafeIdentity: textNodes.join(" "),
              hasUnsafeVisibleMarker: /INERT_SYNTHETIC_PLACEHOLDER_|pricing-identity-fixture\.invalid/i.test(root.innerText),
              spinbuttons: root.querySelectorAll('input[type="number"]').length,
            };
          }, { expectedHash: hashes[i], expectedDisplay: i < 2 ? language.shared : language.unique, allHashes: hashes });
          const expression = "(()=>{const card=Array.from(document.querySelectorAll('section')).find(s=>s.querySelector(':scope > header > div')?.textContent.trim()===" + JSON.stringify(language.title) + ");return Array.from(card?.querySelectorAll('[role=group]')??[]).find(g=>Array.from(g.querySelectorAll('code')).some(c=>c.textContent.trim()===" + JSON.stringify(hashes[i]) + "))})()";
          const ax = await readAX(expression);
          const fieldExpression = "(()=>{const g=" + expression + ";return g?.querySelectorAll('input[type=number]')[1]})()";
          const fieldAX = await readAX(fieldExpression, true);
          const groupInFieldAncestry = fieldAX.backend !== ax.backend && fieldAX.ancestors.includes(ax.backend);
          check(dom.rawRole === "group" && dom.existingHashVisible && dom.displayPresent && dom.spinbuttons === 4 &&
            normalize(dom.visibleSafeIdentity).includes(i < 2 ? language.shared : language.unique) &&
            ax.role === "group" && fieldAX.role === "spinbutton" && fieldAX.name === normalize(language.output) && groupInFieldAncestry,
            "Actual group, effective visible identity, or exact accessible output field ancestry missing");
          const scope = normalize([ax.name, ax.description, ax.value].filter(Boolean).join(" "));
          witnesses.push({ index: i, scope, rawName: ax.name, literalName: ax.literalName, rawDescription: ax.description, rawValue: ax.value,
            literalStrong: literal(dom.literalStrong), visible: normalize(dom.visibleSafeIdentity), existingHashVisible: dom.existingHashVisible,
            ownVisibleHashOccurrences: dom.ownVisibleHashOccurrences, otherVisibleHashOccurrences: dom.otherVisibleHashOccurrences,
            groupInFieldAncestry, fieldName: fieldAX.name,
            unsafeMarker: dom.hasUnsafeVisibleMarker || hasUnsafeMarker(scope) || hasUnsafeMarker(dom.visibleSafeIdentity) ||
              hasUnsafeMarker([fieldAX.name,fieldAX.description,fieldAX.value].join(" ")) });
        }
      } finally { await cdp.detach(); }

      const [first, second, unique] = witnesses;
      const scopeUnique = normalize(first.scope).toLocaleLowerCase(language.locale) !== normalize(second.scope).toLocaleLowerCase(language.locale);
      const bothNamed = first.scope.includes(language.shared) && second.scope.includes(language.shared);
      const visibleUnique = normalize(first.visible).toLocaleLowerCase(language.locale) !== normalize(second.visible).toLocaleLowerCase(language.locale);
      const hashInAX = witnesses.some(item => hashes.some(hash => item.scope.toLowerCase().includes(hash.toLowerCase())));
      const allFieldAncestors = witnesses.every(item => item.groupInFieldAncestry);
      const noKeyUrlInIdentity = witnesses.every(item => !item.unsafeMarker);
      const visibleHashRepeated = witnesses.some(item => hashes.some(hash => item.visible.toLowerCase().includes(hash.toLowerCase())));
      const qualifierCoherent = (item, other) => {
        const otherTokens = new Set(tokens(other.visible));
        const scopeTokens = new Set(tokens(item.scope));
        return tokens(item.visible).some(token => !otherTokens.has(token) && scopeTokens.has(token));
      };
      const coherent = qualifierCoherent(first, second) && qualifierCoherent(second, first);
      const noExtraVisibleHashes = witnesses.every(item => item.ownVisibleHashOccurrences === 1 && item.otherVisibleHashOccurrences === 0);
      const publicIdDistinguishes = publicIds[0] !== publicIds[1] && [first, second].every((item, i) =>
        normalize(item.visible).includes(normalize(publicIds[i])) && normalize(item.scope).includes(normalize(publicIds[i])));
      const uniqueControl = unique.rawName === normalize(language.unique) &&
        !hashes.some(hash => unique.scope.toLowerCase().includes(hash.toLowerCase()));

      // Independent local edit/cancel control. Select by the invented fixture
      // identity ONLY to compare underlying row binding, not as user AX proof.
      const before = await Promise.all(hashes.map((_, i) => output(i).inputValue()));
      check(JSON.stringify(before) === JSON.stringify(expectedOutputs), "Wrong initial synthetic price values");
      await output(1).evaluate(el=>{
        const b=window.pricingIdentityBoundary;
        if(b.inputArm||b.inputEvents.length||el.disabled||el.type!=="number")throw Error("Invalid draft input arm");
        b.inputArm={node:el,used:false};
      });
      try {await output(1).fill("12.75")} finally {
        const used=await page.evaluate(()=>{
          const b=window.pricingIdentityBoundary,used=!!b.inputArm?.used;b.inputArm=null;return used;
        });
        check(used,"Exact middle output must receive actual native draft input");
      }
      const edited = await Promise.all(hashes.map((_, i) => output(i).inputValue()));
      check(JSON.stringify(edited) === JSON.stringify(["7", "12.75", "11"]), "Draft changes crossed between model identities");
      await card.getByRole("button", { name: language.cancel, exact: true }).click();
      await edit.waitFor({ state: "visible", timeout: 60000 });
      const summaryAfterCancel = await readSavedSummary();
      await edit.click();
      const reopened = await Promise.all(hashes.map((_, i) => output(i).inputValue()));
      check(JSON.stringify(reopened) === JSON.stringify(expectedOutputs), "Cancel incorrectly retained an unsubmitted price");
      const reopenedLabels = [];
      for (let i = 0; i < hashes.length; i++) {
        const g = row(i), strong = g.locator("strong");
        check(await g.count()===1 && await strong.count()===1, "Missing exact reopened model label");
        reopenedLabels.push({ label: literal(await strong.innerText()), aria: literal(await g.getAttribute("aria-label")) });
      }
      await card.getByRole("button", { name: language.cancel, exact: true }).click();
      await edit.waitFor({ state: "visible", timeout: 60000 });
      const summaryFinal = await readSavedSummary();
      await frames();
      // Candidate must visibly use the two legitimate distinct public IDs,
      // not an ordinal, ellipsis, secret or full URL. Unique third unchanged.
      const expectedLabels=[language.shared+" · "+publicIds[0],language.shared+" · "+publicIds[1],language.unique];
      const editorLabels = witnesses.map(w => w.literalStrong);
      const editorAXNames = witnesses.map(w => w.literalName);
      const exactLiteralPublicId=JSON.stringify(editorLabels)===JSON.stringify(expectedLabels)&&
        JSON.stringify(editorAXNames)===JSON.stringify(expectedLabels)&&
        witnesses.every((w,i)=>w.visible===normalize(expectedLabels[i]));
      const summarySnapshots = [summaryBefore,summaryAfterCancel,summaryFinal];
      const summaryStable = summarySnapshots.every(s => JSON.stringify(s.map(x=>x.label))===JSON.stringify(editorLabels)) &&
        reopenedLabels.every((x,i)=>x.label===editorLabels[i]&&x.aria===editorAXNames[i]);
      const summaryVisibility=summarySnapshots.every(s=>s.every(x=>
        x.fullyVisible&&x.noOverlap&&x.noEllipsis&&x.labelsCentered&&x.priceCentered));
      // True multi-line layout is the stress condition, not a fake proof
      // based on a wide viewport or an unrendered attribute.
      const longSummaryWrap=summarySnapshots.every(s=>
        s[0].labelLines>=2&&s[1].labelLines>=2&&s[2].labelLines>=1);
      const summaryNoNewRawIdentity = summarySnapshots.every(s=>s.every(x=>x.noNewRawIdentity)) &&
        reopenedLabels.every(x=>![x.label,x.aria].some(v=>hasUnsafeMarker(v)||hashes.some(h=>v.toLowerCase().includes(h.toLowerCase()))));
      const exactSummaryPublicId=summarySnapshots.every(s=>JSON.stringify(s.map(x=>x.label))===JSON.stringify(expectedLabels));
      const summaryAudit={summaryStable,summaryVisibility,summaryNoNewRawIdentity,exactSummaryPublicId,exactLiteralPublicId,longSummaryWrap,
        expectedLabels: expectedLabels.map(safeLiteral),
        summarySnapshots: summarySnapshots.map(s=>s.map(x=>({...x,label:safeLiteral(x.label)}))),
        reopenedLabels:reopenedLabels.map(x=>({label:safeLiteral(x.label),aria:safeLiteral(x.aria)})),
        editorLabels:editorLabels.map(safeLiteral),editorAXNames:editorAXNames.map(safeLiteral)};
      const audit = await page.evaluate(async () => {
        const f = window.atomicPricingFixture, a = window.pricingIdentityAudit,b=window.pricingIdentityBoundary;
        const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
        const snap = appStore.getSnapshot();
        return {
          unchanged: JSON.stringify(f.state) === JSON.stringify(a.expectedPricing),
          storeUnchanged: JSON.stringify(snap.pricing) === JSON.stringify(a.expectedPricing.global) &&
            JSON.stringify(snap.modelPricing) === JSON.stringify(a.expectedPricing.models),
          reads: a.gets.length, gotModels: a.gets.includes("/models"), gotPricing: a.gets.includes("/settings/token-pricing"),
          writes: f.writes.length, pending: f.pending.length, denied: a.denied.length, clicks: { ...a.clicks },
          modelReceipt:a.receipts.some(r=>r.path==="/models"&&r.parsed===1&&r.response.bodyUsed),
          pricingReceipt:a.receipts.some(r=>r.path==="/settings/token-pricing"&&r.parsed===1&&r.response.bodyUsed),
          bootDenied:b.denied.length,bootBlocked:b.blocked.length,inputArmed:!!b.inputArm,
          exactTrustedClicks:JSON.stringify(b.clicks)===JSON.stringify([{action:"edit",trusted:true},{action:"cancel",trusted:true},
            {action:"edit",trusted:true},{action:"cancel",trusted:true}]),
          inputEvents:b.inputEvents.slice(),submissions:b.submissions,openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,
        };
      });
      const controls = uniqueControl && bothNamed && allFieldAncestors && audit.unchanged && audit.storeUnchanged && audit.gotModels && audit.gotPricing &&
        audit.writes === 0 && audit.pending === 0 && audit.denied === 0 &&
        audit.clicks.edit === 2 && audit.clicks.cancel === 2 && audit.clicks.save === 0 && audit.clicks.other === 0 && audit.clicks.untrusted === 0 &&
        audit.modelReceipt&&audit.pricingReceipt&&!audit.bootDenied&&!audit.bootBlocked&&!audit.inputArmed&&audit.exactTrustedClicks&&
        audit.inputEvents.length===1&&audit.inputEvents[0].trusted===true&&audit.inputEvents[0].middleOutput===true&&
        !audit.submissions&&!audit.openCalls&&!audit.clipboardCalls&&!audit.fileCalls&&
        JSON.stringify([actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,requestFailures].map(x=>x.length))===JSON.stringify(begin);
      check(controls, "Unchanged unique group, independent edit/cancel, or strict GET-only controls failed");
      // An already distinct baseline scope is an exclusion. A new candidate
      // after actual ambiguous baseline must ALSO use safe visible context.
      const safeIdentity = scopeUnique && visibleUnique && coherent && allFieldAncestors && noKeyUrlInIdentity &&
        !hashInAX && !visibleHashRepeated && noExtraVisibleHashes;
      results.push({
        locale: language.locale, mode: language.mode, baselineAmbiguous: !scopeUnique, scopeUnique, visibleUnique,
        safeIdentity, supplement: summaryAudit, qualifierCoherent: coherent, hasRawHashInAX: hashInAX,
        publicIdDistinguishes, noExtraVisibleHashes, noKeyUrlInIdentity, allFieldAncestors,
        safeIdentityKind: !safeIdentity ? "none-confirmed" : publicIdDistinguishes ? "visible-public-model-id" : "other-safe-visible-qualifier-or-ordinal",
        repeatedVisibleHashOutsideOldCode: visibleHashRepeated,
        classification: !scopeUnique ? "actual-AX-scope-collision" :
          safeIdentity ? "distinct-safe-visible-AX-context" : "already-distinct-scope-review-do-not-manufacture-red",
        witnesses: witnesses.map(item => ({
          fixtureRow: item.index + 1, actualGroupName: safeString(item.rawName),
          actualGroupDescription: safeString(item.rawDescription), actualGroupValue: safeString(item.rawValue),
          visibleSafeIdentity: safeString(item.visible), existingHashVisible: item.existingHashVisible,
          ownVisibleHashOccurrences: item.ownVisibleHashOccurrences, otherVisibleHashOccurrences: item.otherVisibleHashOccurrences,
          groupInFieldAncestry: item.groupInFieldAncestry, fieldName: safeString(item.fieldName), unsafeMarker: item.unsafeMarker,
        })),
        controls: { uniqueControl, allFieldAncestors, before, edited, reopened, ...audit },
        passed:safeIdentity&&publicIdDistinguishes&&exactLiteralPublicId&&summaryStable&&summaryVisibility&&
          summaryNoNewRawIdentity&&exactSummaryPublicId&&longSummaryWrap,
      });
      console.log("SYNTHETIC PRICING SUMMARY LONG ID GEOMETRY",JSON.stringify(results.at(-1)));
    }
  } finally {
    await page.unroute("**/*", guard);await page.context().unroute("**/*",guard);
    page.off("popup", onPopup);page.off("download", onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onHttp);page.off("requestfailed",onFail);
  }
  return {
    passed: results.length === cases.length && results.every(r => r.passed) && clean(),
    // Candidate-positive long-identity geometry only; original V4 already
    // qualified the separate identity issue. Never treat this as a new RED.
    geometryOnly:true,
    geometryPassed:results.filter(r=>r.passed).length,
    results, actualTransport: actualTransport.length, popups: popups.length, downloads: downloads.length,
    pickers:pickers.length,pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,requestFailures,
    actualProviderCalls: 0, actualPriceWrites: 0, syntheticOnly: true,
  };
}
