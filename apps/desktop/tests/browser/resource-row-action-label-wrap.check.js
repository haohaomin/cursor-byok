// Pure GET synthetic ordinary resource action button label layout; visual/AX inspection ONLY.
// Never activate a resource button, delete, refresh, switch, select, export,
// import, provider action, or login. Run in an isolated, strict loopback runner.
async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const norm = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const boot = new URL(page.url()), origin = boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && boot.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="resource-row-action-label-wrap-v1"),
    "Strict exact inert loopback bootstrap before app load");
  const entryPrefix = "/__byok-api__/tests/browser/plugin-manager.html";
  const accountDisplayName="Synthetic public Beta";
  const actionLabels={
    short:{"en-US":"View sample summary","zh-CN":"查看示例摘要"},
    long:{"en-US":"Display the complete synthetic account summary with current status, available options, and historical activity for review","zh-CN":"查看示例账号的完整公开状态摘要、目前可用选项、以往活动记录和仅供界面展示的详细说明（全部内容均为虚构示例）"},
  };
  const accountIdPrefix = "00000000-0000-4000-8000-00000000";
  const currentAccountDisplayName = "Synthetic public Alpha";
  const redact = value => String(value).replace(/00000000-0000-4000-8000-00000000\d{4}/gi, "[opaque]");
  const hasOpaque = (...values) => values.some(value => String(value ?? "").toLowerCase().includes(accountIdPrefix.toLowerCase()));
  const cases = [], deniedTransport = [], pageErrors = [], consoleErrors = [], httpErrors = [], requestFailures = [], popups = [], downloads = [], pickers=[];
  const onPageError = error => pageErrors.push(redact(error?.stack || error));
  const onConsole = msg => { if (msg.type() === "error") consoleErrors.push(redact(msg.text())); };
  const onResponse = res => { if (res.status() >= 400) httpErrors.push({ status: res.status(), pathname: redact(new URL(res.url()).pathname) }); };
  const onPopup = p => {popups.push("unexpected popup");void p.close().catch(()=>{})};
  const onDownload = d => {downloads.push("unexpected download");void d.cancel().catch(()=>{})};
  const onPicker = ()=>pickers.push("unexpected picker");
  const onFail=r=>requestFailures.push({method:r.method(),pathname:redact(new URL(r.url()).pathname),error:r.failure()?.errorText??null});
  // Only same-origin static GET may fall back to the caller's strict
  // context guard. Actual HTTP API transport is never allowed, including GET.
  // fallback(), not continue(), preserves that outer guard.
  const guard = async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method().toUpperCase();
    if (method!=="GET" || (!["data:","blob:"].includes(url.protocol) &&
        (url.origin !== origin || /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(url.pathname)))) {
      deniedTransport.push({ origin: url.origin, pathname: redact(url.pathname), method });
      await route.abort("blockedbyclient");
      return;
    }
    await route.fallback();
  };
  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);
  page.on("popup", onPopup);
  page.on("download", onDownload);
  page.on("filechooser",onPicker);page.on("requestfailed",onFail);
  await page.context().route("**/*",guard);await page.route("**/*", guard);
  await page.addInitScript(()=>{
    if(window!==window.top)return;
    const u=new URL(location.href),locale=u.searchParams.get("locale"),mode=u.searchParams.get("resourceGroupIdentity");
    if(u.pathname!=="/__byok-api__/tests/browser/plugin-manager.html"||u.hash!=="#/plugins"||
      !["zh-CN","en-US"].includes(locale)||mode!=="D-single"||
      [...u.searchParams].length!==2||"__TAURI_INTERNALS__" in window)
      throw Error("Unexpected non-synthetic resource manager startup");
    const b=window.resourceManagerBoundary={locale,mode,bootTime:performance.timeOrigin,fetchAssignments:0,denied:[],blocked:[],
      ready:false,openArm:null,closeArm:null,opens:0,closes:[],activationKeys:0,tabKeys:0,inputs:0,submits:0,
      openCalls:0,clipboardCalls:0,fileCalls:0,commitReads:0};
    const prefix="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status",
      "/plugins","/plugins/runtime","/settings/theme","/settings/desktop","/settings/commit"]);
    const refuse=(m,u,why)=>{b.denied.push({method:m,path:u.pathname.replace(/00000000-0000-4000-8000-00000000\d{4}/gi,"[opaque]"),why});
      return Promise.resolve(Response.json({message:"Strict synthetic manager GET-only boundary"},{status:403}))};
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))
        return refuse(m,u,"non-read, body, or external");
      if(raw.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return refuse(m,u,"raw API");
        const p=u.pathname.slice(prefix.length);
        if(!allowed.has(p))return refuse(m,u,"unknown read/operation");
        if(p==="/llm-calls"?u.search!=="?limit=200":p!=="/overview"&&!!u.search)return refuse(m,u,"unexpected query");
        if(p==="/settings/commit"){
          b.commitReads++;
          // Nonempty matched fictional prompt, never an automatic locale write.
          return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:locale,default_prompt:"FIXTURE ONLY"}));
        }
      }
      return fn.call(window,input,init);
    };
    let current=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,
      set:fn=>{b.fetchAssignments++;current=wrap(fn)}});
    const trim=v=>String(v??"").replace(/\s+/g," ").trim();
    const stop=(e,why)=>{b.blocked.push({kind:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target.closest("button"):null;
      const opener=b.openArm,close=b.closeArm,owner=el?.closest('[role="dialog"][aria-modal="true"]');
      const label=trim(el?.textContent);
      if(b.ready&&e.isTrusted&&el&&!el.disabled&&location.hash==="#/plugins"){
        if(opener&&opener.node===el&&b.opens===0&&
          label===(locale==="zh-CN"?"账号管理":"Manage accounts")&&!owner){
          b.openArm=null;b.opens++;return;
        }
        if(close&&close.kind==="cancel"&&close.owner===owner&&close.node===el&&b.opens===1&&b.closes.length===0&&
          el.closest("footer")&&label===(locale==="zh-CN"?"取消":"Cancel")){
          b.closeArm=null;b.closes.push({kind:"cancel",trusted:true});return;
        }
      }
      stop(e,"only exact armed real manager opener/cancel");
    },true);
    document.addEventListener("keydown",e=>{
      if(e.key==="Enter"||e.key===" "){b.activationKeys++;stop(e,"no resource activation key");return}
      if(e.key==="Tab"){
        if(!e.isTrusted||!b.ready||b.opens!==1||b.closes.length||e.shiftKey||e.altKey||e.ctrlKey||e.metaKey||
           !e.target?.closest?.("[role=dialog][aria-modal=true]"))return stop(e,"Only actual forward Tab inside manager");
        b.tabKeys++;return;
      }
      if(e.key==="Escape"){
        const arm=b.closeArm,active=document.activeElement;
        if(b.ready&&e.isTrusted&&arm?.kind==="escape"&&arm.owner?.isConnected&&arm.owner.contains(active)&&
          e.target===active&&location.hash==="#/plugins"&&b.opens===1&&b.closes.length===0){
          b.closeArm=null;b.closes.push({kind:"escape",trusted:true});return;
        }
        stop(e,"only exact armed manager Escape");
      }
    },true);
    for(const k of ["input","change"])document.addEventListener(k,e=>{b.inputs++;stop(e,"no input/control activation")},true);
    document.addEventListener("submit",e=>{b.submits++;stop(e,"no submit")},true);
    window.open=()=>{b.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardCalls++;throw Error("No clipboard")},async writeText(){b.clipboardCalls++;throw Error("No clipboard")},
      async read(){b.clipboardCalls++;throw Error("No clipboard")},async write(){b.clipboardCalls++;throw Error("No clipboard")}
    }});
    for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,n,{configurable:true,value:async()=>{b.fileCalls++;throw Error("No picker")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileCalls++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileCalls++;return}return picker.apply(this,args);
    };
  });

  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const textShape = {
    "en-US": {
      manage: "Manage accounts", title: "Account refresh fixture accounts",
      cancel: "Cancel", useVisible: "Use this account", currentAX: "Current account: " + currentAccountDisplayName,
      useAX: "Use account " + accountDisplayName,
      deleteVisible:"Delete",single:"Test accounts",
    },
    "zh-CN": {
      manage: "账号管理", title: "Account refresh fixture 账号管理",
      cancel: "取消", useVisible: "使用此账号", currentAX: "当前账号：" + currentAccountDisplayName,
      useAX: "使用账号 " + accountDisplayName,
      deleteVisible:"删除",single:"测试账号",
    },
  };
  const groupSpec = (type, zh, en) => ({ type, name: { "zh-CN": zh, "en-US": en } });
  const modeSpec={id:"D-single",viewport:{width:1120,height:800},groups:[
    groupSpec("account",textShape["zh-CN"].single,textShape["en-US"].single),
  ]};

  try {
    for (const locale of ["en-US", "zh-CN"]) {
      const L = textShape[locale];
      for (const mode of [modeSpec]) {
        await page.setViewportSize(mode.viewport);
        const entry = new URL(entryPrefix + "?locale=" + locale + "&resourceGroupIdentity=" + mode.id + "#/plugins", origin);
        await page.goto(entry.href, { waitUntil: "domcontentloaded" });
        check(new URL(page.url()).origin === origin, "Fixture changed origin");
        await page.waitForFunction(async()=>{
          if(!window.managerFixture)return false;
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
          const s=appStore.getSnapshot();
          return !s.busy&&s.pluginListRead.status==="ready"&&s.plugins.some(p=>p.id==="fixture.manager");
        },null,{timeout:30000});
        await frames();
        const opener = page.getByRole("button", { name: L.manage, exact: true });
        await opener.waitFor({ state: "visible", timeout: 60000 });

        await page.evaluate(async ({ groups, accountDisplayName, currentAccountDisplayName, accountIdPrefix, cancelText, locale, mode, actionLabels }) => {
          const f = window.managerFixture, b=window.resourceManagerBoundary, u=new URL(location.href);
          if(!f||!b||u.pathname!=="/__byok-api__/tests/browser/plugin-manager.html"||u.hash!=="#/plugins"||
            u.searchParams.get("locale")!==locale||u.searchParams.get("resourceGroupIdentity")!==mode||
            [...u.searchParams].length!==2||b.locale!==locale||b.mode!==mode||b.bootTime!==performance.timeOrigin||
            b.ready||b.openArm||b.closeArm||b.denied.length||b.blocked.length||b.fetchAssignments<2||
            b.opens||b.closes.length||b.inputs||b.submits||window.resourceGroupIdentityAudit||"__TAURI_INTERNALS__" in window||
            f.events.some(e=>e!=="snapshot"))throw Error("Fresh read-only neutral manager setup not clean");
          const prototypeGroup = f.plugin.resources[0], prototypeItem = prototypeGroup.resources[0];
          if (!prototypeGroup || !prototypeItem) throw Error("Expected synthetic directory missing");
          // Host contract: validate_definition requires a nonempty provider
          // list, and registry::descriptor returns selection only for groups
          // consumed by a provider. Every group here has one inert provider,
          // no model sync capability, and a valid resourceType reference.
          // Nonempty host selections default to the first record. Use two
          // rows per group: selected first; unselected second. This preserves
          // a legitimate keyboard-focusable Use-this-account control.
          const fakeId = (i, j) => accountIdPrefix + String(i * 2 + j + 1).padStart(4, "0");
          // Same blank fictional SVG as old fixture, but canonical server
          // descriptor icon_data_url encoding (no files).
          f.plugin.icon="data:image/svg+xml;base64,"+btoa('<svg xmlns="http://www.w3.org/2000/svg"/>');
          f.plugin.providers = groups.map(g => ({
            id: "fixture-provider-" + g.type, pluginId: f.plugin.id,
            displayName: { "zh-CN": "合成提供方", "en-US": "Synthetic provider" },
            description: null, providerType: "openai", resourceType: g.type,
            hasModels: false, configured: true, models: [],
          }));
          f.plugin.resources = groups.map((g, i) => ({
            ...prototypeGroup,
            type: g.type,
            displayName: g.name,
            add: [], import: null, actions: [
              {id:"fixture-summary-short",displayName:actionLabels.short,description:null,target:"resource",destructive:false,automation:null},
              {id:"fixture-summary-long",displayName:actionLabels.long,description:null,target:"resource",destructive:false,automation:null},
            ],
            canRefresh: false, canExport: false, canRemove: true,
            selection: { resourceId: fakeId(i, 0), autoSwitch: false },
            resources: [0, 1].map(j => ({
              ...prototypeItem, id: fakeId(i, j),
              displayName: j === 0 ? currentAccountDisplayName : accountDisplayName,
              enabled: true, description:null, state: { status: "ready" },
              metrics: [], createdAtMs: 100 + i * 2 + j, automations: {},
            })),
          }));
          const prior = window.fetch;
          const a = window.resourceGroupIdentityAudit = {
            gets: [], denied: [], groupClicks: [], store: null,
          };
          window.fetch = async (input, init) => {
            const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
            const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
            const prefix = "/__byok-api__/api/";
            const path = url.pathname;
            const suffix = path.startsWith(prefix) ? path.slice(prefix.length) : "";
            // Even GET resource/action/OAuth/export/refresh operations are
            // disallowed; directory and normal in-memory startup reads only.
            if (url.origin !== location.origin || method !== "GET" || !suffix ||
                /(?:^|\/)(?:resources|actions|oauth|export|import|refresh|discover|test|open-external-url|copy)(?:\/|$)/i.test(suffix) ||
                (suffix.startsWith("plugins/") && suffix !== "plugins/runtime")) {
              a.denied.push({ method, path: path.replace(/00000000-0000-4000-8000-00000000\d{4}/g, "[opaque]"), origin: url.origin });
              return Response.json({ message: "Blocked outside read-only synthetic directory" }, { status: 403 });
            }
            a.gets.push(path);
            return prior(input, init);
          };
          // Capture guard for the whole manager. A mistaken activation
          // of ANY modal button other than the actual safe Cancel footer
          // is trapped before React. This includes provider actions, OK,
          // resource Use/Enable/Delete and all possible new controls.
          document.addEventListener("click", e => {
            const target = e.target instanceof Element ? e.target.closest("button") : null;
            const owner = target?.closest('[role="dialog"]');
            const safeCancel = owner && target.closest("footer") && target.textContent?.trim() === cancelText;
            if (owner && !safeCancel) {
              a.groupClicks.push({ trusted: e.isTrusted, text: (target.textContent?.trim() ?? "").replace(/00000000-0000-4000-8000-00000000\d{4}/gi, "[opaque]"), role: target.getAttribute("role") });
              e.preventDefault();
              e.stopImmediatePropagation();
            }
          }, true);
          const { appStore } = await import("/__byok-api__/src/shared/store/appStore.ts");
          await appStore.refreshPlugins();
          const actual = appStore.getSnapshot().plugins.find(p => p.id === f.plugin.id);
          a.store = {
            pluginCount: appStore.getSnapshot().plugins.length,
            ready:appStore.getSnapshot().pluginListRead.status==="ready",
            canonicalIcon:actual?.icon===f.plugin.icon&&f.plugin.icon.startsWith("data:image/svg+xml;base64,"),
            providers: actual?.providers.map(p => ({
              id: p.id, type: p.providerType, resourceType: p.resourceType,
              configured: p.configured, inert: !p.hasModels && p.models.length === 0,
              nameNonempty: typeof p.displayName === "string" ? !!p.displayName.trim() : !!Object.values(p.displayName ?? {}).length,
            })),
            groups: actual?.resources.map(g => ({
              type: g.type, names: g.displayName, count: g.resources.length,
              sameAccountPair: g.resources.length === 2 && g.resources[0].displayName === currentAccountDisplayName &&
                g.resources[1].displayName === accountDisplayName,
              displayOnlyShape: !g.canRefresh && !g.canExport && g.canRemove && g.actions.length === 2 && g.add.length === 0 && g.import === null &&
                g.actions.every((a,i)=>a.id===(i===0?"fixture-summary-short":"fixture-summary-long")&&a.target==="resource"&&!a.destructive&&a.automation===null&&a.description===null&&
                  ["en-US","zh-CN"].every(language=>a.displayName[language]===actionLabels[i===0?"short":"long"][language]))&&
                g.resources.every(r => r.enabled && r.description === null && r.metrics.length === 0 && r.state.status === "ready"),
              selectionFirst: g.selection?.resourceId === g.resources[0]?.id && g.selection?.autoSwitch === false,
            })),
          };
          if(b.denied.length||b.blocked.length||b.opens||b.closes.length||f.events.some(e=>e!=="snapshot"))
            throw Error("Unexpected startup operation before manager can open");
          b.ready=true;
        }, { groups: mode.groups, accountDisplayName, currentAccountDisplayName, accountIdPrefix, cancelText: L.cancel, locale, mode:mode.id, actionLabels });

        const before = await page.evaluate(() => window.resourceGroupIdentityAudit.store);
        check(before?.pluginCount === 1 && before.ready && before.canonicalIcon && Array.isArray(before.providers) && before.providers.length === mode.groups.length &&
          before.providers.every((p, i) => p.id === "fixture-provider-" + mode.groups[i].type && p.type === "openai" &&
            p.resourceType === mode.groups[i].type && p.configured && p.inert && p.nameNonempty) &&
          Array.isArray(before.groups) && before.groups.length === mode.groups.length &&
          before.groups.every((g, i) => g.type === mode.groups[i].type && g.count === 2 && g.sameAccountPair &&
            g.displayOnlyShape && g.selectionFirst && g.names[locale] === mode.groups[i].name[locale]),
            "Actual accepted synthetic directory shape mismatch: " + JSON.stringify(before));

        // This is the only opening activation. It opens a local management
        // modal, not a resource command. auto-refresh is disabled above.
        check(await opener.count()===1&&await opener.isEnabled(),"Unique actual manager opener");
        await opener.evaluate((el,name)=>{
          const b=window.resourceManagerBoundary;
          if(!b.ready||b.openArm||b.opens||el.disabled||el.textContent.trim()!==name||location.hash!=="#/plugins")
            throw Error("Invalid manager opener arm");
          b.openArm={node:el};
        },L.manage);
        await opener.click();
        const manager = page.getByRole("dialog", { name: L.title, exact: true });
        await manager.waitFor({ state: "visible", timeout: 60000 });

        const group=manager.locator('[role="group"][aria-labelledby]');
        check(await group.count()===1,"Expected original single named resource group");
        check(await group.getByRole("button",{name:L.currentAX,exact:true}).count()===1&&
          await group.getByRole("button",{name:L.currentAX,exact:true}).isDisabled()&&
          await group.getByRole("button",{name:L.useAX,exact:true}).count()===1&&
          await group.getByRole("button",{name:L.useAX,exact:true}).isEnabled(),"Ordinary resource controls missing");
        check(!hasOpaque(await manager.innerText()),"Opaque identifier leaked");
        const shortLabel=actionLabels.short[locale],longLabel=actionLabels.long[locale];
        check(await group.getByRole("button",{name:shortLabel,exact:true}).count()===2&&
          await group.getByRole("button",{name:longLabel,exact:true}).count()===2&&
          await group.getByRole("button",{name:L.deleteVisible,exact:true}).count()===2,
          "Both accepted resource rows must render the actual short, long and legacy buttons");
        const targets=[
          {key:"short",label:shortLabel,text:shortLabel,rowName:currentAccountDisplayName,count:2,index:0},
          {key:"legacyUse",label:L.useAX,text:L.useVisible,rowName:accountDisplayName,count:1,index:0},
          {key:"long",label:longLabel,text:longLabel,rowName:currentAccountDisplayName,count:2,index:0},
        ];
        const phaseSizes=[{tag:"wide",width:1120,height:800},{tag:"narrow",width:620,height:700},{tag:"restored",width:1120,height:800}];
        const observations=[];
        for(const phase of phaseSizes){
          await page.setViewportSize({width:phase.width,height:phase.height});await frames();
          const measured=[];
          for(const target of targets){
            const matches=group.getByRole("button",{name:target.label,exact:true});
            check(await matches.count()===target.count,"Actual accepted button name missing or duplicated unexpectedly");
            const loc=matches.nth(target.index);
            const heading=group.getByText(target.rowName,{exact:true});
            check(await heading.count()===1&&await heading.isVisible()&&await loc.isVisible()&&await loc.isEnabled(),
              "Actual row/control not rendered and enabled");
            // Normal vertical positioning of the ordinary title only.
            // Do not scroll the potentially oversized long action itself;
            // focusing it later is a separate keyboard trace.
            await heading.scrollIntoViewIfNeeded();await frames();
            const info=await loc.evaluate((el,{rowName,text})=>{
              const actions=el.parentElement,card=actions?.parentElement,column=card?.firstElementChild;
              const header=column?.querySelector(":scope > strong"),owner=el.closest('[role="dialog"][aria-modal="true"]');
              if(!el.isConnected||el.tagName!=="BUTTON"||el.disabled||!owner||!card||card.children[1]!==actions||
                !header||header.textContent.trim()!==rowName||el.textContent!==text)return {valid:false};
              const e=el.getBoundingClientRect(),a=actions.getBoundingClientRect(),r=card.getBoundingClientRect(),m=owner.getBoundingClientRect();
              const box=q=>({left:q.left,right:q.right,top:q.top,bottom:q.bottom,width:q.width,height:q.height});
              const clip={left:0,right:innerWidth,top:0,bottom:innerHeight};
              const horizontalAncestors=[];
              for(let p=el;p;p=p.parentElement){
                const ps=getComputedStyle(p),q=p.getBoundingClientRect(),left=q.left+p.clientLeft,top=q.top+p.clientTop;
                if(/(?:auto|scroll|hidden|clip)/.test(ps.overflowX)){
                  clip.left=Math.max(clip.left,left);clip.right=Math.min(clip.right,left+p.clientWidth);
                  horizontalAncestors.push({overflowX:ps.overflowX,scrollLeft:p.scrollLeft,scrollWidth:p.scrollWidth,clientWidth:p.clientWidth,
                    left,right:left+p.clientWidth});
                }
                if(/(?:auto|scroll|hidden|clip)/.test(ps.overflowY)){
                  clip.top=Math.max(clip.top,top);clip.bottom=Math.min(clip.bottom,top+p.clientHeight);
                }
                if(p===owner)break;
              }
              const range=document.createRange();range.selectNodeContents(el);
              const raw=[...range.getClientRects()].filter(q=>q.width>0&&q.height>0);
              const lines=[...new Set(raw.map(q=>Math.round(q.top)))];
              const ownLeft=Math.max(e.left,a.left,r.left),ownRight=Math.min(e.right,a.right,r.right);
              const insideOwn=raw.length>0&&raw.every(q=>q.left>=ownLeft-2&&q.right<=ownRight+2&&q.top>=e.top-2&&q.bottom<=e.bottom+2);
              const insideHorizontalClip=raw.length>0&&raw.every(q=>q.left>=clip.left-2&&q.right<=clip.right+2);
              const buttonFitsCard=e.left>=r.left-2&&e.right<=r.right+2&&e.left>=clip.left-2&&e.right<=clip.right+2;
              const beyondCard=raw.some(q=>q.left<r.left-2||q.right>r.right+2);
              const genuinelyClipped=raw.some(q=>q.left<clip.left-2||q.right>clip.right+2);
              const hitSamples=raw.flatMap(q=>{
                const l=Math.max(q.left,clip.left),rr=Math.min(q.right,clip.right),
                  t=Math.max(q.top,clip.top),bb=Math.min(q.bottom,clip.bottom);
                if(rr-l<2||bb-t<2)return [];
                const h=document.elementFromPoint((l+rr)/2,(t+bb)/2);
                return [!!h&&(h===el||el.contains(h))];
              });
              let lastBox=null;
              const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
              let node,last=null;while((node=walker.nextNode()))if(node.data.length)last=node;
              if(last){const z=document.createRange();z.setStart(last,last.length-1);z.setEnd(last,last.length);
                const lr=z.getBoundingClientRect();lastBox=box(lr);}
              const lastCharOutside=!!lastBox&&(lastBox.left<clip.left-2||lastBox.right>clip.right+2);
              const hiddenLastCharCut=!!lastBox&&horizontalAncestors.some(h=>["hidden","clip"].includes(h.overflowX)&&
                (lastBox.left<h.left-2||lastBox.right>h.right+2));
              const centerX=(e.left+e.right)/2,centerY=(e.top+e.bottom)/2,center=document.elementFromPoint(centerX,centerY);
              const centerHit=!!center&&(center===el||el.contains(center));
              const style=getComputedStyle(el),noHorizontalScroll=horizontalAncestors.every(h=>Math.abs(h.scrollLeft)<=1);
              return {valid:true,tag:el.tagName,element:box(e),card:box(r),actions:box(a),dialog:box(m),clip,
                rects:raw.map(box),lastBox,lineCount:lines.length,insideOwn,insideHorizontalClip,buttonFitsCard,beyondCard,genuinelyClipped,
                lastCharOutside,hiddenLastCharCut,visibleHit:hitSamples.some(Boolean),centerHit,noHorizontalScroll,
                scrollOverflow:el.scrollWidth-el.clientWidth,whiteSpace:style.whiteSpace,overflowWrap:style.overflowWrap,
                horizontalAncestors,textExact:el.textContent===text};
            },target);
            check(info.valid&&info.textExact&&info.rects.length>0&&info.lastBox&&info.visibleHit&&info.noHorizontalScroll,
              "Actual visible button text/row geometry and unscrolled horizontal baseline not qualified");
            measured.push({key:target.key,...info});
          }
          const by=new Map(measured.map(z=>[z.key,z]));
          // Multiword long label, not random unbroken secret-like data.
          // Its actual button can auto-grow; scrollWidth alone is not an
          // oracle. Require actual hidden ancestor and last glyph clipping.
          const fits=m=>m.insideOwn&&m.insideHorizontalClip&&m.buttonFitsCard&&m.centerHit&&m.scrollOverflow<=2;
          const healthy=[by.get("short"),by.get("legacyUse")].every(m=>fits(m)&&m.lineCount===1);
          const long=by.get("long"),longFits=fits(long);
          const clippedLong=healthy&&!longFits&&long.beyondCard&&long.genuinelyClipped&&
            long.lastCharOutside&&long.hiddenLastCharCut&&long.noHorizontalScroll&&long.lineCount===1&&long.whiteSpace==="nowrap";
          observations.push({phase:phase.tag,viewport:{width:phase.width,height:phase.height},healthy,longFits,clippedLong,measurements:measured});
        }
        const healthyControls=observations.every(o=>o.healthy);
        const complete=observations.length===3&&observations.every(o=>o.measurements.length===3);
        check(complete&&healthyControls,"Existing short custom label or ordinary Use visual control not qualified");

        // Separate actual native Tab trace, AFTER all unscrolled horizontal
        // measurements. Never activate any focused action. Focus-scroll
        // cannot be mistaken for the measured horizontal clipping above.
        const cdp=await page.context().newCDPSession(page);
        const focusSteps=[],seen=new Set();let existingNamedControl=null;
        const getBackend=async expression=>{
          const {result}=await cdp.send("Runtime.evaluate",{expression,returnByValue:false});
          check(!!result.objectId,"Missing actual focused DOM node");
          try {const {node}=await cdp.send("DOM.describeNode",{objectId:result.objectId});return node.backendNodeId;}
          finally {await cdp.send("Runtime.releaseObject",{objectId:result.objectId});}
        };
        try{
          await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
          const groupBackendId=await getBackend("document.querySelector('[role=dialog][aria-modal=true] [role=group][aria-labelledby]')");
          const cancel=manager.getByRole("button",{name:L.cancel,exact:true});await cancel.focus();
          check(await cancel.evaluate(el=>el===document.activeElement),"Safe starting footer focus missing");
          for(let n=0;n<45&&(seen.size<4||!existingNamedControl);n++){
            await page.keyboard.press("Tab");await frames();
            const dom=await manager.evaluate((owner,{shortLabel,longLabel,useName,names})=>{
              const el=document.activeElement;
              if(!el||!owner.contains(el))return {inside:false};
              const group=el.closest('[role="group"][aria-labelledby]'),text=String(el.textContent??"").trim();
              const target=text===shortLabel?"short":text===longLabel?"long":text===useName?"legacyUse":null;
              if(!group||!target)return {inside:true,target:null};
              const actions=el.parentElement,card=actions?.parentElement,column=card?.firstElementChild,header=column?.querySelector(":scope > strong");
              const row=header?.textContent?.trim()??null;
              const r=el.getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
              return {inside:true,target,row,validRow:names.includes(row)&&card?.children[1]===actions,tag:el.tagName,enabled:!el.disabled,
                docFocus:document.hasFocus(),focusVisible:el.matches(":focus-visible"),centerHit:!!hit&&(hit===el||el.contains(hit))};
            },{shortLabel,longLabel,useName:L.useVisible,names:[currentAccountDisplayName,accountDisplayName]});
            check(dom.inside,"Trusted Tab unexpectedly left management dialog");
            if(!dom.target)continue;
            check(dom.validRow&&dom.tag==="BUTTON"&&dom.enabled&&dom.docFocus&&dom.focusVisible,"Actual focus witness did not resolve to its real resource row");
            const key=dom.row+":"+dom.target;
            if(dom.target==="legacyUse"?!!existingNamedControl:seen.has(key))continue;
            const backend=await getBackend("document.activeElement");
            const {nodes}=await cdp.send("Accessibility.getFullAXTree");
            const button=nodes.find(q=>q.backendDOMNodeId===backend),gax=nodes.find(q=>q.backendDOMNodeId===groupBackendId);
            check(button&&!button.ignored&&gax&&!gax.ignored,"Focused button/original group missing from native AX");
            const byId=new Map(nodes.map(q=>[q.nodeId,q]));
            let a=button,belongs=false;const visited=new Set();
            while(a&&!visited.has(a.nodeId)){
              if(a.nodeId===gax.nodeId){belongs=true;break}
              visited.add(a.nodeId);a=byId.get(a.parentId)??nodes.find(q=>q.childIds?.includes(a.nodeId));
            }
            const focused=(button.properties??[]).find(q=>q.name==="focused")?.value?.value===true;
            const name=norm(button.name?.value),description=norm(button.description?.value),groupName=norm(gax.name?.value);
            const expected=dom.target==="short"?shortLabel:dom.target==="long"?longLabel:L.useAX;
            check(focused&&belongs&&button.role?.value==="button"&&gax.role?.value==="group"&&groupName===mode.groups[0].name[locale]&&
              name===norm(expected)&&!hasOpaque(name,description,groupName),"Existing full computed AX action name or group/focus changed");
            const witness={key,row:dom.row,target:dom.target,name,description,groupName,focused,belongs,centerHit:dom.centerHit};
            if(dom.target==="legacyUse"){
              check(dom.row===accountDisplayName,"Legacy Use button belongs to the wrong row");
              existingNamedControl=witness;
            }else{seen.add(key);focusSteps.push(witness);}
          }
          check(focusSteps.length===4&&!!existingNamedControl&&
            focusSteps.map(w=>w.key).join("|")===[currentAccountDisplayName+":short",currentAccountDisplayName+":long",
              accountDisplayName+":short",accountDisplayName+":long"].join("|"),
            "Expected actual native Tab to both full action labels in both resource rows, in source order");
        }finally{await cdp.detach();}
        await manager.evaluate(owner=>{
          const b=window.resourceManagerBoundary;
          if(b.closeArm||b.closes.length||!owner.contains(document.activeElement)||b.opens!==1)throw Error("Invalid safe Escape arm");
          b.closeArm={kind:"escape",owner};
        });
        await page.keyboard.press("Escape");
        await manager.waitFor({state:"hidden",timeout:60000});await frames();
        const restored=await opener.evaluate(el=>document.activeElement===el);
        check(restored,"Original local manager opener did not regain focus");
        const audit=await page.evaluate(()=>{
          const f=window.managerFixture,a=window.resourceGroupIdentityAudit,b=window.resourceManagerBoundary;
          return {snapshots:f.events.filter(e=>e==="snapshot").length,otherEvents:f.events.filter(e=>e!=="snapshot").length,gets:a.gets.length,
            denied:a.denied.length,groupClicks:a.groupClicks.length,startupDenied:b.denied.length,startupBlocked:b.blocked.length,
            fetchAssignments:b.fetchAssignments,opens:b.opens,closes:b.closes.slice(),openArmed:!!b.openArm,closeArmed:!!b.closeArm,
            activationKeys:b.activationKeys,tabKeys:b.tabKeys,inputs:b.inputs,submits:b.submits,openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls};
        });
        check(audit.snapshots>=1&&audit.gets>=1&&audit.otherEvents===0&&audit.denied===0&&audit.groupClicks===0&&
          audit.startupDenied===0&&audit.startupBlocked===0&&audit.fetchAssignments>=3&&audit.opens===1&&
          audit.closes.length===1&&audit.closes[0].kind==="escape"&&audit.closes[0].trusted===true&&
          !audit.openArmed&&!audit.closeArmed&&!audit.activationKeys&&audit.tabKeys>=5&&!audit.inputs&&!audit.submits&&!audit.openCalls&&!audit.clipboardCalls&&!audit.fileCalls,
          "Resource operation occurred during pure label geometry and focus inspection");
        const narrow=observations.find(o=>o.phase==="narrow");
        const pass=restored&&observations.every(o=>o.longFits)&&narrow.measurements.find(m=>m.key==="long").lineCount>=2;
        const qualifiedActionLabelClip=restored&&narrow.clippedLong;
        cases.push({locale,complete,healthyControls,pass,qualifiedActionLabelClip,restored,observations,focusSteps,existingNamedControl,audit});
      }
    }
  }finally{
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("filechooser",onPicker);page.off("requestfailed",onFail);
    page.off("pageerror",onPageError);page.off("console",onConsole);
    page.off("response",onResponse);page.off("popup",onPopup);page.off("download",onDownload);
  }
  const boundarySafe=[deniedTransport,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  return {passed:cases.length===2&&boundarySafe&&cases.every(c=>c.pass),
    qualifiedActionLabelClip:cases.length===2&&boundarySafe&&cases.every(c=>c.qualifiedActionLabelClip),
    complete:cases.length===2,boundarySafe,cases,deniedTransport,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    scope:"Ordinary fictional public custom action labels only: visible button Range and actual horizontal clip/hit at wide/narrow/restored sizes; independent native Tab/AX full names in both resource rows. No action, confirmation, Delete, resource selection, file, credential or API operation. Only local manager open/Escape and synthetic GET."};
}
