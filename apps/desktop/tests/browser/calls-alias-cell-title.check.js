// Production-dist real Calls group-title check. All data is synthetic GET.
async (_unused,{origin,mode,createPage})=>{
  const marker="calls-alias-cell-title-dist-v2";
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error("Only isolated loopback fixture");
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const now=Date.UTC(2026,11,18,12),modelName="FixtureModelDisplay"+"ReadableLabel".repeat(7);
  const longName="QuarterlyResearchGroup"+"ReviewLabel".repeat(7),shortName="A";
  check(Array.from(longName).length<=128&&Array.from(longName).length>80&&Array.from(modelName).length<=128,"Legal ordinary synthetic labels");
  const uuid=(prefix,n)=>prefix+"-0000-4000-8000-"+String(n).padStart(12,"0");
  const rows=["long","short","none"].map((key,i)=>{const n=i+1;return {key,id:uuid("00000000",n),stamp:now-n*1000,
    alias:key==="none"?null:{group_call_id:uuid("40000000",n),alias_id:"alias:"+uuid("30000000",n),
      alias_name:key==="long"?longName:shortName,target_id:uuid("50000000",n),attempt_index:0}}});
  const model={model_hash:"37be01aa9d42c018",model_id:"synthetic-history",display_name:modelName,provider_type:"openai-responses",provider_url:"https://fixture.invalid/v1"};
  const calls=rows.map((r,i)=>({alias:r.alias,call_kind:"provider_llm",route:"local_byok",call_id:r.id,
    run_id:uuid("10000000",i+1),conversation_id:uuid("20000000",i+1),provider_call_index:0,...model,
    request_type:"openai-responses",request_url:"https://fixture.invalid/v1/responses",reasoning_effort:null,fast:false,status:"completed",finish_reason:"stop",created_at_ms:r.stamp,
    request_started_at_ms:r.stamp,response_headers_at_ms:r.stamp+100,first_event_at_ms:r.stamp+110,first_text_at_ms:r.stamp+110,first_valid_response_at_ms:r.stamp+110,
    finished_at_ms:r.stamp+200,queue_ms:0,ttfb_ms:100,ttft_ms:110,ttfr_ms:110,duration_ms:200,input_tokens:10,output_tokens:5,total_tokens:15,
    cache_read_tokens:0,cache_write_tokens:0,reasoning_tokens:null,usage:{input_tokens:10,context_input_tokens:null,output_tokens:5,total_tokens:15,cache_read_tokens:0,cache_write_tokens:0,reasoning_tokens:null},
    message_count:1,tool_count:0,request_bytes:128,response_bytes:256,stream_event_count:2,http_status:200,error_kind:null,error_message:null,detailed:false}));
  const order=rows.map(r=>r.id),path="/__byok-api__/api/llm-calls";
  const modes=[{id:"zh",locale:"zh-CN",header:"模型组",displayHeader:"显示名称",candidate:"候选 1"},
    {id:"en",locale:"en-US",header:"Model groups",displayHeader:"Display name",candidate:"candidate 1"}];
  const results=[],outer={denied:[],pageErrors:[],unexpectedHttp:[],requestFailures:[],popups:[],downloads:[],pickers:[]};
  const clean=()=>Object.values(outer).every(x=>x.length===0);
  for(const scene of modes){
    const page=await createPage({locale:scene.locale}),served=[],expected404=[];
    try{
      await page.addInitScript(({locale,origin})=>{
        if(location.origin!==origin||location.pathname!=="/__byok-api__/"||location.hash!=="#/calls")return;
        localStorage.setItem("cursor-byok.locale",locale);
        const f=window.callsAliasTitleReadOnly={blocked:[],submits:0,opens:0,files:0,clipboard:0};
        const stop=e=>{f.blocked.push(e.type);e.preventDefault();e.stopImmediatePropagation()};
        for(const t of ["pointerdown","pointerup","click","keydown","wheel","beforeinput","input","change","copy","cut","paste"])
          document.addEventListener(t,stop,{capture:true,passive:false});
        document.addEventListener("submit",e=>{f.submits++;stop(e)},true);
        window.open=()=>{f.opens++;return null};
        Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{f.clipboard++;throw Error("Fixture clipboard denied")}]))});
        for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{f.files++;throw Error("Fixture picker denied")}});
        const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){f.files++;return}return click.apply(this,args)};
      },{locale:scene.locale,origin});
      const deny=(route,why)=>{const q=route.request();outer.denied.push({method:q.method(),path:new URL(q.url()).pathname,why});return route.abort("blockedbyclient")};
      // Runner context fulfills only local dist assets/theme.js and returns explicit 404 for other GETs.
      await page.route("**/*",route=>{
        const q=route.request(),u=new URL(q.url());
        if(u.origin!==origin||q.method()!=="GET"||q.postData()!==null)return deny(route,"Nonfixture origin/method/body");
        if(/^\/(?:__byok-api__\/)?api\/llm-calls(?:\/|$)/.test(u.pathname)&&u.pathname!==path)return deny(route,"No actual history/detail path");
        return route.fallback();
      });
      await page.route(u=>u.origin===origin&&u.pathname===path,async route=>{
        const q=route.request(),u=new URL(q.url());
        if(q.method()!=="GET"||q.postData()!==null||u.search!=="?limit=200")return deny(route,"Unexpected call-list query");
        served.push({method:"GET",query:u.search,ids:order.slice()});
        return route.fulfill({status:200,json:calls});
      });
      page.on("pageerror",e=>outer.pageErrors.push(String(e)));
      page.on("response",r=>{const u=new URL(r.url());if(r.status()>=400){
        if(r.status()===404&&u.origin===origin&&u.pathname.startsWith("/__byok-api__/api/")&&u.pathname!==path)expected404.push(u.pathname);
        else outer.unexpectedHttp.push({status:r.status(),path:u.pathname});
      }});
      page.on("requestfailed",r=>outer.requestFailures.push({method:r.request().method(),path:new URL(r.url()).pathname}));
      page.on("popup",p=>{outer.popups.push(true);void p.close().catch(()=>{})});
      page.on("download",d=>{outer.downloads.push(true);void d.cancel().catch(()=>{})});
      page.on("filechooser",()=>outer.pickers.push(true));
      await page.setViewportSize({width:880,height:870});
      await page.goto(origin+"/__byok-api__/#/calls",{waitUntil:"domcontentloaded"});
      await page.getByRole("columnheader",{name:scene.header,exact:true}).waitFor({state:"visible",timeout:15000});
      await page.waitForFunction(({scene,order})=>{
        const t=[...document.querySelectorAll("table")].find(t=>[...t.querySelectorAll("thead th")].some(h=>h.textContent.trim()===scene.header));
        if(!t||document.documentElement.lang!==scene.locale||location.hash!=="#/calls")return false;
        const ix=[...t.querySelectorAll("thead th")].findIndex(h=>h.textContent.trim()==="Call ID");
        return ix>=0&&JSON.stringify([...t.querySelectorAll("tbody tr")].map(r=>r.cells[ix]?.textContent))===JSON.stringify(order);
      },{scene,order},{timeout:15000});
      check(served.length>0,"A consumed synthetic call-list response rendered exact IDs");
      const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const read=(key,column,position)=>page.evaluate(({scene,key,column,position,rows})=>{
        const table=[...document.querySelectorAll("table")].find(t=>[...t.querySelectorAll("thead th")].some(h=>h.textContent.trim()===scene.header));
        const headers=table?[...table.querySelectorAll("thead th")].map(h=>h.textContent.trim()):[];
        const col=headers.indexOf(column==="alias"?scene.header:scene.displayHeader),idIx=headers.indexOf("Call ID");
        const body=table?[...table.querySelectorAll("tbody tr")]:[],actualOrder=body.map(r=>r.cells[idIx]?.textContent??null);
        const expected=rows.find(r=>r.key===key),row=body.find(r=>r.cells[idIx]?.textContent===expected.id),cell=row?.cells[col];
        const view=table?.closest('[class*="tableViewport"]');if(!cell||!view||idIx<0)return null;
        if(position){const b=cell.getBoundingClientRect(),v=view.getBoundingClientRect();
          view.scrollLeft=Math.max(0,Math.min(view.scrollWidth-view.clientWidth,view.scrollLeft+b.left-v.left-4));view.scrollTop=0;return {positioned:true}}
        const b=cell.getBoundingClientRect(),v=view.getBoundingClientRect(),style=getComputedStyle(cell);
        const range=document.createRange();range.selectNodeContents(cell);const r=range.getBoundingClientRect();
        const contentLeft=b.left+parseFloat(style.paddingLeft),contentRight=b.right-parseFloat(style.paddingRight),y=(b.top+b.bottom)/2;
        let hit=null;
        for(let x=Math.ceil(Math.max(contentLeft+1,v.left+1,1));x<Math.min(contentRight-1,v.right-1,innerWidth-1);x+=3)
          if(y>=Math.max(v.top,0)&&y<=Math.min(v.bottom,innerHeight)&&cell.contains(document.elementFromPoint(x,y))){hit={x,y};break}
        const rangeFit=r.width>0&&r.height>0&&r.left>=contentLeft-1&&r.right<=contentRight+1&&r.left>=v.left-1&&r.right<=Math.min(v.right,innerWidth)+1&&
          [r.left+Math.min(2,r.width/4),(r.left+r.right)/2,r.right-Math.min(2,r.width/4)].every(x=>cell.contains(document.elementFromPoint(x,y)));
        return {actualOrder,width:innerWidth,viewportWidth:view.clientWidth,scrollLeft:view.scrollLeft,key,column,text:cell.textContent,
          title:cell.getAttribute("title"),visible:cell.isConnected&&style.visibility==="visible"&&!!cell.getClientRects().length,
          cellRect:[b.left,b.top,b.right,b.bottom],viewRect:[v.left,v.top,v.right,v.bottom],rangeRect:[r.left,r.top,r.right,r.bottom],
          contentLeft,contentRight,rangeFit,scrollWidth:cell.scrollWidth,clientWidth:cell.clientWidth,textOverflow:style.textOverflow,
          whiteSpace:style.whiteSpace,overflowX:style.overflowX,truncated:style.textOverflow==="ellipsis"&&style.whiteSpace==="nowrap"&&style.overflowX==="hidden"&&cell.scrollWidth>cell.clientWidth+1&&r.right>contentRight+1,
          hit,hover:cell.matches(":hover")};
      },{scene,key,column,position,rows});
      const hoverSample=async(key,column)=>{
        check(await read(key,column,true),"Mounted cell and viewport");await frames();
        const before=await read(key,column,false);check(before?.hit&&before.visible,"Hit-reachable cell");
        await page.mouse.move(before.hit.x,before.hit.y);await frames();
        const after=await read(key,column,false);check(after?.hover&&after.hit&&after.visible&&eq(before.actualOrder,after.actualOrder)&&before.text===after.text&&before.title===after.title,"Same accepted cell on trusted hover");
        return after;
      };
      const sampleWidth=async width=>{
        await page.setViewportSize({width,height:870});await frames();
        const model=await hoverSample("long","model"),long=await hoverSample("long","alias"),
          short=await hoverSample("short","alias"),none=await hoverSample("none","alias");
        const expectedLong=longName+" · "+scene.candidate,expectedShort=shortName+" · "+scene.candidate;
        const base=[model,long,short,none].every(c=>c.width===width&&eq(c.actualOrder,order)&&c.visible&&c.hover&&!!c.hit);
        const modelControl=model.text===modelName&&model.title===modelName&&model.truncated;
        const shortControl=short.text===expectedShort&&!short.truncated&&short.rangeFit&&String(short.title).includes(rows[1].alias.alias_id);
        const noneControl=none.text==="-"&&!none.truncated&&none.rangeFit&&none.title==="";
        const ready=base&&modelControl&&shortControl&&noneControl&&long.text===expectedLong&&long.truncated;
        return {width,ready,modelControl,shortControl,noneControl,oldIdOnly:ready&&long.title===rows[0].alias.alias_id,
          fixed:ready&&String(long.title).includes(expectedLong)&&String(long.title).includes(rows[0].alias.alias_id),model,long,short,none};
      };
      const primary=[];
      for(const width of [880,820]){
        try{primary.push(await sampleWidth(width))}catch(e){primary.push({width,ready:false,inconclusive:String(e.message)})}
      }
      let diagnostic;try{diagnostic=await sampleWidth(390)}catch(e){diagnostic={width:390,inconclusive:String(e.message)}}
      const audit=await page.evaluate(()=>window.callsAliasTitleReadOnly);
      const safe=clean()&&served.length>0&&served.every(r=>r.method==="GET"&&r.query==="?limit=200"&&eq(r.ids,order))&&
        !!audit&&!audit.blocked.length&&!audit.submits&&!audit.opens&&!audit.files&&!audit.clipboard;
      const ready=safe&&primary.every(r=>r.ready);
      results.push({scene:scene.id,ready,safe,qualifiedLoss:ready&&primary.every(r=>r.oldIdOnly),
        correct:ready&&primary.every(r=>r.fixed),primary,diagnostic,served,expected404,audit});
    }finally{await page.close()}
  }
  const complete=results.length===modes.length&&results.every(r=>r.ready),boundarySafe=clean()&&results.every(r=>r.safe);
  return {marker,mode,passed:complete&&boundarySafe&&results.every(r=>r.correct),complete,boundarySafe,controlsHealthy:complete,
    qualifiedLoss:complete&&boundarySafe?results.filter(r=>r.qualifiedLoss).map(r=>r.scene):[],results,outer,
    scope:"Exact local production dist Calls route; synthetic GET only, expected other API GET 404. 880/820 main geometry and native title attribute observed under actual hover. 390 diagnostic only, no native popup measurement or action."};
}
