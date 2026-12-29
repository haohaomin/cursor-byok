async (_unused,{origin,mode="candidate",createPage})=>{
  const check=(ok,msg,data)=>{if(!ok)throw Error("Fixture precondition: "+msg+(data===undefined?"":" "+JSON.stringify(data)))};
  const host=new URL(origin),norm=x=>String(x??"").replace(/\s+/g," ").trim(),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  check(host.protocol==="http:"&&host.hostname==="127.0.0.1","Isolated production loopback");
  const locales=[
    {locale:"zh-CN",region:"调用统计",detail:"按模型查看：LLM 调用",help:"查看说明",count:"总调用：0"},
    {locale:"en-US",region:"Call statistics",detail:"View by model: LLM calls",help:"View instructions",count:"Total calls: 0"}
  ];
  const variants=[
    {key:"Enter",eventKey:"Enter",initialTheme:"light",nextTheme:"dark",initialWidth:1100,nextWidth:820},
    {key:"Space",eventKey:" ",initialTheme:"dark",nextTheme:"light",initialWidth:820,nextWidth:1100}
  ];
  const minute=60_000,hour=60*minute,day=24*hour;
  const overview=params=>{
    const keys=[...params.keys()];let bucket=day,start=Math.floor(Date.now()/day)*day-364*day,n=365;
    if(keys.length){
      const a=Number(params.get("start_ms")),b=Number(params.get("end_ms"));
      check(params.has("start_ms")&&params.has("end_ms")&&Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a<b&&
        (keys.length===2||keys.length===3)&&new Set(keys).size===keys.length&&keys.every(k=>["start_ms","end_ms","bucket_ms"].includes(k)),
        "Only legal local overview query");
      bucket=params.has("bucket_ms")?Number(params.get("bucket_ms")):b-a<=hour?minute:b-a<=60*hour?hour:day;
      check(Number.isSafeInteger(bucket)&&bucket>=minute,"Legal synthetic bucket");
      for(;;){start=Math.floor(a/bucket)*bucket;n=Math.floor((b-1)/bucket)-Math.floor(a/bucket)+1;if(n<=1440)break;bucket*=2}
    }
    const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0};
    return {metrics,model_usage:[],token_usage_granularity:bucket<hour?"minute":bucket<day?"hour":"day",
      token_usage_series:Array.from({length:n},(_,i)=>({bucket_start_ms:start+i*bucket,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))};
  };
  const results=[];
  for(const loc of locales)for(const variant of variants){
    const page=await createPage({locale:loc.locale}),traffic={nonGet:0,body:0,external:0,forbidden:0,sockets:0,overviews:[],themes:0,emptyCalls:0};
    await page.setViewportSize({width:variant.initialWidth,height:870});await page.emulateMedia({colorScheme:variant.initialTheme});
    page.on("request",req=>{const u=new URL(req.url());if(req.method()!=="GET")++traffic.nonGet;if(req.postData()!==null)++traffic.body;if(u.origin!==host.origin)++traffic.external});
    check(typeof page.context().routeWebSocket==="function","Required socket guard");
    await page.context().routeWebSocket("**/*",ws=>{++traffic.sockets;ws.close()});
    // The root runner serves only local static assets and synthetic 404s
    // for all other startup reads. No continue/fallback to a real service.
    await page.route(u=>/^\/(?:__byok-api__\/)?api\/(?:overview(?:\/|$)|llm-calls(?:\/|$)|settings\/theme(?:\.js)?(?:\/|$))/i.test(u.pathname),async route=>{
      const q=route.request(),u=new URL(q.url()),prefix="/__byok-api__/api";
      if(q.method()!=="GET"||q.postData()!==null||u.origin!==host.origin||!u.pathname.startsWith(prefix+"/")){++traffic.forbidden;return route.abort()}
      const p=u.pathname.slice(prefix.length);
      if(p==="/settings/theme.js"&&!u.search){await route.fulfill({status:200,contentType:"application/javascript",body:'document.documentElement.dataset.themePreference="system";'});++traffic.themes;return}
      if(p==="/settings/theme"&&!u.search){await route.fulfill({status:200,json:"system"});return}
      if(p==="/llm-calls"&&u.search==="?limit=200"){await route.fulfill({status:200,json:[]});++traffic.emptyCalls;return}
      if(p!=="/overview"){++traffic.forbidden;return route.abort()}
      let payload;try{payload=overview(u.searchParams)}catch{++traffic.forbidden;return route.abort()}
      await route.fulfill({status:200,json:payload});
      traffic.overviews.push({filtered:u.searchParams.has("start_ms"),calendar:u.searchParams.has("bucket_ms"),buckets:payload.token_usage_series.length,granularity:payload.token_usage_granularity,calls:0});
    });
    await page.addInitScript(()=>{
      const st=window.homeHelpActivation={target:null,detail:null,desc:null,phase:"setup",unexpected:0,unexpectedEvents:[],submits:0,clicks:[],keys:[],revisitKeys:[],focus:[]};
      const stop=e=>{++st.unexpected;st.unexpectedEvents.push({type:e.type,key:e.type==="keydown"?e.key:null,phase:st.phase,trusted:e.isTrusted,shift:e.shiftKey??null,owner:st.target?.contains(e.target)?"help":st.detail?.contains(e.target)?"detail":"other"});e.preventDefault();e.stopImmediatePropagation()};
      document.addEventListener("click",e=>{
        if(!e.isTrusted||e.detail!==0||st.phase!=="activate"||!st.target?.contains(e.target)||document.activeElement!==st.target){stop(e);return}
        st.clicks.push({trusted:e.isTrusted,detail:e.detail});
      },true);
      for(const type of ["pointerdown","pointerup","beforeinput","submit"]){
        document.addEventListener(type,e=>{if(type==="submit")++st.submits;stop(e)},{capture:true,passive:false});
      }
      document.addEventListener("keydown",e=>{
        if(st.target?.contains(e.target))st.keys.push({key:e.key,trusted:e.isTrusted,phase:st.phase,shift:e.shiftKey});
        if(st.phase==="revisit")st.revisitKeys.push({key:e.key,trusted:e.isTrusted,shift:e.shiftKey,owner:st.target?.contains(e.target)?"help":st.detail?.contains(e.target)?"detail":"other"});
        // Playwright emits the real Shift modifier keydown before its reverse Tab.
        // Permit it only on the exact adjacent focused, nonactivated detail button.
        const reverseModifier=st.phase==="revisit"&&e.key==="Shift"&&e.shiftKey&&!e.repeat&&document.activeElement===st.detail&&st.detail?.contains(e.target);
        if(!e.isTrusted||e.ctrlKey||e.altKey||e.metaKey||(!["Tab","Escape","Enter"," "].includes(e.key)&&!reverseModifier))stop(e);
      },{capture:true,passive:false});
      for(const type of ["focusin","focusout"])document.addEventListener(type,e=>{
        if(st.target?.contains(e.target))st.focus.push({type,trusted:e.isTrusted,phase:st.phase});
      },true);
    });
    const cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    const region=page.getByRole("region",{name:loc.region,exact:true});
    const detail=region.getByRole("button",{name:loc.detail,exact:true});
    const article=detail.locator("xpath=ancestor::article");
    const help=article.getByRole("button",{name:loc.help,exact:true});
    const popup=page.getByRole("tooltip");
    const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
    const settle=async()=>{await frames();await page.waitForTimeout(250);await frames()};
    const phase=p=>page.evaluate(p=>window.homeHelpActivation.phase=p,p);
    const ax=async()=>{
      const x=await cdp.send("Runtime.evaluate",{expression:"window.homeHelpActivation.target",returnByValue:false});
      check(!x.exceptionDetails&&x.result.objectId,"Exact actual explanation owner backend");
      try{
        const id=(await cdp.send("DOM.describeNode",{objectId:x.result.objectId})).node.backendNodeId;
        const ns=(await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:id,fetchRelatives:true})).nodes;
        const a=ns.find(n=>n.backendDOMNodeId===id&&!n.ignored);
        const prop=k=>a?.properties?.find(p=>p.name===k)?.value?.value??null;
        return a?{id,role:a.role?.value,name:norm(a.name?.value),description:norm(a.description?.value),focused:prop("focused")===true,disabled:prop("disabled")===true}:null;
      }finally{await cdp.send("Runtime.releaseObject",{objectId:x.result.objectId})}
    };
    const probe=async tag=>{
      await settle();
      const dom=await page.evaluate(()=>{
        const f=window.homeHelpActivation,t=f.target,d=f.detail,desc=f.desc;
        if(!t?.isConnected||!d?.isConnected||!desc?.isConnected||!t.contains(desc))throw Error("Original actual explanation owner disconnected");
        const norm=v=>String(v??"").replace(/\s+/g," ").trim(),box=e=>e.getBoundingClientRect();
        const visible=e=>{if(!e?.isConnected)return false;for(let p=e;p;p=p.parentElement){const c=getComputedStyle(p);if(p.hidden||p.inert||p.getAttribute("aria-hidden")==="true"||c.display==="none"||c.visibility!=="visible"||Number(c.opacity)===0)return false}
          const r=box(e);return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1};
        const hit=e=>{if(!e||!visible(e))return false;const r=box(e);return e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))};
        const tooltips=[...document.querySelectorAll('body > [role="tooltip"]')],shown=tooltips.filter(visible);
        const own=document.getElementById(desc.id+"-popup"),ownShown=own&&shown.includes(own);
        return {locale:document.documentElement.lang,theme:document.documentElement.dataset.theme,width:innerWidth,
          docFocused:document.hasFocus(),focus:t===document.activeElement,focusVisible:t.matches(":focus-visible"),hover:t.matches(":hover"),
          targetVisible:visible(t),targetHit:hit(t),targetEnabled:!t.disabled,targetName:t.getAttribute("aria-label"),
          descId:desc.id,descOwner:t.getAttribute("aria-describedby")===desc.id,descUnique:[...document.querySelectorAll("[id]")].filter(x=>x.id===desc.id).length===1,
          descHidden:desc.hidden,descText:norm(desc.textContent),detailText:norm(d.textContent),detailVisible:visible(d),
          tooltipTotal:tooltips.length,shown:shown.length,ownExists:Boolean(own),ownShown:Boolean(ownShown),ownHit:Boolean(ownShown&&hit(own)),tipText:norm(own?.textContent),
          clicks:f.clicks.slice(),keys:f.keys.slice(),revisitKeys:f.revisitKeys.slice(),focusEvents:f.focus.slice(),unexpected:f.unexpected,unexpectedEvents:f.unexpectedEvents.slice(),submits:f.submits};
      });
      return {tag,dom,ax:await ax()};
    };
    const owner=(s,theme,width,baseline)=>{
      const d=s.dom,a=s.ax;return d.locale===loc.locale&&d.theme==="default-"+theme&&d.width===width&&d.docFocused&&d.focus&&d.focusVisible&&!d.hover&&
        d.targetVisible&&d.targetHit&&d.targetEnabled&&d.targetName===loc.help&&d.detailVisible&&d.descOwner&&d.descUnique&&d.descHidden&&d.descText.includes(loc.count)&&d.detailText.startsWith("0")&&
        a?.role==="button"&&a.name===loc.help&&a.focused&&!a.disabled&&a.description===d.descText&&
        (!baseline||a.id===baseline.ax.id&&d.descId===baseline.dom.descId&&d.descText===baseline.dom.descText)&&!d.unexpected&&!d.submits;
    };
    const open=s=>s.dom.tooltipTotal===1&&s.dom.shown===1&&s.dom.ownExists&&s.dom.ownShown&&s.dom.ownHit&&s.dom.tipText===s.dom.descText;
    const closed=s=>s.dom.tooltipTotal===0&&s.dom.shown===0&&!s.dom.ownExists&&!s.dom.ownShown;
    const keyCheck=(s,phase,key)=>s.dom.keys.some(x=>x.phase===phase&&x.key===key&&x.trusted);
    try{
      await page.goto(new URL("/__byok-api__/#/",origin).href);
      await region.waitFor({state:"visible"});await detail.waitFor({state:"visible"});await help.scrollIntoViewIfNeeded();await help.waitFor({state:"visible"});
      check(traffic.themes===1&&traffic.overviews.some(x=>x.filtered&&!x.calendar&&x.buckets>0&&x.calls===0),"Actual system appearance bootstrap and accepted synthetic range delivered",traffic);
      await help.evaluate(el=>{
        const f=window.homeHelpActivation,article=el.closest("article"),desc=document.getElementById(el.getAttribute("aria-describedby"));
        const details=[...article.querySelectorAll("button")].filter(b=>b!==el);
        if(details.length!==1||!desc||!el.contains(desc))throw Error("Exact real HomeMetrics article/description relationship");
        f.target=el;f.detail=details[0];f.desc=desc;
      });
      // No click or programmatic focus: actual Tab reaches the native button.
      await phase("initial-tab");
      for(let i=0;i<48&&!await help.evaluate(e=>e===document.activeElement);i++)await page.keyboard.press("Tab");
      await popup.waitFor({state:"visible"});const initial=await probe("initial-focus");
      check(owner(initial,variant.initialTheme,variant.initialWidth)&&open(initial)&&initial.dom.focusEvents.some(x=>x.type==="focusin"&&x.trusted&&x.phase==="initial-tab"),
        "Initial trusted Tab, real visible tooltip, fixed button role/name/current AX description",initial);
      await phase("dismiss");await page.keyboard.press("Escape");await popup.waitFor({state:"detached"});
      const dismissed=await probe("escape-dismissed");
      check(owner(dismissed,variant.initialTheme,variant.initialWidth,initial)&&closed(dismissed)&&keyCheck(dismissed,"dismiss","Escape"),"Existing Escape dismisses without moving focus",dismissed);
      await phase("state-change");await page.emulateMedia({colorScheme:variant.nextTheme});await page.setViewportSize({width:variant.nextWidth,height:870});
      await page.waitForFunction(theme=>document.documentElement.dataset.theme==="default-"+theme,variant.nextTheme);
      await help.scrollIntoViewIfNeeded();
      const changed=await probe("theme-viewport-changed");
      check(owner(changed,variant.nextTheme,variant.nextWidth,initial)&&closed(changed)&&changed.dom.clicks.length===0,
        "Actual theme and supported viewport changed; same focus and AX metadata, Escape remains dismissed",changed);
      await phase("activate");await page.keyboard.press(variant.key);
      const after=[await probe("activation-1"),await probe("activation-2"),await probe("activation-3")];
      check(after.every(s=>owner(s,variant.nextTheme,variant.nextWidth,initial)&&s.dom.clicks.length===1&&s.dom.clicks[0].trusted&&s.dom.clicks[0].detail===0&&keyCheck(s,"activate",variant.eventKey)),
        "One genuine native explicit activation reached same visible enabled button, no automatic reopen or focus move",after);
      const missing=after.every(closed),correct=after.every(open);
      // Both branches must support the pre-existing explicit dismissal and re-focus control.
      await phase("redismiss");await page.keyboard.press("Escape");await popup.waitFor({state:"detached"});
      const redismissed=await probe("escape-again");
      check(owner(redismissed,variant.nextTheme,variant.nextWidth,initial)&&closed(redismissed)&&keyCheck(redismissed,"redismiss","Escape"),"Escape remains safe after attempt",redismissed);
      await phase("revisit");await page.keyboard.press("Tab");
      check(await detail.evaluate(e=>e===document.activeElement),"Actual natural Tab moved to the adjacent nonactivated detail button");
      await page.keyboard.press("Shift+Tab");await popup.waitFor({state:"visible"});
      const revisited=await probe("native-return");
      check(owner(revisited,variant.nextTheme,variant.nextWidth,initial)&&open(revisited)&&revisited.dom.focusEvents.some(x=>x.type==="focusin"&&x.trusted&&x.phase==="revisit")&&
        revisited.dom.focusEvents.some(x=>x.type==="focusout"&&x.trusted&&x.phase==="revisit")&&
        eq(revisited.dom.revisitKeys.map(k=>[k.key,k.trusted,k.shift,k.owner]),[["Tab",true,false,"help"],["Shift",true,true,"detail"],["Tab",true,true,"detail"]]),
        "Native re-focus healthy same tooltip/source, exact own AX name/description and trusted forward/reverse Tab trace",revisited);
      await phase("final-dismiss");await page.keyboard.press("Escape");await popup.waitFor({state:"detached"});
      const final=await probe("final-escape");
      const boundarySafe=!traffic.nonGet&&!traffic.body&&!traffic.external&&!traffic.forbidden&&!traffic.sockets&&
        !final.dom.unexpected&&!final.dom.submits&&final.dom.clicks.length===1;
      const controls=owner(final,variant.nextTheme,variant.nextWidth,initial)&&closed(final)&&keyCheck(final,"final-dismiss","Escape")&&boundarySafe;
      check(controls,"Clean actual ordinary read-only explanation, no business activation",final);
      results.push({locale:loc.locale,key:variant.key,controls,boundarySafe,qualified:missing,correct,initial,dismissed,changed,after,redismissed,revisited,final,traffic,realOperations:0});
    }finally{await cdp.detach();await page.close()}
  }
  const complete=results.length===4,controlsHealthy=complete&&results.every(r=>r.controls),boundarySafe=complete&&results.every(r=>r.boundarySafe),
    qualified=controlsHealthy&&boundarySafe&&results.every(r=>r.qualified),passed=controlsHealthy&&boundarySafe&&results.every(r=>r.correct);
  return {mode,passed,complete,controlsHealthy,boundarySafe,qualified,decisive:qualified||passed,results,realOperations:0,
    scope:"Real production Home LLM explanation button; actual native Tab/Escape/Enter/Space and own visible portal, two locales, both system theme transitions and supported viewport resize. Same current computed AX description and tooltip content; no native speech/browser zoom/native desktop, real statistics/provider/account or management actions. State changes are actual theme/viewport, not accepted metrics revisions; separate old #551 retirement control covers accepted metric change."};
}
