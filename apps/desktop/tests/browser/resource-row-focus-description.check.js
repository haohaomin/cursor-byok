// Pure GET synthetic account-row focus descriptions (same resource group).
// Never activate a resource button, delete, refresh, switch, select, export,
// import, provider action, or login. Run in an isolated, strict loopback runner.
async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const norm = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const collisionKey = (v, locale) => norm(v).normalize("NFKC").toLocaleLowerCase(locale);
  const boot = new URL(page.url()), origin = boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && boot.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="resource-row-focus-description-v1"),
    "Strict exact inert loopback bootstrap before app load");
  const entryPrefix = "/__byok-api__/tests/browser/plugin-manager.html";
  const accountDisplayName = "Synthetic public Beta";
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
      ready:false,openArm:null,closeArm:null,opens:0,closes:[],activationKeys:0,inputs:0,submits:0,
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
      single: "Test accounts", first: "Research accounts", second: "Backup accounts",
      duplicate: "Shared accounts",
      long: "Shared organization accounts with the same extended display label for testing",
    },
    "zh-CN": {
      manage: "账号管理", title: "Account refresh fixture 账号管理",
      cancel: "取消", useVisible: "使用此账号", currentAX: "当前账号：" + currentAccountDisplayName,
      useAX: "使用账号 " + accountDisplayName,
      single: "测试账号", first: "研究组账号", second: "备用组账号",
      duplicate: "共享账号",
      long: "共享组织账号分组的较长重复显示名称，用于验证窄窗口下的组身份和键盘操作范围",
    },
  };
  const groupSpec = (type, zh, en) => ({ type, name: { "zh-CN": zh, "en-US": en } });
  const modes = [
    { id: "A-distinct", viewport: { width: 820, height: 558 }, groups: [
      groupSpec("alpha", textShape["zh-CN"].first, textShape["en-US"].first),
      groupSpec("beta", textShape["zh-CN"].second, textShape["en-US"].second),
    ], collisionCount: 0 },
    { id: "B-same-name", viewport: { width: 820, height: 558 }, groups: [
      groupSpec("alpha", textShape["zh-CN"].duplicate, textShape["en-US"].duplicate),
      groupSpec("beta", textShape["zh-CN"].duplicate, textShape["en-US"].duplicate),
    ], collisionCount: 2 },
    // Both duplicate groups have a legitimate nonempty localized name.
    // The third group's existing literal suffix can collide with a naive
    // append-type-to-only-duplicates implementation. It is also legal.
    { id: "C-long-suffix-collision", viewport: { width: 620, height: 500 }, groups: [
      groupSpec("alpha", textShape["zh-CN"].long, textShape["en-US"].long),
      groupSpec("beta", textShape["zh-CN"].long, textShape["en-US"].long),
      groupSpec("gamma", textShape["zh-CN"].long + " (alpha)", textShape["en-US"].long + " (alpha)"),
    ], collisionCount: 2 },
    { id: "D-single", viewport: { width: 1120, height: 800 }, groups: [
      groupSpec("account", textShape["zh-CN"].single, textShape["en-US"].single),
    ], collisionCount: 0 },
  ];

  try {
    for (const locale of ["en-US", "zh-CN"]) {
      const L = textShape[locale];
      for (const mode of modes.filter(m=>m.id==='D-single')) {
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

        await page.evaluate(async ({ groups, accountDisplayName, currentAccountDisplayName, accountIdPrefix, cancelText, locale, mode }) => {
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
            add: [], import: null, actions: [],
            canRefresh: false, canExport: false, canRemove: true,
            selection: { resourceId: fakeId(i, 0), autoSwitch: false },
            resources: [0, 1].map(j => ({
              ...prototypeItem, id: fakeId(i, j),
              displayName: j === 0 ? currentAccountDisplayName : accountDisplayName,
              enabled: true, description: null, state: { status: "ready" },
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
              dataInert: !g.canRefresh && !g.canExport && g.actions.length === 0 && g.add.length === 0 && g.import === null &&
                g.resources.every(r => r.enabled && r.description === null && r.metrics.length === 0 && r.state.status === "ready"),
              selectionFirst: g.selection?.resourceId === g.resources[0]?.id && g.selection?.autoSwitch === false,
            })),
          };
          if(b.denied.length||b.blocked.length||b.opens||b.closes.length||f.events.some(e=>e!=="snapshot"))
            throw Error("Unexpected startup operation before manager can open");
          b.ready=true;
        }, { groups: mode.groups, accountDisplayName, currentAccountDisplayName, accountIdPrefix, cancelText: L.cancel, locale, mode:mode.id });

        const before = await page.evaluate(() => window.resourceGroupIdentityAudit.store);
        check(before?.pluginCount === 1 && before.ready && before.canonicalIcon && Array.isArray(before.providers) && before.providers.length === mode.groups.length &&
          before.providers.every((p, i) => p.id === "fixture-provider-" + mode.groups[i].type && p.type === "openai" &&
            p.resourceType === mode.groups[i].type && p.configured && p.inert && p.nameNonempty) &&
          Array.isArray(before.groups) && before.groups.length === mode.groups.length &&
          before.groups.every((g, i) => g.type === mode.groups[i].type && g.count === 2 && g.sameAccountPair &&
            g.dataInert && g.selectionFirst && g.names[locale] === mode.groups[i].name[locale]),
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

        // One genuine resource group containing two ordinary, distinct-named
        // fictional accounts. No refresh capability, no resource actions.
        const groups=manager.locator('[role="group"][aria-labelledby]');
        check(await groups.count()===1,"Expected exactly one original named resource group (no nested row groups)");
        const group=groups.first(),glabel=await group.getAttribute("aria-labelledby");
        check(glabel&&await group.locator('[id="'+glabel+'"]').count()===1,"Original group title relationship missing");
        check(await group.getByRole("button",{name:L.currentAX,exact:true}).count()===1&&
          await group.getByRole("button",{name:L.currentAX,exact:true}).isDisabled()&&
          await group.getByRole("button",{name:L.useAX,exact:true}).count()===1&&
          await group.getByRole("button",{name:L.useAX,exact:true}).isEnabled(),"Existing selected/available names and state changed");
        const deleteName=locale==="zh-CN"?"删除":"Delete";
        check(await group.getByRole("button",{name:deleteName,exact:true}).count()===2,"Expected both original enabled Delete control names");
        check(!hasOpaque(await manager.innerText()),"Opaque identity leaked in visible list");
        const cdp=await page.context().newCDPSession(page);
        const focusSteps=[], seen=new Set(), controls=[];
        const getBackend=async expression=>{
          const {result}=await cdp.send("Runtime.evaluate",{expression,returnByValue:false});
          check(!!result.objectId,"Missing actual DOM node");
          try {const {node}=await cdp.send("DOM.describeNode",{objectId:result.objectId});return node.backendNodeId;}
          finally {await cdp.send("Runtime.releaseObject",{objectId:result.objectId});}
        };
        let restored=false;
        try {
          await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
          const groupBackendId=await getBackend("document.querySelector('[role=dialog][aria-modal=true] [role=group][aria-labelledby]')");
          const cancel=manager.getByRole("button",{name:L.cancel,exact:true});
          // Only focus the safe footer; native Tab then traverses actual rows.
          await cancel.focus();
          check(await cancel.evaluate(el=>el===document.activeElement),"Safe footer starting focus absent");
          for(let n=0;n<36&&(seen.size<2||controls.length===0);n++){
            await page.keyboard.press("Tab");await frames();
            const dom=await manager.evaluate((owner,{deleteName,names,useName})=>{
              const el=document.activeElement;
              const group=el?.closest('[role="group"][aria-labelledby]');
              if (!el||!owner.contains(el))return {inside:false};
              const text=String(el.textContent??"").trim();
              if(!group)return {inside:true,target:false};
              const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
              const visible=r.width>1&&r.height>1&&r.left>=-2&&r.top>=-2&&r.right<=innerWidth+2&&r.bottom<=innerHeight+2;
              // Identify the real clicked/focused element's resource card by
              // the nearest enclosing ancestor with exactly one distinct
              // known strong account title. No synthetic ID becomes visible.
              let rowName=null,rowTitle=null;
              for(let p=el.parentElement;p&&p!==group;p=p.parentElement){
                const strongs=[...p.querySelectorAll("strong")].filter(s=>names.includes(s.textContent.trim()));
                if(strongs.length===1){rowName=strongs[0].textContent.trim();rowTitle=strongs[0];break;}
              }
              const ids=String(el.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
              const labelled=ids.map(id=>document.getElementById(id));
              return {inside:true,target:text===deleteName,control:text===useName,rowName,
                exactTitleRef:rowTitle!==null&&labelled.includes(rowTitle),unresolved:labelled.some(x=>!x),
                visible,centerHit:!!hit&&(hit===el||el.contains(hit)),
                focusVisible:el.matches(":focus-visible"),tag:el.tagName,enabled:!el.disabled,docFocus:document.hasFocus()};
            },{deleteName,names:[currentAccountDisplayName,accountDisplayName],useName:L.useVisible});
            check(dom.inside,"Trusted Tab unexpectedly left the active manager");
            if(!(dom.target||dom.control))continue;
            check(dom.rowName&&dom.tag==="BUTTON"&&dom.enabled&&dom.visible&&dom.centerHit&&dom.docFocus&&dom.focusVisible,
              "Actual focused row/geometry not established");
            if(dom.target&&seen.has(dom.rowName)||dom.control&&controls.length)continue;
            const backend=await getBackend("document.activeElement");
            const {nodes}=await cdp.send("Accessibility.getFullAXTree");
            const button=nodes.find(n=>n.backendDOMNodeId===backend),gax=nodes.find(n=>n.backendDOMNodeId===groupBackendId);
            check(button&&!button.ignored&&gax&&!gax.ignored,"Actual focused button/own group missing from AX");
            const byId=new Map(nodes.map(x=>[x.nodeId,x]));
            let a=button,belongs=false;const visited=new Set();
            while(a&&!visited.has(a.nodeId)){
              if(a.nodeId===gax.nodeId){belongs=true;break}
              visited.add(a.nodeId);a=byId.get(a.parentId)??nodes.find(x=>x.childIds?.includes(a.nodeId));
            }
            const focused=(button.properties??[]).find(q=>q.name==="focused")?.value?.value===true;
            const name=norm(button.name?.value),description=norm(button.description?.value),groupName=norm(gax.name?.value);
            check(focused&&belongs&&button.role?.value==="button"&&gax.role?.value==="group"&&
              groupName===mode.groups[0].name[locale]&&!hasOpaque(name,description,groupName)&&!dom.unresolved,
              "Unqualified actual focused AX target or original group");
            const witness={rowName:dom.rowName,buttonName:name,computedDescription:description,groupName,focused,belongs,
              exactTitleRef:dom.exactTitleRef,visualFits:dom.visible&&dom.centerHit};
            if(dom.target){
              check(name===deleteName,"Original generic button name changed");
              seen.add(dom.rowName);focusSteps.push(witness);
            }else{
              check(name===L.useAX&&dom.rowName===accountDisplayName,"Existing account-specific accessible name regressed");
              controls.push(witness);
            }
          }
          check(seen.size===2&&controls.length===1&&focusSteps[0].rowName===currentAccountDisplayName&&
            focusSteps[1].rowName===accountDisplayName,"Trusted Tab did not reach both actual account rows in source order");
          check(new Set(focusSteps.map(w=>w.groupName)).size===1,"Rows must belong to SAME original named resource group");
          // No resource control gets activated; only close local manager with Escape.
          await manager.evaluate(owner=>{
            const b=window.resourceManagerBoundary;
            if(b.closeArm||b.closes.length||!owner.contains(document.activeElement)||b.opens!==1)throw Error("Invalid safe Escape arm");
            b.closeArm={kind:"escape",owner};
          });
          await page.keyboard.press("Escape");
          await manager.waitFor({state:"hidden",timeout:60000});await frames();
          restored=await opener.evaluate(el=>document.activeElement===el);
          check(restored,"Original management opener did not regain focus");
        }finally{await cdp.detach();}
        const audit=await page.evaluate(()=>{
          const f=window.managerFixture,a=window.resourceGroupIdentityAudit,b=window.resourceManagerBoundary;
          return {snapshots:f.events.filter(e=>e==="snapshot").length,
            otherEvents:f.events.filter(e=>e!=="snapshot").length,gets:a.gets.length,
            denied:a.denied.length,groupClicks:a.groupClicks.length,startupDenied:b.denied.length,startupBlocked:b.blocked.length,
            fetchAssignments:b.fetchAssignments,opens:b.opens,closes:b.closes.slice(),openArmed:!!b.openArm,closeArmed:!!b.closeArm,
            activationKeys:b.activationKeys,inputs:b.inputs,submits:b.submits,openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls};
        });
        check(audit.snapshots>=1&&audit.gets>=1&&audit.otherEvents===0&&audit.denied===0&&audit.groupClicks===0&&
          audit.startupDenied===0&&audit.startupBlocked===0&&audit.fetchAssignments>=3&&audit.opens===1&&
          audit.closes.length===1&&audit.closes[0].kind==="escape"&&audit.closes[0].trusted===true&&
          !audit.openArmed&&!audit.closeArmed&&!audit.activationKeys&&!audit.inputs&&!audit.submits&&!audit.openCalls&&!audit.clipboardCalls&&!audit.fileCalls,
          "Resource or external operation occurred instead of pure focus inspection");
        const pass=focusSteps.every(w=>w.exactTitleRef&&w.computedDescription===w.rowName)&&restored;
        // RED only if both real focused generic buttons share empty computed
        // description inside the same group despite two distinct visible names.
        const qualifiedMissingRowContext=focusSteps.every(w=>!w.exactTitleRef&&w.computedDescription==="")&&restored;
        cases.push({locale,pass,qualifiedMissingRowContext,focusSteps,existingNamedControl:controls[0],restored,audit});
      }
    }
  }finally{
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("filechooser",onPicker);page.off("requestfailed",onFail);page.off("pageerror",onPageError);
    page.off("console",onConsole);page.off("response",onResponse);page.off("popup",onPopup);page.off("download",onDownload);
  }
  const boundarySafe=[deniedTransport,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  return {passed:cases.length===2&&boundarySafe&&cases.every(c=>c.pass),
    qualifiedMissingRowContext:cases.length===2&&boundarySafe&&cases.every(c=>c.qualifiedMissingRowContext),
    complete:cases.length===2,boundarySafe,cases,deniedTransport,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    scope:"Two fictional different display-name rows in same existing resource group. Only safe local manager open, trusted Tab focus and Escape; no resource control activation, no account/file/service/write. Computed AX description and old button names, not native screenreader certification."};
}
