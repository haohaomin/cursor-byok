// Real vertical ScrollArea thumb pointer lease across cached Activity history.
// Use isolated loopback Chromium + a strict external/actual API/network runner.
// No actual settings/model/provider/account action; GET-only in-memory fixture.
async page => {
  const origin=new URL(page.url()).origin;
  const assert=(ok,msg,e)=>{if(!ok)throw Error(msg+(e===undefined?"":": "+JSON.stringify(e)));};
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback fixture required");
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const cases=[];
  let held=false;
  for(const mode of ["ordinary-release","ordinary-resize-held","route-no-drag","held-route-release"]){
    await page.setViewportSize({width:1100,height:640});
    await page.goto(origin+"/__byok-api__/tests/browser/model-json-drafts.html?thumbRouteCase="+mode+"#/harness/cursor");
    await page.getByText("Synthetic JSON fixture model",{exact:true}).waitFor();
    await page.evaluate(()=>{
      const prior=window.fetch.bind(window),audit=window.thumbRouteAudit={denied:[],gets:0,events:[],lastThumbPointerId:null};
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"){
          audit.denied.push([method,u.pathname]);
          return Response.json({message:"Synthetic read-only scrollbar fixture"},{status:405});
        }
        audit.gets++;
        const response=await prior(input,init);
        // Keep the unrelated Commit card's synthetic language aligned so the
        // closed read-only fixture never requests a language-only write.
        if(u.pathname==="/__byok-api__/api/settings/commit"&&response.ok){
          return Response.json({...await response.json(),prompt_locale:"zh-CN"});
        }
        return response;
      };
    });
    const settings=page.getByRole("navigation").getByRole("link",{name:"系统设置",exact:true});
    await settings.click();
    await page.waitForURL(u=>u.hash==="#/settings");
    const title=page.getByRole("heading",{name:"设置",exact:true});
    await title.waitFor();
    const host=title.locator("xpath=ancestor::div[@data-scrolled and @data-scroll-below][1]");
    assert(await host.count()===1,"Need exactly one actual Settings page ScrollArea (not the table/nav)");
    await host.evaluate(el=>{
      const viewport=el.children[0],bar=el.children[1],track=bar?.children[0],thumb=bar?.children[1];
      if(!(viewport instanceof HTMLDivElement)||!(track instanceof HTMLDivElement)||!(thumb instanceof HTMLDivElement)
        ||bar.getAttribute("aria-hidden")!=="true"||bar.children.length!==2
        ||!/auto|scroll/.test(getComputedStyle(viewport).overflowY))throw Error("Unexpected actual ScrollArea topology");
      const audit=window.thumbRouteAudit;
      const listener=e=>{
        const onThumb=e.target===thumb;
        if(e.type==="pointerdown"&&onThumb&&e.isTrusted)audit.lastThumbPointerId=e.pointerId;
        audit.events.push({type:e.type,id:e.pointerId,kind:e.pointerType,buttons:e.buttons,button:e.button,
          trusted:e.isTrusted,onThumb,insideHost:e.target instanceof Node&&el.contains(e.target),
          capture:thumb.hasPointerCapture(e.pointerId),hash:location.hash,
          x:e.clientX,y:e.clientY,targetTag:e.target instanceof HTMLElement?e.target.tagName:null});
      };
      const types=["pointerdown","pointermove","pointerup","pointercancel","gotpointercapture","lostpointercapture"];
      for(const t of types)document.addEventListener(t,listener,{capture:true,passive:true});
      window.thumbRouteProbe={host:el,viewport,bar,track,thumb,listener,types};
    });
    const state=()=>page.evaluate(()=>{
      const p=window.thumbRouteProbe,{host,viewport,bar,track,thumb}=p;
      const id=window.thumbRouteAudit.lastThumbPointerId;
      const rect=e=>{const r=e.getBoundingClientRect();return{top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height};};
      const visible=e=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).display!=="none"&&getComputedStyle(e).visibility!=="hidden";
      const sameNodes=host.children[0]===viewport&&host.children[1]===bar&&bar.children[0]===track&&bar.children[1]===thumb;
      return {hash:location.hash,top:viewport.scrollTop,max:Math.max(0,viewport.scrollHeight-viewport.clientHeight),
        height:viewport.clientHeight,scrollHeight:viewport.scrollHeight,
        hostVisible:visible(host),thumbVisible:visible(thumb),hostConnected:host.isConnected,thumbConnected:thumb.isConnected,
        sameNodes,id,heldCapture:id===null?false:thumb.hasPointerCapture(id),
        host:rect(host),viewport:rect(viewport),track:rect(track),thumb:rect(thumb),barPointer:getComputedStyle(bar).pointerEvents,
        barOpacity:getComputedStyle(bar).opacity,activeTag:document.activeElement?.tagName};
    });
    const settle=async()=>{
      await frame();await page.waitForTimeout(140);let previous=await state(),stable=0;
      for(let i=0;i<14;i++){
        await page.waitForTimeout(45);await frame();const s=await state();
        if(Math.abs(s.top-previous.top)<=0.5&&Math.abs(s.max-previous.max)<=1&&
          Math.abs(s.thumb.top-previous.thumb.top)<=1&&s.hostVisible===previous.hostVisible)stable++;
        else stable=0;
        previous=s;if(stable>=2)return s;
      }
      assert(false,"Actual virtual page geometry/scroll did not settle",previous);
    };
    const offset=()=>page.evaluate(()=>window.thumbRouteAudit.events.length);
    const events=i=>page.evaluate(i=>window.thumbRouteAudit.events.slice(i),i);
    const actualThumbPoint=(weight,oldOffset=null)=>page.evaluate(({weight,oldOffset})=>{
      const {thumb,track}=window.thumbRouteProbe;
      const r=thumb.getBoundingClientRect(),tr=track.getBoundingClientRect();
      const left=Math.max(0,r.left)+0.7,right=Math.min(innerWidth,r.right)-0.7;
      const top=Math.max(0,r.top,tr.top)+1.5,bottom=Math.min(innerHeight,r.bottom,tr.bottom)-1.5;
      if(right-left<=1||bottom-top<4)return null;
      const x=(left+right)/2,y=oldOffset===null?top+(bottom-top)*weight:Math.max(top,Math.min(bottom,r.top+oldOffset));
      return document.elementFromPoint(x,y)===thumb?{x,y}:null;
    },{weight,oldOffset});
    const ordinaryPoint=()=>page.evaluate(()=>{
      const {viewport,host,bar}=window.thumbRouteProbe,r=viewport.getBoundingClientRect();
      const l=Math.max(0,r.left)+6,rr=Math.min(innerWidth,r.right)-30;
      const t=Math.max(0,r.top)+12,b=Math.min(innerHeight,r.bottom)-12;
      for(const fy of [0.55,0.75,0.3,0.9])for(const fx of [0.35,0.6,0.2]){
        const x=l+(rr-l)*fx,y=t+(b-t)*fy,h=document.elementFromPoint(x,y);
        if(h&&viewport.contains(h)&&host.contains(h)&&!bar.contains(h))return{x,y};
      }
      return null;
    });
    const reveal=async()=>{
      // Merely hover interior of ScrollArea. No click or programmatic scroll.
      const p=await ordinaryPoint();assert(p,"No visible ordinary settings viewport point");
      await page.mouse.move(p.x,p.y);const s=await settle();
      assert(s.hostVisible&&s.thumbVisible&&s.sameNodes&&s.max>160&&s.thumb.height>10&&
        s.track.height-s.thumb.height>25,"Real Settings vertical scroll range/track not established",s);
      assert(s.barPointer==="auto"&&Number(s.barOpacity)>0.8,"Real hover did not expose the custom scrollbar",s);
      return s;
    };
    const stableGeometry=(a,b)=>Math.abs(a.max-b.max)<=2&&Math.abs(a.height-b.height)<=1&&
      Math.abs(a.track.height-b.track.height)<=1&&Math.abs(a.thumb.height-b.thumb.height)<=1;
    const dragStart=async(oldOffset=null)=>{
      await reveal();
      let p=null,hit=false;
      // After a qualified stale-hover defect, matching the previous physical
      // drag offset allows a new explicit pointerdown on the current thumb
      // rather than accidentally activating its neighboring track.
      for(let attempt=0;attempt<4;attempt++){
        p=await actualThumbPoint(0.5,oldOffset);assert(p,"Scrollbar thumb not a real pointer hit");
        await page.mouse.move(p.x,p.y);await frame();
        hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)===window.thumbRouteProbe.thumb,p);
        if(hit)break;
      }
      assert(hit,"Moving the pointer could not land on the actual thumb before explicit press");
      const pre=await state(),i=await offset();
      assert(!pre.heldCapture,"Fresh drag cannot start with prior capture",pre);
      const pointerOffset=p.y-pre.thumb.top;
      // Pick a physical direction with real thumb travel room.
      const down=pre.track.bottom-pre.thumb.bottom,up=pre.thumb.top-pre.track.top;
      const direction=down>=up?1:-1,room=direction>0?down:up;
      const delta=Math.min(70,Math.floor(room*0.65))*direction;
      assert(Math.abs(delta)>=12,"Insufficient physical drag travel",{pre,room,delta});
      await page.mouse.down({button:"left"});held=true;
      await page.mouse.move(p.x,p.y+delta,{steps:4});
      const after=await settle(),audit=await events(i);
      const downEvents=audit.filter(e=>e.type==="pointerdown"&&e.onThumb&&e.trusted&&e.kind==="mouse"&&e.buttons===1);
      assert(downEvents.length===1&&after.id===downEvents[0].id&&after.heldCapture&&
        audit.some(e=>e.type==="pointermove"&&e.id===after.id&&e.trusted&&e.buttons===1&&e.capture&&e.onThumb),
        "Actual trusted pointer drag/capture was not established",{pre,after,audit});
      assert((after.top-pre.top)*direction>12,"Actual held thumb drag did not move the real viewport",{pre,after,audit});
      return {pre,after,point:p,pointerOffset,delta,direction,audit};
    };
    const release=async(id,away)=>{
      const i=await offset();
      // Move while the original press is held, then release it. Never perform
      // a new pointerdown on the away page, a control, a modal, or a setting.
      if(away)await page.mouse.move(5,5);
      else{
        const p=await ordinaryPoint();assert(p,"No same-route neutral pointer-up point");
        // Keep Y equal to the captured pointer so this merely moves away in X.
        const recent=await page.evaluate(()=>window.thumbRouteAudit.events.at(-1));
        await page.mouse.move(p.x,recent?.y??p.y);
      }
      await page.mouse.up({button:"left"});held=false;
      await frame();await page.waitForTimeout(100);
      const s=await state(),audit=await events(i);
      const ups=audit.filter(e=>e.type==="pointerup"&&e.trusted&&e.kind==="mouse"&&e.buttons===0&&e.id===id);
      assert(ups.length>=1&&!s.heldCapture,"Actual mouseup/current capture retirement was not established",{away,id,s,audit});
      return {s,audit};
    };
    const hoverProbe=async(expectedId=null,staleOffset=null)=>{
      const pre=await reveal();
      assert(!pre.heldCapture,"No-button hover test starts with actual capture",pre);
      // A stale drag with its old midpoint offset would jump toward one end
      // when a zero-button pointer moves over another vertical point of thumb.
      let weight=pre.top>pre.max/2?0.2:0.8;
      let p=await actualThumbPoint(weight),predictedDelta=null;
      if(staleOffset!==null){
        const travel=pre.track.height-pre.thumb.height;
        const expectedThumbTop=pre.top/pre.max*travel;
        assert(Math.abs(pre.thumb.top-pre.track.top-expectedThumbTop)<=3,
          "Actual thumb geometry does not match the real viewport scroll range",pre);
        for(const w of [weight,1-weight]){
          const point=await actualThumbPoint(w);
          if(!point)continue;
          const predicted=Math.max(0,Math.min(travel,point.y-pre.track.top-staleOffset))/travel*pre.max;
          if(Math.abs(predicted-pre.top)>12){p=point;weight=w;predictedDelta=predicted-pre.top;break}
        }
        assert(predictedDelta!==null,"No valid hit that would reveal a stale drag offset",{pre,staleOffset});
      }
      assert(p,"Need actual hit-tested point in the thumb",pre);
      const i=await offset();
      await page.mouse.move(p.x,p.y);await frame();
      const after=await settle(),audit=await events(i);
      const hits=audit.filter(e=>e.type==="pointermove"&&e.onThumb&&e.trusted&&e.kind==="mouse"&&
        e.buttons===0&&!e.capture&&(expectedId===null||e.id===expectedId));
      assert(hits.length>=1,"No real zero-button, noncaptured thumb hover with expected pointer identity",{pre,after,audit,expectedId});
      assert(stableGeometry(pre,after)&&pre.sameNodes&&after.sameNodes&&after.hostVisible&&!after.heldCapture,
        "Hover observation was confounded by geometry/element replacement/capture",{pre,after,audit});
      const delta=after.top-pre.top;
      return {pre,after,audit,weight,point:p,delta,predictedDelta,stationary:Math.abs(delta)<=2,unexpectedMove:Math.abs(delta)>8};
    };
    const leave=async()=>{
      await page.goBack({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await page.getByText("Synthetic JSON fixture model",{exact:true}).waitFor();
      // Beyond the KeepAlive hidden Activity transition used by other suites.
      await page.waitForTimeout(750);await frame();
      const hidden=await state();
      assert(!hidden.hostVisible&&!hidden.thumbVisible&&hidden.hash==="#/harness/cursor",
        "Settings/actual thumb were not truly hidden while inactive",hidden);
      return hidden;
    };
    const resume=async()=>{
      await page.goForward({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/settings");
      await page.waitForFunction(()=>{const p=window.thumbRouteProbe;return !!p?.host.isConnected&&p.host.getClientRects().length>0;},null,{timeout:5000});
      const freshHost=title.locator("xpath=ancestor::div[@data-scrolled and @data-scroll-below][1]");
      assert(await freshHost.count()===1&&await freshHost.evaluate(el=>el===window.thumbRouteProbe.host),
        "Returned Settings has no unique original real ScrollArea identity");
      const returned=await settle();
      assert(returned.sameNodes&&returned.hostConnected&&returned.thumbConnected&&returned.hostVisible&&returned.thumbVisible&&
        returned.hash==="#/settings"&&returned.max>160&&!returned.heldCapture,
        "Original actual host/viewport/thumb did not survive/reappear or capture remained",returned);
      return returned;
    };
    let result;
    try{
      const initial=await reveal();
      if(mode==="ordinary-release"){
        const drag=await dragStart(),released=await release(drag.after.id,false);
        const hover=await hoverProbe(drag.after.id);
        result={mode,initial,drag,released,hover,passed:hover.stationary};
      }else if(mode==="ordinary-resize-held"){
        const drag=await dragStart();
        await page.setViewportSize({width:900,height:640});
        const resized=await settle();
        assert(resized.sameNodes&&resized.hostVisible&&resized.heldCapture&&resized.id===drag.after.id&&
          resized.viewport.width<drag.after.viewport.width&&resized.max>160,"Ordinary resize did not preserve actual current capture/geometry",{drag,resized});
        const down=resized.track.bottom-resized.thumb.bottom,up=resized.thumb.top-resized.track.top;
        const direction=down>=up?1:-1,room=direction>0?down:up;
        const dy=Math.min(55,Math.floor(room*0.6))*direction;
        assert(Math.abs(dy)>=12,"Insufficient post-resize real drag travel",{resized,dy});
        const i=await offset();
        await page.mouse.move(resized.thumb.left+resized.thumb.width/2,resized.thumb.top+drag.pointerOffset+dy,{steps:4});
        const after=await settle(),auditResize=await events(i);
        assert(after.heldCapture&&after.sameNodes&&auditResize.some(e=>e.type==="pointermove"&&e.id===drag.after.id&&e.trusted&&e.buttons===1&&e.capture&&e.onThumb),
          "Post-resize real mouse drag lost current capture",{after,auditResize});
        assert((after.top-resized.top)*direction>12,"Post-resize thumb drag did not continue scrolling",{resized,after,dy});
        const released=await release(drag.after.id,false),hover=await hoverProbe(drag.after.id);
        result={mode,initial,drag,resized,after,auditResize,released,hover,passed:hover.stationary};
      }else if(mode==="route-no-drag"){
        // No pointer held during history, same controls and later actual thumb.
        await page.mouse.move(5,5);const hidden=await leave(),returned=await resume();
        const hover=await hoverProbe(null);
        const fresh=await dragStart(),freshRelease=await release(fresh.after.id,false);
        const freshHover=await hoverProbe(fresh.after.id);
        result={mode,initial,hidden,returned,hover,fresh,freshRelease,freshHover,
          passed:hover.stationary&&freshHover.stationary};
      }else{
        const drag=await dragStart();
        // History leaves the page while the *same real mouse* is still held.
        const hidden=await leave();
        const released=await release(drag.after.id,true);
        assert(released.s.hash==="#/harness/cursor"&&!released.s.hostVisible,
          "Mouse released on wrong route or Settings was still visible",released);
        const returned=await resume();
        const hover=await hoverProbe(drag.after.id,drag.pointerOffset);
        // Fresh explicit drag after resume proves live listeners/operation,
        // not a pass merely because the returned thumb cannot receive input.
        const fresh=await dragStart(drag.pointerOffset),freshRelease=await release(fresh.after.id,false);
        const freshHover=await hoverProbe(fresh.after.id);
        result={mode,initial,drag,hidden,released,returned,hover,fresh,freshRelease,freshHover,
          passed:hover.stationary&&freshHover.stationary,observedWrongHover:hover.unexpectedMove};
      }
      const audit=await page.evaluate(()=>({...window.thumbRouteAudit,modelWrites:window.modelJsonDraftFixture.writes}));
      assert(audit.denied.length===0&&audit.modelWrites===0&&audit.gets>=1,
        "Closed read-only Settings fixture saw unexpected management action",audit);
      cases.push({...result,audit});
    }finally{
      if(held){await page.mouse.up({button:"left"});held=false;}
      await page.evaluate(()=>{
        const p=window.thumbRouteProbe;
        if(p){for(const t of p.types)document.removeEventListener(t,p.listener,true);delete window.thumbRouteProbe;}
      });
    }
  }
  const ordinary=cases.find(x=>x.mode==="ordinary-release");
  const resized=cases.find(x=>x.mode==="ordinary-resize-held");
  const noDrag=cases.find(x=>x.mode==="route-no-drag");
  const heldRoute=cases.find(x=>x.mode==="held-route-release");
  const controlsPassed=!!ordinary?.passed&&!!resized?.passed&&!!noDrag?.passed&&!!heldRoute?.freshHover?.stationary;
  return {passed:controlsPassed&&!!heldRoute?.passed,
    qualifiedRed:controlsPassed&&!!heldRoute?.observedWrongHover,controlsPassed,cases,
    boundary:"actual cached Settings thumb, real pointer capture/mouseup/zero-button hover; pure synthetic GET, no settings/model/provider/account action"};
}
