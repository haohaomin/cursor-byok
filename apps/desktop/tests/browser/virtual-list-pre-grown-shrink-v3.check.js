// Actual built components; independent pre-grown shrink-state comparator, no growth.
async page=>{
  const marker="virtual-list-pre-grown-shrink-v3",boot="/__byok-api__/__fixture_bootstrap__",origin=new URL(page.url()).origin;
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const near=(a,b,tol=1)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tol;
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&new URL(page.url()).pathname===boot,"Exact isolated loopback fixture");
  await page.setViewportSize({width:640,height:200});await page.goto(origin+boot,{waitUntil:"load"});
  await page.waitForFunction(m=>document.documentElement.dataset.fixtureBootstrap===m&&window.virtualListBottomGrowthControlsFixture?.marker===m&&window.virtualListBottomGrowthControlsFixture.ordinaryReady(),marker);
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const read=()=>page.evaluate(()=>{
    const f=window.virtualListBottomGrowthControlsFixture,host=document.querySelector(".fixture-list, .fixture-ordinary"),view=host?.firstElementChild;
    const scrollBar=host?.children[1],track=scrollBar?.children[0],thumb=scrollBar?.children[1];
    if(!f||!view||!track||!thumb)return null;
    const box=view.getBoundingClientRect(),t=track.getBoundingClientRect(),b=thumb.getBoundingClientRect();
    const rows=[...view.querySelectorAll("[data-index]")].map(n=>{
      const r=n.getBoundingClientRect(),inner=n.querySelector("[data-fixture-row]");
      return {index:Number(n.getAttribute("data-index")),key:inner?.getAttribute("data-fixture-row")??null,top:r.top-box.top,bottom:r.bottom-box.top,
        height:r.height,visible:r.bottom>box.top&&r.top<box.bottom,connected:n.isConnected};
    });
    return {stage:host.classList.contains("fixture-ordinary")?"ordinary":"list",top:view.scrollTop,height:view.clientHeight,total:view.scrollHeight,max:view.scrollHeight-view.clientHeight,
      viewport:[box.left,box.top,box.right,box.bottom],thumbHeight:b.height,trackHeight:t.height,thumbOffset:b.top-t.top,thumbBottomGap:t.bottom-b.bottom,
      below:host.getAttribute("data-scroll-below"),rows,lastNotice:f.audit.notifications.at(-1)??null,
      ordinaryCalls:f.audit.ordinaryCalls.slice(),rowChanges:f.audit.rowChanges.slice(),stages:f.audit.stages.slice(),denied:f.audit.denied.slice()};
  });
  const waitSize=async(stage,total,top=null)=>await page.waitForFunction(({stage,total,top})=>{
    const view=document.querySelector(stage==="ordinary"?".fixture-ordinary":".fixture-list")?.firstElementChild;
    return !!view&&Math.abs(view.clientHeight-200)<=1&&Math.abs(view.scrollHeight-total)<=1&&(top===null||Math.abs(view.scrollTop-top)<=1);
  },{stage,total,top},{timeout:6000});
  const settle=async()=>{
    const samples=[];
    for(let i=0;i<6;i++){await page.waitForTimeout(120);await frames();const s=await read();check(s,"Mounted component");samples.push(s)}
    const last=samples.at(-1);
    check(samples.slice(-3).every(s=>near(s.top,last.top)&&near(s.total,last.total)&&near(s.thumbHeight,last.thumbHeight)&&near(s.thumbOffset,last.thumbOffset)&&eq(s.rows.map(r=>[r.key,Math.round(r.top),Math.round(r.height)]),last.rows.map(r=>[r.key,Math.round(r.top),Math.round(r.height)]))),"Stable geometry, thumb and rendered rows");
    return {last,samples};
  };
  const ordinary=[];
  const ordinaryState=async(name,top)=>{
    await waitSize("ordinary",600,top);const {last,samples}=await settle(),notice=last.lastNotice;
    const correct=last.stage==="ordinary"&&near(last.height,200)&&near(last.total,600)&&near(last.max,400)&&near(last.top,top)&&
      !!notice&&near(notice.scrollTop,top)&&near(notice.scrollHeight,400)&&near(notice.viewportHeight,200)&&notice.isScrollable===true&&!notice.isScrolling&&
      near(last.thumbHeight,last.trackHeight/2)&&near(last.thumbOffset,top===0?0:last.trackHeight/2)&&
      last.below===(top===0?"true":"false")&&!last.denied.length;
    ordinary.push({name,correct,last,samples});check(correct,"Declared contentHeight remains ordinary API extent: "+JSON.stringify(last));
  };
  const ordinaryAction=async(action,value,top)=>{await page.evaluate(({action,value})=>window.virtualListBottomGrowthControlsFixture.ordinaryScroll(action,value),{action,value});await ordinaryState(action+(value==null?"":":"+value),top)};
  const wheel=async(delta)=>{const s=await read(),b=s.viewport;await page.mouse.move((b[0]+b[2])/2,(b[1]+b[3])/2);await page.mouse.wheel(0,delta)};
  await ordinaryState("initial",0);
  await ordinaryAction("scrollTo",999,200);await ordinaryAction("scrollToTop",null,0);
  await ordinaryAction("scrollBy",999,200);await ordinaryAction("scrollToTop",null,0);
  await ordinaryAction("scrollToBottom",null,200);await ordinaryAction("scrollToTop",null,0);
  await wheel(1000);await ordinaryState("ordinary-wheel-declared-max",200);
  const ordinaryPassed=ordinary.length===8&&ordinary.every(x=>x.correct);
  check(ordinaryPassed,"All ordinary declared extent controls");
  // Fresh independently tall row: no growth API is called in this scene.
  await page.evaluate(()=>window.virtualListBottomGrowthControlsFixture.mountList());
  await waitSize("list",1260,0);await frames();
  await wheel(1060);await waitSize("list",1260,1060);
  const row=(s,i)=>s.rows.find(r=>r.index===i);
  const expectedThumb=(s,total)=>Math.min(s.trackHeight,Math.max(20,s.trackHeight*s.height/total));
  const geometryAtBottom=(s,total)=>s.stage==="list"&&near(s.total,total)&&near(s.top,total-200)&&near(s.height,200)&&
    near(row(s,25)?.top,0)&&near(row(s,29)?.bottom,200)&&row(s,29)?.visible&&row(s,25)?.visible&&
    s.rows.every(r=>r.key==="fixture-row-"+r.index)&&!s.denied.length;
  const thumbAtBottom=(s,total)=>near(s.thumbHeight,expectedThumb(s,total),0.75)&&near(s.thumbBottomGap,0,0.75)&&s.below==="false";
  const bottomState=(s,total)=>geometryAtBottom(s,total)&&thumbAtBottom(s,total);
  const before=(await settle()).last;
  check(bottomState(before,1260)&&row(before,24)?.connected&&!row(before,24)?.visible&&near(row(before,24)?.height,100)&&!before.rowChanges.length,
    "Independently pre-grown geometry equal to grown bottom; no previous growth operation");
  const sequence=[];
  const listWheel=async(name,delta,top,total,bottom)=>{
    await wheel(delta);await waitSize("list",total,top);const shot=await settle(),s=shot.last;
    const correct=near(s.top,top)&&near(s.total,total)&&near(s.thumbHeight,expectedThumb(s,total),0.75)&&s.below===(bottom?"false":"true")&&!s.denied.length&&(!bottom||bottomState(s,total));
    sequence.push({name,correct,...shot});check(correct,"Actual wheel and correct current modeled extent: "+JSON.stringify(s));
  };
  await listWheel("pre-grown-wheel-up",-80,980,1260,false);
  await listWheel("pre-grown-wheel-down",80,1060,1260,true);
  const pre=(await settle()).last;
  check(bottomState(pre,1260)&&!pre.rowChanges.length,"Stable pre-grown bottom before one shrink");
  await page.evaluate(()=>window.virtualListBottomGrowthControlsFixture.rowHeight(24,40));
  const immediate=await read();
  await waitSize("list",1200);
  const shrink=await settle(),s=shrink.last;
  const geometryCorrect=geometryAtBottom(s,1200)&&near(row(s,24)?.height,40)&&eq(s.rowChanges,[{index:24,height:40}]);
  const stateCorrect=geometryCorrect&&thumbAtBottom(s,1200);
  const oldExpectedThumb=expectedThumb(s,1260), oldMax=1260-s.height,oldExpectedGap=(s.trackHeight-oldExpectedThumb)*(1-s.top/oldMax);
  const stalePreviousExtent=geometryCorrect&&!stateCorrect&&near(s.thumbHeight,oldExpectedThumb,0.75)&&near(s.thumbBottomGap,oldExpectedGap,0.75)&&s.below==="true";
  const common={marker,ordinaryPassed,ordinary,before,pre,immediate,shrink,geometryCorrect,stateCorrect,stalePreviousExtent,oldExpectedThumb,oldExpectedGap};
  if(!geometryCorrect||(!stateCorrect&&!stalePreviousExtent))return {...common,sequence,passed:false,complete:false,controlsHealthy:ordinaryPassed,
    boundarySafe:!s.denied.length,decisive:false,qualifiedStaleShrinkSnapshot:false,qualifiedAnchorLoss:[],excluded:true,scope:"Inconclusive shrink geometry/state; no qualification."};
  // Observe ordinary wheel recovery only AFTER the stable state was captured.
  await listWheel("shrunk-wheel-up",-40,960,1200,false);
  await listWheel("shrunk-wheel-down",40,1000,1200,true);
  const final=await read(),safe=!final.denied.length&&eq(final.stages,["list"])&&eq(final.rowChanges,[{index:24,height:40}]);
  const complete=ordinaryPassed&&geometryCorrect&&sequence.length===4&&sequence.every(x=>x.correct);
  const decisive=complete&&safe&&(stateCorrect||stalePreviousExtent),qualifiedStaleShrinkSnapshot=decisive&&stalePreviousExtent;
  return {...common,sequence,final,passed:decisive&&stateCorrect,complete,controlsHealthy:complete,boundarySafe:safe,decisive,
    qualifiedStaleShrinkSnapshot,qualifiedAnchorLoss:qualifiedStaleShrinkSnapshot?["pre-grown-stale-shrink-snapshot"]:[],
    scope:"Independent pre-grown initial estimate/DOM extent, one local same-key shrink (no growth). Stable DOM geometry and prior extent thumb/has-below separately measured before wheel recovery."};
}
