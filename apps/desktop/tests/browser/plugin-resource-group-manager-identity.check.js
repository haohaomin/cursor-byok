// Pure GET synthetic resource-group identity / computed AX / actual Tab ancestry.
// Never activate a resource button, delete, refresh, switch, select, export,
// import, provider action, or login. Run in an isolated, strict loopback runner.
async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const norm = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const collisionKey = (v, locale) => norm(v).normalize("NFKC").toLocaleLowerCase(locale);
  const boot = new URL(page.url()), origin = boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && boot.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="resource-group-manager-identity-v4"),
    "Strict exact inert loopback bootstrap before app load");
  const entryPrefix = "/__byok-api__/tests/browser/plugin-manager.html";
  const accountDisplayName = "Synthetic shared display name";
  const accountIdPrefix = "00000000-0000-4000-8000-00000000";
  const currentAccountDisplayName = "Synthetic current display name";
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
      !["zh-CN","en-US"].includes(locale)||!["A-distinct","B-same-name","C-long-suffix-collision","D-single"].includes(mode)||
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
    { id: "D-single", viewport: { width: 820, height: 558 }, groups: [
      groupSpec("account", textShape["zh-CN"].single, textShape["en-US"].single),
    ], collisionCount: 0 },
  ];

  try {
    for (const locale of ["en-US", "zh-CN"]) {
      const L = textShape[locale];
      for (const mode of modes) {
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
        const groups = manager.locator('[role="group"][aria-labelledby]');
        const count = await groups.count();
        check(count === mode.groups.length, "Unexpected number of existing labeled resource sections");
        // Account identifiers must never become visible copy. Check only a
        // synthetic prefix, do not record or display the IDs.
        check(!hasOpaque(await manager.innerText()), "Account identifier exposed in manager");

        const cdp = await page.context().newCDPSession(page);
        const witnesses = [], focusSteps = [], labelIdentities = [];
        let restored = false;
        async function describe(expression) {
          const { result } = await cdp.send("Runtime.evaluate", { expression, returnByValue: false });
          check(!!result.objectId, "Missing backend node for actual DOM target");
          try {
            const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
            check(!!node.backendNodeId, "Missing DOM backend node ID");
            return node.backendNodeId;
          } finally {
            await cdp.send("Runtime.releaseObject", { objectId: result.objectId });
          }
        }
        const actualGroupExpression = i => "document.querySelectorAll('[role=\"dialog\"][aria-modal=\"true\"] [role=\"group\"][aria-labelledby]')[" + i + "]";
        async function axGroup(i) {
          const backendNodeId = await describe(actualGroupExpression(i));
          const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: true });
          const found = nodes.find(n => n.backendDOMNodeId === backendNodeId);
          check(found && !found.ignored, "Actual resource group missing from computed AX");
          check(!hasOpaque(found.name?.value, found.description?.value, found.value?.value),
            "Opaque account identity exposed in actual AX group");
          return { backendNodeId, role: found.role?.value, name: norm(found.name?.value), description: norm(found.description?.value) };
        }
        // Geometry has its own separate scroll-to-heading measurement. This
        // is a read-only UI scroll, not an assertion that Tab itself reveals
        // headings. The actual Tab trace below has no injected focus/scroll
        // inside the group list.
        async function checkHeading(i) {
          const group = groups.nth(i);
          const labelId = await group.getAttribute("aria-labelledby");
          check(!!labelId && !/\s/.test(labelId), "Invalid group-to-label relation");
          const label = group.locator(':scope > [id][tabindex="-1"]');
          check(await label.count() === 1, "Missing single existing persistent group label");
          check(await label.getAttribute("id") === labelId, "Group label ID does not target its visible own heading");
          await label.scrollIntoViewIfNeeded();
          await frames();
          const geometry = await label.evaluate(el => {
            const rr = el.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el);
            const lines = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
            const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
            for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
              const style = getComputedStyle(ancestor);
              const r = ancestor.getBoundingClientRect();
              const left = r.left + ancestor.clientLeft, top = r.top + ancestor.clientTop;
              if (/(?:auto|scroll|hidden|clip)/.test(style.overflowX)) {
                clip.left = Math.max(clip.left, left);
                clip.right = Math.min(clip.right, left + ancestor.clientWidth);
              }
              if (/(?:auto|scroll|hidden|clip)/.test(style.overflowY)) {
                clip.top = Math.max(clip.top, top);
                clip.bottom = Math.min(clip.bottom, top + ancestor.clientHeight);
              }
              if (ancestor.getAttribute("role") === "dialog") break;
            }
            const fits = r => r.left >= Math.max(clip.left, rr.left) - 2 &&
              r.right <= Math.min(clip.right, rr.right) + 2 &&
              r.top >= Math.max(clip.top, rr.top) - 2 &&
              r.bottom <= Math.min(clip.bottom, rr.bottom) + 2;
            return {
              text: el.textContent, textFits: lines.length > 0 && lines.every(fits),
              lines: lines.length, rowWidth: rr.width,
              noXOverflow: el.scrollWidth <= el.clientWidth + 2,
              persistentLabel: el.tabIndex === -1 && el.parentElement?.getAttribute("aria-labelledby") === el.id,
            };
          });
          const ax = await axGroup(i);
          const expected = mode.groups[i].name[locale];
          // Keep actual group text vs AX equality separate from name
          // disambiguation. The baseline must preserve the relation even
          // though it may expose identical names for distinct groups.
          const text = norm(geometry.text);
          check(!hasOpaque(text, ax.name, ax.description), "Opaque account identity exposed in visible or computed group label");
          check(geometry.persistentLabel && ax.role === "group" && ax.name === text,
            "Existing visible-label / computed AX relationship not established: " + redact(JSON.stringify({ geometry, ax })));
          labelIdentities.push({ id: labelId, backendNodeId: ax.backendNodeId });
          const accountRows = await group.getByText(accountDisplayName, { exact: true }).count();
          const currentRows = await group.getByText(currentAccountDisplayName, { exact: true }).count();
          const currentButton = group.getByRole("button", { name: L.currentAX, exact: true });
          const availableUse = group.getByRole("button", { name: L.useAX, exact: true });
          check(accountRows === 1 && currentRows === 1 && await currentButton.count() === 1 && await currentButton.isDisabled() &&
            await availableUse.count() === 1 && await availableUse.isEnabled(),
            "Each host-legal group must contain its selected disabled current row and the same selectable second account");
          return { index: i, type: mode.groups[i].type, originalName: expected, text,
            computedAXName: ax.name, lines: geometry.lines, rowWidth: geometry.rowWidth,
            visualFits: geometry.textFits && geometry.noXOverflow };
        }
        async function currentTabWitness(dom) {
          const buttonBackendId = await describe("document.activeElement");
          const groupBackendId = await describe("document.activeElement.closest('[role=\"group\"][aria-labelledby]')");
          const { nodes } = await cdp.send("Accessibility.getFullAXTree");
          const byId = new Map(nodes.map(n => [n.nodeId, n]));
          const button = nodes.find(n => n.backendDOMNodeId === buttonBackendId);
          const group = nodes.find(n => n.backendDOMNodeId === groupBackendId);
          check(button && !button.ignored && group && !group.ignored,
            "Actually focused action or its resource group absent in computed AX");
          // Verify true AX ancestry, not just a DOM selector or an aria
          // attribute. Fall back to childIds on Chromium versions where
          // parentId is not present in the returned node.
          let ancestor = button, contains = false;
          const visited = new Set();
          while (ancestor && !visited.has(ancestor.nodeId)) {
            if (ancestor.nodeId === group.nodeId) { contains = true; break; }
            visited.add(ancestor.nodeId);
            ancestor = byId.get(ancestor.parentId) ?? nodes.find(n => n.childIds?.includes(ancestor.nodeId));
          }
          const focused = (button.properties ?? []).find(p => p.name === "focused")?.value?.value;
          check(!hasOpaque(button.name?.value, button.description?.value, button.value?.value,
            group.name?.value, group.description?.value, group.value?.value), "Opaque account identity exposed in actual focused AX control/group");
          return {
            index: dom.index, buttonName: norm(button.name?.value), buttonRole: button.role?.value,
            buttonDescription: norm(button.description?.value), groupName: norm(group.name?.value), groupRole: group.role?.value,
            groupDescription: norm(group.description?.value), actualAXAncestor: contains,
            focused: focused === true, visible: dom.visible, centerHit: dom.centerHit,
            sameActualGroup: groupBackendId === labelIdentities[dom.index]?.backendNodeId,
          };
        }

        try {
          await cdp.send("DOM.enable");
          await cdp.send("Accessibility.enable");
          for (let i = 0; i < count; i++) witnesses.push(await checkHeading(i));
          check(new Set(labelIdentities.map(x => x.id)).size === count && new Set(labelIdentities.map(x => x.backendNodeId)).size === count, "Distinct group nodes must retain unique real label relations");
          // Check the complete computed AX subtree, including the disabled
          // current-account button and all controls not visited by Tab. Hidden
          // accessible descriptions must not introduce an opaque account ID.
          const { nodes: axNodes } = await cdp.send("Accessibility.getFullAXTree");
          const axById = new Map(axNodes.map(n => [n.nodeId, n]));
          const belongsTo = (node, owner) => {
            const visited = new Set();
            for (let n = node; n && !visited.has(n.nodeId); ) {
              if (n.nodeId === owner.nodeId) return true;
              visited.add(n.nodeId);
              n = axById.get(n.parentId) ?? axNodes.find(candidate => candidate.childIds?.includes(n.nodeId));
            }
            return false;
          };
          for (const identity of labelIdentities) {
            const owner = axNodes.find(n => n.backendDOMNodeId === identity.backendNodeId);
            check(owner && !owner.ignored && owner.role?.value === "group", "Full AX tree omitted the real group");
            const descendants = axNodes.filter(n => !n.ignored && belongsTo(n, owner));
            check(descendants.every(n => !hasOpaque(n.name?.value, n.description?.value, n.value?.value)),
              "An actual group descendant AX name, value, or description exposes an opaque account ID");
            const buttons = descendants.filter(n => n.role?.value === "button");
            check(buttons.filter(n => norm(n.name?.value) === L.currentAX &&
              (n.properties ?? []).some(p => p.name === "disabled" && p.value?.value === true)).length === 1 &&
              buttons.filter(n => norm(n.name?.value) === L.useAX &&
              !(n.properties ?? []).some(p => p.name === "disabled" && p.value?.value === true)).length === 1,
              "Actual AX tree lost the exact old Current/Use button names or enabled/disabled distinction");
          }

          // Start from the safe existing Cancel footer control, but never
          // activate it during traversal. Only native Tab moves through
          // the whole modal. No arbitrary focus() or scroll mutation on
          // resource controls, and no Enter/Space while they own focus.
          const cancel = manager.getByRole("button", { name: L.cancel, exact: true });
          await cancel.focus();
          check(await cancel.evaluate(el => el === document.activeElement), "Safe starting footer control not focused");
          const seen = new Set();
          for (let attempt = 0; attempt < count * 7 + 12 && seen.size < count; attempt++) {
            await page.keyboard.press("Tab");
            await frames();
            const dom = await manager.evaluate(el => {
              const active = document.activeElement;
              const group = active?.closest('[role="group"][aria-labelledby]');
              const all = [...el.querySelectorAll('[role="group"][aria-labelledby]')];
              if (!active || !el.contains(active)) return { inside: false };
              if (!group) return { inside: true, index: -1, text: active.textContent?.trim() ?? "" };
              const r = active.getBoundingClientRect();
              const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
              for (let anc = active.parentElement; anc; anc = anc.parentElement) {
                const s = getComputedStyle(anc), ar = anc.getBoundingClientRect();
                const left = ar.left + anc.clientLeft, top = ar.top + anc.clientTop;
                if (/(?:auto|scroll|hidden|clip)/.test(s.overflowX)) {
                  clip.left = Math.max(clip.left, left);
                  clip.right = Math.min(clip.right, left + anc.clientWidth);
                }
                if (/(?:auto|scroll|hidden|clip)/.test(s.overflowY)) {
                  clip.top = Math.max(clip.top, top);
                  clip.bottom = Math.min(clip.bottom, top + anc.clientHeight);
                }
                if (anc === el) break;
              }
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return { inside: true, index: all.indexOf(group), text: active.textContent?.trim() ?? "",
                visible: r.width > 0 && r.height > 0 && r.left >= clip.left - 2 && r.right <= clip.right + 2 &&
                  r.top >= clip.top - 2 && r.bottom <= clip.bottom + 2,
                centerHit: !!hit && (hit === active || active.contains(hit)),
              };
            });
            check(dom.inside, "Actual native Tab left active manager unexpectedly");
            if (dom.index < 0 || norm(dom.text) !== L.useVisible || seen.has(dom.index)) continue;
            const tab = await currentTabWitness(dom);
            focusSteps.push(tab);
            seen.add(dom.index);
          }
          check(seen.size === count && focusSteps.every((step, i) => step.index === i),
            "Actual Tab did not visit each group's real Use-this-account button in source order");
          check(focusSteps.every(t => t.buttonRole === "button" && t.buttonName === L.useAX &&
            !hasOpaque(t.buttonName, t.buttonDescription, t.groupName, t.groupDescription) &&
            t.groupRole === "group" && t.actualAXAncestor && t.sameActualGroup && t.focused &&
            t.groupName === witnesses[t.index].computedAXName),
              "Real focus, exact legacy action name, or computed group relationship failed: " + redact(JSON.stringify(focusSteps)));

          // Same real Cancel or Escape, never confirm or perform an account
          // command. Verify focus returns to the exact original opener.
          if (mode.id.startsWith("A-") || mode.id.startsWith("C-")) {
            await manager.evaluate(owner=>{
              const b=window.resourceManagerBoundary;
              if(b.closeArm||b.closes.length||!owner.contains(document.activeElement)||b.opens!==1)
                throw Error("Invalid actual Escape close arm");
              b.closeArm={kind:"escape",owner};
            });
            await page.keyboard.press("Escape");
          } else {
            await cancel.evaluate((el,label)=>{
              const b=window.resourceManagerBoundary,owner=el.closest('[role="dialog"][aria-modal="true"]');
              if(b.closeArm||b.closes.length||!owner||el.disabled||!el.closest("footer")||el.textContent.trim()!==label||b.opens!==1)
                throw Error("Invalid actual Cancel close arm");
              b.closeArm={kind:"cancel",owner,node:el};
            },L.cancel);
            await cancel.click();
          }
          await manager.waitFor({ state: "hidden", timeout: 60000 });
          await frames();
          restored = await opener.evaluate(el => document.activeElement === el);
          check(restored, "Safe manager cancellation did not restore the original opener");
        } finally {
          await cdp.detach();
        }

        const audit = await page.evaluate(() => {
          const f = window.managerFixture, a = window.resourceGroupIdentityAudit,b=window.resourceManagerBoundary;
          return {
            snapshots: f.events.filter(e => e === "snapshot").length,
            otherEvents: f.events.filter(e => e !== "snapshot").map(e => e.replace(/00000000-0000-4000-8000-00000000\d{4}/g, "[opaque]")),
            gets: a.gets.length, denied: a.denied, groupClicks: a.groupClicks,
            startupDenied:b.denied.slice(),startupBlocked:b.blocked.slice(),fetchAssignments:b.fetchAssignments,
            opens:b.opens,closes:b.closes.slice(),openArmed:!!b.openArm,closeArmed:!!b.closeArm,
            activationKeys:b.activationKeys,inputs:b.inputs,submits:b.submits,
            openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,
          };
        });
        check(audit.snapshots >= 1 && audit.gets >= 1 && audit.otherEvents.length === 0 &&
          audit.denied.length === 0 && audit.groupClicks.length === 0 &&
          !audit.startupDenied.length&&!audit.startupBlocked.length&&audit.fetchAssignments>=3&&
          audit.opens===1&&audit.closes.length===1&&audit.closes[0].trusted===true&&
          audit.closes[0].kind===(mode.id.startsWith("A-")||mode.id.startsWith("C-")?"escape":"cancel")&&
          !audit.openArmed&&!audit.closeArmed&&!audit.activationKeys&&!audit.inputs&&!audit.submits&&
          !audit.openCalls&&!audit.clipboardCalls&&!audit.fileCalls,
          "Not pure synthetic GET / cancel or a resource control was activated: " + JSON.stringify(audit));

        const names = witnesses.map(w => w.text);
        const visualUnique = new Set(names.map(value => collisionKey(value, locale))).size === count;
        const axUnique = new Set(focusSteps.map(w => collisionKey(w.groupName, locale))).size === count;
        const ordinaryNamesExact = mode.collisionCount !== 0 ||
          witnesses.every(w => w.text === w.originalName);
        // Qualifier must be user-visible and meaningful: retain the localized
        // group display name and identify each ambiguous actual manifest type.
        // Do not demand a particular separator or needlessly rename distinct
        // other groups unless needed to resolve the final collision.
        const ambiguousNamesQualified = mode.collisionCount === 0 ||
          witnesses.slice(0, mode.collisionCount).every(w =>
            w.text.includes(w.originalName) && w.text.includes(w.type));
        const clipped = witnesses.filter(w => !w.visualFits).length;
        const focusClipped = focusSteps.filter(t => !t.visible || !t.centerHit).length;
        const pass = visualUnique && axUnique && ordinaryNamesExact && ambiguousNamesQualified &&
          clipped === 0 && focusClipped === 0 && restored;
        cases.push({
          mode: mode.id, locale, viewport: mode.viewport,
          pass, visualUnique, axUnique, ordinaryNamesExact, ambiguousNamesQualified,
          clipped, focusClipped, restored, witnesses, focusSteps, audit,
        });
      }
    }
  } finally {
    await page.unroute("**/*", guard);await page.context().unroute("**/*",guard);
    page.off("filechooser",onPicker);page.off("requestfailed",onFail);
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
    page.off("response", onResponse);
    page.off("popup", onPopup);
    page.off("download", onDownload);
  }
  const noErrors = deniedTransport.length === 0 && pageErrors.length === 0 && consoleErrors.length === 0 &&
    httpErrors.length === 0 && requestFailures.length===0 && popups.length === 0 && downloads.length === 0 && pickers.length===0;
  const ordinary = cases.filter(c => c.mode.startsWith("A-") || c.mode.startsWith("D-"));
  const ambiguous = cases.filter(c => c.mode.startsWith("B-") || c.mode.startsWith("C-"));
  const qualifiesCase = c => !c.visualUnique && !c.axUnique && !c.ambiguousNamesQualified &&
      c.clipped === 0 && c.focusClipped === 0 && c.restored;
  const primary = ambiguous.filter(c => c.mode.startsWith("B-"));
  const stress = ambiguous.filter(c => c.mode.startsWith("C-"));
  const qualifiedPrimaryBaseline = cases.length === 8 && noErrors && ordinary.length === 4 && ordinary.every(c => c.pass) &&
    primary.length === 2 && primary.every(qualifiesCase);
  const qualifiedStressBaseline = stress.length === 2 && stress.every(qualifiesCase);
  const qualifiedBaseline = qualifiedPrimaryBaseline && qualifiedStressBaseline;
  return {
    passed: cases.length === 8 && noErrors && cases.every(c => c.pass),
    qualifiedBaseline, qualifiedPrimaryBaseline, qualifiedStressBaseline, noErrors, passedCases: cases.filter(c => c.pass).length, totalCases: cases.length,
    cases, deniedTransport, pageErrors, consoleErrors, httpErrors, requestFailures, popups, downloads, pickers,
    boundary: "Real React/Chromium management dialog and computed AX; host-shaped synthetic directory with valid provider references and default selected first records; loopback GET only, actual native Tab and safe manager cancel. No resource/control activation or real account identifiers/actions/services. No native assistive-technology certification.",
  };
}
