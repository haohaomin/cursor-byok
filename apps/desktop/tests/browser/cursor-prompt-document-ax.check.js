// Cursor prompt selected-document identity, actual keyboard and Chromium AX, GET only.
async page=>{
  const boot=new URL(page.url()),origin=boot.origin;
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated local source required");
  check(boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="cursor-prompt-document-ax-v1"&&
      !("promptFixture" in window)&&!("__TAURI_INTERNALS__" in window)),
    "Actual neutral marker required before app/demo startup");
  const languages=[
    {locale:"zh-CN",languageName:"界面语言",languageValue:"简体中文",modal:"Cursor 模式提示词",open:"编辑提示词",
      trigger:"提示词文档",editor:"模式提示词内容",common:"公共前缀",toggle:"启用提示词自定义注入",
      custom:"自定义内容",builtin:"默认模板",cancel:"取消"},
    {locale:"en-US",languageName:"Display language",languageValue:"English",modal:"Cursor mode prompts",open:"Edit prompts",
      trigger:"Prompt document",editor:"Mode prompt content",common:"Shared prefix",toggle:"Enable custom prompt injection",
      custom:"Custom content",builtin:"Default template",cancel:"Cancel"},
  ];
  const boundary={network:0,pageErrors:0,consoleErrors:0,httpErrors:0,popups:0,downloads:0,pickers:0};
  const guard=route=>{
    const r=route.request(),u=new URL(r.url());
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||!["GET","HEAD"].includes(r.method())||
      /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      boundary.network++;return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const onError=()=>boundary.pageErrors++;
  const onConsole=m=>{if(m.type()==="error")boundary.consoleErrors++};
  const onResponse=r=>{if(r.status()>=400)boundary.httpErrors++};
  const onPopup=p=>{boundary.popups++;void p.close().catch(()=>{})};
  const onDownload=d=>{boundary.downloads++;void d.cancel().catch(()=>{})};
  const onPicker=()=>boundary.pickers++;
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  await page.setViewportSize({width:1280,height:980});
  const norm=s=>String(s??"").replace(/\s+/g," ").trim();
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const cases=[];let cdp=null;
  try{
    await page.addInitScript(({languages})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),l=languages.find(x=>x.locale===u.searchParams.get("locale"));
      if(!l||u.searchParams.get("cursorPromptDocumentAx")!=="v1"||
        u.pathname!=="/__byok-api__/tests/browser/cursor-prompts.html"||u.hash!=="#/settings"||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected synthetic source document");
      const root="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set([
        "/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
        "/overview","/llm-calls","/settings/observability","/settings/ports",
        "/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/storage/statistics",
        "/settings/proxy","/settings/tab","/settings/compaction","/settings/cursor-prompts",
        "/settings/commit","/settings/cheaper-explore","/settings/image-generation",
        "/settings/app-api","/settings/external-api"
      ]);
      const modes=["agent","ask","plan","debug","multitask","subagent","compaction"];
      // Fictional equal-length neutral texts without document labels, not
      // system prompts from an account. Explicit empty compaction differs
      // from its nonempty default. Service stays disabled throughout.
      const view={settings:{enabled:false,common_prefix:"Fictional neutral sample 01",
        modes:{ask:"Fictional neutral sample 82",compaction:""}},
        defaults:Object.fromEntries(modes.map((m,i)=>[m,"Fictional neutral sample "+String(i+11).padStart(2,"0")])),
        max_document_bytes:65536};
      const a=window.cursorPromptDocumentAxAudit={l,view,reads:[],denied:0,blocked:0,input:0,submit:0,
        privileged:0,keys:[],clicks:[],seen:new Set(),card:null,dialog:null,open:null,cancel:null,
        trigger:null,editor:null,language:null,arm:null,shiftDown:0};
      const deny=()=>{a.denied++;return Promise.resolve(Response.json({message:"Strict synthetic GET-only boundary"},{status:403}))};
      const wrap=implementation=>async function(input,init){
        const q=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(q.origin!==location.origin||method!=="GET")return deny();
        if(rawApi.test(q.pathname)){
          if(!q.pathname.startsWith(root+"/"))return deny();
          const path=q.pathname.slice(root.length);
          if(!allowed.has(path)||(path==="/llm-calls"?q.search!=="?limit=200":q.search!==""))return deny();
          a.seen.add(path);
          if(path==="/settings/cursor-prompts"){
            const response=Response.json(a.view);a.reads.push(response);return response;
          }
          if(path==="/settings/external-api")return Response.json({enabled:false,api_key:""});
          if(path==="/settings/app-api")return Response.json({enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false});
          if(path==="/settings/commit")return Response.json({model_id:"",prompt:"Fictional fixed unrelated Commit text",
            default_prompt:"Fictional unrelated Commit default",prompt_locale:l.locale});
        }
        return implementation.call(window,input,init);
      };
      let installed=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>installed,set:v=>{installed=wrap(v)}});
      const refuse=()=>{a.privileged++;throw Error("Forbidden fixture interaction")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
        read:refuse,readText:refuse,write:refuse,writeText:refuse}});
      window.open=refuse;
      for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
        if(typeof window[n]==="function")window[n]=refuse;
      const available=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&
        getComputedStyle(e).visibility!=="hidden"&&!e.closest("[inert],[aria-hidden=true]")&&
        e.disabled!==true&&e.getAttribute("aria-disabled")!=="true";
      const block=e=>{a.blocked++;e.preventDefault();e.stopImmediatePropagation()};
      const valid=(kind,e)=>available(e)&&(
        kind==="open"?e===a.open&&a.card?.contains(e)&&e.textContent?.trim()===l.open:
        kind==="cancel"?e===a.cancel&&a.dialog?.contains(e)&&e.textContent?.trim()===l.cancel:
        kind==="select"?e===a.trigger&&a.dialog?.contains(e)&&e.getAttribute("aria-haspopup")==="listbox":
        kind==="editor"?e===a.editor&&a.dialog?.contains(e)&&e instanceof HTMLTextAreaElement:false);
      a.armFocus=(kind,node,key,shift=false)=>{
        if(a.arm||document.activeElement!==node||!valid(kind,node))throw Error("Invalid exact keyboard arm");
        if(kind==="open"||kind==="cancel"){
          if(key!=="Enter"||shift)throw Error("Only native Enter opens or cancels");
        }else if(kind==="select"){
          if(!["ArrowDown","ArrowUp","Enter","Escape","Tab"].includes(key)||shift||
            ["Enter","Escape"].includes(key)&&node.getAttribute("aria-expanded")!=="true"||
            key==="Tab"&&node.getAttribute("aria-expanded")!=="false")
            throw Error("Unsafe select key");
        }else if(key!=="Tab"||!shift)throw Error("Textarea is focus only; no edit");
        a.arm={kind,node,key,shift};
      };
      document.addEventListener("keydown",e=>{
        const arm=a.arm;
        if(!arm||!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey||e.target!==arm.node||document.activeElement!==arm.node||
          !valid(arm.kind,arm.node))return block(e);
        if(e.key==="Shift"&&arm.shift&&e.shiftKey){a.shiftDown++;return}
        if(e.key!==arm.key||e.shiftKey!==arm.shift)return block(e);
        a.keys.push({kind:arm.kind,key:e.key,shift:e.shiftKey,trusted:true});
      },true);
      document.addEventListener("click",e=>{
        const arm=a.arm,b=e.target instanceof Element?e.target.closest("button"):null;
        if(!arm||!["open","cancel"].includes(arm.kind)||!e.isTrusted||e.detail!==0||b!==arm.node||!valid(arm.kind,b))return block(e);
        a.clicks.push({kind:arm.kind,trusted:true});
      },true);
      document.addEventListener("pointerdown",block,true);
      for(const type of ["beforeinput","input","change"])document.addEventListener(type,e=>{a.input++;block(e)},true);
      document.addEventListener("submit",e=>{a.submit++;block(e)},true);
      for(const type of ["copy","cut","paste"])document.addEventListener(type,block,true);
      a.label=k=>k==="common"?l.common:k+"/prompt.md";
      a.matchesText=k=>{
        const text=k==="common"?a.view.settings.common_prefix:
          a.view.settings.modes[k]??a.view.defaults[k]??"";
        return !!a.editor&&a.editor.value===text;
      };
      a.liveNode=()=>a.trigger?.nextElementSibling?.matches('[aria-live="polite"]')?a.trigger.nextElementSibling:null;
      a.axTarget=kind=>kind==="live"?a.liveNode():a[kind];
      a.triggerDom=k=>{
        const b=a.trigger,s=a.liveNode();
        return {name:b?.getAttribute("aria-label")??null,role:b?.tagName??null,visible:b?.innerText.trim()===a.label(k),
          expanded:b?.getAttribute("aria-expanded")==="true",controls:b?.getAttribute("aria-controls")??null,
          invalidReference:!!b?.getAttribute("aria-activedescendant"),
          focused:document.activeElement===b,feedbackEmpty:s?.textContent==="",
          textMatches:a.matchesText(k),editorName:a.editor?.getAttribute("aria-label")??null,
          editorFocused:document.activeElement===a.editor,editorEnabled:available(a.editor)};
      };
      a.pendingDom=(committed,pending)=>{
        const b=a.trigger,id=b?.getAttribute("aria-controls"),list=id?document.getElementById(id):null;
        const rows=[...(list?.querySelectorAll('[role="option"]')??[])],
          active=rows.filter(e=>e.hasAttribute("data-active")),selected=rows.filter(e=>e.getAttribute("aria-selected")==="true");
        const order=["common",...modes],message=a.label(pending)+" ("+(order.indexOf(pending)+1)+"/"+order.length+")",s=a.liveNode();
        return {menu:!!list&&list.getAttribute("role")==="listbox",active:active.length===1&&active[0].innerText.trim()===a.label(pending),
          selected:selected.length===1&&selected[0].innerText.trim()===a.label(committed),
          distinct:active.length===1&&selected.length===1&&active[0]!==selected[0],
          feedback:s?.textContent===message,live:s?.getAttribute("aria-live")==="polite",
          atomic:s?.getAttribute("aria-atomic")==="true",trigger:a.triggerDom(committed),expectedFeedback:message};
      };
      a.audit=()=>{
        const f=window.promptFixture;
        return {reads:a.reads.map(r=>r.bodyUsed),denied:a.denied,blocked:a.blocked,input:a.input,submit:a.submit,privileged:a.privileged,
          clicks:a.clicks.slice(),keys:a.keys.slice(),shiftDown:a.shiftDown,fixtureSaves:f?.saves.length??-1,
          oldUnchanged:!!f&&f.settings.enabled===false&&f.settings.common_prefix===""&&Object.keys(f.settings.modes).length===0,
          seedClosed:a.view.settings.enabled===false,seen:[...a.seen].sort()};
      };
    },{languages});
    cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    async function nodeId(kind){
      const r=await cdp.send("Runtime.evaluate",{expression:"window.cursorPromptDocumentAxAudit.axTarget("+JSON.stringify(kind)+")",
        objectGroup:"cursor-prompt-doc-ax",returnByValue:false,silent:true});
      const objectId=r.result.objectId;check(!!objectId,"Actual exact DOM node for AX");
      try{
        const d=await cdp.send("DOM.describeNode",{objectId});return d.node.backendNodeId;
      }finally{await cdp.send("Runtime.releaseObject",{objectId})}
    }
    async function ax(kind){
      const backendNodeId=await nodeId(kind);
      const tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId,fetchRelatives:false});
      const n=tree.nodes.find(x=>x.backendDOMNodeId===backendNodeId);
      check(!!n&&!n.ignored,"Actual nonignored exact AX node");
      const prop=k=>n.properties?.find(p=>p.name===k)?.value?.value;
      // Deliberately never access textarea AX.value. It is document content.
      return {role:n.role?.value??null,name:norm(n.name?.value),description:norm(n.description?.value),
        value:kind==="editor"?"":norm(n.value?.value),focused:prop("focused")===true};
    }
    async function liveAX(expected){
      const backendNodeId=await nodeId("live");
      const tree=await cdp.send("Accessibility.queryAXTree",{backendNodeId});
      const nodes=tree.nodes??[];
      check(nodes.some(n=>n.backendDOMNodeId===backendNodeId),"Actual exact live subtree");
      const prop=(n,k,v)=>n.properties?.some(p=>p.name===k&&p.value?.value===v);
      return {live:nodes.some(n=>prop(n,"live","polite")),atomic:nodes.some(n=>prop(n,"atomic",true)),
        text:nodes.some(n=>!n.ignored&&(norm(n.name?.value)===expected||norm(n.value?.value)===expected))};
    }
    async function nativeKey(loc,kind,key,shift=false,focusSetup=false){
      if(focusSetup)await loc.focus();
      await loc.evaluate((e,{kind,key,shift})=>{
        const a=window.cursorPromptDocumentAxAudit;
        if(kind==="select")a.trigger=e;else a[kind]=e;
        a.armFocus(kind,e,key,shift);
      },{kind,key,shift});
      await page.keyboard.press(shift?"Shift+"+key:key);
      await page.evaluate(()=>{window.cursorPromptDocumentAxAudit.arm=null});
      await frames();
    }
    const audit=()=>page.evaluate(()=>window.cursorPromptDocumentAxAudit.audit());
    const waitReads=async(n)=>{
      await page.waitForFunction(n=>window.cursorPromptDocumentAxAudit.reads.length===n&&
        window.cursorPromptDocumentAxAudit.reads.every(r=>r.bodyUsed),n,{timeout:30000});
      await frames();
    };
    for(const l of languages){
      const here=new URL("/__byok-api__/tests/browser/cursor-prompts.html",origin);
      here.searchParams.set("locale",l.locale);here.searchParams.set("cursorPromptDocumentAx","v1");here.hash="/settings";
      const fence={...boundary};
      await page.goto(here.href,{waitUntil:"domcontentloaded",timeout:90000});
      await page.waitForFunction(l=>!!window.promptFixture&&document.documentElement.lang===l,l.locale,{timeout:60000});
      await waitReads(1);
      const card=page.getByText(l.modal,{exact:true}).locator("xpath=ancestor::section[1]");
      const open=card.getByRole("button",{name:l.open,exact:true});
      const dialog=page.getByRole("dialog",{name:l.modal,exact:true});
      const trigger=dialog.getByRole("button",{name:l.trigger,exact:true});
      const editor=dialog.getByRole("textbox",{name:l.editor,exact:true});
      const cancel=dialog.getByRole("button",{name:l.cancel,exact:true});
      const toggle=dialog.getByRole("switch",{name:l.toggle,exact:true});
      const language=page.getByRole("button",{name:l.languageName,exact:true});
      await language.waitFor({state:"visible",timeout:30000});await open.waitFor({state:"visible",timeout:30000});
      await card.evaluate(e=>{window.cursorPromptDocumentAxAudit.card=e});
      await language.evaluate(e=>{window.cursorPromptDocumentAxAudit.language=e});
      const unrelatedAx=await ax("language");
      // Existing opted-in language selector is an independent positive
      // control that real AX name/description/value retrieval works.
      const languageControl=norm(await language.innerText())===l.languageValue&&unrelatedAx.role==="button"&&
        unrelatedAx.name===l.languageName&&[unrelatedAx.name,unrelatedAx.description,unrelatedAx.value].some(s=>s.includes(l.languageValue));
      check(languageControl,"Existing current-language closed AX positive control");
      const tags=["common","agent","ask","plan","debug","multitask","subagent","compaction"];
      const label=k=>k==="common"?l.common:k+"/prompt.md";
      const mentions=(text,k)=>{
        const token=label(k),s=norm(text);
        // Avoid treating subagent/prompt.md as agent/prompt.md.
        if(k==="common")return s.includes(token);
        for(let i=s.indexOf(token);i>=0;i=s.indexOf(token,i+1)){
          const prev=s[i-1]??"",next=s[i+token.length]??"";
          if(!/[A-Za-z0-9_\/-]/.test(prev)&&!/[A-Za-z0-9_\/.-]/.test(next))return true;
        }
        return false;
      };
      const attributed=(snapshot,k)=>{
        const values=[snapshot.name,snapshot.description,snapshot.value];
        return values.some(v=>mentions(v,k))&&!tags.filter(t=>t!==k).some(t=>values.some(v=>mentions(v,t)));
      };
      const noBodyEcho=s=>![s.name,s.description,s.value].some(v=>v.includes("Fictional neutral sample"));
      const closed=[],pending=[],walks=[];
      let noEcho=true;
      const expectedKind=k=>["common","ask","compaction"].includes(k)?l.custom:l.builtin;
      const bind=async()=>{
        await dialog.waitFor({state:"visible",timeout:30000});
        await trigger.waitFor({state:"visible"});await editor.waitFor({state:"visible"});
        check(await trigger.count()===1&&await editor.count()===1&&await toggle.getAttribute("aria-checked")==="false",
          "Unique real document controls and customization remains off");
        await dialog.evaluate(e=>{window.cursorPromptDocumentAxAudit.dialog=e});
        await trigger.evaluate(e=>{window.cursorPromptDocumentAxAudit.trigger=e});
        await editor.evaluate(e=>{window.cursorPromptDocumentAxAudit.editor=e});
      };
      const opened=async(n)=>{
        await page.waitForFunction(name=>[...document.querySelectorAll("section button")].some(b=>b.textContent?.trim()===name&&!b.disabled),l.open,{timeout:30000});
        await nativeKey(open,"open","Enter",false,true);await waitReads(n);await bind();
      };
      const actualClosed=async(k,stage,expectFocus=false)=>{
        await frames();
        const d=await page.evaluate(k=>window.cursorPromptDocumentAxAudit.triggerDom(k),k),b=await ax("trigger"),e=await ax("editor");
        const kind=await dialog.getByText(expectedKind(k),{exact:true}).count()===1;
        const functional=d.name===l.trigger&&d.role==="BUTTON"&&d.visible&&!d.expanded&&!d.controls&&!d.invalidReference&&
          d.feedbackEmpty&&d.textMatches&&d.editorName===l.editor&&d.editorEnabled&&kind&&
          b.role==="button"&&b.name===l.trigger&&e.role==="textbox"&&e.name===l.editor&&
          (!expectFocus||d.focused&&b.focused);
        const triggerKnown=attributed(b,k),editorKnown=attributed(e,k);
        noEcho&&=noBodyEcho(b)&&noBodyEcho(e);
        const rec={stage,document:k,functional,triggerKnown,editorKnown};
        closed.push(rec);check(functional,"Actual closed selected document, content-kind, old names and focus");
        return rec;
      };
      const actualPending=async(current,next,stage)=>{
        await page.waitForFunction(({current,next})=>{
          const d=window.cursorPromptDocumentAxAudit.pendingDom(current,next);
          return d.menu&&d.active&&d.selected&&d.distinct&&d.feedback;
        },{current,next},{timeout:10000});
        const d=await page.evaluate(({current,next})=>window.cursorPromptDocumentAxAudit.pendingDom(current,next),{current,next});
        const b=await ax("trigger"),e=await ax("editor"),live=await liveAX(d.expectedFeedback);
        const noPrematureEditor=![e.name,e.description].some(v=>mentions(v,next));
        const functional=d.menu&&d.active&&d.selected&&d.distinct&&d.feedback&&d.live&&d.atomic&&
          d.trigger.expanded&&d.trigger.focused&&d.trigger.visible&&d.trigger.textMatches&&!d.trigger.invalidReference&&
          d.trigger.name===l.trigger&&d.trigger.editorName===l.editor&&
          b.role==="button"&&b.name===l.trigger&&b.focused&&e.role==="textbox"&&e.name===l.editor&&
          noPrematureEditor&&live.live&&live.atomic&&live.text;
        const editorKnown=attributed(e,current);
        noEcho&&=noBodyEcho(b)&&noBodyEcho(e);
        pending.push({stage,committed:current,pending:next,functional,editorKnown,live,noPrematureEditor});
        check(functional,"Pending live keyboard feedback must not commit content or close parent editor");
      };
      const walkEditor=async k=>{
        await nativeKey(trigger,"select","Tab");
        const d=await page.evaluate(k=>window.cursorPromptDocumentAxAudit.triggerDom(k),k),e=await ax("editor");
        const focused=d.editorFocused&&e.focused&&d.textMatches&&e.name===l.editor&&e.role==="textbox";
        const editorKnown=attributed(e,k);noEcho&&=noBodyEcho(e);
        check(focused,"Real native Tab reaches the same document textarea");
        await nativeKey(editor,"editor","Tab",true);
        const back=await page.evaluate(()=>document.activeElement===window.cursorPromptDocumentAxAudit.trigger);
        const b=await ax("trigger");check(back&&b.focused,"Real native Shift+Tab returns to same document selector");
        walks.push({document:k,focused,editorKnown,returned:back&&b.focused});
      };
      await opened(2);
      await trigger.focus();await actualClosed("agent","initial");
      await nativeKey(trigger,"select","ArrowDown");await actualPending("agent","ask","pending-cancel");
      await nativeKey(trigger,"select","Escape");await actualClosed("agent","escape-retains-agent",true);
      await nativeKey(trigger,"select","ArrowDown");await actualPending("agent","ask","pending-commit-ask");
      await nativeKey(trigger,"select","Enter");await actualClosed("ask","commit-ask",true);await walkEditor("ask");
      await nativeKey(trigger,"select","ArrowUp");await actualPending("ask","agent","pending-agent-from-ask");
      await nativeKey(trigger,"select","ArrowUp");await actualPending("ask","common","pending-common-from-ask");
      await nativeKey(trigger,"select","Enter");await actualClosed("common","commit-common",true);await walkEditor("common");
      await nativeKey(trigger,"select","ArrowUp");await actualPending("common","compaction","pending-empty-compaction");
      await nativeKey(trigger,"select","Enter");await actualClosed("compaction","commit-empty-compaction",true);await walkEditor("compaction");
      await nativeKey(cancel,"cancel","Enter",false,true);await dialog.waitFor({state:"hidden"});
      await opened(3);await trigger.focus();await actualClosed("compaction","reopen-retains-empty-document");
      await nativeKey(trigger,"select","ArrowDown");await actualPending("compaction","common","pending-common-from-compaction");
      await nativeKey(trigger,"select","ArrowDown");await actualPending("compaction","agent","pending-agent-from-compaction");
      await nativeKey(trigger,"select","Enter");await actualClosed("agent","return-agent",true);await walkEditor("agent");
      await nativeKey(cancel,"cancel","Enter",false,true);await dialog.waitFor({state:"hidden"});await frames();
      const final=await audit(),counts=Object.fromEntries(Object.keys(boundary).map(k=>[k,boundary[k]-fence[k]]));
      const clicks=final.clicks.map(x=>x.kind),selectKeys=final.keys.filter(x=>x.kind==="select"),
        editorKeys=final.keys.filter(x=>x.kind==="editor");
      const functional=languageControl&&closed.length===7&&pending.length===7&&walks.length===4&&
        closed.every(c=>c.functional)&&pending.every(c=>c.functional)&&walks.every(c=>c.focused&&c.returned)&&
        JSON.stringify(clicks)===JSON.stringify(["open","cancel","open","cancel"])&&final.clicks.every(x=>x.trusted)&&
        final.keys.every(x=>x.trusted)&&selectKeys.filter(x=>x.key==="Enter").length===4&&
        selectKeys.filter(x=>x.key==="Escape").length===1&&selectKeys.filter(x=>x.key==="ArrowDown"||x.key==="ArrowUp").length===7&&
        selectKeys.filter(x=>x.key==="Tab").length===4&&editorKeys.length===4&&editorKeys.every(x=>x.key==="Tab"&&x.shift)&&
        final.reads.length===3&&final.reads.every(Boolean)&&final.fixtureSaves===0&&final.oldUnchanged&&final.seedClosed;
      const safe=noEcho&&final.denied===0&&final.blocked===0&&final.input===0&&final.submit===0&&final.privileged===0&&
        Object.values(counts).every(n=>n===0);
      const triggerKnown=closed.filter(c=>c.triggerKnown).length,editorKnown=closed.filter(c=>c.editorKnown).length,
        pendingEditorKnown=pending.filter(c=>c.editorKnown).length,focusedEditorKnown=walks.filter(c=>c.editorKnown).length;
      const qualifiedTriggerGap=functional&&safe&&triggerKnown===0;
      const qualifiedEditorGap=functional&&safe&&editorKnown===0&&pendingEditorKnown===0&&focusedEditorKnown===0;
      const result={locale:l.locale,passed:functional&&safe&&triggerKnown===7&&editorKnown===7&&pendingEditorKnown===7&&focusedEditorKnown===4,
        functional,safe,languageControl,qualifiedTriggerGap,qualifiedEditorGap,
        triggerKnown,editorKnown,pendingEditorKnown,focusedEditorKnown,closed,pending,walks,
        consumedPromptGets:final.reads.filter(Boolean).length,trustedClicks:final.clicks.length,
        trustedKeys:final.keys.length,fixtureSaves:final.fixtureSaves,oldUnchanged:final.oldUnchanged,customizationOff:final.seedClosed,
        denied:final.denied,blocked:final.blocked,input:final.input,submit:final.submit,privileged:final.privileged,noBodyEcho:noEcho,boundary:counts};
      cases.push(result);console.log("SYNTHETIC CURSOR PROMPT DOCUMENT AX",JSON.stringify(result));
    }
    const controlsHealthy=cases.length===2&&cases.every(c=>c.functional&&c.safe&&c.languageControl);
    return {passed:controlsHealthy&&cases.every(c=>c.passed),controlsHealthy,
      qualifiedTriggerGaps:controlsHealthy?cases.filter(c=>c.qualifiedTriggerGap).length:0,
      qualifiedEditorGaps:controlsHealthy?cases.filter(c=>c.qualifiedEditorGap).length:0,
      cases,boundary:{...boundary}};
  }finally{
    if(cdp)await cdp.detach().catch(()=>{});
    await page.unroute("**/*",guard).catch(()=>{});
    await page.context().unroute("**/*",guard).catch(()=>{});
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
}
