// Real local Calls demo. A pointer-hovered detail icon and a keyboard-focused
// Refresh button share one TooltipProvider while both owners remain mounted.
async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const url=new URL(page.url());
  check(["127.0.0.1","localhost","[::1]"].includes(url.hostname)&&url.pathname.endsWith("/product-demo/demo/index.html"),"Open local built demo first");
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const owner=target=>target.evaluate(el=>{
    const ids=(el.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
    return {name:el.getAttribute("aria-label"),focused:el===document.activeElement,focusVisible:el.matches(":focus-visible"),ids,
      unresolved:ids.filter(id=>!document.getElementById(id)),visible:ids.filter(id=>{const tip=document.getElementById(id);return tip?.matches('[role="tooltip"]')&&tip.getClientRects().length&&getComputedStyle(tip).visibility==="visible";}),
      content:ids.map(id=>document.getElementById(id)?.textContent??null)};
  });
  const readAX=async(selector)=>{
    const cdp=await page.context().newCDPSession(page);
    try {
      const doc=await cdp.send("DOM.getDocument");
      const {nodeId}=await cdp.send("DOM.querySelector",{nodeId:doc.root.nodeId,selector});
      check(nodeId,"Expected actual accessibility source");
      const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{nodeId,fetchRelatives:false});
      const n=nodes[0];
      return {role:n?.role?.value,name:n?.name?.value,description:n?.description?.value,
        properties:n?.properties?.filter(p=>["focused","describedby","focusable"].includes(p.name))??[]};
    } finally {await cdp.detach();}
  };
  const cases=[];
  for(const [width,height] of [[1440,900],[1100,720]]){
    await page.setViewportSize({width,height});
    url.search="?locale=en-US&theme=default-dark";url.hash="/calls";
    await page.goto(url.href);await page.reload();
    const a=page.locator("tbody tr").nth(1).getByRole("button",{name:/^View details(?:: .+)?$/});
    const b=page.getByRole("button",{name:"Refresh",exact:true});
    const prior=page.locator("nav").getByRole("button").last();
    await a.waitFor();await b.waitFor();await prior.focus();await a.scrollIntoViewIfNeeded();await frames();
    const ah=await a.elementHandle(),bh=await b.elementHandle();
    check(ah&&bh&&await prior.evaluate(el=>el===document.activeElement),"Expected non-tooltip nav Tab predecessor");
    await page.evaluate(({a,b})=>{
      const events=window.mixedTooltipRegressionEvents=[];
      for(const [owner,el] of [["A",a],["B",b]])for(const type of ["pointerenter","pointerleave","focus","blur"]){
        el.addEventListener(type,event=>events.push({owner,type,trusted:event.isTrusted}),{capture:true});
      }
    },{a:ah,b:bh});
    const box=await a.boundingBox(),point={x:box.x+box.width/2,y:box.y+box.height/2};
    const hit=()=>ah.evaluate((el,point)=>el.isConnected&&el.contains(document.elementFromPoint(point.x,point.y)),point);
    await page.mouse.move(point.x,point.y);check(await hit(),"Pointer did not hit A");
    await page.getByRole("tooltip").filter({hasText:"View details"}).waitFor();await frames();
    const aBefore=await owner(a);
    check(aBefore.visible.length===1&&!aBefore.unresolved.length&&!aBefore.focused,"Fixture did not establish hovered A owner");
    const aId=aBefore.ids[0],beforeTab=await page.evaluate(()=>window.mixedTooltipRegressionEvents.length);
    await page.keyboard.press("Tab");
    check(await bh.evaluate(el=>el===document.activeElement&&el.matches(":focus-visible")),"Trusted Tab did not reach actual Refresh button");
    await page.getByRole("tooltip").filter({hasText:"Refresh"}).waitFor();await frames();
    const tabEvents=await page.evaluate(start=>window.mixedTooltipRegressionEvents.slice(start),beforeTab);
    check(await hit()&&!tabEvents.some(e=>e.owner==="A"&&e.type==="pointerleave"),"Fixture lost prior hover while Tab focused B");
    const replaced=await owner(a),current=await owner(b);
    check(current.visible.length===1&&current.content.includes("Refresh")&&!current.ids.includes(aId),"Expected distinct current B tooltip");
    const bId=current.ids[0];
    const axReplacement={a:await readAX('tbody tr:nth-child(2) button[aria-label^="View details"]'),b:await readAX('button[aria-label="Refresh"]')};
    const replacedOldReference=!replaced.ids.includes(aId)&&!replaced.unresolved.length;
    const beforeLeave=await page.evaluate(()=>window.mixedTooltipRegressionEvents.length);
    const neutral={x:1,y:1};
    check(await page.evaluate(p=>!document.elementFromPoint(p.x,p.y)?.closest('button,a,[role="tooltip"],[aria-describedby]'),neutral),"Neutral pointer destination is another tooltip owner");
    await page.mouse.move(neutral.x,neutral.y);await page.waitForTimeout(420);
    const leaveEvents=await page.evaluate(start=>window.mixedTooltipRegressionEvents.slice(start),beforeLeave);
    check(leaveEvents.some(e=>e.owner==="A"&&e.type==="pointerleave"&&e.trusted)&&!leaveEvents.some(e=>e.owner==="B"&&e.type==="blur"),"Expected real old pointerleave without B blur");
    const afterLeave=await owner(b),axAfterLeave=await readAX('button[aria-label="Refresh"]');
    const newOwnerKept=afterLeave.focused&&afterLeave.focusVisible&&afterLeave.visible.includes(bId)&&!afterLeave.unresolved.length;
    const axFocusKept=axAfterLeave.role==="button"&&axAfterLeave.properties.some(p=>p.name==="focused"&&p.value?.value===true);
    check(axAfterLeave.description==="Refresh"&&axAfterLeave.properties.some(p=>
      p.name==="describedby"&&p.value?.relatedNodes?.some(node=>node.idref===bId)),
      "Focused Refresh must retain its actual accessible description after the previous owner leaves");
    // Ordinary pointer re-entry may take ownership again; Escape still hides
    // the current tooltip without closing the page or changing keyboard focus.
    await page.mouse.move(point.x,point.y);await page.getByRole("tooltip").filter({hasText:"View details"}).waitFor();await frames();
    const aFresh=await owner(a),bReplaced=await owner(b);
    const rehover=aFresh.visible.length===1&&!aFresh.unresolved.length&&!bReplaced.ids.includes(bId)&&!bReplaced.unresolved.length;
    await page.keyboard.press("Escape");await page.getByRole("tooltip").waitFor({state:"hidden"});await frames();
    const escapeA=await owner(a),escapeB=await owner(b);
    const escape=escapeB.focused&&!escapeA.unresolved.length&&!escapeB.unresolved.length;
    cases.push({width,height,replacedOldReference,newOwnerKept,axFocusKept,rehover,escape,
      observations:{aBefore,replaced,current,afterLeave,aFresh,bReplaced,escapeA,escapeB,axReplacement,axAfterLeave,tabEvents,leaveEvents}});
  }
  return {passed:cases.every(c=>c.replacedOldReference&&c.newOwnerKept&&c.axFocusKept&&c.rehover&&c.escape),cases,
    scope:"Real local Calls mixed pointer/keyboard owner transitions; no navigation, clicks or real provider operations."};
}
