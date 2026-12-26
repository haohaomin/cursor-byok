async ({mode,open}, assert) => {
  const cases=[];
  const row=(p,n)=>p.locator("tbody tr").filter({has:p.getByText("Synthetic tooltip item "+n,{exact:true})});
  const details=(p,n)=>row(p,n).getByRole("button",{name:/^View details: /});
  const byId=(p,id)=>p.locator('[role="tooltip"][id="'+id+'"]');
  const focusViaTab=async (p,target)=>{
    await p.mouse.move(1,1);
    const isFocused=()=>target.evaluate(el=>el===document.activeElement&&el.matches(":focus-visible"));
    for(let i=0;i<60&&!await isFocused();i++)await p.keyboard.press("Tab");
    assert(await isFocused(),"Ordinary Tab did not reach the focus-visible trigger");
  };
  const readOwner=async (p,target,text)=>{
    const handle=await target.elementHandle();assert(handle);
    await p.waitForFunction(el=>el?.getAttribute("aria-describedby")?.length>0,handle);
    const id=await target.getAttribute("aria-describedby");
    assert(id&&/^[-\w:]+$/.test(id));
    const popup=byId(p,id);
    await popup.waitFor({state:"visible"});
    assert.equal(await popup.innerText(),text);
    return {id,popup,handle};
  };
  const observe=(p,id)=>p.evaluate(id=>{
    const t=document.getElementById(id),r=t?.getBoundingClientRect();
    return {present:!!t,visible:t?getComputedStyle(t).visibility==="visible":false,
      inViewport:!!r&&r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight,
      box:r?[r.x,r.y,r.width,r.height]:null,
      references:[...document.querySelectorAll("[aria-describedby]")].filter(e=>e.getAttribute("aria-describedby").split(/\s+/).includes(id)).length};
  },id);
  const retireDisplayedRow=async (f,old)=>{
    f.insertReadOnly();
    await f.page.locator("tbody").getByText("Synthetic tooltip item 0",{exact:true}).waitFor({state:"attached"});
    await row(f.page,20).waitFor({state:"detached"});
    assert(!(await old.handle.evaluate(el=>el.isConnected)));
    assert.equal(await f.page.locator("tbody tr").count(),20);
  };

  {
    const f=await open();
    const p=f.page, target=details(p,20);
    await target.waitFor({state:"attached"});
    assert.equal(await p.locator("tbody tr").count(),20);
    await target.hover();
    const old=await readOwner(p,target,"View details");
    await retireDisplayedRow(f,old);
    await p.waitForTimeout(420);
    const settled=await observe(p,old.id);
    assert.equal(settled.references,0);
    if(mode==="baseline") assert(settled.present&&settled.visible&&settled.inViewport,"Standard baseline failed to reproduce the orphan popup");
    else{
      assert(!settled.present,"Detached current anchor left a portal behind");
      await p.setViewportSize({width:1100,height:635});
      await p.waitForTimeout(210);
      assert(!(await observe(p,old.id)).present,"A later layout change brought back retired content");
    }
    const boundary=await f.finish();assert(boundary.traffic.calls.some(x=>x.prepend));
    cases.push({case:"live polling evicts the actual hovered DOM trigger",ownerId:old.id,afterMs:420,settled,boundary});
  }

  {
    const f=await open();
    const p=f.page, target=details(p,20);
    await target.hover();
    const old=await readOwner(p,target,"View details");
    const next=p.getByRole("button",{name:"Refresh",exact:true});
    await focusViaTab(p,next);
    const live=await readOwner(p,next,"Refresh");
    assert.notEqual(live.id,old.id);
    await retireDisplayedRow(f,old);
    await p.waitForTimeout(420);
    const nextState=await observe(p,live.id);
    assert.deepEqual([nextState.present,nextState.visible,nextState.references],[true,true,1]);
    assert.equal(await byId(p,live.id).innerText(),"Refresh");
    assert(await live.handle.evaluate(el=>el.isConnected&&document.activeElement===el));
    const button=await next.boundingBox(), popup=await live.popup.boundingBox();
    assert(button&&popup&&popup.x+popup.width>=button.x-20&&popup.x<=button.x+button.width+20,
      "The settled popup does not follow the current real trigger");
    assert(!(await observe(p,old.id)).present);
    await p.keyboard.press("Escape");
    await live.popup.waitFor({state:"hidden"});
    assert(await next.evaluate(el=>el===document.activeElement));
    const boundary=await f.finish();assert(boundary.traffic.calls.some(x=>x.prepend));
    cases.push({case:"new keyboard owner and different content survive old unmount; Escape dismisses without losing focus",old:old.id,current:live.id,nextState,boundary});
  }

  {
    const f=await open({width:1150,height:570});
    const p=f.page,target=details(p,20);
    await target.waitFor({state:"attached"});
    await focusViaTab(p,target);
    const live=await readOwner(p,target,"View details");
    const clipped=await live.handle.evaluate(el=>{
      let viewport=el.parentElement;
      while(viewport&&(!["auto","scroll"].includes(getComputedStyle(viewport).overflowY)||viewport.scrollHeight<=viewport.clientHeight+8)){
        viewport=viewport.parentElement;
      }
      if(!viewport)return null;
      const before=viewport.scrollTop;
      viewport.scrollTop=0;
      const r=el.getBoundingClientRect(),mask=viewport.getBoundingClientRect();
      return {connected:el.isConnected,focus:document.activeElement===el,before,after:viewport.scrollTop,
        clipped:r.top>=mask.bottom||r.bottom<=mask.top};
    });
    assert(clipped?.connected&&clipped.focus&&clipped.clipped&&clipped.before>0&&clipped.after===0,"Expected a genuinely connected but clipped trigger");
    await p.waitForTimeout(240);
    const clippedTip=await observe(p,live.id);
    assert(clippedTip.present&&clippedTip.visible&&clippedTip.references===1);
    await target.scrollIntoViewIfNeeded();
    const button=await target.boundingBox();assert(button);
    const x=button.x+button.width/2,y=button.y+button.height/2;
    assert(x>0&&y>0);
    await p.mouse.move(x,y);

    // Control only the time around the genuine pointer leave, not the data/UI.
    // No product timers were replaced by the production patch.
    await p.clock.install({time:Date.now()});
    await p.clock.pauseAt(Date.now()+750);
    await p.mouse.move(1,1);
    await p.clock.runFor(75);
    assert((await observe(p,live.id)).present,"The usual short leave grace period was lost");
    await p.clock.runFor(110);
    assert(!(await observe(p,live.id)).present,"Ordinary pointer leave should still hide after its delay");
    await p.mouse.move(x,y);
    await p.clock.runFor(65);
    assert((await observe(p,live.id)).present,"Fresh hover must reopen normally");
    await p.mouse.move(1,1);
    await p.clock.runFor(75);
    assert((await observe(p,live.id)).present);
    await p.mouse.move(x,y);
    await p.clock.runFor(260);
    const reopened=await observe(p,live.id);
    assert(reopened.present&&reopened.visible&&reopened.inViewport&&reopened.references===1,
      "Re-entering during a pending hide must leave the current tooltip visible");
    await p.clock.resume();
    cases.push({case:"connected clipping is not detachment; hover leave delay and reopen preserved",clipped,clippedTip,reopened,boundary:await f.finish()});
  }

  {
    const f=await open({surface:"home",width:960,height:230});
    const p=f.page,region=p.getByRole("region",{name:"Call statistics",exact:true});
    const article=region.getByRole("article").filter({hasText:"Estimated value"});
    const info=article.getByRole("button",{name:"View instructions",exact:true});
    // Observe the first placement too. A second measurement can correct an
    // off-screen box before Playwright's visibility checks finish.
    await p.evaluate(()=>{
      window.metricFrames=[];
      window.metricObserver=new MutationObserver(()=>{
        const tip=document.querySelector('[role="tooltip"]');
        if(!tip||getComputedStyle(tip).visibility!=="visible"||!tip.textContent.includes("Estimated using global"))return;
        const box=tip.getBoundingClientRect();
        window.metricFrames.push([box.top,box.bottom,innerHeight]);
      });
      window.metricObserver.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["style"]});
    });
    await info.hover();
    const tip=p.getByRole("tooltip").filter({hasText:"Estimated using global and model-level token prices."});
    await tip.waitFor({state:"visible"});
    const dims=await tip.evaluate(t=>({height:t.clientHeight,scrollHeight:t.scrollHeight,top:t.scrollTop,id:t.getAttribute("id")}));
    const frames=await p.evaluate(()=>{window.metricObserver.disconnect();return window.metricFrames;});
    assert(frames.length&&frames.every(([top,bottom,height])=>top>=11&&bottom<=height-11),
      "Metric explanation crossed the viewport margin: "+JSON.stringify(frames));
    const description = await info.getAttribute("aria-describedby");
    assert(description && dims.id === description + "-popup", "Metric explanation lost its own popup");
    assert(dims.scrollHeight>dims.height+8&&dims.top===0,"Expected a scrollable metric explanation");
    const box=await tip.boundingBox();assert(box&&box.height>25);
    const inside={x:box.x+box.width/2,y:box.y+Math.min(box.height/2,40)};
    assert(await p.evaluate(({x,y})=>Boolean(document.elementFromPoint(x,y)?.closest('[role="tooltip"]')),inside));
    // Leave the trigger and then enter the popup as separate mouse events,
    // rather than teleporting from the trigger to its body portal.
    await p.mouse.move(1,1);
    await p.mouse.move(inside.x,inside.y);
    await p.waitForTimeout(240);
    assert(await tip.isVisible(),"Pointer entering the open tooltip must still cancel the hide delay");
    await p.mouse.wheel(0,100);
    const handle=await tip.elementHandle();assert(handle);
    await p.waitForFunction(t=>t.scrollTop>0,handle);
    const scrolled=await handle.evaluate(t=>t.scrollTop);
    await p.mouse.move(1,1);
    await tip.waitFor({state:"hidden"});
    cases.push({case:"metric explanation remains hoverable and scrollable",dims,scrolled,boundary:await f.finish()});
  }

  return {passed:true,mode,cases};
}
