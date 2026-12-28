// Current strict GET-only requalification of prior local-only R65 Unicode-equivalent resource search.
// Never activate a resource button, delete, refresh, switch, select, export,
// import, provider action, or login. Run in an isolated, strict loopback runner.
async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const norm = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const boot = new URL(page.url()), origin = boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && boot.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="resource-row-search-nfc-v2"),
    "Strict exact inert loopback bootstrap before app load");
  const entryPrefix = "/__byok-api__/tests/browser/plugin-manager.html";
  const fr="Café Jade",pt="Paixão do Mar";
  const names=[fr,fr.normalize("NFD"),"Cafe Jade",pt.normalize("NFD"),pt,"Paixao do Mar",
    ...Array.from({length:7},(_,i)=>"Fictional label "+(i+7))];
  const accountIdPrefix = "00000000-0000-4000-8000-00000000";
  const markerLabel=i=>"合成显示项 "+String(i+1).padStart(2,"0");
  const projection=indices=>indices.map(i=>[names[i],markerLabel(i)]);
  check(names.length===13&&names[0]!==names[1]&&names[3]!==names[4]&&names[0].normalize("NFC")===names[1].normalize("NFC")&&names[3].normalize("NFC")===names[4].normalize("NFC"),"Exact prior R65 canonical and distinct controls");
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
      ready:false,openArm:null,originalOpener:null,closeArm:null,closedManager:null,pageArm:null,lastPageNode:null,pageClicks:0,searchNode:null,queryArm:null,blurArm:false,blurTabs:0,
      opens:0,closes:[],activationKeys:0,inputs:0,submits:0,searchInputs:[],searchChanges:[],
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
          b.originalOpener=el;b.openArm=null;b.opens++;return;
        }
        if(b.pageArm&&b.pageArm.node===el&&b.pageArm.owner===owner&&b.opens===1&&b.pageClicks===0&&
           label==="下一页"){
          b.pageArm=null;b.lastPageNode=el;b.pageClicks++;return;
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
      if(b.ready&&e.isTrusted&&e.target===b.searchNode&&document.activeElement===b.searchNode&&b.opens===1&&!b.closes.length){
        if(b.queryArm&&((e.key==="Control"&&e.ctrlKey)||((e.key==="a"||e.key==="A")&&e.ctrlKey&&!e.altKey&&!e.metaKey)||
          (e.key==="Backspace"&&!e.ctrlKey&&!e.altKey&&!e.metaKey)))return;
        if(b.blurArm&&e.key==="Tab"&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey){b.blurTabs++;return;}
      }
      if(e.key==="Escape"){
        const arm=b.closeArm,active=document.activeElement;
        if(b.ready&&e.isTrusted&&arm?.kind==="escape"&&arm.owner?.isConnected&&arm.owner.contains(active)&&
          e.target===active&&location.hash==="#/plugins"&&b.opens===1&&b.closes.length===0){
          b.closeArm=null;b.closes.push({kind:"escape",trusted:true});return;
        }
        stop(e,"only exact armed manager Escape");return;
      }
      stop(e,"only exact local search typing/blur and armed Escape");
    },true);
    document.addEventListener("input",e=>{
      if(b.ready&&b.queryArm&&e.target===b.searchNode&&document.activeElement===b.searchNode&&b.opens===1&&!b.closes.length&&
          (e.target.value===""||e.target.value===b.queryArm.value)){
        b.searchInputs.push({value:e.target.value,trusted:e.isTrusted});return;
      }
      b.inputs++;stop(e,"no input/control other than exact armed fictional local search");
    },true);
    document.addEventListener("change",e=>{
      if(b.ready&&b.blurArm&&e.target===b.searchNode&&e.target.value===""&&b.opens===1&&!b.closes.length){
        b.searchChanges.push({value:e.target.value,trusted:e.isTrusted});return;
      }
      b.inputs++;stop(e,"no control change except deliberate search blur");
    },true);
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
  // Requalify the prior zh-CN R65 UI contract on the current exact main.
  const L={manage:"账号管理",title:"Account refresh fixture 账号管理",cancel:"取消",group:"合成显示名"};
  const mode={id:"D-single",viewport:{width:1120,height:850},groups:[{type:"account",name:{"zh-CN":L.group,"en-US":"Synthetic display names"}}]};
  const locale="zh-CN";

  try {
    {
      {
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

        await page.evaluate(async ({ groups, names, accountIdPrefix, cancelText, locale, mode }) => {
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
          // Nonempty host selection is the first actual record. Thirteen
          // canonical fake UUID records make both ordinary pages reachable;
          // provider remains present but inert on accepted shrink and empty.
          const fakeId = j => accountIdPrefix+String(j+1).padStart(4,"0");
          // Same blank fictional SVG as old fixture, but canonical server
          // descriptor icon_data_url encoding (no files).
          f.plugin.icon="data:image/svg+xml;base64,"+btoa('<svg xmlns="http://www.w3.org/2000/svg"/>');
          f.plugin.providers = groups.map(g => ({
            id: "fixture-provider-" + g.type, pluginId: f.plugin.id,
            displayName: { "zh-CN": "合成提供方", "en-US": "Synthetic provider" },
            description: null, providerType: "openai", resourceType: g.type,
            hasModels: false, configured: true, models: [],
          }));
          const allRows=names.map((name,i)=>({
            ...prototypeItem,id:fakeId(i),displayName:name,enabled:true,state:{status:"ready"},
            description:{"zh-CN":"合成显示项 "+String(i+1).padStart(2,"0"),"en-US":"Synthetic display item "+String(i+1).padStart(2,"0")},
            metrics:[],automations:{},createdAtMs:100+i,
          }));
          f.plugin.resources = groups.map(g=>({ ...prototypeGroup,type:g.type,displayName:g.name,
            add:[],import:null,actions:[],canRefresh:false,canExport:false,canRemove:true,
            selection:{resourceId:allRows[0].id,autoSwitch:false},resources:structuredClone(allRows) }));
          const prior = window.fetch;
          const a = window.resourceGroupIdentityAudit = {
            gets: [], denied: [], groupClicks: [], localPagerClicks:0,store: null,originalRows:structuredClone(allRows),revision:0,pluginReceipts:[],publications:[],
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
            const revision=a.revision;
            const response=await prior(input, init);
            if(suffix==="plugins")a.pluginReceipts.push({revision,response});
            return response;
          };
          // Capture guard for the whole manager. A mistaken activation
          // of ANY modal button other than the actual safe Cancel footer
          // is trapped before React. This includes provider actions, OK,
          // resource Use/Enable/Delete and all possible new controls.
          document.addEventListener("click", e => {
            const target = e.target instanceof Element ? e.target.closest("button") : null;
            const owner = target?.closest('[role="dialog"]');
            const safeCancel = owner && target.closest("footer") && target.textContent?.trim() === cancelText;
            const safePager=owner&&target===b.lastPageNode&&b.pageClicks===1&&e.isTrusted&&target.textContent?.trim()==="下一页";
            if(safePager){a.localPagerClicks++;return;}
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
              exactRows:g.resources.length===allRows.length&&g.resources.every((r,i)=>r.id===allRows[i].id&&r.displayName===allRows[i].displayName&&
                JSON.stringify(r.description)===JSON.stringify(allRows[i].description)&&r.createdAtMs===allRows[i].createdAtMs),
              dataInert: !g.canRefresh && !g.canExport && g.canRemove && g.actions.length === 0 && g.add.length === 0 && g.import === null &&
                g.resources.every(r=>r.enabled&&r.metrics.length===0&&r.state.status==="ready"),
              selectionFirst: g.selection?.resourceId === g.resources[0]?.id && g.selection?.autoSwitch === false,
            })),
          };
          a.store.consumedInitial=a.pluginReceipts.some(r=>r.revision===0&&r.response.status===200&&r.response.bodyUsed);
          if(b.denied.length||b.blocked.length||b.opens||b.closes.length||f.events.some(e=>e!=="snapshot"))
            throw Error("Unexpected startup operation before manager can open");
          b.ready=true;
        }, { groups: mode.groups,names,accountIdPrefix,cancelText:L.cancel,locale,mode:mode.id });

        const before = await page.evaluate(() => window.resourceGroupIdentityAudit.store);
        check(before?.pluginCount === 1 && before.ready && before.canonicalIcon && before.consumedInitial && Array.isArray(before.providers) && before.providers.length === mode.groups.length &&
          before.providers.every((p, i) => p.id === "fixture-provider-" + mode.groups[i].type && p.type === "openai" &&
            p.resourceType === mode.groups[i].type && p.configured && p.inert && p.nameNonempty) &&
          Array.isArray(before.groups) && before.groups.length === mode.groups.length &&
          before.groups.every((g, i) => g.type === mode.groups[i].type && g.count === 13 && g.exactRows &&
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

        const group=manager.getByRole("group",{name:L.group,exact:true});
        check(await group.count()===1&&!hasOpaque(await manager.innerText()),"Expected one existing group and no opaque account identity in text");
        const search=group.getByRole("textbox",{name:"搜索资源",exact:true});
        const next=group.getByRole("button",{name:"下一页",exact:true}),prev=group.getByRole("button",{name:"上一页",exact:true});
        const missing=group.getByRole("status").filter({hasText:"共 0 条"});
        const empty=group.getByRole("status").filter({hasText:"还没有资源，请先添加。"});
        const results=[],eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
        const getRows=()=>group.locator("strong").evaluateAll(titles=>titles.map(t=>[t.textContent,t.nextElementSibling?.textContent??null]));
        const verifyRows=async (alternatives,key)=>{
          await page.waitForFunction(alternatives=>{
            const group=document.querySelector('[role="dialog"][aria-modal="true"] [role="group"][aria-labelledby]');
            if(!group)return false;
            const actual=[...group.querySelectorAll("strong")].map(t=>[t.textContent,t.nextElementSibling?.textContent??null]);
            return alternatives.some(x=>JSON.stringify(x)===JSON.stringify(actual));
          },alternatives,{timeout:20000});
          await frames();
          const actual=await getRows();
          check(alternatives.some(x=>eq(x,actual))&&!hasOpaque(JSON.stringify(actual)),key+": Actual raw row names, codepoints and original order not an expected legal witness");
          return actual;
        };
        const first=projection(Array.from({length:10},(_,i)=>i)),second=projection([10,11,12]);
        await verifyRows([first],"Unfiltered first page");
        check(await prev.isDisabled()&&await next.isEnabled(),"Original first page and boundary controls");
        await next.evaluate(el=>{
          const b=window.resourceManagerBoundary;
          const owner=el.closest('[role="dialog"][aria-modal="true"]');
          if(!b.ready||!owner||b.pageArm||b.pageClicks||b.opens!==1||el.disabled||el.textContent.trim()!=="下一页")throw Error("Invalid local-only pager arm");
          b.pageArm={node:el,owner};
        });
        await next.click();await verifyRows([second],"Unfiltered second page");
        check(await next.isDisabled()&&await prev.isEnabled(),"Original last page and boundary controls");
        results.push({key:"original pagination/order",kind:"control",healthy:true,pages:[first,second]});
        await search.waitFor({state:"visible"});
        check(await search.count()===1,"One original search field");
        await search.evaluate(el=>{
          const b=window.resourceManagerBoundary,owner=el.closest('[role="dialog"][aria-modal="true"]');
          if(!owner||b.searchNode||el.tagName!=="INPUT"||el.getAttribute("aria-label")!=="搜索资源"||el.disabled||b.pageClicks!==1)
            throw Error("Invalid actual local search registration");
          b.searchNode=el;
        });
        const enterQuery=async value=>{
          await search.focus();
          const before=await search.inputValue();
          await search.evaluate((el,value)=>{
            const b=window.resourceManagerBoundary;
            if(b.searchNode!==el||document.activeElement!==el||b.queryArm||b.blurArm||b.closes.length)throw Error("Invalid exact local query arm");
            b.queryArm={value,start:b.searchInputs.length};
          },value);
          await page.keyboard.press("Control+A");
          await page.keyboard.press("Backspace");
          if(value)await page.keyboard.insertText(value);
          await frames();
          const witness=await search.evaluate(el=>{
            const b=window.resourceManagerBoundary,q=b.queryArm;
            if(!q||b.searchNode!==el)throw Error("Search query owner disappeared");
            const events=b.searchInputs.slice(q.start);b.queryArm=null;
            return {value:el.value,focused:document.activeElement===el,events};
          });
          check(witness.value===value&&witness.focused&&witness.events.every(e=>e.trusted)&&
            (before===value||witness.events.some(e=>e.value===value)),
            "Actual trusted local search did not retain exact raw codepoints/case/spacing");
          return {value,focused:true,events:witness.events.length};
        };
        const classify=async (key,query,oldIndices,newIndices)=>{
          const oldRows=projection(oldIndices),newRows=projection(newIndices);
          const typed=await enterQuery(query);
          const visible=await verifyRows([oldRows,newRows],key);
          const affected=!eq(oldRows,newRows);
          const isOld=affected&&eq(visible,oldRows),isNew=affected&&eq(visible,newRows);
          if(!visible.length)await missing.waitFor({state:"visible"});
          else check(await missing.count()===0,key+" unexpected filtered empty status");
          check(await empty.count()===0&&await next.count()===0&&await prev.count()===0&&
            await search.inputValue()===query&&await search.evaluate(el=>document.activeElement===el),
            key+" raw query, focus, empty distinction or filtered pagination changed");
          results.push({key,kind:affected?"witness":"control",typed,visible,isOld,isNew,healthy:affected?(isOld||isNew):eq(visible,oldRows)});
        };
        await classify("French NFC with existing trim/uppercase","  "+fr.toUpperCase()+"  ",[0],[0,1]);
        await classify("French NFD",fr.normalize("NFD"),[1],[0,1]);
        await classify("Portuguese NFC",pt,[4],[3,4]);
        await classify("Portuguese NFD uppercase",pt.normalize("NFD").toUpperCase(),[3],[3,4]);
        await classify("Unaccented French remains distinct","Cafe Jade",[2],[2]);
        await classify("Unaccented Portuguese remains distinct","Paixao do Mar",[5],[5]);
        await classify("Different accent remains distinct","Càfe Jade",[],[]);
        await classify("Compatibility fullwidth is not folded","Ｆｉｃｔｉｏｎａｌ label 7",[],[]);
        await classify("Ordinary unmatched query", "nonexistent label",[],[]);
        const cleared=await enterQuery("");
        await verifyRows([first],"Clear returns to first page in original order");
        check(await prev.isDisabled()&&await next.isEnabled(),"Original clear/page controls");
        results.push({key:"clear resets first page",kind:"control",healthy:true,typed:cleared,visible:first});

        // Explicit synthetic read-only authority change, never a resource
        // operation. Retain actual same plugin and group, valid first-item
        // selection for consumed resources, provider configured iff present.
        const publish=async indices=>page.evaluate(async indices=>{
          const f=window.managerFixture,a=window.resourceGroupIdentityAudit,b=window.resourceManagerBoundary;
          if(b.queryArm||b.blurArm||b.pageArm||b.closes.length||b.opens!==1||f.plugin.resources.length!==1||
            ![3,0].includes(indices.length)||!indices.every(i=>Number.isInteger(i)&&i>=0&&i<a.originalRows.length))
            throw Error("Bad purely synthetic directory publication");
          const wanted=indices.map(i=>structuredClone(a.originalRows[i]));
          const g=f.plugin.resources[0];g.resources=wanted;
          g.selection={resourceId:wanted[0]?.id??null,autoSwitch:false};
          f.plugin.providers[0].configured=wanted.length>0;
          const revision=++a.revision,before=a.pluginReceipts.length;
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
          await appStore.refreshPlugins();
          const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id===f.plugin.id),rg=p?.resources.find(g=>g.type==="account");
          const consumed=a.pluginReceipts.slice(before).filter(r=>r.revision===revision&&r.response.bodyUsed&&r.response.status===200).length;
          const accepted=s.pluginListRead.status==="ready"&&s.plugins.length===1&&p?.providers.length===1&&
            p.providers[0].configured===(wanted.length>0)&&p.providers[0].resourceType==="account"&&
            !p.providers[0].hasModels&&p.providers[0].models.length===0&&rg?.resources.length===wanted.length&&
            rg.selection?.resourceId===(wanted[0]?.id??null)&&rg.selection?.autoSwitch===false&&
            rg.actions.length===0&&rg.add.length===0&&rg.import===null&&!rg.canRefresh&&!rg.canExport&&rg.canRemove&&
            rg.resources.every((r,i)=>r.id===wanted[i].id&&r.displayName===wanted[i].displayName&&r.createdAtMs===wanted[i].createdAtMs&&
              JSON.stringify(r.description)===JSON.stringify(wanted[i].description));
          const result={revision,count:wanted.length,consumed,accepted:!!accepted};
          a.publications.push(result);return result;
        },indices);
        await enterQuery("nonexistent label");
        const smaller=await publish([1,3,6]);
        check(smaller.accepted&&smaller.consumed>=1&&smaller.count===3,"Exact canonical-containing shrink must be accepted from consumed fake GET");
        await verifyRows([[]],"Existing unmatched query after accepted smaller snapshot");
        await missing.waitFor({state:"visible"});
        check(await search.inputValue()==="nonexistent label"&&await search.evaluate(el=>document.activeElement===el)&&await empty.count()===0,
          "Retained raw unmatched search/focus after shrink");
        const typedSmaller=await enterQuery(fr);
        const smallerVisible=await verifyRows([[],projection([1])],"Canonical match after accepted smaller snapshot");
        const smallerOld=eq(smallerVisible,[]),smallerNew=eq(smallerVisible,projection([1]));
        if(smallerOld)await missing.waitFor({state:"visible"});
        else check(await missing.count()===0,"Matching smaller snapshot must not retain filtered-empty state");
        check(await empty.count()===0&&await search.inputValue()===fr&&await search.evaluate(el=>document.activeElement===el),
          "Preserve raw search and ordinary focus until accepted empty snapshot");
        const gone=await publish([]);
        check(gone.accepted&&gone.consumed>=1&&gone.count===0,"Exact empty snapshot must be accepted from another consumed fake GET");
        await verifyRows([[]],"Actually empty accepted resource list");
        await empty.waitFor({state:"visible"});
        check(await empty.count()===1&&await missing.count()===0&&await search.inputValue()===fr&&
          await search.evaluate(el=>document.activeElement===el),"True empty vs filtered-empty and retained raw query/focus");
        await enterQuery("");
        await search.waitFor({state:"visible"});
        await search.evaluate(el=>{
          const b=window.resourceManagerBoundary;
          if(el!==b.searchNode||document.activeElement!==el||el.value!==""||b.blurArm||b.queryArm)throw Error("Invalid exact search blur arm");
          b.blurArm=true;
        });
        await page.keyboard.press("Tab");
        await search.waitFor({state:"hidden",timeout:10000});await frames();
        await page.evaluate(()=>{
          const b=window.resourceManagerBoundary;
          if(!b.blurArm||b.blurTabs!==1)throw Error("Existing focused threshold clear/Tab did not occur");
          b.blurArm=false;
        });
        results.push({key:"accepted shrink canonical witness plus existing true-empty threshold/focus controls",kind:"witness",
          typed:typedSmaller,visible:smallerVisible,isOld:smallerOld,isNew:smallerNew,healthy:smallerOld||smallerNew,
          smaller,gone,rawQueryAndFocusRetained:true,searchHiddenOnlyAfterClearAndBlur:true});
        // Close with Escape from safe footer to avoid confusing non-target
        // native focus motion on disappearing search with Unicode behavior.
        const cancel=manager.getByRole("button",{name:L.cancel,exact:true});
        await cancel.focus();
        await manager.evaluate(owner=>{
          const b=window.resourceManagerBoundary;
          if(b.closeArm||b.closes.length||!owner.contains(document.activeElement)||b.opens!==1||b.queryArm||b.blurArm)throw Error("Invalid safe Escape arm");
          b.closedManager=owner;b.closeArm={kind:"escape",owner};
        });
        await page.keyboard.press("Escape");
        await manager.waitFor({state:"hidden",timeout:60000});await frames();
        // The final accepted empty capability makes canManage false in the
        // current card: configured=false, no resources/models, no model-only
        // provider. The actual original opener has legitimately unmounted.
        // Do not wait for a nonexistent locator or claim focus restoration
        // to an unavailable node. All earlier search-focus controls remain.
        const finalEmptyClosure=await page.evaluate(async()=>{
          const b=window.resourceManagerBoundary,f=window.managerFixture;
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
          const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id===f.plugin.id),g=p?.resources.find(g=>g.type==="account");
          const acceptedEmpty=s.pluginListRead.status==="ready"&&s.plugins.length===1&&p?.providers.length===1&&
            p.providers[0].configured===false&&p.providers[0].hasModels===false&&p.providers[0].models.length===0&&
            p.providers[0].resourceType==="account"&&g?.resources.length===0&&g.selection?.resourceId===null;
          const originalRetired=!!b.originalOpener&&!b.originalOpener.isConnected;
          const focusOutsideClosedManager=!!b.closedManager&&!b.closedManager.contains(document.activeElement);
          return {acceptedEmpty:!!acceptedEmpty,originalRetired,focusOutsideClosedManager};
        });
        const openersAfterEmpty=await opener.count();
        const closeSafe=finalEmptyClosure.acceptedEmpty&&finalEmptyClosure.originalRetired&&
          finalEmptyClosure.focusOutsideClosedManager&&openersAfterEmpty===0;
        check(closeSafe,"Expected safely closed manager after legitimate accepted empty opener retirement");
        const closure={...finalEmptyClosure,openersAfterEmpty,openerRestored:null,closeSafe};
        const audit=await page.evaluate(()=>{
          const f=window.managerFixture,a=window.resourceGroupIdentityAudit,b=window.resourceManagerBoundary;
          return {snapshots:f.events.filter(e=>e==="snapshot").length,otherEvents:f.events.filter(e=>e!=="snapshot").length,
            gets:a.gets.length,denied:a.denied.length,groupClicks:a.groupClicks.length,localPagerClicks:a.localPagerClicks,
            startupDenied:b.denied.length,startupBlocked:b.blocked.length,fetchAssignments:b.fetchAssignments,
            opens:b.opens,closes:b.closes.slice(),openArmed:!!b.openArm,closeArmed:!!b.closeArm,pageArmed:!!b.pageArm,
            queryArmed:!!b.queryArm,blurArmed:!!b.blurArm,pageClicks:b.pageClicks,blurTabs:b.blurTabs,activationKeys:b.activationKeys,
            unexpectedInputs:b.inputs,submits:b.submits,openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,
            searchInputCount:b.searchInputs.length,searchInputsTrusted:b.searchInputs.every(e=>e.trusted),
            searchChangeCount:b.searchChanges.length,publications:a.publications.slice(),
            receipts:a.pluginReceipts.map(r=>({revision:r.revision,status:r.response.status,consumed:r.response.bodyUsed}))};
        });
        check(audit.snapshots>=3&&audit.gets>=3&&audit.otherEvents===0&&audit.denied===0&&audit.groupClicks===0&&
          audit.localPagerClicks===1&&audit.pageClicks===1&&audit.blurTabs===1&&audit.startupDenied===0&&audit.startupBlocked===0&&audit.fetchAssignments>=3&&
          audit.opens===1&&audit.closes.length===1&&audit.closes[0].kind==="escape"&&audit.closes[0].trusted===true&&
          !audit.openArmed&&!audit.closeArmed&&!audit.pageArmed&&!audit.queryArmed&&!audit.blurArmed&&!audit.activationKeys&&!audit.unexpectedInputs&&
          !audit.submits&&!audit.openCalls&&!audit.clipboardCalls&&!audit.fileCalls&&audit.searchInputCount>=12&&audit.searchInputsTrusted&&
          audit.publications.length===2&&audit.publications.every(r=>r.accepted&&r.consumed>=1)&&audit.receipts.every(r=>r.status===200&&r.consumed),
          "Unexpected operation, incomplete accepted read, or untrusted fictional search input");
        const witnesses=results.filter(r=>r.kind==="witness"),controls=results.filter(r=>r.kind==="control");
        const complete=results.length===12&&witnesses.length===5&&controls.length===7;
        const healthyControls=complete&&results.every(r=>r.healthy)&&closeSafe;
        const pass=healthyControls&&witnesses.every(r=>r.isNew);
        const qualifiedCanonicalMismatch=healthyControls&&witnesses.every(r=>r.isOld);
        cases.push({locale,complete,healthyControls,pass,qualifiedCanonicalMismatch,results,audit,closure,restored:null});
      }
    }
  }finally{
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("filechooser",onPicker);page.off("requestfailed",onFail);
    page.off("pageerror",onPageError);page.off("console",onConsole);
    page.off("response",onResponse);page.off("popup",onPopup);page.off("download",onDownload);
  }
  const boundarySafe=[deniedTransport,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  return {passed:cases.length===1&&boundarySafe&&cases.every(c=>c.pass),
    qualifiedCanonicalMismatch:cases.length===1&&boundarySafe&&cases.every(c=>c.qualifiedCanonicalMismatch),
    complete:cases.length===1&&cases.every(c=>c.complete),healthyControls:cases.length===1&&cases.every(c=>c.healthyControls),boundarySafe,cases,
    deniedTransport,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    scope:"Current strict requalification of prior local-only R65. Canonical NFC/NFD ordinary fictional labels, real local search plus local pager/focus/empty/read-only accepted snapshots. No provider/credential/resource operation or actual network API."};
}
