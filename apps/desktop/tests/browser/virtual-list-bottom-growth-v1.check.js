// Actual isolated production-built VirtualListEngine; only anonymous ordinary rows.
async page=>{
  const marker="virtual-list-bottom-growth-v1",boot="/__byok-api__/__fixture_bootstrap__",origin=new URL(page.url()).origin;
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1;
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&new URL(page.url()).pathname===boot,"Exact isolated loopback fixture");
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const read=()=>page.evaluate(()=>{
    const f=window.virtualListBottomGrowthFixture,host=document.querySelector(".fixture-list"),view=host?.firstElementChild;
    if(!f||!view)return null;
    const box=view.getBoundingClientRect(),rows=[...view.querySelectorAll("[data-index]")].map(n=>{
      const inner=n.querySelector("[data-fixture-row]"),r=n.getBoundingClientRect();
      return {index:Number(n.getAttribute("data-index")),key:inner?.getAttribute("data-fixture-row")??null,
        top:r.top-box.top,bottom:r.bottom-box.top,height:r.height,innerHeight:inner?.getBoundingClientRect().height??null,
        connected:n.isConnected,visible:r.bottom>box.top&&r.top<box.bottom};
    });
    return {marker:f.marker,top:view.scrollTop,height:view.clientHeight,total:view.scrollHeight,max:view.scrollHeight-view.clientHeight,
      viewport:[box.left,box.top,box.right,box.bottom],rows,growth:f.audit.growth.slice(),denied:f.audit.denied.slice()};
  });
  const at=(s,index)=>s?.rows.find(r=>r.index===index);
  const ready=async(height,total,top=null)=>{
    await page.waitForFunction(({height,total,top})=>{
      const view=document.querySelector(".fixture-list")?.firstElementChild,f=window.virtualListBottomGrowthFixture;
      return !!view&&!!f&&Math.abs(view.clientHeight-height)<=1&&Math.abs(view.scrollHeight-total)<=1&&
        (top===null||Math.abs(view.scrollTop-top)<=1)&&view.querySelectorAll("[data-index]").length>0;
    },{height,total,top},{timeout:6000});
    await frames();
  };
  const stable=async(anchor,preceding)=>{
    const samples=[];
    for(let i=0;i<6;i++){
      await page.waitForTimeout(120);await frames();
      const s=await read();if(!s)throw Error("Fixture lost mounted list");
      samples.push(s);
    }
    const tail=samples.slice(-3),last=tail.at(-1);
    const consistent=tail.every(s=>near(s.top,last.top)&&near(s.height,last.height)&&near(s.total,last.total)&&
      near(at(s,anchor)?.top,at(last,anchor)?.top)&&near(at(s,anchor)?.height,at(last,anchor)?.height)&&
      near(at(s,preceding)?.height,at(last,preceding)?.height)&&eq(s.rows.map(r=>r.key),last.rows.map(r=>r.key)));
    check(consistent,"Last three geometry samples stable; otherwise inconclusive");
    return {samples,last};
  };
  const wheelTo=async(target)=>{
    const before=await read(),v=before.viewport;
    await page.mouse.move((v[0]+v[2])/2,(v[1]+v[3])/2);
    const delta=target-before.top;
    check(delta>0,"Real positive wheel movement");
    await page.mouse.wheel(0,delta);
    await page.waitForFunction(t=>Math.abs(document.querySelector(".fixture-list")?.firstElementChild?.scrollTop-t)<=1,target,{timeout:6000});
    await page.waitForTimeout(200);await frames();
  };
  const scenes=[
    {name:"interior-control",height:200,scroll:400,anchor:10,preceding:9,anchorY:0,target:false},
    {name:"bottom-growth",height:200,scroll:1000,anchor:25,preceding:24,anchorY:0,target:true},
    {name:"resized-bottom-growth",height:260,scroll:940,anchor:24,preceding:22,anchorY:20,target:true}
  ];
  const results=[];
  for(const scene of scenes){
    await page.setViewportSize({width:640,height:200});await page.goto(origin+boot,{waitUntil:"load"});
    await page.waitForFunction(m=>document.documentElement.dataset.fixtureBootstrap===m&&window.virtualListBottomGrowthFixture?.marker===m,marker);
    await ready(200,1200,0);
    const initial=await read();check(!initial.growth.length&&!initial.denied.length&&near(initial.top,0),"Fresh synthetic scene");
    await wheelTo(scene.name==="resized-bottom-growth"?1000:scene.scroll);
    let heightOnly=null;
    if(scene.name==="resized-bottom-growth"){
      const oldBottom=await read();
      check(near(oldBottom.top,1000)&&near(oldBottom.max,1000),"Initial real bottom before height change");
      await page.setViewportSize({width:640,height:260});
      await ready(260,1200,940);
      const measured=await stable(scene.anchor,scene.preceding);
      heightOnly={before:oldBottom,after:measured.last,passed:near(measured.last.top,940)&&near(measured.last.max,940)&&near(measured.last.height,260)};
      check(heightOnly.passed,"Height-only browser clamp to valid new bottom");
    }
    const pre=(await stable(scene.anchor,scene.preceding)).last,anchor=at(pre,scene.anchor),grow=at(pre,scene.preceding);
    const beforeOK=near(pre.top,scene.scroll)&&near(pre.height,scene.height)&&near(pre.total,1200)&&
      anchor?.connected&&anchor.visible&&near(anchor.top,scene.anchorY)&&near(anchor.height,40)&&
      grow?.connected&&!grow.visible&&near(grow.height,40)&&near(grow.innerHeight,40)&&scene.preceding<scene.anchor&&
      pre.rows.every(r=>r.key==="fixture-row-"+r.index)&&!pre.growth.length&&!pre.denied.length;
    check(beforeOK,"Actual mounted preceding overscan row and eligible visible anchor");
    // Explicit local fictional row-only update; keys, estimate and viewport remain unchanged.
    await page.evaluate(index=>window.virtualListBottomGrowthFixture.grow(index),scene.preceding);
    const immediate=await read(); // diagnostic only: native anchoring may move before ResizeObserver.
    await ready(scene.height,1260);
    const after=await stable(scene.anchor,scene.preceding),last=after.last,nextAnchor=at(last,scene.anchor),nextGrow=at(last,scene.preceding);
    const control=near(last.total,1260)&&near(last.height,scene.height)&&near(last.max,1260-scene.height)&&
      nextAnchor?.connected&&nextAnchor.visible&&near(nextAnchor.height,40)&&nextGrow?.connected&&near(nextGrow.height,100)&&near(nextGrow.innerHeight,100)&&
      last.rows.every(r=>r.key==="fixture-row-"+r.index)&&eq(last.growth,[{index:scene.preceding,height:100}])&&!last.denied.length;
    check(control,"Exactly one actual measured fictional preceding-row growth; total, viewport and identities retained");
    const expectedTop=pre.top+60,correct=near(last.top,expectedTop)&&near(nextAnchor.top,anchor.top);
    // Require the precise old-max clamp signature, not an arbitrary movement or transient.
    const qualified=scene.target&&near(pre.top,pre.max)&&near(last.top,pre.max)&&near(nextAnchor.top-anchor.top,60)&&!correct;
    results.push({scene:scene.name,target:scene.target,control,correct,qualified,excluded:scene.target&&!correct&&!qualified,
      expectedTop,expectedAnchorY:anchor.top,actualTop:last.top,actualAnchorY:nextAnchor.top,
      before:pre,immediate,heightOnly,after:after.samples});
  }
  const complete=results.length===scenes.length&&results.every(x=>x.control);
  const controlsHealthy=complete&&results.find(x=>!x.target).correct&&results.find(x=>x.scene==="resized-bottom-growth").heightOnly.passed;
  const boundarySafe=complete&&results.every(x=>x.after.every(s=>!s.denied.length)&&!x.before.denied.length);
  const qualifiedAnchorLoss=complete&&controlsHealthy&&boundarySafe?results.filter(x=>x.qualified).map(x=>x.scene):[];
  const decisive=complete&&controlsHealthy&&boundarySafe&&results.filter(x=>x.target).every(x=>x.correct||x.qualified);
  return {passed:decisive&&results.every(x=>x.correct),complete,controlsHealthy,boundarySafe,decisive,qualifiedAnchorLoss,results,
    scope:"Ordinary isolated VirtualListEngine actual wheel and viewport size; one local same-key preceding overscan row grows. Native anchor recovery counted as correct; only persistent precise old-max clamp qualifies; no live data or service."};
}
