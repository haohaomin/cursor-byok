// Native textarea wheel arbitration in the actual model editor.
// Invoke on a fresh isolated loopback Chromium page. Outer runner must deny
// all actual API/external/non-GET/HEAD transport, downloads and non-HMR sockets.
async page => {
  const origin=new URL(page.url()).origin;
  const assert=(ok,msg,e)=>{if(!ok)throw Error(msg+(e===undefined?"":": "+JSON.stringify(e)));};
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Use isolated loopback only");
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await page.setViewportSize({width:820,height:558});
  await page.goto(origin+"/__byok-api__/tests/browser/model-system-prompt.html?locale=zh-CN&nativeTextareaWheel=1#/harness/cursor");
  await page.getByText("Prompt fixture",{exact:true}).waitFor();
  await page.evaluate(()=>{
    const prior=window.fetch.bind(window),audit=window.promptWheelAudit={denied:[],gets:0,wheels:[]};
    window.fetch=(input,init)=>{
      const u=new URL(input instanceof Request?input.url:input,location.href);
      const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||method!=="GET"){
        audit.denied.push([method,u.pathname]);
        return Promise.resolve(Response.json({message:"Synthetic read-only draft"}, {status:405}));
      }
      audit.gets++;
      return prior(input,init);
    };
  });
  const row=page.getByText("Prompt fixture",{exact:true}).locator("..");
  const open=row.getByRole("button",{name:"编辑",exact:true});
  await open.click();
  const dialog=page.getByRole("dialog",{name:"编辑模型",exact:true});
  await dialog.waitFor();
  const toggle=dialog.getByRole("switch",{name:"自定义系统提示词",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const name=dialog.getByRole("textbox",{name:"显示名称",exact:true});
  const input=dialog.getByRole("textbox",{name:"提示词内容",exact:true});
  assert(await toggle.getAttribute("aria-checked")==="false","Need untouched synthetic prompt fixture");
  const originalName=await name.inputValue();
  const editedName="Synthetic unsaved wheel draft";
  await name.fill(editedName);
  await toggle.click();
  await input.waitFor();
  const text=Array.from({length:90},(_,i)=>"Synthetic wheel line "+String(i).padStart(3,"0")+" / no actual model content.").join("\n")+"\nSYNTHETIC-WHEEL-END";
  assert(text.length<10000,"Fixture prompt must be small and valid");
  await input.fill(text);
  assert(await input.inputValue()===text&&await input.getAttribute("aria-invalid")==="false","Legal invented prompt should be accepted");
  await input.scrollIntoViewIfNeeded(); // setup only; all measured scroll uses real wheel or keyboard
  await frame();
  await input.evaluate(el=>{
    const dialog=el.closest('[role="dialog"]');
    if(!(el instanceof HTMLTextAreaElement)||!dialog)throw Error("Need actual textarea in editor");
    const ancestors=[];
    for(let a=el.parentElement;a&&a!==dialog;a=a.parentElement){
      const css=getComputedStyle(a);
      if(/auto|scroll/.test(css.overflowY)&&a.scrollHeight-a.clientHeight>30)ancestors.push(a);
    }
    if(ancestors.length!==1)throw Error("Expected one actual native scrollable modal viewport, got "+ancestors.length);
    const outer=ancestors[0],audit=window.promptWheelAudit;
    const listener=event=>{
      const target=event.target;
      audit.wheels.push({inside:target===el,outer:target instanceof Node&&outer.contains(target),
        trusted:event.isTrusted,deltaY:event.deltaY,deltaX:event.deltaX,
        targetTag:target instanceof HTMLElement?target.tagName:null});
    };
    document.addEventListener("wheel",listener,{capture:true,passive:true});
    window.promptWheelProbe={el,outer,dialog,listener};
  });
  try{
  const state=()=>page.evaluate(()=>{
    const {el,outer,dialog}=window.promptWheelProbe;
    const er=el.getBoundingClientRect(),or=outer.getBoundingClientRect(),dr=dialog.getBoundingClientRect();
    const ecss=getComputedStyle(el),ocs=getComputedStyle(outer);
    const viewport={top:Math.max(0,or.top,dr.top),bottom:Math.min(innerHeight,or.bottom,dr.bottom),
      left:Math.max(0,or.left,dr.left),right:Math.min(innerWidth,or.right,dr.right)};
    const rect=r=>({top:r.top,bottom:r.bottom,left:r.left,right:r.right});
    return {inner:el.scrollTop,innerMax:el.scrollHeight-el.clientHeight,innerHeight:el.clientHeight,
      innerOverflow:ecss.overflowY,innerOverscroll:ecss.overscrollBehaviorY,
      outer:outer.scrollTop,outerMax:outer.scrollHeight-outer.clientHeight,outerHeight:outer.clientHeight,
      outerOverflow:ocs.overflowY,innerRect:rect(er),outerRect:rect(or),viewport,
      width:innerWidth,height:innerHeight,focused:document.activeElement===el,
      connected:el.isConnected&&outer.isConnected&&dialog.isConnected,
      inputUnchanged:el.getAttribute("aria-invalid")==="false"};
  });
  const settling=async()=>{
    // Allow native wheel animations/layout to settle with the same observer on A/B.
    await frame();await page.waitForTimeout(150);
    let prev=await state(),stable=0;
    for(let i=0;i<12;i++){
      await page.waitForTimeout(45);await frame();const next=await state();
      const same=Math.abs(next.inner-prev.inner)<=0.5&&Math.abs(next.outer-prev.outer)<=0.5&&
        Math.abs(next.outerMax-prev.outerMax)<=1;
      stable=same?stable+1:0;prev=next;
      if(stable>=2)return next;
    }
    assert(false,"Scroll/layout did not settle for a trustworthy measurement",prev);
  };
  const innerPoint=()=>page.evaluate(()=>{
    const {el,outer,dialog}=window.promptWheelProbe;
    const r=el.getBoundingClientRect(),o=outer.getBoundingClientRect(),d=dialog.getBoundingClientRect();
    const l=Math.max(0,r.left,o.left,d.left)+4,t=Math.max(0,r.top,o.top,d.top)+4;
    const right=Math.min(innerWidth,r.right,o.right,d.right)-4,bottom=Math.min(innerHeight,r.bottom,o.bottom,d.bottom)-4;
    if(right-l<15||bottom-t<15)return null;
    for(const fy of [0.5,0.3,0.7])for(const fx of [0.5,0.3,0.7]){
      const x=l+(right-l)*fx,y=t+(bottom-t)*fy;
      if(document.elementFromPoint(x,y)===el)return{x,y};
    }
    return null;
  });
  const outerPoint=()=>page.evaluate(()=>{
    const {el,outer,dialog}=window.promptWheelProbe;
    const r=outer.getBoundingClientRect(),d=dialog.getBoundingClientRect();
    const l=Math.max(0,r.left,d.left)+5,t=Math.max(0,r.top,d.top)+5;
    const right=Math.min(innerWidth,r.right,d.right)-13,bottom=Math.min(innerHeight,r.bottom,d.bottom)-5;
    const safe=hit=>{
      if(!(hit instanceof HTMLElement)||!outer.contains(hit)||hit===el||el.contains(hit))return false;
      if(hit.closest("input,textarea,select,[contenteditable=true],.monaco-editor"))return false;
      for(let a=hit;a&&a!==outer;a=a.parentElement){
        if(a.scrollHeight-a.clientHeight>3&&/auto|scroll/.test(getComputedStyle(a).overflowY))return false;
      }
      return true;
    };
    for(const fy of [0.15,0.3,0.5,0.7,0.85,0.06,0.94])for(const fx of [0.08,0.85,0.2,0.7,0.5,0.95]){
      const x=l+(right-l)*fx,y=t+(bottom-t)*fy;
      if(safe(document.elementFromPoint(x,y)))return{x,y};
    }
    return null;
  });
  const countWheels=()=>page.evaluate(()=>window.promptWheelAudit.wheels.length);
  const recentWheels=offset=>page.evaluate(offset=>window.promptWheelAudit.wheels.slice(offset),offset);
  const realWheel=async(delta,inside)=>{
    const point=await (inside?innerPoint():outerPoint());
    assert(point,"No actual hit-tested "+(inside?"textarea":"ordinary outer viewport")+" wheel point");
    await page.mouse.move(point.x,point.y);await frame();
    // A focus tooltip can change hit-testing, so verify immediately before wheel.
    const same=await page.evaluate(({point,inside})=>{
      const {el,outer}=window.promptWheelProbe,hit=document.elementFromPoint(point.x,point.y);
      return inside?hit===el:!!hit&&outer.contains(hit)&&hit!==el&&!el.contains(hit);
    },{point,inside});
    assert(same,"Wheel point changed before actual pointer event",point);
    const before=await state(),offset=await countWheels();
    await page.mouse.wheel(0,delta);
    const after=await settling(),events=await recentWheels(offset);
    assert(events.length>0&&events.every(e=>e.trusted&&e.outer&&e.inside===inside&&e.deltaX===0&&Math.sign(e.deltaY)===Math.sign(delta)),
      "Wheel was not trusted or targeted intended real control",{inside,point,events});
    return {point,delta,before,after,events};
  };
  const outerPos=async target=>{
    const start=await state(),steps=[];
    target=Math.max(0,Math.min(start.outerMax,target));
    for(let i=0;i<16;i++){
      const s=await state(),difference=target-s.outer;
      if(Math.abs(difference)<=2)return {start,steps,final:s};
      const w=await realWheel(Math.sign(difference)*Math.min(650,Math.max(3,Math.abs(difference))),false);
      steps.push(w);
      // Never force positioning by assigning scrollTop in JS.
      assert(Math.sign(w.after.outer-w.before.outer)===Math.sign(difference)&&Math.abs(w.after.outer-w.before.outer)>0.5,
        "Ordinary outer wheel control did not move",{target,w});
    }
    const final=await state();assert(Math.abs(final.outer-target)<=2,"Could not actually wheel outer to requested position",{target,final});
    return {start,steps,final};
  };
  const innerPos=async end=>{
    // Real native textarea caret movement is the independent scrollability
    // positive control, not programmatic textarea scroll assignment.
    await input.focus();await page.keyboard.press(end?"Control+End":"Control+Home");
    let s=await settling();
    if(end?s.innerMax-s.inner>3:s.inner>3){
      console.log("CARET_BOUNDARY_BEFORE",JSON.stringify({end,s}));
      for(const key of (end?["End","PageDown","Control+End"]:["Home","PageUp","Control+Home"])){
        await page.keyboard.press(key);s=await settling();
        const caret=await input.evaluate(el=>({start:el.selectionStart,end:el.selectionEnd,length:el.value.length}));
        console.log("CARET_BOUNDARY_KEY",JSON.stringify({key,s,caret}));
        if((end?s.innerMax-s.inner<=3:s.inner<=3)&&caret.start===caret.end&&caret.end===(end?caret.length:0))break;
      }
    }
    assert(s.focused&&s.innerMax>200&&(end?s.innerMax-s.inner<=3:s.inner<=3),
      "Native keyboard inner positive/positioning failed",{end,s});
    const caretCorrect=await input.evaluate((el,end)=>el.selectionStart===el.selectionEnd&&
      el.selectionEnd===(end?el.value.length:0),end);
    assert(caretCorrect,"Native caret did not reach requested textarea boundary",{end,s});
    return s;
  };
  // Find deterministic viewport(s) where the textarea is genuinely visible
  // at the requested outer positions but both scroll containers still overflow.
  // The wheel implementation does not change layout, so compare the selected
  // sizes and geometry between exact base and candidate.
  const layouts=[];
  const visibleAt=(s,position)=>{
    const offset=s.outer-position;
    return Math.min(s.viewport.bottom,s.innerRect.bottom+offset)-Math.max(s.viewport.top,s.innerRect.top+offset);
  };
  for(const height of [558,640,720,800,880,960,1040,1120,1200,1280]){
    await page.setViewportSize({width:820,height});await settling();
    const s=await state();
    if(s.connected&&/auto|scroll/.test(s.innerOverflow)&&/auto|scroll/.test(s.outerOverflow)&&s.innerMax>200&&s.outerMax>=64){
      const visibility={top:visibleAt(s,0),mid:visibleAt(s,s.outerMax/2),bottom:visibleAt(s,s.outerMax)};
      layouts.push({height,outerMax:s.outerMax,innerMax:s.innerMax,visibility});
      // Prefer a single viewport if it supports all positions.
      if(Object.values(visibility).every(v=>v>=40))break;
    }
  }
  const shared=layouts.find(l=>Object.values(l.visibility).every(v=>v>=40));
  const pick=mode=>shared??layouts.find(l=>l.visibility[mode]>=40);
  const config={top:pick("top"),mid:pick("mid"),bottom:pick("bottom")};
  assert(config.top&&config.mid&&config.bottom,"No reproducible actual textarea/outer overflow geometry for all wheel boundaries",layouts);
  const setLayout=async mode=>{
    await page.setViewportSize({width:820,height:config[mode].height});await settling();
    const s=await state();
    assert(s.connected&&s.outerMax>=64&&s.innerMax>200&&/auto|scroll/.test(s.innerOverflow)&&/auto|scroll/.test(s.outerOverflow),"Layout lost real scrollable areas",s);
    assert(s.innerOverscroll==="auto"||s.innerOverscroll==="","Unexpected CSS overscroll containment; do not presume outer boundary behavior",s);
    return s;
  };
  const setup=async(mode,innerEnd)=>{
    await setLayout(mode);
    // Ctrl+Home/End can reveal a caret and move the outer viewport. Place
    // outer only afterward, with ordinary trusted wheel over non-inner content.
    const native=await innerPos(innerEnd);
    const target=mode==="top"?0:mode==="bottom"?native.outerMax:native.outerMax/2;
    const positioning=await outerPos(target);
    const before=await state();
    assert(await innerPoint(),"Chosen actual textarea not hit-testable at outer position",{mode,before,config});
    assert(innerEnd?before.innerMax-before.inner<=3:before.inner<=3,
      "Outer positioning unexpectedly moved inner textarea",{mode,before});
    return {native,target,positioning,before};
  };
  const results=[];
    await setLayout("mid");
    const keyboardTop=await innerPos(false),keyboardBottom=await innerPos(true),keyboardReset=await innerPos(false);
    assert(keyboardBottom.inner-keyboardTop.inner>100&&keyboardBottom.inner-keyboardReset.inner>100,
      "Real native keyboard scrolling positive control did not reach both ends",{keyboardTop,keyboardBottom,keyboardReset});
    // Inner has real remaining range in the wheel direction. Exercise both
    // directions with ordinary outer room and with the outer at its same-
    // direction terminal boundary. Baseline must not be called RED unless
    // each underlying setup/positive control has actually passed.
    for(const [mode,direction,caseName] of [
      ["mid",1,"inner-down-outer-away"],["mid",-1,"inner-up-outer-away"],
      ["bottom",1,"inner-down-outer-bottom"],["top",-1,"inner-up-outer-top"]
    ]){
      const pre=await setup(mode,direction<0);
      const delta=Math.max(20,Math.min(120,Math.floor(pre.before.outerMax/4)))*direction;
      const s=pre.before,innerRoom=direction>0?s.innerMax-s.inner:s.inner;
      const outerRoom=direction>0?s.outerMax-s.outer:s.outer;
      assert(innerRoom>Math.abs(delta)+8,"Insufficient real inner scrolling room",{caseName,s,delta});
      assert(mode==="mid"?outerRoom>Math.abs(delta)+2:outerRoom<=3,"Requested outer position lacks required directional geometry",{caseName,s,delta});
      const wheel=await realWheel(delta,true);
      const innerMoved=(wheel.after.inner-wheel.before.inner)*direction,outerMoved=(wheel.after.outer-wheel.before.outer)*direction;
      const innerScrolled=innerMoved>6,outerUnchanged=Math.abs(outerMoved)<=2;
      results.push({case:caseName,kind:"inner",passed:innerScrolled&&outerUnchanged,
        qualifiedRed:!innerScrolled&&(mode==="mid"?outerMoved>6:Math.abs(outerMoved)<=2),
        innerMoved,outerMoved,innerScrolled,outerUnchanged,geometry:{innerRoom,outerRoom},pre,wheel});
    }
    // Inner boundary with real outer room in same direction: keep native
    // wheel chaining/product ordinary outer scrolling, not a global swallow.
    for(const [direction,caseName] of [[1,"inner-bottom-outer-down"],[-1,"inner-top-outer-up"]]){
      const pre=await setup("mid",direction>0);
      const delta=Math.max(20,Math.min(120,Math.floor(pre.before.outerMax/4)))*direction;
      const s=pre.before,innerRoom=direction>0?s.innerMax-s.inner:s.inner;
      const outerRoom=direction>0?s.outerMax-s.outer:s.outer;
      assert(innerRoom<=3&&outerRoom>Math.abs(delta)+2,
        "Need actual exhausted inner direction and available outer room",{caseName,s,delta});
      const wheel=await realWheel(delta,true);
      const innerMoved=(wheel.after.inner-wheel.before.inner)*direction,outerMoved=(wheel.after.outer-wheel.before.outer)*direction;
      results.push({case:caseName,kind:"boundary",passed:Math.abs(innerMoved)<=2&&outerMoved>6,
        qualifiedRed:false,innerMoved,outerMoved,geometry:{innerRoom,outerRoom},pre,wheel});
    }
    // Separate direct outer pointer positive without inner scroll target.
    const positive=await setup("mid",false);
    const w=await realWheel(-Math.max(20,Math.min(100,Math.floor(positive.before.outerMax/4))),false);
    const directOuter={passed:w.before.outer-w.after.outer>6&&Math.abs(w.after.inner-w.before.inner)<=2,wheel:w};
    assert(directOuter.passed,"Ordinary non-textarea wheel control failed",directOuter);
    assert(await input.inputValue()===text&&await name.inputValue()===editedName&&await input.getAttribute("aria-invalid")==="false",
      "Wheel exploration mutated/discarded valid unsaved model draft");
    const finalState=await state();
    const measurements={keyboardTop,keyboardBottom,keyboardReset,config,layouts,results,directOuter,finalState};
    // Remove only the diagnostic listener before the actual ordinary Cancel.
    await page.evaluate(()=>{
      const p=window.promptWheelProbe;
      document.removeEventListener("wheel",p.listener,true);
      delete window.promptWheelProbe;
    });
    await cancel.click();await dialog.waitFor({state:"hidden"});
    await open.click();await dialog.waitFor();
    const cleanReopen=await toggle.getAttribute("aria-checked")==="false"&&await name.inputValue()===originalName;
    assert(cleanReopen,"Cancel persisted synthetic prompt or name draft");
    await cancel.click();await dialog.waitFor({state:"hidden"});
    const audit=await page.evaluate(()=>({...window.promptWheelAudit,saves:window.modelPromptFixture.saves.length}));
    assert(audit.denied.length===0&&audit.saves===0,"No-save/no-provider/only-GET boundary violated",audit);
    const innerCases=results.filter(x=>x.kind==="inner"),boundaryCases=results.filter(x=>x.kind==="boundary");
    const controlsPassed=boundaryCases.length===2&&boundaryCases.every(x=>x.passed)&&directOuter.passed&&cleanReopen;
    const qualifiedRed=controlsPassed&&innerCases.some(x=>x.qualifiedRed);
    return {passed:controlsPassed&&innerCases.length===4&&innerCases.every(x=>x.passed),
      qualifiedRed,controlsPassed,cleanReopen,measurements,audit,
      boundary:"actual trusted native inner/outer wheel + keyboard; invented legal unsaved prompt, no test/save/provider"};
  }finally{
    await page.evaluate(()=>{
      const p=window.promptWheelProbe;if(p){document.removeEventListener("wheel",p.listener,true);delete window.promptWheelProbe;}
    });
  }
}
