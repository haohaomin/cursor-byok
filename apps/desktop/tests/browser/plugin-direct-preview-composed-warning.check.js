// Separate Direct composed-name collision supplement. Open fictional destructive preview, observe, CANCEL only. Never execute action.
async page => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const trim=v=>String(v??"").replace(/\s+/g," ").trim();
  const norm=v=>trim(v).normalize("NFKC").toLocaleLowerCase("en-US");
  const hasType=(v,type)=>norm(v).split(/[^a-z0-9_.-]+/).includes(norm(type));
  const opaquePrefix="00000000-0000-4000-8000-00000000";
  const hasOpaque=(...values)=>values.some(v=>String(v??"").toLowerCase().includes(opaquePrefix));
  const redact=v=>String(v??"").replace(/00000000-0000-4000-8000-00000000\d{4}/gi,"[opaque]");
  const safeTarget=(value,index)=>{const {id,...rest}=value;return {...rest,fixtureResourceSlot:index+1};};
  const scrub=o=>JSON.parse(redact(JSON.stringify(o)));
  const initial=new URL(page.url()),origin=initial.origin,root="/__byok-api__/api";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated source loopback only");
  check(initial.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="direct-preview-composed-warning-v1"),
    "Exact inert bootstrap required before application load");
  const actualTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[];
  page.on("popup",p=>{popups.push("unexpected popup");void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push("unexpected download");void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push("unexpected picker"));
  page.on("pageerror",e=>pageErrors.push(redact(e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(redact(m.text()))});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push([r.status(),redact(new URL(r.url()).pathname)])});
  page.on("requestfailed",r=>requestFailures.push({method:r.method(),path:redact(new URL(r.url()).pathname),error:r.failure()?.errorText??null}));
  await page.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||u.origin!==origin||u.pathname===root||u.pathname.startsWith(root+"/")||
      u.pathname==="/api"||u.pathname.startsWith("/api/")){
      actualTransport.push([m,u.origin,redact(u.pathname)]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    if(window!==window.top)return;
    const u0=new URL(location.href),mode=u0.searchParams.get("directPreviewTargetV3");
    if(u0.pathname!=="/__byok-api__/tests/browser/plugin-manager.html"||u0.hash!=="#/calls"||u0.searchParams.get("locale")!=="zh-CN"||
      mode!=="composition-literal"||"__TAURI_INTERNALS__" in window)
      throw Error("Unexpected non-synthetic direct preview startup");
    const b=window.directPreviewBoundary={
      openAttempts:0,clipboardAttempts:0,fileAttempts:0,confirmClicks:0,deleteClicks:0,
      unexpectedClicks:0,untrustedClicks:0,activationKeys:0,previewOpenClicks:0,previewCancelClicks:0,managerCancelClicks:0,openerGroups:[],expectedOpenIndex:-1,
      startupDenied:[],fixtureCommitReads:0,fetchAssignments:0,managerOpenArmed:false,managerOpenClicks:0,unexpectedInputs:0
    };
    const prefix="/__byok-api__/api",rawAPI=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allow=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
      "/settings/theme","/settings/desktop","/settings/commit"]);
    const deny=(m,u,why)=>{b.startupDenied.push({method:m,path:u.pathname.replace(/00000000-0000-4000-8000-00000000\d{4}/gi,"[opaque]"),why});
      return Promise.resolve(Response.json({message:"Strict synthetic direct preview read guard"},{status:403}));};
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return deny(m,u,"non-read or external");
      if(rawAPI.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return deny(m,u,"raw API");
        const path=u.pathname.slice(prefix.length);
        if(!allow.has(path))return deny(m,u,"unknown read/operation");
        if(path==="/llm-calls"?u.search!=="?limit=200":path!=="/overview"&&!!u.search)return deny(m,u,"unexpected read query");
        if(path==="/settings/commit"){
          b.fixtureCommitReads++;
          return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
        }
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{b.fetchAssignments++;wrapped=wrap(fn);}});
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async writeText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async readText(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async write(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")},
      async read(){b.clipboardAttempts++;throw Error("Fixture forbids clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"]){
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("Fixture forbids actual pickers")}});
    }
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){
      if(this.type==="file"){b.fileAttempts++;return}
      return nativeClick.apply(this,args);
    };
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileAttempts++;return}
      return nativePicker.apply(this,args);
    };
    document.addEventListener("keydown",e=>{
      if(e.key==="Enter"||e.key===" "){b.activationKeys++;e.preventDefault();e.stopImmediatePropagation()}
    },true);
    for(const kind of ["input","change","submit"])document.addEventListener(kind,e=>{b.unexpectedInputs++;e.preventDefault();e.stopImmediatePropagation()},true);
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(!el)return;
      if(el.closest("input[type=file]")){b.fileAttempts++;e.preventDefault();e.stopImmediatePropagation();return}
      const button=el.closest("button,a,[role=button]");
      if(!button)return;
      const label=(button.textContent??"").replace(/\s+/g," ").trim();
      const review=button.closest("[role=alertdialog]");
      const manager=button.closest("[role=dialog]");
      const reject=()=>{e.preventDefault();e.stopImmediatePropagation()};
      if(review){
        if(!e.isTrusted){b.untrustedClicks++;reject();return}
        if(label==="取消"){b.previewCancelClicks++;return}
        if(label==="确认")b.confirmClicks++;else b.unexpectedClicks++;
        reject();return;
      }
      if(label==="删除"||label==="删除账号"){b.deleteClicks++;reject();return}
      if(manager){
        if(!e.isTrusted){b.untrustedClicks++;reject();return}
        if(label==="Synthetic restricted action"){
          const group=button.closest("[role=group]");
          const labelRef=group?.getAttribute("aria-labelledby");
          const named=labelRef?document.getElementById(labelRef):null;
          const ix=[...manager.querySelectorAll("[role=group]")].indexOf(group);
          const target=window.directPreviewAudit?.expected[ix];
          const cmp=v=>String(v??"").replace(/\s+/g," ").trim().normalize("NFKC").toLocaleLowerCase("en-US");
          const accountPresent=!!group&&[...group.querySelectorAll("strong")].some(e=>cmp(e.textContent)===cmp(target?.account));
          // Only the explicitly armed group and its unique descriptor-proven
          // destructive resource action can open a local review. Reject any
          // unexpected activation before React even if transport is blocked.
          if(ix<0||ix!==b.expectedOpenIndex||!target||!target.destructive||target.actionTarget!=="resource"||
            target.actionCount!==1||!accountPresent||!cmp(named?.innerText).includes(cmp(target.label))){
            b.unexpectedClicks++;reject();return;
          }
          b.expectedOpenIndex=-1;
          b.previewOpenClicks++;
          b.openerGroups.push({index:ix,label:named?.innerText??null,fixtureAction:target.action});
          return;
        }
        if(label==="取消"){b.managerCancelClicks++;return}
        b.unexpectedClicks++;reject();return;
      }
      if(button===window.directPreviewManagerOpener&&b.managerOpenArmed&&b.managerOpenClicks===0&&e.isTrusted&&
        label==="账号管理"&&location.hash==="#/plugins"&&!button.disabled){
        b.managerOpenArmed=false;b.managerOpenClicks++;return;
      }
      b.unexpectedClicks++;reject();
    },true);
  });
  const results=[];
  const cases=["composition-literal"];
  for(const scenario of cases){
    const boundary={transport:actualTransport.length,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors:httpErrors.length,requestFailures:requestFailures.length};
    await page.setViewportSize({width:920,height:680});
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&directPreviewTargetV3="+scenario+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async scenario=>{
      const f=window.managerFixture,b=window.directPreviewBoundary;
      if(!f||!b||b.startupDenied.length||b.unexpectedClicks||b.unexpectedInputs||b.activationKeys||b.managerOpenArmed||b.managerOpenClicks||b.fetchAssignments<2)
        throw Error("Initial read-only synthetic boundary not clean");
      const group=(type,label,name,slot)=>{
        const id="00000000-0000-4000-8000-00000000"+String(3001+slot).padStart(4,"0");
        return {
          type,displayName:{"zh-CN":label,"en-US":label},add:[],import:null,canRefresh:false,canExport:false,canRemove:true,
          selection:{resourceId:id,autoSwitch:false},
          // Same public display names across groups, but distinct legal opaque
          // resource IDs and distinct legal manifest action IDs. No raw IDs in
          // preview identity, and exactly one destructive action per group.
          actions:[{id:"synthetic-restricted-"+type,displayName:"Synthetic restricted action",description:"Synthetic preview description",target:"resource",destructive:true,automation:null}],
          resources:[{id,displayName:name,enabled:true,description:null,state:{status:"ready"},metrics:[],automations:{},createdAtMs:100+slot}]
        };
      };
      // Different lawful PUBLIC account labels. A and B need the old
      // same-account group disambiguation. C's account literally equals R1's
      // proposed name for A, without any opaque identity in its label.
      const groups=[
        group("alpha-account","Group","Shared",0),
        group("beta-account","Other","Shared",1),
        group("literal-account","Literal","Group · Shared",2),
      ];
      f.plugin.resources=groups;
        f.plugin.icon="data:image/svg+xml;base64,"+btoa('<svg xmlns="http://www.w3.org/2000/svg"/>');
      // Host catalog requires a nonempty provider list; a consumed resource
      // group's nonempty default selection names its first record.
      f.plugin.providers=groups.map(g=>({id:"fixture-provider-"+g.type,pluginId:f.plugin.id,
        displayName:{"zh-CN":"合成惰性提供方","en-US":"Synthetic inert provider"},description:null,providerType:"openai",resourceType:g.type,
        hasModels:false,configured:true,models:[]}));
      const project=g=>({type:g.type,label:g.displayName["zh-CN"],account:g.resources[0]?.displayName,id:g.resources[0]?.id,
        generation:g.resources[0]?.createdAtMs,action:g.actions[0]?.id,destructive:g.actions[0]?.destructive,actionTarget:g.actions[0]?.target,
        actionLabel:g.actions[0]?.displayName,actionDescription:g.actions[0]?.description,
        actionCount:g.actions.length,resourceCount:g.resources.length,selected:g.selection?.resourceId===g.resources[0]?.id&&g.selection?.autoSwitch===false,
        inert:!g.canRefresh&&!g.canExport&&g.add.length===0&&g.import===null&&g.resources.every(r=>r.enabled&&r.state.status==="ready"&&r.metrics.length===0)});
      const audit=window.directPreviewAudit={scenario,project,expected:groups.map(project),blocked:[],reads:[]};
      const fake=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const prefix="/__byok-api__/api/",suffix=u.pathname.startsWith(prefix)?u.pathname.slice(prefix.length):"";
        if(u.origin!==location.origin||m!=="GET"||!suffix||
          /(?:^|\/)(?:resources|actions|oauth|export|import|refresh|discover|test|open-external-url|copy)(?:\/|$)/i.test(suffix)||
          (suffix.startsWith("plugins/")&&suffix!=="plugins/runtime")){
          audit.blocked.push([m,u.pathname.replace(/00000000-0000-4000-8000-00000000\d{4}/gi,"[opaque]")]);
          return Promise.resolve(Response.json({message:"GET-only direct preview fixture forbids every operation"},{status:403}));
        }
        if(u.pathname==="/__byok-api__/api/plugins")audit.reads.push({route:location.hash,groups:f.plugin.resources.map(g=>g.type)});
        return fake(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      location.hash="/plugins";
    },scenario);
    const opener=page.getByRole("button",{name:"账号管理",exact:true});
    await opener.waitFor();
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.directPreviewAudit;
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.manager");
      return s.pluginListRead.status==="ready"&&JSON.stringify(p?.resources.map(a.project))===JSON.stringify(a.expected);
    });
    const accepted=await page.evaluate(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.directPreviewAudit;
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.manager");
      const actual=p?.resources.map(a.project)??[];
      const providersValid=p?.providers.length===actual.length&&p.providers.every((provider,i)=>provider.id==="fixture-provider-"+actual[i].type&&
        provider.pluginId===p.id&&provider.resourceType===actual[i].type&&provider.providerType==="openai"&&provider.configured&&!provider.hasModels&&provider.models.length===0);
      return {ready:s.pluginListRead.status==="ready",onePlugin:s.plugins.length===1&&p?.id==="fixture.manager",expected:a.expected,
        actual,providersValid,typesUnique:new Set(actual.map(x=>x.type)).size===actual.length,
        idsUnique:new Set(actual.map(x=>x.id)).size===actual.length,actionsUnique:new Set(actual.map(x=>x.action)).size===actual.length};
    });
    check(accepted.ready&&accepted.onePlugin&&accepted.providersValid&&accepted.typesUnique&&accepted.idsUnique&&accepted.actionsUnique&&
      JSON.stringify(accepted.actual)===JSON.stringify(accepted.expected)&&accepted.actual.every(x=>x.destructive&&x.actionTarget==="resource"&&
        x.actionLabel==="Synthetic restricted action"&&x.actionDescription==="Synthetic preview description"&&x.actionCount===1&&x.resourceCount===1&&x.selected&&x.inert),
      "Actual host-shaped synthetic destructive preview targets not accepted");
    check(accepted.actual.length===3&&JSON.stringify(accepted.actual.map(x=>x.account))===JSON.stringify(["Shared","Shared","Group · Shared"])&&
      JSON.stringify(accepted.actual.map(x=>x.label))===JSON.stringify(["Group","Other","Literal"]),
      "Actual exact synthetic accounts/labels not published");
    const managerOpener=await opener.elementHandle();check(!!managerOpener&&await opener.count()===1,"Unique manager opener missing");
    await opener.evaluate(el=>{
      const b=window.directPreviewBoundary;
      if(b.managerOpenArmed||b.managerOpenClicks||el.disabled||location.hash!=="#/plugins"||el.textContent.trim()!=="账号管理")throw Error("Invalid manager preview arm");
      window.directPreviewManagerOpener=el;b.managerOpenArmed=true;
    });
    await opener.click();
    const manager=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true,includeHidden:true});
    await manager.waitFor();
    const groups=manager.getByRole("group"),count=await groups.count();
    check(count===accepted.actual.length,"Manager did not expose all synthetic groups");
    const observations=[];
    const audit=()=>page.evaluate(()=>{
      const a=window.directPreviewAudit,b=window.directPreviewBoundary;
      return {reads:a.reads.slice(),blocked:a.blocked.slice(),events:window.managerFixture.events.slice(),
        clicks:{...b,openerGroups:b.openerGroups.slice()}};
    });
    for(let i=0;i<accepted.actual.length;i++){
      const expected=accepted.actual[i],group=groups.nth(i);
      const groupDom=await group.evaluate(el=>{
        const labelledBy=el.getAttribute("aria-labelledby"),title=labelledBy?document.getElementById(labelledBy):null;
        return {labelledBy,label:title?.innerText??"",labelVisible:!!title&&el.contains(title)&&title.getClientRects().length>0&&getComputedStyle(title).visibility==="visible",
          visible:el.getClientRects().length>0};
      });
      check(groupDom.visible&&groupDom.labelVisible&&norm(groupDom.label).includes(norm(expected.label)),
        "Selected group DOM does not match source order, fixture invalid");
      const row=group.getByText(expected.account,{exact:true}).locator("../..");
      const trigger=row.getByRole("button",{name:"Synthetic restricted action",exact:true});
      await trigger.waitFor();check(await trigger.count()===1&&await trigger.isEnabled(),"Unique synthetic destructive review trigger unavailable");
      const originalTrigger=await trigger.elementHandle();
      check(!!originalTrigger,"Original preview trigger unavailable");
      // Only this synthetic descriptor-proven destructive opener is clicked.
      // Never click Confirm, Delete, non-destructive actions or an operation button.
      await page.evaluate(ix=>{const b=window.directPreviewBoundary;if(b.expectedOpenIndex!==-1)throw Error("Another opener armed");b.expectedOpenIndex=ix;},i);
      await trigger.click({timeout:2500});
      const preview=page.getByRole("alertdialog");
      await preview.waitFor();await frames();
      const confirm=preview.getByRole("button",{name:"确认",exact:true});
      const cancel=preview.getByRole("button",{name:"取消",exact:true});
      await confirm.waitFor();check(await confirm.isEnabled()&&await cancel.isEnabled(),"Fresh direct review should be actionable, only inspected");
      await frames();
      const initialConfirmFocus=await confirm.evaluate(el=>el===document.activeElement);
      check(initialConfirmFocus,"Unchanged default explicit Confirm focus contract failed; do NOT press any key");
      const dom=await preview.evaluate(el=>{
        const visible=node=>!!node&&el.contains(node)&&node.getClientRects().length>0&&
          getComputedStyle(node).display!=="none"&&getComputedStyle(node).visibility==="visible"&&
          getComputedStyle(node).opacity!=="0"&&!node.closest("[hidden],[aria-hidden=true]");
        const visibleText=node=>{
          if(!visible(node))return "";
          const texts=[],walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
          const owner=node.getBoundingClientRect();
          for(let n=walker.nextNode();n;n=walker.nextNode()){
            const p=n.parentElement;if(!p||!n.textContent?.trim())continue;
            const style=getComputedStyle(p);
            if(style.color==="transparent"||/rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(style.color))continue;
            const clip={left:Math.max(0,owner.left),right:Math.min(innerWidth,owner.right),top:Math.max(0,owner.top),bottom:Math.min(innerHeight,owner.bottom)};
            let hidden=false;
            for(let a=p;a;a=a.parentElement){
              const s=getComputedStyle(a),r=a.getBoundingClientRect();
              if(s.display==="none"||s.visibility==="hidden"||s.visibility==="collapse"||Number(s.opacity)===0||s.contentVisibility==="hidden"||
                (s.clipPath&&s.clipPath!=="none")||(s.clip&&s.clip!=="auto")||a.hidden||a.getAttribute("aria-hidden")==="true"){hidden=true;break}
              const left=r.left+a.clientLeft,top=r.top+a.clientTop;
              if(/(?:auto|scroll|hidden|clip)/.test(s.overflowX)){clip.left=Math.max(clip.left,left);clip.right=Math.min(clip.right,left+a.clientWidth)}
              if(/(?:auto|scroll|hidden|clip)/.test(s.overflowY)){clip.top=Math.max(clip.top,top);clip.bottom=Math.min(clip.bottom,top+a.clientHeight)}
            }
            if(hidden||clip.right-clip.left<3||clip.bottom-clip.top<6)continue;
            const range=document.createRange();range.selectNodeContents(n);
            const rects=[...range.getClientRects()].filter(r=>r.width>.5&&r.height>1);
            const fits=r=>r.left>=clip.left-2&&r.right<=clip.right+2&&r.top>=clip.top-2&&r.bottom<=clip.bottom+2&&
              Math.min(r.right,clip.right)-Math.max(r.left,clip.left)>=Math.min(3,r.width)&&
              Math.min(r.bottom,clip.bottom)-Math.max(r.top,clip.top)>=Math.min(6,r.height);
            if(rects.length&&rects.every(fits))texts.push(n.textContent);
          }
          return texts.join(" ");
        };
        const titleId=el.getAttribute("aria-labelledby"),bodyId=el.getAttribute("aria-describedby");
        const title=titleId?document.getElementById(titleId):null;
        const body=bodyId?document.getElementById(bodyId):null;
        return {titleId,bodyId,titleOwned:!!title&&el.contains(title),bodyOwned:!!body&&el.contains(body),
          titleVisible:visible(title),bodyVisible:visible(body),title:title?.innerText??"",body:body?.innerText??"",
          titleVisibleText:visibleText(title),bodyVisibleText:visibleText(body)};
      });
      check(dom.titleId&&dom.bodyId&&dom.titleId!==dom.bodyId&&dom.titleOwned&&dom.bodyOwned&&dom.titleVisible&&dom.bodyVisible&&
        !!trim(dom.title)&&!!trim(dom.body)&&!!trim(dom.titleVisibleText)&&!!trim(dom.bodyVisibleText),
        "Alertdialog references do not point to its genuine effective visible title/body");
      const cdp=await page.context().newCDPSession(page);
      let ax;
      try{
        await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
        const {root}=await cdp.send("DOM.getDocument",{depth:0});
        const {nodeId}=await cdp.send("DOM.querySelector",{nodeId:root.nodeId,selector:"[role=alertdialog]"});
        const {node}=await cdp.send("DOM.describeNode",{nodeId});
        const {nodes}=await cdp.send("Accessibility.getFullAXTree");
        const dialogs=nodes.filter(n=>!n.ignored&&n.role?.value==="alertdialog");
        const actual=dialogs.find(n=>n.backendDOMNodeId===node.backendNodeId);
        ax={count:dialogs.length,matched:!!actual,name:String(actual?.name?.value??""),description:String(actual?.description?.value??"")};
      }finally{await cdp.detach().catch(()=>{})}
      check(ax.count===1&&ax.matched,"Computed AX dialog cannot be mapped to actual visible preview");
      const before=await audit(),clicked=before.clicks.openerGroups.at(-1);
      check(before.blocked.length===0&&before.clicks.startupDenied.length===0&&before.clicks.unexpectedInputs===0&&
        !before.clicks.managerOpenArmed&&before.clicks.managerOpenClicks===1&&before.clicks.confirmClicks===0&&before.clicks.deleteClicks===0&&before.clicks.unexpectedClicks===0&&
        before.clicks.untrustedClicks===0&&before.clicks.activationKeys===0&&before.clicks.expectedOpenIndex===-1&&
        before.clicks.previewOpenClicks===i+1&&before.clicks.previewCancelClicks===i&&clicked.index===i&&clicked.fixtureAction===expected.action&&
        norm(clicked.label).includes(norm(expected.label)),"Click was not the selected synthetic group's exact descriptor-proven preview, or unexpected operation attempted");
      // Observe the whole actual warning/body and actual computed AX
      // description. A/C intentionally overlap in public text, so no
      // substring-based rejection of foreign names is valid here.
      const actionText=trim(dom.titleVisibleText)==="Synthetic restricted action"&&trim(dom.title)==="Synthetic restricted action"&&trim(ax.name)==="Synthetic restricted action";
      const expectedPrompt="确认对 "+expected.account+" 执行此操作？此操作可能无法撤销。";
      const warningIn=value=>{
        const matches=[...trim(value).matchAll(/确认对 (.*?) 执行此操作？此操作可能无法撤销。/gu)];
        return matches.length===1?{whole:matches[0][0],name:matches[0][1]}:null;
      };
      const visibleWarning=warningIn(dom.bodyVisibleText),axWarning=warningIn(ax.description),domWarning=warningIn(dom.body);
      const completeVisibleBody=trim(dom.bodyVisibleText)===trim(dom.body);
      const warningAgreement=!!visibleWarning&&!!axWarning&&!!domWarning&&
        visibleWarning.whole===axWarning.whole&&visibleWarning.whole===domWarning.whole;
      const carriesOwnAccount=w=>!!w&&(w.name===expected.account||w.name.endsWith(" · "+expected.account)||
        w.name.endsWith(" · "+expected.account+" ("+expected.type+")"));
      const accountAndWarning=carriesOwnAccount(visibleWarning)&&carriesOwnAccount(axWarning);
      const visibleText=norm([dom.titleVisibleText,dom.bodyVisibleText].join(" ")),accessibleText=norm([ax.name,ax.description].join(" "));
      const noOpaqueDisclosure=!hasOpaque(dom.title,dom.body,visibleText,accessibleText,groupDom.label,clicked.label);
      // For A/B only, exact own "Group"/"Other" is absent from their
      // "Shared" account name and fixed action description. The C literal
      // name intentionally contains "Group", so don't use that substring to
      // infer foreign content. Require C's complete ORIGINAL body instead.
      const needsGroupContext=i<2;
      const groupVisible=needsGroupContext&&norm(dom.bodyVisibleText).includes(norm(expected.label));
      const groupAccessible=needsGroupContext&&norm(ax.description).includes(norm(expected.label));
      const other=accepted.actual.filter(x=>x.type!==expected.type);
      const noForeignTypes=other.every(x=>!hasType(visibleText,x.type)&&!hasType(accessibleText,x.type));
      const oldWholeBody=expectedPrompt+" Synthetic preview description";
      const oldUnchanged=trim(dom.bodyVisibleText)===oldWholeBody&&trim(ax.description)===oldWholeBody&&
        trim(dom.body)===oldWholeBody&&visibleWarning?.whole===expectedPrompt&&axWarning?.whole===expectedPrompt;
      const common=actionText&&completeVisibleBody&&warningAgreement&&accountAndWarning&&
        dom.bodyVisibleText.includes("Synthetic preview description")&&ax.description.includes("Synthetic preview description")&&
        ax.count===1&&ax.matched&&noOpaqueDisclosure&&noForeignTypes;
      const correct=common&&(needsGroupContext?groupVisible&&groupAccessible:oldUnchanged);
      // The ONLY click while alertdialog is present is Cancel. A capture guard
      // also rejects any accidental Confirm/Delete or other alertdialog click.
      await cancel.click();await preview.waitFor({state:"hidden"});await frames();
      const restored=await originalTrigger.evaluate(el=>el.isConnected&&el===document.activeElement);
      await originalTrigger.dispose();
      const after=await audit();
      check(restored,"Cancel did not restore the exact original selected group's trigger");
      check(after.blocked.length===0&&after.clicks.startupDenied.length===0&&after.clicks.unexpectedInputs===0&&
        !after.clicks.managerOpenArmed&&after.clicks.managerOpenClicks===1&&after.clicks.confirmClicks===0&&after.clicks.deleteClicks===0&&after.clicks.unexpectedClicks===0&&
        after.clicks.untrustedClicks===0&&after.clicks.activationKeys===0&&after.clicks.previewOpenClicks===i+1&&after.clicks.previewCancelClicks===i+1,
        "Cancel must be exactly one trusted click and dispatch no operation");
      observations.push(scrub({expected:safeTarget(expected,i),groupDom,dom,ax,clicked,initialConfirmFocus,restored,groupVisible,groupAccessible,needsGroupContext,
        visibleWarning,axWarning,domWarning,completeVisibleBody,warningAgreement,oldUnchanged,noForeignTypes,noOpaqueDisclosure,common,correct}));
    }
    const visibleKeys=observations.map(o=>norm([o.dom.titleVisibleText,o.dom.bodyVisibleText].join(" "))),
      axKeys=observations.map(o=>norm([o.ax.name,o.ax.description].join(" ")));
    const visibleUnique=new Set(visibleKeys).size===observations.length,axUnique=new Set(axKeys).size===observations.length;
    // A/C is the intended new collision; A/B is the old baseline already
    // established by V4.1. Compare exact complete body and AX description in
    // addition to the full title/body pairs, not substring coincidence.
    const pair=(i,j)=>{
      const a=observations[i],b=observations[j];
      const visibleWarningEqual=!!a.visibleWarning&&!!b.visibleWarning&&a.visibleWarning.whole===b.visibleWarning.whole;
      const axWarningEqual=!!a.axWarning&&!!b.axWarning&&a.axWarning.whole===b.axWarning.whole;
      const visibleBodyEqual=trim(a.dom.bodyVisibleText)===trim(b.dom.bodyVisibleText);
      const axDescriptionEqual=trim(a.ax.description)===trim(b.ax.description);
      const wholeVisibleEqual=trim(a.dom.titleVisibleText+" "+a.dom.bodyVisibleText)===trim(b.dom.titleVisibleText+" "+b.dom.bodyVisibleText);
      const wholeAXEqual=trim(a.ax.name+" "+a.ax.description)===trim(b.ax.name+" "+b.ax.description);
      return {i,j,visibleWarningEqual,axWarningEqual,visibleBodyEqual,axDescriptionEqual,wholeVisibleEqual,wholeAXEqual,
        normalizedVisibleEqual:visibleKeys[i]===visibleKeys[j],normalizedAXEqual:axKeys[i]===axKeys[j]};
    };
    const pairAC=pair(0,2),pairAB=pair(0,1),pairBC=pair(1,2);
    await manager.getByRole("button",{name:"取消",exact:true}).click();await manager.waitFor({state:"hidden"});await frames();
    const managerRestored=await managerOpener.evaluate(el=>el.isConnected&&el===document.activeElement);await managerOpener.dispose();
    check(managerRestored,"Safe manager Cancel did not restore the original opener");
    const authorityUnchanged=await page.evaluate(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=window.directPreviewAudit;
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id==="fixture.manager");
      return s.pluginListRead.status==="ready"&&JSON.stringify(p?.resources.map(a.project))===JSON.stringify(a.expected);
    });
    check(authorityUnchanged,"Preview/Cancel altered the accepted synthetic target catalog");
    const evidence=await audit(),c=evidence.clicks;
    const safe=evidence.reads.some(r=>JSON.stringify(r.groups)===JSON.stringify(accepted.actual.map(x=>x.type)))&&
      evidence.events.length>0&&evidence.events.every(x=>x==="snapshot")&&evidence.blocked.length===0&&c.startupDenied.length===0&&c.unexpectedInputs===0&&
      !c.managerOpenArmed&&c.managerOpenClicks===1&&
      c.openAttempts===0&&c.clipboardAttempts===0&&c.fileAttempts===0&&c.confirmClicks===0&&c.deleteClicks===0&&c.unexpectedClicks===0&&
      c.untrustedClicks===0&&c.activationKeys===0&&c.expectedOpenIndex===-1&&c.previewOpenClicks===accepted.actual.length&&
      c.previewCancelClicks===accepted.actual.length&&c.managerCancelClicks===1&&managerRestored&&
      actualTransport.length===boundary.transport&&popups.length===boundary.popups&&downloads.length===boundary.downloads&&pickers.length===boundary.pickers&&
      pageErrors.length===boundary.pageErrors&&consoleErrors.length===boundary.consoleErrors&&httpErrors.length===boundary.httpErrors&&requestFailures.length===boundary.requestFailures;
    check(safe,"Actual transport, error, opener, clipboard, picker, download, or incorrect click/snapshot count invalidates fixture");
    const passed=observations.length===accepted.actual.length&&observations.every(x=>x.correct&&x.initialConfirmFocus&&x.restored)&&visibleUnique&&axUnique;
    results.push({scenario,passed,accepted:{...accepted,expected:accepted.expected.map(safeTarget),actual:accepted.actual.map(safeTarget)},
      observations,visibleUnique,axUnique,pairAC,pairAB,pairBC,managerRestored,authorityUnchanged,evidence:scrub(evidence)});
  }
  const sum=key=>results.reduce((n,r)=>n+r.evidence.clicks[key],0);
  const previewCount=results.reduce((n,r)=>n+r.observations.length,0);
  const totals={previewCount,previewOpenClicks:sum("previewOpenClicks"),previewCancelClicks:sum("previewCancelClicks"),
    managerOpenClicks:sum("managerOpenClicks"),managerCancelClicks:sum("managerCancelClicks"),unexpectedInputs:sum("unexpectedInputs"),
    startupDenied:results.reduce((n,r)=>n+r.evidence.clicks.startupDenied.length,0),confirmClicks:sum("confirmClicks"),deletionClicks:sum("deleteClicks"),unexpectedClicks:sum("unexpectedClicks"),
    untrustedClicks:sum("untrustedClicks"),activationKeys:sum("activationKeys"),snapshots:results.reduce((n,r)=>n+r.evidence.events.length,0)};
  const safeTotals=results.length===1&&previewCount===3&&totals.previewOpenClicks===3&&totals.previewCancelClicks===3&&totals.managerOpenClicks===1&&totals.managerCancelClicks===1&&
    totals.unexpectedInputs===0&&totals.startupDenied===0&&
    totals.confirmClicks===0&&totals.deletionClicks===0&&totals.unexpectedClicks===0&&totals.untrustedClicks===0&&totals.activationKeys===0&&totals.snapshots>0&&
    [actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,requestFailures].every(x=>x.length===0);
  const target=results[0];
  const core=!!target&&target.observations.length===3&&target.observations.every(o=>o.common&&o.initialConfirmFocus&&o.restored)&&target.managerRestored&&target.authorityUnchanged;
  const pairExactlyEqual=p=>!!p&&p.visibleWarningEqual&&p.axWarningEqual&&p.visibleBodyEqual&&p.axDescriptionEqual&&p.wholeVisibleEqual&&p.wholeAXEqual;
  const pairDistinct=p=>!!p&&!p.wholeVisibleEqual&&!p.wholeAXEqual&&!p.normalizedVisibleEqual&&!p.normalizedAXEqual;
  const baselineOriginalOnly=safeTotals&&core&&target.observations.every(o=>o.oldUnchanged)&&pairExactlyEqual(target.pairAB)&&
    pairDistinct(target.pairAC)&&pairDistinct(target.pairBC);
  // Only a newly introduced distinct-account collision qualifies here.
  // A/B is now distinct; B/C remains distinct; C retains its entire old
  // literal warning/body; A/C exact raw full visible/AX descriptions collide.
  const qualifiedComposedCollision=safeTotals&&core&&target.observations.every(o=>o.correct)&&
    target.observations[2].oldUnchanged&&pairExactlyEqual(target.pairAC)&&pairDistinct(target.pairAB)&&pairDistinct(target.pairBC);
  const summary={passed:safeTotals&&core&&results.every(r=>r.passed),baselineOriginalOnly,qualifiedComposedCollision,
    tests:results.length,accepted:results.filter(r=>r.passed).length,controlsHealthy:core&&target.observations[2].oldUnchanged,
    totals,results,actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,requestFailures,realAccounts:0,realActions:0,
    scope:"Exact legal fictional account names, complete visible warning/body and actual computed AX description comparisons. Preview open and Cancel only; no underlying account operation or transport."};
  console.log("SYNTHETIC DIRECT PREVIEW COMPOSED WARNING SUPPLEMENT",JSON.stringify(summary));
  // Return structurally valid RED samples; the strict runner asserts passed.
  // Harness/authority/operation preconditions above still fail loudly.
  return summary;
}
