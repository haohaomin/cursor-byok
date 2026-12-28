async function(page){
  const check=(ok,why,d)=>{if(!ok)throw Error("Fixture precondition: "+why+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="publication-channel-visible-identity-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!window.publicationIdentityAudit&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const prefix="Public fictional catalogue shared readable prefix ".repeat(4).trimEnd()+" ";
  const modes=[];
  for(const viewport of [{width:820,height:558},{width:390,height:720}]){
    for(const selected of ["A","B"])modes.push({id:"suffix-"+viewport.width+"-"+selected,kind:"same-long-prefix",viewport,selected,target:true,
      names:[prefix+"ALPHA",prefix+"OMEGA"],different:["ALPHA","OMEGA"]});
    modes.push({id:"short-"+viewport.width,kind:"short-distinct",viewport,selected:"A",target:false,names:["A public channel","B public channel"],different:["A","B"]});
    modes.push({id:"leading-"+viewport.width,kind:"long-leading-distinct",viewport,selected:"B",target:false,
      names:["A "+prefix+"last","B "+prefix+"last"],different:["A","B"]});
  }
  check(modes.every(m=>m.names.every(n=>new TextEncoder().encode(n).length>=1&&new TextEncoder().encode(n).length<=256)&&m.names[0]!==m.names[1]),"Legal distinct 1–256 byte channel names");
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const routeGuard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      rawDenied.push([m,u.pathname,u.origin!==origin]);return route.abort("blockedbyclient")
    }
    return route.fallback();
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",routeGuard);await page.route("**/*",routeGuard);
  const cleanOuter=()=>[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(a=>!a.length);
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))});
  const records=[];
  let cdp=null;
  try{
    await page.addInitScript(({modes})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("publicationIdentityMode"));
      if(u.pathname!=="/__byok-api__/demo/index.html"||u.hash!=="#/harness/cursor"||u.searchParams.get("locale")!=="zh-CN"||
        u.searchParams.get("theme")!=="default-dark"||[...u.searchParams].length!==3||!mode||!/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected non-synthetic document");
      const root="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const a=window.publicationIdentityAudit={mode,boot:performance.timeOrigin,denied:[],blocked:[],receipts:[],assignments:0,
        keys:[],keyups:[],clicks:0,privileged:0,inputEvents:0,submits:0,trigger:null,menu:null,options:[],pointer:[]};
      const ids=["channel_00000000-0000-4000-8000-0000000000a1","channel_00000000-0000-4000-8000-0000000000b2"];
      const channels=mode.names.map((name,i)=>({id:ids[i],name,sort_order:i,type:"openai",
        base_url:"http://127.0.0.1:320"+(9+i),use_full_url:false,api_key:"fictional-unused-channel-key-"+i,openai_endpoint:"/v1/responses",
        custom_headers_enabled:false,custom_headers:{},model_hashes:[],created_at_ms:100+i,updated_at_ms:100+i}));
      const chosen=mode.selected==="A"?ids[0]:ids[1];
      // Server permits selection of an extant empty channel; configured/published
      // counts remain zero. Only ordinary public synthetic names are examined.
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0};
      const day=86400000,today=Math.floor(Date.now()/day)*day;
      const payloads={"/models":[],"/channels":{selection:{mode:"channel",channel_id:chosen},channels},"/aliases":[],"/aliases/metrics":[],
        "/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:30,first_token_timeout_seconds:60},
        "/overview":{metrics,model_usage:[],token_usage_granularity:"day",token_usage_series:Array.from({length:365},(_,i)=>({
          bucket_start_ms:today-(364-i)*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))},
        "/llm-calls":[],"/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
        "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
        "/harness/cursor/status":{platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
          settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"},
        "/plugins":[],"/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
        "/settings/theme":"default-dark","/settings/desktop":{silent_start:false,show_dock_icon:true},
        "/settings/commit":{model_id:"",prompt:"Fictional fixed Commit prompt",prompt_locale:"zh-CN",default_prompt:"Fictional default"}};
      const deny=(m,u,why)=>{a.denied.push([m,u.pathname,why]);return Promise.resolve(Response.json({message:"Fictional GET-only boundary"},{status:403}))};
      const wrap=fn=>async function(input,init){
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href),
          m=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return deny(m,u,"method/origin/body");
        if(raw.test(u.pathname)){
          if(!u.pathname.startsWith(root+"/"))return deny(m,u,"raw API");
          const path=u.pathname.slice(root.length);
          if(!Object.hasOwn(payloads,path)||(path==="/llm-calls"?u.search!=="?limit=200":!!u.search))return deny(m,u,"unlisted GET/query");
          const res=Response.json(payloads[path]),rec={path,parseCount:0,consumed:false,status:200};
          a.receipts.push(rec);
          for(const k of ["text","json"]){const f=res[k].bind(res);res[k]=async(...args)=>{rec.parseCount++;const v=await f(...args);rec.parsed=k;rec.consumed=res.bodyUsed;return v}}
          return res;
        }
        return fn.call(window,input,init);
      };
      let wrapped=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:f=>{a.assignments++;wrapped=wrap(f)}});
      const refuse=()=>{a.privileged++;throw Error("No actual privileged operation")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:refuse,readText:refuse,write:refuse,writeText:refuse}});
      window.open=refuse;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=refuse;
      const ic=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return refuse();return ic.apply(this,args)};
      const sp=HTMLInputElement.prototype.showPicker;if(typeof sp==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file")return refuse();return sp.apply(this,args)};
      const stop=(e,why)=>{a.blocked.push([e.type,why,e.isTrusted]);e.preventDefault();e.stopImmediatePropagation()};
      for(const k of ["pointerdown","pointerup","click","dblclick","auxclick","contextmenu","copy","cut","paste"])
        document.addEventListener(k,e=>{if(k==="click")a.clicks++;stop(e,"No activation, file, selection or clipboard")},true);
      document.addEventListener("keydown",e=>{
        const owned=document.activeElement===a.trigger&&e.target===a.trigger;
        a.keys.push({key:e.key,trusted:e.isTrusted,owned,doc:document.hasFocus(),open:a.trigger?.getAttribute("aria-expanded")==="true"});
        if(e.isTrusted&&owned&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&["ArrowDown","ArrowUp","Escape"].includes(e.key))return;
        stop(e,"Only exact publication trigger Arrow navigation / Escape; never commit");
      },true);
      document.addEventListener("keyup",e=>a.keyups.push({key:e.key,trusted:e.isTrusted,owned:document.activeElement===a.trigger,doc:document.hasFocus()}),true);
      for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{a.inputEvents++;stop(e,"No input")},true);
      document.addEventListener("submit",e=>{a.submits++;stop(e,"No submit")},true);
      document.addEventListener("pointermove",e=>{
        if(a.pointer.length<200)a.pointer.push({trusted:e.isTrusted,buttons:e.buttons,onA:!!a.options[0]?.contains(e.target),onB:!!a.options[1]?.contains(e.target)});
      },true);
    },{modes});
    cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    const audit=()=>page.evaluate(async()=>{
      const a=window.publicationIdentityAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {mode:a.mode.id,receipts:a.receipts.map(x=>({...x})),denied:a.denied,blocked:a.blocked,assignments:a.assignments,keys:a.keys,keyups:a.keyups,
        clicks:a.clicks,privileged:a.privileged,inputEvents:a.inputEvents,submits:a.submits,pointer:a.pointer,route:location.hash,
        authority:{busy:s.busy,cursorBusy:s.cursorBusy,error:s.error,confirmed:!("modelChannelsConfirmed" in s)||s.modelChannelsConfirmed,
          selected:s.modelChannels.selection,groups:s.modelChannels.channels.map(c=>({id:c.id,name:c.name,modelCount:c.model_hashes.length})),
          modelCount:s.models.length,plugins:s.plugins.length,ca:s.cursorHarness?.ca??null,configured:s.cursorHarness?.configured_models??null,
          enabled:s.cursorHarness?.enabled_models??null,integration:s.cursorHarness?.integration??null}};
    });
    const safe=s=>cleanOuter()&&s.assignments>=1&&!s.denied.length&&!s.blocked.length&&!s.clicks&&!s.privileged&&!s.inputEvents&&!s.submits&&
      s.route==="#/harness/cursor"&&s.keys.every(k=>k.trusted&&k.owned&&k.doc)&&s.keyups.every(k=>k.trusted&&k.owned&&k.doc)&&
      s.pointer.every(p=>p.trusted&&p.buttons===0);
    const receipt=r=>r?.status===200&&r.parseCount===1&&r.parsed==="json"&&r.consumed;
    const authority=(s,mode)=>{
      const ids=["channel_00000000-0000-4000-8000-0000000000a1","channel_00000000-0000-4000-8000-0000000000b2"],v=s.authority;
      return !v.busy&&!v.cursorBusy&&v.error===null&&v.confirmed&&eq(v.selected,{mode:"channel",channel_id:ids[mode.selected==="A"?0:1]})&&
        eq(v.groups,mode.names.map((name,i)=>({id:ids[i],name,modelCount:0})))&&v.modelCount===0&&v.plugins===0&&v.ca==="ready"&&
        v.configured===0&&v.enabled===0&&v.integration==="disabled"&&["/models","/channels","/harness/cursor/status"].every(path=>{
          const rows=s.receipts.filter(r=>r.path===path);return rows.length===1&&receipt(rows[0])
        });
    };
    const ax=async index=>{
      const remote=await cdp.send("Runtime.evaluate",{expression:"window.publicationIdentityAudit.options["+index+"]",returnByValue:false,silent:true});
      const objectId=remote.result.objectId;check(!!objectId,"Actual option referenced for computed AX");
      try{
        const {node}=await cdp.send("DOM.describeNode",{objectId}),{nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
        const n=nodes.find(x=>x.backendDOMNodeId===node.backendNodeId&&x.role?.value==="option");
        return n?{backendId:node.backendNodeId,role:n.role.value,name:n.name?.value??"",ignored:!!n.ignored,
          selected:n.properties?.find(p=>p.name==="selected")?.value?.value??null}:null;
      }finally{await cdp.send("Runtime.releaseObject",{objectId})}
    };
    const geom=async (locator,name,different,kind)=>{
      const result=await locator.evaluate((host,{name,different,kind})=>{
        const a=window.publicationIdentityAudit,outer=kind==="option"?a.menu:a.trigger;
        const candidate=[...host.querySelectorAll("span")].filter(s=>s.textContent===name&&!s.querySelector("span"));
        const label=candidate.length===1?candidate[0]:null;
        if(!label)return {valid:false,why:"Exact leaf label absent",count:candidate.length};
        const walker=document.createTreeWalker(label,NodeFilter.SHOW_TEXT),textNodes=[];
        for(let n=walker.nextNode();n;n=walker.nextNode())textNodes.push(n);
        if(textNodes.length!==1||textNodes[0].textContent!==name)return {valid:false,why:"Exact single text-node source not present"};
        const node=textNodes[0],style=getComputedStyle(label),lr=label.getBoundingClientRect(),hr=host.getBoundingClientRect(),or=outer.getBoundingClientRect();
        const rect=r=>({l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height});
        const visible=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&!e.closest("[hidden],[inert],[aria-hidden=true]");
        const clipped=r=>r.left>=lr.left-1&&r.right<=lr.right+1&&r.top>=lr.top-1&&r.bottom<=lr.bottom+1&&
          r.left>=or.left-1&&r.right<=or.right+1&&r.top>=or.top-1&&r.bottom<=or.bottom+1&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1;
        const centerHit=r=>r.width>0&&r.height>0&&host.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2));
        const chars=[];
        for(let i=0;i<name.length;i++){
          const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+1);
          const r=range.getBoundingClientRect();chars.push({i,visible:clipped(r)&&centerHit(r),rect:rect(r)});
        }
        const start=name.indexOf(different),finish=start+different.length;
        if(start<0)return {valid:false,why:"Missing known distinguishing public fragment"};
        const fragment=chars.slice(start,finish),prefixChars=chars.filter(x=>x.i<start);
        let n=0;while(n<chars.length&&chars[n].visible)n++;
        let titleDisclosures=[];
        for(let e=label;e;e=e.parentElement){if(e.title)titleDisclosures.push(e.title);if(e===outer)break}
        const tips=[...document.querySelectorAll('body > [role="tooltip"]')].filter(visible).map(e=>{
          const box=e.getBoundingClientRect();return {text:e.textContent.trim(),fullyInside:box.left>=0&&box.right<=innerWidth+1&&box.top>=0&&box.bottom<=innerHeight+1&&
            box.width>0&&box.height>0&&e.scrollHeight<=e.clientHeight+2&&e.contains(document.elementFromPoint((box.left+box.right)/2,(box.top+box.bottom)/2))};
        });
        return {valid:true,kind,fullName:name,bytes:new TextEncoder().encode(name).length,fragment:different,start,length:chars.length,
          fragmentVisible:fragment.every(x=>x.visible),fragmentHidden:fragment.every(x=>!x.visible),
          visiblePrefix:name.slice(0,n),visibleCount:chars.filter(x=>x.visible).length,visibleBefore:prefixChars.filter(x=>x.visible).length,
          fragmentRects:fragment.map(x=>x.rect),labelRect:rect(lr),hostRect:rect(hr),outerRect:rect(or),
          labelHit:centerHit(lr),hostHit:centerHit(hr),hostVisible:visible(host),labelVisible:visible(label),
          clipped:label.scrollWidth>label.clientWidth+1,clientWidth:label.clientWidth,scrollWidth:label.scrollWidth,
          whiteSpace:style.whiteSpace,overflowX:style.overflowX,textOverflow:style.textOverflow,
          selection:host.getAttribute("aria-selected"),active:host.hasAttribute("data-active"),titleDisclosures,tips,
          sameMenu:kind!=="option"||outer===document.getElementById(a.trigger.getAttribute("aria-controls")),
          sameTrigger:a.trigger.isConnected&&a.trigger===document.querySelector('button[aria-label="发布到 Cursor 的 API 模型"]'),
          focusOwned:document.activeElement===a.trigger,documentFocused:document.hasFocus()};
      },{name,different,kind});
      check(result.valid&&result.hostVisible&&result.labelVisible&&result.hostHit&&result.sameMenu&&result.sameTrigger&&result.documentFocused,
        "Actual visible current label geometry, no hidden/covered row",result);
      return result;
    };
    const visibleDisclosure=async(name,fragment)=>page.evaluate(({name,fragment})=>{
      const a=window.publicationIdentityAudit,source=a.trigger?.parentElement,menu=a.menu;
      const visible=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&!e.closest("[hidden],[inert],[aria-hidden=true]");
      // Only popup owner surfaces, not unassociated full channel headings
      // elsewhere on the page, and never input values or private identifiers.
      const hosts=[source,menu,...document.querySelectorAll('body > [role="tooltip"]')].filter(Boolean);
      const disclosures=[];
      for(const host of hosts){
        for(const e of [host,...host.querySelectorAll("span,div,p,small")]){
          if(!visible(e)||e.textContent!==name||[...e.children].some(c=>c.textContent===name))continue;
          const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);const texts=[];for(let n=walker.nextNode();n;n=walker.nextNode())texts.push(n);
          if(texts.length!==1||texts[0].textContent!==name)continue;
          const index=name.indexOf(fragment),range=document.createRange();range.setStart(texts[0],index);range.setEnd(texts[0],index+fragment.length);
          const r=range.getBoundingClientRect();let inside=r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1;
          for(let x=e;x&&inside;x=x.parentElement){
            const cs=getComputedStyle(x),b=x.getBoundingClientRect();
            if(["hidden","clip","auto","scroll"].includes(cs.overflowX))inside=r.left>=b.left-1&&r.right<=b.right+1;
            if(inside&&["hidden","clip","auto","scroll"].includes(cs.overflowY))inside=r.top>=b.top-1&&r.bottom<=b.bottom+1;
            if(cs.clipPath!=="none"&&cs.clipPath!=="")inside=false;
            if(x===host)break;
          }
          if(inside&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)))disclosures.push({tag:e.tagName,role:e.getAttribute("role"),host:host===source?"trigger-parent":host===menu?"popup":"tooltip"});
        }
      }
      const feedback=[...document.querySelectorAll('[aria-live="polite"]')].filter(e=>e.textContent?.includes(name)).map(e=>{
        const r=e.getBoundingClientRect(),cs=getComputedStyle(e);return {width:r.width,height:r.height,clipPath:cs.clipPath,overflow:cs.overflow,visible:visible(e)}
      });
      return {disclosures,feedback};
    },{name,fragment});
    for(const mode of modes){
      await page.setViewportSize(mode.viewport);
      const url=new URL("/__byok-api__/demo/index.html",origin);url.searchParams.set("locale","zh-CN");url.searchParams.set("theme","default-dark");
      url.searchParams.set("publicationIdentityMode",mode.id);url.hash="/harness/cursor";
      await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        const a=window.publicationIdentityAudit;if(!a||a.boot!==performance.timeOrigin||a.assignments<1)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&s.cursorHarness?.ca==="ready"&&s.modelChannels.channels.length===2&&s.models.length===0;
      },null,{timeout:30000});
      await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");await page.mouse.move(1,1);await frames();
      const trigger=page.getByRole("button",{name:"发布到 Cursor 的 API 模型",exact:true});
      await trigger.waitFor({state:"visible"});check(await trigger.count()===1&&await trigger.isEnabled(),"Unique confirmed publication trigger");
      await trigger.evaluate(el=>{window.publicationIdentityAudit.trigger=el});
      const initial=await audit();check(safe(initial)&&authority(initial,mode),"Actual legal current publication authority (no selection operation)");
      await trigger.focus();await frames();
      check(await trigger.evaluate(el=>{
        const r=el.getBoundingClientRect();return document.activeElement===el&&document.hasFocus()&&el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))
      }),"Actual visible focusable trigger");
      // A generic focus-help overlay is not the option's full name. Retire
      // it by real Escape before opening; never click the trigger.
      await page.keyboard.press("Escape");await frames();
      const currentIndex=mode.selected==="A"?0:1,closed=await geom(trigger,mode.names[currentIndex],mode.different[currentIndex],"trigger");
      check(await trigger.getAttribute("aria-expanded")==="false","Start with closed current publication");
      await page.keyboard.press(mode.selected==="A"?"ArrowDown":"ArrowUp");await frames();
      const menu=page.getByRole("listbox"),options=mode.names.map(n=>menu.getByRole("option",{name:n,exact:true}));
      await menu.waitFor();check(await menu.count()===1&&await menu.getByRole("option").count()===4,"Actual four option rows");
      for(const loc of options){await loc.waitFor({state:"visible"});check(await loc.count()===1,"Unique actual exact public option")}
      await page.evaluate(names=>{
        const a=window.publicationIdentityAudit;a.menu=document.getElementById(a.trigger.getAttribute("aria-controls"));
        a.options=names.map(n=>[...a.menu.querySelectorAll('[role="option"]')].find(e=>e.textContent.trim()===n));
      },mode.names);
      const opened=await audit();check(safe(opened)&&authority(opened,mode)&&eq(initial.receipts,opened.receipts),"No write/read from pending option");
      const observed=[];
      // Measure the actual keyboard-pending alternative first, then the
      // other row by native arrow only. aria-selected must never change.
      const order=mode.selected==="A"?[1,0]:[0,1];
      for(let j=0;j<order.length;j++){
        const i=order[j];
        if(j) {await page.keyboard.press(i===0?"ArrowUp":"ArrowDown");await frames()}
        check(await options[i].evaluate(el=>el.hasAttribute("data-active")&&document.activeElement===window.publicationIdentityAudit.trigger&&document.hasFocus()),
          "Actual native pending row, not a committed choice");
        const k=await geom(options[i],mode.names[i],mode.different[i],"option"),x=await ax(i);
        const d=await visibleDisclosure(mode.names[i],mode.different[i]);
        check(x&&x.role==="option"&&!x.ignored&&x.name===mode.names[i]&&k.selection===(i===currentIndex?"true":"false"),
          "Computed AX retains full ordinary public name; visible ambiguity is separate");
        observed.push({i,keyboard:k,ax:x,keyboardDisclosure:d});
      }
      // Real hover on each exact option center detects any existing visible
      // Tooltip disclosure. No pointer button or selection activation.
      for(const row of observed){
        const loc=options[row.i],point=await loc.evaluate(el=>{
          const r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
          if(!el.contains(document.elementFromPoint(x,y)))throw Error("Actual option hover target not visible");
          return {x,y};
        });
        await page.mouse.move(point.x,point.y);await page.waitForTimeout(600);await frames();
        const h=await geom(loc,mode.names[row.i],mode.different[row.i],"option"),d=await visibleDisclosure(mode.names[row.i],mode.different[row.i]);
        const hover=await loc.evaluate(el=>el.matches(":hover")&&document.activeElement===window.publicationIdentityAudit.trigger&&document.hasFocus());
        const active=await loc.evaluate(el=>el.hasAttribute("data-active"));
        check(hover&&active,"Real pointer owns exact pending row without committing");
        row.hover=h;row.hoverDisclosure=d;
      }
      const beforeClose=await audit();check(safe(beforeClose)&&authority(beforeClose,mode)&&eq(initial.receipts,beforeClose.receipts),"No selection/transport after actual native/pointer pending inspection");
      await page.keyboard.press("Escape");await frames();
      check(await menu.count()===0&&await trigger.evaluate(el=>el===document.activeElement&&el.getAttribute("aria-expanded")==="false"&&document.hasFocus()),"Actual Escape closes listbox and preserves source");
      const end=await audit();check(safe(end)&&authority(end,mode)&&eq(initial.receipts,end.receipts),"No selection operation or business write");
      observed.sort((a,b)=>a.i-b.i);
      const noExistingFullDisclosure=row=>row.keyboardDisclosure.disclosures.length===0&&row.hoverDisclosure.disclosures.length===0&&
        ![...row.keyboard.titleDisclosures,...row.hover.titleDisclosures].some(t=>t.includes(mode.different[row.i])||t===mode.names[row.i])&&
        ![...row.keyboard.tips,...row.hover.tips].some(t=>t.fullyInside&&t.text.includes(mode.names[row.i]));
      const fullVisible=row=>row.keyboard.fragmentVisible||row.keyboardDisclosure.disclosures.length>0;
      const pointerVisible=row=>row.hover.fragmentVisible||row.hoverDisclosure.disclosures.length>0||
        row.hover.titleDisclosures.some(t=>t.includes(mode.names[row.i]))||row.hover.tips.some(t=>t.fullyInside&&t.text.includes(mode.names[row.i]));
      const strictClip=row=>[row.keyboard,row.hover].every(g=>g.fragmentHidden&&g.clipped&&g.overflowX==="hidden"&&
        g.whiteSpace==="nowrap"&&g.textOverflow==="ellipsis"&&g.visibleCount>0&&g.visibleBefore>0);
      const sharedVisiblePrefix=observed[0].keyboard.visiblePrefix===observed[1].keyboard.visiblePrefix&&
        observed[0].keyboard.visiblePrefix.length>0&&observed[0].hover.visiblePrefix===observed[1].hover.visiblePrefix;
      const knownDistinct=observed.every(r=>r.ax.name===mode.names[r.i])&&observed[0].ax.backendId!==observed[1].ax.backendId;
      const qualified=mode.target&&knownDistinct&&sharedVisiblePrefix&&observed.every(r=>strictClip(r)&&noExistingFullDisclosure(r));
      // A visible distinguishing fragment, or an actual linked visible
      // pending-label disclosure, is sufficient; mere AX/live text is not.
      const correct=knownDistinct&&observed.every(r=>fullVisible(r)&&pointerVisible(r));
      records.push({mode,qualified,correct,sharedVisiblePrefix,knownDistinct,closed,observed,initial,end,realOperations:0});
    }
  }finally{
    if(cdp)await cdp.detach();
    await page.unroute("**/*",routeGuard);await page.context().unroute("**/*",routeGuard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===modes.length&&records.filter(r=>r.mode.target).length===4;
  const controlsHealthy=complete&&records.filter(r=>!r.mode.target).every(r=>r.correct),
    boundarySafe=complete&&cleanOuter(),targets=records.filter(r=>r.mode.target);
  const decisive=controlsHealthy&&boundarySafe&&(targets.every(r=>r.qualified)||targets.every(r=>r.correct));
  return {passed:decisive&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,
    qualifiedSightedOnly:decisive&&targets.every(r=>r.qualified),records,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    realOperations:0,scope:"Actual current accepted ordinary empty channel and legal 1–256 byte public names, only publication listbox pending keyboard Arrow and hover/Escape. Visual option identity, actual clipping/Range/hit and disclosure versus full computed AX names; no commit, switch, channel/Move/provider operation, credentials/account/CA/write. No total AX loss/native screen-reader claim."};
}
