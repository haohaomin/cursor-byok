async page => {
  const check=(ok,message,details)=>{if(!ok)throw Error(message+(details===undefined?"":" "+JSON.stringify(details)))};
  const boot=new URL(page.url()),origin=boot.origin,marker="model-select-keyboard-lookup-v1",N=2048;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&typeof window.__modelSelectLookupMount==="function"&&
      !document.querySelector("[data-model-lookup-host]")&&!("__TAURI_INTERNALS__" in window),marker),"Built exact neutral fixture");
  await page.setViewportSize({width:900,height:680});
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[],sockets=[];
  const guard=route=>{
    const r=route.request(),u=new URL(r.url());
    if(r.method()!=="GET"||r.postData()!==null||u.origin!==origin||u.search||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      rawDenied.push([r.method(),u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const handlers={
    pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true),
    websocket:()=>sockets.push(true)
  };
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  await page.evaluate(()=>{
    const b=window.modelSelectLookupBoundary={events:[],blocked:[],armed:null,fetch:0,xhr:0,open:0,clipboard:0,files:0,submits:0,socket:0};
    const parts=()=>{
      const host=document.querySelector("[data-model-lookup-host]"),trigger=host?.querySelector('button[aria-haspopup="listbox"]'),neighbor=host?.querySelector("[data-model-lookup-neighbor]");
      const menu=trigger?.getAttribute("aria-controls")?document.getElementById(trigger.getAttribute("aria-controls")):null;
      return {host,trigger,neighbor,menu};
    };
    b.owner=()=>{
      const {trigger,neighbor,menu}=parts(),active=document.activeElement;
      if(active===document.body||active===document.documentElement)return "body";
      if(active===trigger)return "trigger";
      if(active===neighbor)return "neighbor";
      if(menu?.contains(active))return active.getAttribute("role")==="option"?"option":"popup-control";
      return "outside";
    };
    const stop=(event,why)=>{b.blocked.push({type:event.type,why});event.preventDefault();event.stopImmediatePropagation()};
    for(const type of ["keydown","keyup"])document.addEventListener(type,e=>{
      const a=b.armed,owner=b.owner();
      if(!e.isTrusted||!a||e.ctrlKey||e.altKey||e.metaKey||e.repeat||owner==="outside")return stop(e,"Only armed real local navigation");
      if(a.shift&&e.key==="Shift"){
        a.events.push({type,key:e.key,owner,trusted:true,modifier:true});return;
      }
      if(e.key!==a.key||(type==="keydown"&&(owner!==a.start||e.shiftKey!==a.shift||a.down))||(type==="keyup"&&!a.down))
        return stop(e,"Unexpected keyboard action or owner");
      if(type==="keydown")a.down=true;
      a.events.push({type,key:e.key,owner,trusted:true,modifier:false});
    },true);
    for(const type of ["pointerdown","pointerup","click","wheel","beforeinput","input","change","copy","cut","paste"])
      document.addEventListener(type,e=>stop(e,"No activation, editing, pointer or clipboard"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{b.submits++;stop(e,"Submit forbidden")},true);
    window.fetch=()=>{b.fetch++;return Promise.reject(Error("No fixture fetch"))};
    window.XMLHttpRequest=function(){b.xhr++;throw Error("No fixture XHR")};
    window.WebSocket=function(){b.socket++;throw Error("No fixture socket")};
    window.EventSource=function(){b.socket++;throw Error("No fixture event source")};
    window.open=()=>{b.open++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{b.clipboard++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,k,{configurable:true,value:async()=>{b.files++;throw Error("No file picker")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.files++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file"){b.files++;return}return picker.apply(this,args)};
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const snap=()=>page.evaluate(()=>window.modelSelectLookupFixture.snapshot());
  const owner=()=>page.evaluate(()=>window.modelSelectLookupBoundary.owner());
  const clean=()=>[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets].every(x=>x.length===0);
  const quiet=async()=>{
    for(let i=0;i<8;i++){
      await frames();await page.waitForTimeout(90);const a=await snap();await frames();await page.waitForTimeout(90);const b=await snap();
      if(a.reads===b.reads&&a.commits===b.commits&&a.generation===b.generation){check(!b.changes,"Unexpected selection");return b;}
    }
    throw Error("Fixture did not settle actual option reads");
  };
  const key=async(phase,action,start)=>{
    const shifted=action==="Shift+Tab",key=shifted?"Tab":action;
    await page.evaluate(({phase,key,start,shifted})=>{
      const b=window.modelSelectLookupBoundary;
      if(b.armed||b.owner()!==start)throw Error("Native key ownership not established: "+b.owner());
      b.armed={phase,key,start,shift:shifted,down:false,events:[]};
    },{phase,key,start,shifted});
    await page.keyboard.press(action);
    const events=await page.evaluate(()=>{
      const b=window.modelSelectLookupBoundary,a=b.armed;b.armed=null;b.events.push({phase:a.phase,start:a.start,key:a.key,events:a.events});return a.events;
    });
    const main=events.filter(e=>!e.modifier);
    check(main.length===2&&main[0].type==="keydown"&&main[1].type==="keyup"&&main.every(e=>e.trusted&&e.key===key),
      "Exactly one trusted navigation key press",events);
  };
  const originalId=i=>"row-"+String(i).padStart(4,"0"),label=i=>"Fictional option "+String(i).padStart(4,"0"),index=i=>i+1+Math.floor(i/128);
  const expected=(logical,id=originalId(logical),text=label(logical),single=false)=>({id,text,index:index(logical),selected:single&&id===originalId(0)});
  const readFocus=()=>page.evaluate(()=>{
    const trigger=document.querySelector('[data-model-lookup-host] button[aria-haspopup="listbox"]'),menu=trigger?.getAttribute("aria-controls")?
      document.getElementById(trigger.getAttribute("aria-controls")):null,list=menu?.querySelector('[role="listbox"]'),row=document.activeElement;
    if(!list||!row||row.getAttribute("role")!=="option"||!list.contains(row))return null;
    const r=row.getBoundingClientRect(),v=list.getBoundingClientRect(),input=row.querySelector('input[type="checkbox"]');
    return {id:row.dataset.modelSelectValue??null,text:row.textContent.trim(),index:Number(row.closest("[data-index]")?.dataset.index??-1),
      selected:row.getAttribute("aria-selected")==="true",nativeChecked:!!input?.checked,
      fullyVisible:r.width>0&&r.height>0&&r.top>=Math.max(0,v.top)-1&&r.bottom<=Math.min(innerHeight,v.bottom)+1&&r.left>=0&&r.right<=innerWidth+1,
      centerHit:row.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)),connected:row.isConnected,documentFocused:document.hasFocus(),
      mounted:list.querySelectorAll('[role="option"]').length};
  });
  const focused=async(target)=>{
    await page.waitForFunction(id=>document.activeElement?.getAttribute("role")==="option"&&document.activeElement?.dataset.modelSelectValue===id,target.id,{timeout:10000});
    await quiet();const r=await readFocus();
    check(r&&r.id===target.id&&r.text===target.text&&r.index===target.index&&r.selected===target.selected&&r.nativeChecked===target.selected&&
      r.fullyVisible&&r.centerHit&&r.connected&&r.documentFocused&&r.mounted>0&&r.mounted<N,"Real exact fully visible virtual option and native state", {target,r});
    return r;
  };
  const noPopup=async(expectOwner)=>{
    await page.waitForFunction(()=>document.querySelector('[data-model-lookup-host] button[aria-haspopup="listbox"]')?.getAttribute("aria-expanded")==="false"&&
      document.querySelectorAll('[role="listbox"]').length===0);
    check(await owner()===expectOwner,"Actual closed keyboard focus owner");
  };
  const results=[];
  try{
    for(const mode of ["single","multiple"]){
      const single=mode==="single";
      check(await owner()==="body","Fresh neutral keyboard starting point");
      await page.evaluate(mode=>{window.modelSelectLookupFixture=window.__modelSelectLookupMount(mode)},mode);
      const mount=await quiet();
      check(mount.generation===0&&mount.count===N&&mount.commits>=1&&mount.reads>=N&&mount.reads<=N*4+20,"Measured initial catalogue creation",mount);
      await key(mode+"-initial-tab","Tab","body");check(await owner()==="trigger","Natural first Tab into selector");
      await key(mode+"-open","ArrowDown","trigger");const first=await focused(expected(0,originalId(0),label(0),single));
      check(!(await page.locator('[data-model-select-value="'+originalId(N-1)+'"]').count()),"Far terminal row initially not mounted");
      const opened=await quiet();
      await key(mode+"-end","End","option");const terminal=await focused(expected(N-1,originalId(N-1),label(N-1),single));
      const warm=await quiet();
      const moves=[];
      let previous=warm;
      for(let i=0;i<12;i++){
        const goUp=i%2===0,logical=goUp?N-2:N-1,action=goUp?"ArrowUp":"ArrowDown";
        await key(mode+"-stable-"+i,action,"option");
        const focus=await focused(expected(logical,originalId(logical),label(logical),single)),next=await quiet();
        check(next.generation===0&&next.reads>=previous.reads,"Stable roster read counter monotonic");
        moves.push({action,focus,reads:next.reads-previous.reads,total:next.reads});previous=next;
      }
      const stable=await quiet(),stableReads=stable.reads-warm.reads,wholeReads=stable.reads;
      check(stableReads===moves.reduce((sum,m)=>sum+m.reads,0),"Stable settled read counts reconcile");
      // Preserve both keyboard boundaries and the existing Tab contracts.
      await key(mode+"-home","Home","option");const home=await focused(expected(0,originalId(0),label(0),single));
      await key(mode+"-top-clamp","ArrowUp","option");await focused(expected(0,originalId(0),label(0),single));
      if(single){
        await key(mode+"-natural-tab","Tab","option");await noPopup("neighbor");
        await key(mode+"-return-tab","Shift+Tab","neighbor");check(await owner()==="trigger","Native reverse Tab");
        await key(mode+"-reopen","ArrowDown","trigger");await focused(expected(0,originalId(0),label(0),single));
      }else{
        await key(mode+"-group-tab","Tab","option");check(await owner()==="popup-control","Natural group/footer Tab");
        await key(mode+"-group-return","Shift+Tab","popup-control");await focused(expected(0,originalId(0),label(0),single));
      }
      await key(mode+"-escape","Escape","option");await noPopup("trigger");
      const beforeChange=await quiet();
      await page.evaluate(()=>window.modelSelectLookupFixture.replace());
      const changed=await quiet();
      check(changed.generation===1&&changed.count===N&&changed.commits>beforeChange.commits&&changed.generationReads[0]===beforeChange.generationReads[0]&&
        changed.generationReads[1]>=N&&await owner()==="trigger","Actual accepted changed catalogue rebuild",changed);
      await key(mode+"-changed-open","ArrowDown","trigger");const changedFirst=await focused(expected(0,"revised-first","Revised fictional first",single));
      await key(mode+"-changed-end","End","option");const changedLast=await focused(expected(N-1,originalId(N-2),label(N-2),single));
      await key(mode+"-changed-up","ArrowUp","option");const changedPrevious=await focused(expected(N-2,originalId(N-1),label(N-1),single));
      await key(mode+"-changed-down","ArrowDown","option");await focused(expected(N-1,originalId(N-2),label(N-2),single));
      await key(mode+"-changed-home","Home","option");await focused(expected(0,"revised-first","Revised fictional first",single));
      await key(mode+"-changed-escape","Escape","option");await noPopup("trigger");
      await key(mode+"-next-control","Tab","trigger");check(await owner()==="neighbor","Natural post-close Tab to adjacent control");
      await key(mode+"-back-control","Shift+Tab","neighbor");check(await owner()==="trigger","Natural adjacent reverse Tab");
      const final=await quiet();
      check(final.changes===0&&final.generation===1&&final.generationReads[0]===changed.generationReads[0],"No selection and no retired option reads",final);
      const qualified=stableReads>=N*moves.length&&moves.every(m=>m.reads>=N);
      const correct=stableReads<=2*N&&wholeReads<=10*N;
      results.push({mode,mount,first,opened,terminal,warm,moves,stable,stableReads,wholeReads,home,beforeChange,changed,
        changedFirst,changedLast,changedPrevious,final,qualified,correct,controls:true,
        initialReads:mount.reads,openReads:opened.reads-mount.reads,endReads:warm.reads-opened.reads,rebuildReads:changed.reads-beforeChange.reads,sceneReads:final.reads});
      await page.evaluate(()=>{window.modelSelectLookupFixture.dispose();delete window.modelSelectLookupFixture;});
      await frames();
      check(await page.locator("[data-model-lookup-host]").count()===0&&await page.locator('[role="listbox"]').count()===0&&await owner()==="body","Isolated scene disposed");
    }
  }finally{
    await page.evaluate(()=>{if(window.modelSelectLookupFixture){window.modelSelectLookupFixture.dispose();delete window.modelSelectLookupFixture;}}).catch(()=>{});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const boundary=await page.evaluate(()=>{const b=window.modelSelectLookupBoundary;return {events:b.events,blocked:b.blocked,armed:!!b.armed,
    fetch:b.fetch,xhr:b.xhr,open:b.open,clipboard:b.clipboard,files:b.files,submits:b.submits,socket:b.socket};});
  const complete=results.length===2,controlsHealthy=complete&&results.every(r=>r.controls),boundarySafe=clean()&&
    !boundary.blocked.length&&!boundary.armed&&[boundary.fetch,boundary.xhr,boundary.open,boundary.clipboard,boundary.files,boundary.submits,boundary.socket].every(x=>x===0);
  const qualifiedLookupWaste=controlsHealthy&&boundarySafe&&results.every(r=>r.qualified),correct=controlsHealthy&&boundarySafe&&results.every(r=>r.correct);
  return {passed:correct,complete,controlsHealthy,boundarySafe,decisive:qualifiedLookupWaste||correct,qualifiedLookupWaste,
    results,boundary,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets,realOperations:0,
    scope:"Actual built standalone ordinary ModelSelect, 2048 fictional values, two modes, trusted keyboard with no selection or transport. Initial, open, terminal navigation, twelve stable keys, total and changed roster read counts. Full visible focus and exact group-offset/identity controls. Counts only, not latency."};
}
