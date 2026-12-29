async (_unused,{origin,mode="candidate",createPage})=>{
  const check=(ok,msg,data)=>{if(!ok)throw Error("Fixture precondition: "+msg+(data===undefined?"":" "+JSON.stringify(data)))};
  const host=new URL(origin),norm=x=>String(x??"").replace(/\s+/g," ").trim(),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  check(host.protocol==="http:"&&host.hostname==="127.0.0.1","Only isolated production loopback");
  const modes=[
    {locale:"zh-CN",heading:"调用",pending:"正在加载…",failure:"调用 · 来源不可用",empty:"暂无数据",emptyStatus:"调用 · 暂无数据",zero:"共 0 条",one:"共 1 条"},
    {locale:"en-US",heading:"Calls",pending:"Loading…",failure:"Calls · Source unavailable",empty:"No data",emptyStatus:"Calls · No data",zero:"0 total",one:"1 total"}
  ];
  const row={alias:null,call_kind:"cursor_official",route:"cursor_official",call_id:"fictional-empty-status-row",
    run_id:"fictional-local-run",conversation_id:"fictional-local-conversation",provider_call_index:0,model_hash:null,
    provider_type:"cursor_official",provider_url:"",request_type:"cursor_official",request_url:"",
    model_id:"fictional-local-model",display_name:"Fictional list row",reasoning_effort:null,fast:null,status:"completed",
    finish_reason:null,created_at_ms:Date.UTC(2026,11,18,12),ttfb_ms:null,ttft_ms:null,ttfr_ms:null,duration_ms:null,
    input_tokens:null,output_tokens:null,total_tokens:null,cache_read_tokens:null,cache_write_tokens:null,reasoning_tokens:null,
    message_count:0,tool_count:0,http_status:null,error_kind:null,error_message:null,detailed:false};
  const records=[];
  for(const locale of modes){
    const page=await createPage({locale:locale.locale});
    const traffic={nonGet:0,body:0,external:0,forbidden:0,sockets:0,requested:[],delivered:[]};
    let reply="hold",generation="initial",nextId=0,held=[];
    page.on("request",req=>{
      const u=new URL(req.url());
      if(req.method()!=="GET")++traffic.nonGet;
      if(req.postData()!==null)++traffic.body;
      if(u.origin!==host.origin)++traffic.external;
    });
    check(typeof page.context().routeWebSocket==="function","Production socket guard available");
    await page.context().routeWebSocket("**/*",ws=>{++traffic.sockets;ws.close()});
    // All other GETs are handled only by the runner's local static map/synthetic 404.
    // Never call continue/fallback for a call-list request.
    const send=async(route,id,kind,stage)=>{
      const status=kind==="fail"?503:200;
      const json=kind==="row"?[row]:kind==="empty"?[]:{message:"Fictional call-list read unavailable"};
      await route.fulfill({status,json});
      traffic.delivered.push({id,kind,generation:stage,status});
    };
    await page.route(url=>/^\/(?:__byok-api__\/)?api\/llm-calls(?:\/|$)/i.test(url.pathname),async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==host.origin||u.pathname!=="/__byok-api__/api/llm-calls"||
         u.search!=="?limit=200"||req.method()!=="GET"||req.postData()!==null){
        ++traffic.forbidden;return route.abort();
      }
      const id=++nextId;
      traffic.requested.push({id,generation,reply});
      if(reply==="hold"){held.push({route,id});return;}
      return send(route,id,reply,generation);
    });
    await page.addInitScript(()=>{
      const a=window.callsReadyEmptyCheck={activations:0,submits:0,scope:null,status:null,overlayText:null,mutations:[],observer:null};
      // A read-only fixture never activates a control, opens a detail, or submits.
      for(const k of ["click","pointerdown","pointerup","keydown","keyup","beforeinput","input","change","submit"])
        document.addEventListener(k,e=>{++a.activations;if(k==="submit")++a.submits;e.preventDefault();e.stopImmediatePropagation()},{capture:true,passive:false});
    });
    const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
    const settle=async()=>{await frames();await page.waitForTimeout(150);await frames()};
    const cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    const backend=async expression=>{
      const x=await cdp.send("Runtime.evaluate",{expression,returnByValue:false});
      check(!x.exceptionDetails,"Read-only exact CDP DOM identity");
      if(!x.result.objectId)return null;
      try{return (await cdp.send("DOM.describeNode",{objectId:x.result.objectId})).node.backendNodeId}
      finally{await cdp.send("Runtime.releaseObject",{objectId:x.result.objectId})}
    };
    const axProbe=async()=>{
      const statusId=await backend("window.callsReadyEmptyCheck.status"),overlayId=await backend("window.callsReadyEmptyCheck.overlayText");
      check(Number.isInteger(statusId),"Exact persistent status backend DOM node");
      const full=(await cdp.send("Accessibility.getFullAXTree")).nodes;
      const partial=(await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:statusId,fetchRelatives:true})).nodes;
      const op=overlayId===null?[]:(await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:overlayId,fetchRelatives:true})).nodes;
      const nodes=[...partial,...op,...full],map=new Map(nodes.map(n=>[n.nodeId,n]));
      const exact=id=>nodes.find(n=>n.backendDOMNodeId===id&&!n.ignored)??nodes.find(n=>n.backendDOMNodeId===id);
      const prop=(n,k)=>n?.properties?.find(p=>p.name===k)?.value?.value??null,role=n=>n?.role?.value??null;
      const leaves=(n,seen=new Set())=>{
        if(!n||seen.has(n.nodeId))return [];seen.add(n.nodeId);
        if(!n.ignored&&["StaticText","text"].includes(role(n)))return [n.name?.value??""];
        return (n.childIds??[]).flatMap(x=>leaves(map.get(x),seen));
      };
      const ancestry=n=>{const out=[],seen=new Set();for(let p=n;p&&!seen.has(p.nodeId);p=map.get(p.parentId)){seen.add(p.nodeId);out.push({role:role(p),live:prop(p,"live"),ignored:p.ignored})}return out};
      const status=exact(statusId),overlay=overlayId===null?null:exact(overlayId);
      return {statusId,status:status?{role:role(status),ignored:status.ignored,live:prop(status,"live"),text:norm(leaves(status).join(""))}:null,
        overlay:overlay?{role:role(overlay),ignored:overlay.ignored,text:norm(overlay.name?.value),ancestry:ancestry(overlay)}:null,
        liveRegions:full.filter(n=>!n.ignored&&["status","alert","log"].includes(role(n))).map(n=>({id:n.backendDOMNodeId,role:role(n),live:prop(n,"live"),text:norm(leaves(n).join(""))}))};
    };
    const domProbe=()=>page.evaluate(locale=>{
      const a=window.callsReadyEmptyCheck,scope=a.scope,status=a.status;
      if(!scope?.isConnected||!status?.isConnected||!scope.contains(status))throw Error("Original Calls status disconnected");
      const text=n=>String(n?.textContent??"").replace(/\s+/g," ").trim();
      const visible=n=>{
        if(!n?.isConnected)return false;
        for(let e=n;e;e=e.parentElement){
          const c=getComputedStyle(e);
          if(e.hidden||e.inert||e.getAttribute("aria-hidden")==="true"||c.display==="none"||c.visibility!=="visible"||Number(c.opacity)===0)return false;
        }
        const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight;
      };
      const table=scope.querySelector("table"),rows=table?[...table.querySelectorAll("tbody tr")]:[];
      if(!table)throw Error("Actual retained DataTable missing");
      let overlay=null,region=null;
      for(let p=table.parentElement;p&&p!==scope;p=p.parentElement){
        const candidates=[...p.children].filter(x=>!x.contains(table)&&text(x)===locale.empty);
        if(candidates.length===1){overlay=candidates[0];region=p;break;}
        if(candidates.length>1)throw Error("Ambiguous DataTable empty text");
      }
      const ov=visible(overlay);
      a.overlayText=ov&&overlay.childNodes.length===1&&overlay.firstChild.nodeType===Node.TEXT_NODE?overlay.firstChild:null;
      let rangeVisible=false;
      if(ov&&a.overlayText){
        const range=document.createRange();range.selectNodeContents(overlay);
        const b=region.getBoundingClientRect(),rs=[...range.getClientRects()];
        rangeVisible=rs.length>0&&rs.every(r=>r.width>0&&r.height>0&&r.left>=Math.max(0,b.left)-1&&
          r.right<=Math.min(innerWidth,b.right)+1&&r.top>=Math.max(0,b.top)-1&&r.bottom<=Math.min(innerHeight,b.bottom)+1);
      }
      const ancestors=[];for(let p=overlay;p;p=p.parentElement){ancestors.push({role:p.getAttribute("role"),live:p.getAttribute("aria-live")});if(p===scope)break;}
      const r=status.getBoundingClientRect(),css=getComputedStyle(status);
      const clipped=css.position==="absolute"&&r.width<=1.5&&r.height<=1.5&&(css.clipPath!=="none"||css.clip!=="auto")&&
        css.display!=="none"&&css.visibility==="visible"&&!status.hidden&&status.getAttribute("aria-hidden")!=="true";
      return {statusText:text(status),role:status.getAttribute("role"),statusConnected:true,clipped,statusRect:{width:r.width,height:r.height},
        tableVisible:visible(table),rowCount:rows.length,rowText:rows.map(text),overlayText:text(overlay),overlayVisible:ov,rangeVisible,overlayExists:!!overlay,
        overlayAncestry:ancestors,counts:[...scope.querySelectorAll("span")].filter(n=>visible(n)&&[locale.zero,locale.one].includes(text(n))).map(text),
        mutations:a.mutations.length,locale:document.documentElement.lang,activations:a.activations,submits:a.submits};
    },locale);
    const live=(s,text)=>s.dom.statusText===text&&s.ax.status?.ignored===false&&s.ax.status.role==="status"&&s.ax.status.live==="polite"&&s.ax.status.text===text;
    const noLive=arr=>arr.every(x=>!["status","alert","log"].includes(x.role)&&!["polite","assertive"].includes(x.live));
    const staticEmpty=s=>s.dom.tableVisible&&s.dom.rowCount===0&&eq(s.dom.counts,[locale.zero])&&s.dom.overlayVisible&&
      s.dom.overlayText===locale.empty&&s.dom.rangeVisible&&noLive(s.dom.overlayAncestry)&&
      s.ax.overlay?.ignored===false&&s.ax.overlay.text===locale.empty&&noLive(s.ax.overlay.ancestry);
    const missing=s=>staticEmpty(s)&&s.dom.statusText===""&&(!s.ax.status||s.ax.status.text==="")&&
      !s.ax.liveRegions.some(n=>n.text===locale.empty||n.text===locale.emptyStatus);
    const correct=s=>staticEmpty(s)&&live(s,locale.emptyStatus)&&s.dom.clipped&&
      s.ax.liveRegions.filter(n=>n.text===locale.emptyStatus).length===1&&
      s.ax.liveRegions.some(n=>n.id===s.ax.statusId&&n.text===locale.emptyStatus);
    const rowVisible=s=>s.dom.tableVisible&&s.dom.rowCount===1&&s.dom.rowText[0].includes("Fictional list row")&&
      eq(s.dom.counts,[locale.one])&&!s.dom.overlayExists&&!s.dom.overlayVisible;
    const getStage=async phase=>{
      await settle();const dom=await domProbe(),ax=await axProbe();
      check(dom.statusConnected&&dom.role==="status"&&dom.locale===locale.locale&&dom.activations===0&&dom.submits===0,
        "Same ordinary mounted status, actual locale, no operation",{phase,dom,ax});
      return {phase,dom,ax,delivered:traffic.delivered.length};
    };
    const waitDelivery=async(stage,after)=>{
      for(let i=0;i<180;i++){
        if(traffic.delivered.slice(after).some(r=>r.generation===stage))return;
        await page.waitForTimeout(100);
      }
      throw Error("No completed actual synthetic call-list GET for "+stage);
    };
    const waitDOM=async kind=>{
      for(let i=0;i<150;i++){
        const d=await domProbe();
        const ok=kind==="empty"?d.tableVisible&&d.rowCount===0&&d.overlayVisible&&eq(d.counts,[locale.zero])&&
          d.statusText!==locale.pending&&d.statusText!==locale.failure:
          kind==="row"?d.tableVisible&&d.rowCount===1&&d.rowText[0].includes("Fictional list row")&&eq(d.counts,[locale.one])&&d.statusText==="":
          kind==="fail"?d.statusText===locale.failure&&d.rowCount===1&&d.rowText[0].includes("Fictional list row"):false;
        if(ok)return;
        await page.waitForTimeout(100)
      }throw Error("No actual accepted visible Calls state: "+kind);
    };
    const advance=async(stage,kind)=>{
      const after=traffic.delivered.length;generation=stage;reply=kind;
      const waiting=held.splice(0);await Promise.all(waiting.map(x=>send(x.route,x.id,kind,stage)));
      await waitDelivery(stage,after);await waitDOM(kind);
      return waiting.length;
    };
    try{
      await page.goto(new URL("/__byok-api__/#/calls",origin).href);
      const heading=page.getByRole("heading",{name:locale.heading,exact:true});await heading.waitFor({state:"visible"});
      await heading.evaluate((el,pending)=>{
        const a=window.callsReadyEmptyCheck,scope=el.parentElement,ss=[...scope.querySelectorAll('[role="status"]')];
        if(ss.length!==1||ss[0].textContent.trim()!==pending)throw Error("Actual held persistent status owner missing");
        a.scope=scope;a.status=ss[0];
        a.observer=new MutationObserver(list=>a.mutations.push(list.length));a.observer.observe(a.status,{subtree:true,childList:true,characterData:true});
      },locale.pending);
      for(let i=0;!held.length&&i<150;i++)await page.waitForTimeout(100);
      const pending=await getStage("pending");
      check(held.length>0&&live(pending,locale.pending)&&!pending.dom.tableVisible&&!pending.dom.overlayVisible,"Held initial read remains pending",pending);
      check(await advance("cold-empty","empty")>0,"Actual held initial GET released");
      const cold=await getStage("cold-empty");
      const repeatAfter=traffic.delivered.length;
      await waitDelivery("cold-empty",repeatAfter);await waitDOM("empty");
      const repeat=await getStage("repeat-empty");
      await advance("first-row","row");const first=await getStage("first-row");
      await advance("warm-empty","empty");const warm=await getStage("warm-empty");
      await advance("second-row","row");const second=await getStage("second-row");
      await advance("retained-failure","fail");const failed=await getStage("retained-failure");
      const stages=[pending,cold,repeat,first,warm,second,failed],targets=[cold,warm];
      const controls=staticEmpty(cold)&&staticEmpty(warm)&&staticEmpty(repeat)&&
        repeat.dom.statusText===cold.dom.statusText&&repeat.dom.mutations===cold.dom.mutations&&eq(repeat.ax.status,cold.ax.status)&&repeat.delivered>cold.delivered&&
        rowVisible(first)&&rowVisible(second)&&first.dom.statusText===""&&second.dom.statusText===""&&rowVisible(failed)&&live(failed,locale.failure)&&
        stages.every(s=>s.ax.statusId===pending.ax.statusId)&&
        [["cold-empty","empty"],["first-row","row"],["warm-empty","empty"],["second-row","row"],["retained-failure","fail"]].every(([generation,kind])=>
          traffic.delivered.some(x=>x.generation===generation&&x.kind===kind));
      const boundarySafe=!traffic.nonGet&&!traffic.body&&!traffic.external&&!traffic.forbidden&&!traffic.sockets&&held.length===0&&
        stages.every(s=>s.dom.activations===0&&s.dom.submits===0);
      records.push({locale:locale.locale,stages,controls,boundarySafe,qualified:controls&&boundarySafe&&targets.every(missing),
        correct:controls&&boundarySafe&&targets.every(correct),traffic,realOperations:0});
      check(controls&&boundarySafe,"True local pending/row/retained-failure/repeated delivered empty and same AX status/transport",records.at(-1));
    } finally {
      await page.evaluate(()=>window.callsReadyEmptyCheck?.observer?.disconnect()).catch(()=>{});
      await cdp.detach();await page.close();
    }
  }
  const complete=records.length===2&&records.every(r=>r.stages.length===7),controlsHealthy=complete&&records.every(r=>r.controls),
    boundarySafe=complete&&records.every(r=>r.boundarySafe),
    qualified=controlsHealthy&&boundarySafe&&records.every(r=>r.qualified),passed=controlsHealthy&&boundarySafe&&records.every(r=>r.correct);
  return {mode,passed,complete,controlsHealthy,boundarySafe,qualified,decisive:passed||qualified,records,realOperations:0,
    scope:"Actual production-built Calls route; only fictional call-list GET replies. Existing visible empty text remains accessible static text. Persistent status node and CDP live role/text compared on cold and warm accepted empty, repeated delivered empty plus retained-row failure. No native screen-reader announcement, per-repeat acceptance, real history, account, provider, network service, or user operation claim."};
}
