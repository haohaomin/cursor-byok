async (_unused,{origin,mode="candidate",createPage})=>{
  const check=(ok,msg,data)=>{if(!ok)throw Error("Fixture precondition: "+msg+(data===undefined?"":" "+JSON.stringify(data)))};
  const host=new URL(origin),norm=x=>String(x??"").replace(/\s+/g," ").trim(),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  check(host.protocol==="http:"&&host.hostname==="127.0.0.1","Only isolated production loopback");
  const scenes=[
    {locale:"zh-CN",heading:"调用",size:"每页条数",sizeFmt:"{n} 条/页",countFmt:"共 {n} 条",pageFmt:"第 {p} / {n} 页",directions:["第一页","上一页","下一页","最后一页"],empty:"暂无数据"},
    {locale:"en-US",heading:"Calls",size:"Items per page",sizeFmt:"{n} per page",countFmt:"{n} total",pageFmt:"Page {p} of {n}",directions:["First page","Previous page","Next page","Last page"],empty:"No data"}
  ];
  const id=i=>"fictional-pager-row-"+String(i).padStart(3,"0");
  const rows=Array.from({length:61},(_,k)=>({alias:null,call_kind:"cursor_official",route:"cursor_official",call_id:id(k+1),
    run_id:"fictional-local-run",conversation_id:"fictional-local-conversation",provider_call_index:k,model_hash:null,
    provider_type:"cursor_official",provider_url:"",request_type:"cursor_official",request_url:"",
    model_id:"fictional-local-model",display_name:"Fictional pager row "+String(k+1).padStart(3,"0"),reasoning_effort:null,fast:null,status:"completed",
    finish_reason:null,created_at_ms:Date.UTC(2026,11,18,12)-k*1000,ttfb_ms:null,ttft_ms:null,ttfr_ms:null,duration_ms:null,
    input_tokens:null,output_tokens:null,total_tokens:null,cache_read_tokens:null,cache_write_tokens:null,reasoning_tokens:null,
    message_count:0,tool_count:0,http_status:null,error_kind:null,error_message:null,detailed:false}));
  const records=[];
  for(const locale of scenes)for(const width of [820,560]){
    const page=await createPage({locale:locale.locale});
    await page.setViewportSize({width,height:558});
    const traffic={nonGet:0,body:0,external:0,forbidden:0,sockets:0,deliveries:[]};
    let kind="rows";
    page.on("request",req=>{const u=new URL(req.url());if(req.method()!=="GET")++traffic.nonGet;if(req.postData()!==null)++traffic.body;if(u.origin!==host.origin)++traffic.external});
    check(typeof page.context().routeWebSocket==="function","Context socket guard available");
    await page.context().routeWebSocket("**/*",ws=>{++traffic.sockets;ws.close()});
    // The root context serves only local static assets and synthetic 404 for all other GETs.
    // No request is ever continued to a real service.
    await page.route(url=>/^\/(?:__byok-api__\/)?api\/llm-calls(?:\/|$)/i.test(url.pathname),async route=>{
      const q=route.request(),u=new URL(q.url());
      if(u.origin!==host.origin||u.pathname!=="/__byok-api__/api/llm-calls"||u.search!=="?limit=200"||q.method()!=="GET"||q.postData()!==null){++traffic.forbidden;return route.abort()}
      const delivered=kind;await route.fulfill({status:200,json:delivered==="rows"?rows:[]});traffic.deliveries.push(delivered);
    });
    await page.addInitScript(({size,directions})=>{
      const state=window.pagerSizeCheck={size:null,scope:null,pager:null,unexpected:0,submits:0,clicks:[]};
      // Only synthetic local page navigation/page-size selection is allowed.
      document.addEventListener("click",e=>{
        const el=e.target instanceof Element?e.target.closest("button"):null,name=el?.getAttribute("aria-label");
        if(!e.isTrusted||!state.pager?.contains(el)||!([size,...directions].includes(name))){
          ++state.unexpected;e.preventDefault();e.stopImmediatePropagation();return;
        }
        state.clicks.push(name);
      },true);
      for(const k of ["submit","beforeinput"])
        document.addEventListener(k,e=>{++state.unexpected;if(k==="submit")++state.submits;e.preventDefault();e.stopImmediatePropagation()},{capture:true,passive:false});
    },locale);
    const cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
    const size=page.getByRole("button",{name:locale.size,exact:true});
    const directions=locale.directions.map(name=>page.getByRole("button",{name,exact:true}));
    const fmt=(s,args)=>s.replace(/\{(\w+)\}/g,(_,k)=>String(args[k]));
    const label=n=>fmt(locale.sizeFmt,{n}),indicator=(p,n)=>fmt(locale.pageFmt,{p,n}),total=n=>fmt(locale.countFmt,{n});
    const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
    const settle=async()=>{await frames();await page.waitForTimeout(250);await frames()};
    const backend=async expression=>{
      const x=await cdp.send("Runtime.evaluate",{expression,returnByValue:false});
      check(!x.exceptionDetails&&x.result.objectId,"Actual backend DOM owner",expression);
      try{return (await cdp.send("DOM.describeNode",{objectId:x.result.objectId})).node.backendNodeId}
      finally{await cdp.send("Runtime.releaseObject",{objectId:x.result.objectId})}
    };
    const axProbe=async()=>{
      const ids=await Promise.all(["window.pagerSizeCheck.size",...locale.directions.map((_,i)=>"window.pagerSizeCheck.pager.querySelectorAll('button')["+(i+1)+"]")].map(backend));
      const full=(await cdp.send("Accessibility.getFullAXTree")).nodes;
      const partial=(await Promise.all(ids.map(backendNodeId=>cdp.send("Accessibility.getPartialAXTree",{backendNodeId,fetchRelatives:true})))).flatMap(x=>x.nodes);
      const all=[...full,...partial],map=new Map(all.map(x=>[x.nodeId,x]));
      const exact=id=>all.find(n=>n.backendDOMNodeId===id&&!n.ignored)??all.find(n=>n.backendDOMNodeId===id);
      const prop=(n,k)=>n?.properties?.find(p=>p.name===k)?.value?.value??null;
      const visit=(n,seen=new Set())=>{if(!n||seen.has(n.nodeId))return [];seen.add(n.nodeId);return [...(!n.ignored&&["StaticText","text"].includes(n.role?.value)?[norm(n.name?.value)]:[]),...(n.childIds??[]).flatMap(k=>visit(map.get(k),seen))]};
      const snapshot=id=>{const n=exact(id);return n?{id,ignored:n.ignored,role:n.role?.value??null,name:norm(n.name?.value),description:norm(n.description?.value),
        value:norm(n.value?.value),ariaValueText:norm(prop(n,"valuetext")),disabled:prop(n,"disabled")===true,focused:prop(n,"focused")===true,expanded:prop(n,"expanded"),descendantText:visit(n)}:null};
      return {size:snapshot(ids[0]),directions:ids.slice(1).map(snapshot)};
    };
    const domProbe=()=>page.evaluate(({sizeFmt,countFmt,pageFmt,directions})=>{
      const s=window.pagerSizeCheck,b=s.size,pager=s.pager,scope=s.scope;
      if(!b?.isConnected||!pager?.isConnected||!scope?.isConnected||!pager.contains(b)||!scope.contains(pager))throw Error("Original actual pager disconnected");
      const norm=v=>String(v??"").replace(/\s+/g," ").trim(),box=e=>e.getBoundingClientRect();
      const visible=e=>{if(!e?.isConnected)return false;for(let p=e;p;p=p.parentElement){const c=getComputedStyle(p);if(p.hidden||p.inert||p.getAttribute("aria-hidden")==="true"||c.display==="none"||c.visibility!=="visible"||Number(c.opacity)===0)return false}const r=box(e);return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1};
      const controls=[...pager.querySelectorAll("button")],pb=box(pager);
      const controlInfo=e=>{const r=box(e),h=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return {label:e.getAttribute("aria-label"),visible:visible(e),hit:e.contains(h),inside:r.left>=pb.left-1&&r.right<=pb.right+1,disabled:e.disabled,focused:e===document.activeElement}};
      const valueEl=[...b.querySelectorAll("span")].find(e=>e.childNodes.length===1&&e.firstChild.nodeType===Node.TEXT_NODE);
      const refIds=(b.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
      const desc=refIds.map(id=>{const e=document.getElementById(id);return {text:norm(e?.textContent),own:e===valueEl&&b.contains(e),unique:[...document.querySelectorAll("[id]")].filter(x=>x.id===id).length===1}});
      let numericVisible=false;
      if(valueEl){
        const m=norm(valueEl.textContent).match(/^\d+/),raw=valueEl.firstChild?.textContent??"";
        if(m&&raw.startsWith(m[0])){
          const range=document.createRange();range.setStart(valueEl.firstChild,0);range.setEnd(valueEl.firstChild,m[0].length);
          const r=range.getBoundingClientRect(),q=box(valueEl),h=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
          numericVisible=r.width>0&&r.height>0&&r.left>=q.left-1&&r.right<=q.right+1&&r.right<=innerWidth+1&&b.contains(h);
        }
      }
      const pagePattern=new RegExp("^"+pageFmt.replace("{p}","[0-9]+").replace("{n}","[0-9]+")+"$");
      const countPattern=new RegExp("^"+countFmt.replace("{n}","[0-9]+")+"$");
      const cell=[...pager.querySelectorAll("span")].filter(e=>pagePattern.test(norm(e.textContent))),count=[...pager.querySelectorAll("span")].filter(e=>countPattern.test(norm(e.textContent)));
      const table=scope.querySelector("table"),rows=table?[...table.querySelectorAll("tbody tr")]:[];
      return {locale:document.documentElement.lang,width:innerWidth,controlInfo:controls.map(controlInfo),value:norm(valueEl?.textContent),numericVisible,desc,
        expanded:b.getAttribute("aria-expanded"),page:cell.length===1?norm(cell[0].textContent):null,pageFocus:cell.length===1&&cell[0]===document.activeElement,
        pageVisible:cell.length===1&&visible(cell[0]),count:count.length===1?norm(count[0].textContent):null,countVisible:count.length===1&&visible(count[0]),
        rowCount:rows.length,firstRow:norm(rows[0]?.textContent),lastRow:norm(rows.at(-1)?.textContent),
        activations:[...s.clicks],unexpected:s.unexpected,submits:s.submits};
    },locale);
    const waitState=async(p,n,count)=>{await page.getByText(indicator(p,n),{exact:true}).waitFor({state:"visible"});await page.getByText(total(count),{exact:true}).waitFor({state:"visible"});};
    const stages=[];
    const snapshot=async(phase,p,n,pageSize,count,first,last)=>{
      await settle();
      const dom=await domProbe(),ax=await axProbe(),disabled=[p<=1,p<=1,p>=n,p>=n],expected=label(pageSize);
      const rowsExpected=count===0?0:last-first+1;
      const controls=dom.locale===locale.locale&&dom.width===width&&dom.controlInfo.length===5&&dom.controlInfo.every(q=>q.visible&&q.hit&&q.inside)&&
        eq(dom.controlInfo.map(q=>q.label),[locale.size,...locale.directions])&&eq(dom.controlInfo.map(q=>q.disabled),[false,...disabled])&&
        dom.controlInfo[0].focused&&dom.expanded==="false"&&dom.value===expected&&dom.numericVisible&&dom.count===total(count)&&dom.countVisible&&dom.page===indicator(p,n)&&dom.pageVisible&&
        dom.rowCount===rowsExpected&&(count===0||dom.firstRow.includes(id(first))&&dom.lastRow.includes(id(last)))&&
        !dom.unexpected&&!dom.submits&&ax.size?.ignored===false&&ax.size.role==="button"&&ax.size.focused&&ax.size.name===locale.size&&ax.size.expanded===false&&
        ax.directions.length===4&&ax.directions.every((x,i)=>x?.ignored===false&&x.role==="button"&&x.name===locale.directions[i]&&x.disabled===disabled[i]);
      check(controls,"Actual ordinary pager geometry, focused closed native button, visible numeric and exact page/row/disabled controls",{phase,dom,ax});
      const existing=[ax.size.name,ax.size.description,ax.size.value,ax.size.ariaValueText].some(x=>x.includes(expected));
      const missing=!existing&&ax.size.description===""&&ax.size.value===""&&ax.size.ariaValueText===""&&dom.desc.length===0;
      const correct=ax.size.description===expected&&dom.desc.length===1&&dom.desc[0].own&&dom.desc[0].unique&&dom.desc[0].text===expected;
      const row={phase,p,n,pageSize,count,dom,ax,controls,missing,correct};stages.push(row);return row;
    };
    const focusSize=async()=>{await size.focus();check(await size.evaluate(e=>e===document.activeElement),"Real ordinary size button focus")};
    const keyboardBoundary=async(i,p,n,totalRows)=>{
      await directions[i].focus();check(await directions[i].evaluate(e=>e===document.activeElement&&!e.disabled),"Exact enabled synthetic local page button");
      await page.keyboard.press("Enter");await waitState(p,n,totalRows);await settle();
      const dom=await domProbe();check(dom.pageFocus,"Existing boundary focus indicator handoff remains healthy",dom);
      await page.keyboard.press("Shift+Tab");
      check(await size.evaluate(e=>e===document.activeElement),"Trusted reverse Tab from boundary page indicator naturally reaches page-size selector");
    };
    const menuChoice=async(key,expectedSelected,expectedPending,commit)=>{
      check(await size.evaluate(e=>e===document.activeElement),"Page-size keyboard owner");
      await page.keyboard.press(key);
      const menu=page.getByRole("listbox");await menu.waitFor({state:"visible"});
      const options=menu.getByRole("option");check(await options.count()===3,"Exactly three ordinary size choices");
      const selected=menu.getByRole("option",{name:label(expectedSelected),exact:true}),pending=menu.getByRole("option",{name:label(expectedPending),exact:true});
      check(await selected.getAttribute("aria-selected")==="true"&&await pending.getAttribute("data-active")==="true","Real selected and pending choices still correct");
      await page.keyboard.press(commit?"Enter":"Escape");await menu.waitFor({state:"detached"});
      check(await size.evaluate(e=>e===document.activeElement),"Native keyboard close/commit preserves exact size focus");
    };
    try{
      await page.goto(new URL("/__byok-api__/#/calls",origin).href);
      const heading=page.getByRole("heading",{name:locale.heading,exact:true});await heading.waitFor({state:"visible"});
      await waitState(1,4,61);await size.waitFor({state:"visible"});
      await size.evaluate((el,heading)=>{
        const s=window.pagerSizeCheck,pager=el.parentElement?.parentElement?.parentElement;
        if(!pager||pager.querySelectorAll("button").length!==5||pager.querySelector("button")!==el)throw Error("Exact actual shared Pagination owner");
        let scope=pager.parentElement;while(scope&&!scope.querySelector("table"))scope=scope.parentElement;
        if(!scope||scope===document.body||!scope.querySelector("table"))throw Error("Actual DataTable owner not found");
        s.size=el;s.pager=pager;s.scope=scope;
      },locale.heading);
      check(traffic.deliveries.includes("rows"),"Actual synthetic ready row-list GET delivered");
      await focusSize();
      await snapshot("first-20",1,4,20,61,1,20);
      await page.keyboard.press("Tab");check(await directions[2].evaluate(e=>e===document.activeElement),"Native Tab skips disabled previous controls");
      await page.keyboard.press("Shift+Tab");check(await size.evaluate(e=>e===document.activeElement),"Native reverse Tab returns to size");
      await menuChoice("ArrowDown",20,50,false);await snapshot("escape-pending-50-keeps-20",1,4,20,61,1,20);
      await keyboardBoundary(3,4,4,61);await snapshot("last-20",4,4,20,61,61,61);
      await menuChoice("Enter",20,20,true);await snapshot("confirm-same-20-keeps-last",4,4,20,61,61,61);
      await menuChoice("ArrowDown",20,50,true);await waitState(1,2,61);await snapshot("commit-50-first",1,2,50,61,1,50);
      await keyboardBoundary(2,2,2,61);await snapshot("last-50",2,2,50,61,51,61);
      await menuChoice("ArrowDown",50,100,true);await waitState(1,1,61);await snapshot("commit-100-single",1,1,100,61,1,61);
      kind="empty";await waitState(1,1,0);
      await page.getByText(locale.empty,{exact:true}).waitFor({state:"visible"});
      check(traffic.deliveries.includes("empty"),"Actual ordinary empty synthetic GET delivered");
      await snapshot("empty-retains-100",1,1,100,0,0,0);
      const boundarySafe=!traffic.nonGet&&!traffic.body&&!traffic.external&&!traffic.forbidden&&!traffic.sockets&&stages.every(s=>!s.dom.unexpected&&!s.dom.submits);
      const controlsHealthy=stages.length===8&&stages.every(s=>s.controls)&&eq(stages.at(-1).dom.activations,[locale.directions[3],locale.size,locale.directions[2]]);
      // Enter opens the native select once; ArrowDown opens via keydown, commits are prevented from native clicks.
      check(boundarySafe&&controlsHealthy,"Only intended trusted local pagination activated, zero business writes",{traffic,clicks:stages.at(-1).dom.activations});
      records.push({locale:locale.locale,width,stages,controls:controlsHealthy,boundarySafe,qualified:stages.every(s=>s.missing),correct:stages.every(s=>s.correct),traffic,realOperations:0});
    }finally{await cdp.detach();await page.close()}
  }
  const complete=records.length===4&&records.every(r=>r.stages.length===8),controlsHealthy=complete&&records.every(r=>r.controls),
    boundarySafe=complete&&records.every(r=>r.boundarySafe),qualified=controlsHealthy&&boundarySafe&&records.every(r=>r.qualified),
    passed=controlsHealthy&&boundarySafe&&records.every(r=>r.correct);
  return {mode,passed,complete,controlsHealthy,boundarySafe,qualified,decisive:qualified||passed,records,realOperations:0,
    scope:"Actual production-built Calls route, closed focused page-size button computed AX name/description/value and direct visible number, zh/en 820/560 at first,last,reselect,changed size,single,empty. Descendant text recorded separately; no claim it is absent or native screen-reader speech. All nonlocal/nonGET blocked; only fictional local pagination, no real history/detail/service/account."};
}
