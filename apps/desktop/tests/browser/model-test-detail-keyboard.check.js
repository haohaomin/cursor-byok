// Refined real UI probe, no actual API/provider/save. Invoke on a blank HTTP 127.0.0.1:<port> page.
async page => {
  const initial=new URL(page.url()),origin=initial.origin;
  const assert=(ok,msg,data)=>{if(!ok)throw Error(msg+(data===undefined?"":": "+JSON.stringify(data)));};
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Need isolated loopback origin");
  const entry=new URL("/__byok-api__/tests/browser/model-system-prompt.html?locale=zh-CN#/harness/cursor",origin);
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const terminal="SYNTHETIC-END-MARKER-42";
  const longText=Array.from({length:135},(_,i)=>"Synthetic result line "+i+" / no real provider data.").join(" ")+" "+terminal;
  const cases=[];
  for(const mode of ["short-success","short-error","long-error-enter","long-success-space"]){
    const long=mode.startsWith("long"),failure=mode.includes("error"),detail=long?longText:"Synthetic short detail "+mode;
    // Make the row's Test/Edit buttons reachable before exercising the narrow editor.
    await page.setViewportSize(long?{width:820,height:560}:{width:1100,height:760});
    const u=new URL(entry.href);u.searchParams.set("detailMode",mode);
    await page.goto(u.href);
    const row=page.getByText("Prompt fixture",{exact:true}).locator("..");
    const test=row.getByRole("button",{name:"测试",exact:true});
    await test.waitFor();
    await page.evaluate(({detail,failure})=>{
      const prior=window.fetch.bind(window);
      const audit=window.modelDisclosureAudit={attempts:[],denied:[],wheel:[]};
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const body=init?.body??(input instanceof Request?input.body:null);
        if(u.origin===location.origin&&method==="POST"&&/^\/__byok-api__\/api\/models\/prompt-fixture\/test\/[^/]+$/.test(u.pathname)&&!u.search&&body==null&&audit.attempts.length===0){
          audit.attempts.push({method,path:u.pathname,status:failure?503:200});
          return Promise.resolve(failure?Response.json({message:detail},{status:503}):
            Response.json({duration_ms:100,first_valid_response_ms:10,output_tokens:4,tokens_per_second:40,tokens_estimated:false,output:detail}));
        }
        if(u.origin!==location.origin||method!=="GET"){
          audit.denied.push([method,u.pathname]);
          return Promise.resolve(Response.json({message:"Synthetic read-only remainder"},{status:405}));
        }
        return prior(input,init);
      };
    },{detail,failure});
    await test.click();
    const badge=row.getByText(failure?"测试失败":"40.0 tokens/s",{exact:true});
    await badge.waitFor();
    await page.mouse.move(0,0);
    let result;
    if(!long){
      // Both original #296 compact keyboard modalities remain a positive control.
      await test.focus();await page.keyboard.press("Shift+Tab");await frame();
      assert(await badge.evaluate(el=>el===document.activeElement&&el.matches(":focus-visible")),"Compact badge not reached by actual native Shift+Tab");
      const tip=page.getByRole("tooltip").filter({hasText:detail});
      await tip.waitFor();
      const linked=await badge.evaluate((el,needle)=>(el.getAttribute("aria-describedby")||"").split(/\s+/)
        .some(id=>id&&document.getElementById(id)?.textContent.includes(needle)),detail);
      await page.keyboard.press("Escape");await tip.waitFor({state:"hidden"});
      const escapeRestored=await badge.evaluate(el=>el===document.activeElement);
      // Independent pointer positive control, without triggering a new test.
      await test.focus();await page.mouse.move(0,0);
      await tip.waitFor({state:"hidden"});
      await badge.hover();await tip.waitFor();
      const hover=await tip.isVisible();
      await page.mouse.move(0,0);await tip.waitFor({state:"hidden"});
      result={mode,passed:linked&&escapeRestored&&hover,linked,escapeRestored,hover};
    }else{
      await row.getByRole("button",{name:"编辑",exact:true}).click();
      const outer=page.getByRole("dialog",{name:"编辑模型",exact:true});await outer.waitFor();
      await page.setViewportSize({width:420,height:560});await frame();
      const name=outer.getByRole("textbox",{name:"显示名称",exact:true});
      const draft="Synthetic unsaved rename";
      await name.fill(draft);
      const button=outer.getByRole("button",{name:"查看详情",exact:true});
      await button.waitFor();
      const original=await button.elementHandle();assert(original,"Missing actual details button");
      const focused=()=>original.evaluate(el=>el.isConnected&&el===document.activeElement);
      const tip=page.getByRole("tooltip").filter({hasText:terminal});
      // Inspect only visible text surfaces, not the entire page. The summary's
      // ellipsized text is measured too. No scripted scrolling or selection.
      const observe=()=>page.evaluate(marker=>{
        const active=document.activeElement;
        const visible=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&getComputedStyle(e).display!=="none";
        const has=e=>e instanceof HTMLTextAreaElement?e.value.includes(marker):e.textContent?.includes(marker);
        const roots=[...document.querySelectorAll('[role="tooltip"], textarea[readonly], [role="dialog"] [tabindex], [role="region"], [role="dialog"] pre, [role="dialog"] span')]
          .filter(e=>visible(e)&&has(e))
          .filter(e=>e.matches('[role="tooltip"],textarea[readonly],[role="region"],pre')||e.hasAttribute("tabindex")||!Array.from(e.children).some(c=>has(c)));
        // The opener is not itself a content surface. Walking from a terminal
        // text node's leaf also supports a scoped candidate disclosure with an
        // ordinary scrollable div/paragraph. Do not mistake an ancestor dialog
        // whose full text extends outside its visible clipping boundary.
        const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
        for(let node=walker.nextNode();node;node=walker.nextNode()){
          if(!node.textContent.includes(marker))continue;
          const e=node.parentElement;
          if(!visible(e)||!e.closest('[role="dialog"],[role="tooltip"],[role="region"]'))continue;
          const preferred=e.closest('[role="tooltip"],textarea[readonly],pre,[role="region"],[tabindex]');
          roots.push(preferred&&visible(preferred)&&has(preferred)?preferred:e);
        }
        const surfaces=[...new Set(roots)].map(e=>{
          const bounds=e.getBoundingClientRect(),own=getComputedStyle(e);
          let box={top:Math.max(0,bounds.top),bottom:Math.min(innerHeight,bounds.bottom),left:Math.max(0,bounds.left),right:Math.min(innerWidth,bounds.right)};
          for(let a=e.parentElement;a;a=a.parentElement){
            const css=getComputedStyle(a),b=a.getBoundingClientRect();
            if(/hidden|scroll|auto|clip/.test(css.overflowY)){box.top=Math.max(box.top,b.top);box.bottom=Math.min(box.bottom,b.bottom);}
            if(/hidden|scroll|auto|clip/.test(css.overflowX)){box.left=Math.max(box.left,b.left);box.right=Math.min(box.right,b.right);}
          }
          const clipForLeaf=leaf=>{
            // Clip through the actual text node's ancestors, not just the
            // containing disclosure: an ellipsized summary inside the dialog
            // must not be treated as readable via an ancestor's range.
            const clip={...box};
            for(let a=leaf;a&&a!==e;a=a.parentElement){
              const css=getComputedStyle(a),r=a.getBoundingClientRect();
              if(/hidden|scroll|auto|clip/.test(css.overflowY)){clip.top=Math.max(clip.top,r.top);clip.bottom=Math.min(clip.bottom,r.bottom);}
              if(/hidden|scroll|auto|clip/.test(css.overflowX)){clip.left=Math.max(clip.left,r.left);clip.right=Math.min(clip.right,r.right);}
            }
            return clip;
          };
          let endVisible=false,endRects=0,fullyInside=false,hitAll=false;
          if(e instanceof HTMLTextAreaElement){
            // A textarea's terminal is qualitatively verified only when native
            // caret movement reaches the last position and its scroll is at end.
            const inViewport=box.bottom>box.top&&box.right>box.left&&
              e.clientHeight>0&&e.clientWidth>0&&active===e;
            endVisible=inViewport&&e.scrollHeight-e.clientHeight-e.scrollTop<=3&&e.selectionEnd===e.value.length;
          }else{
            const tw=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);
            for(let node=tw.nextNode();node;node=tw.nextNode()){
              const index=node.textContent.lastIndexOf(marker);if(index<0)continue;
              const range=document.createRange();range.setStart(node,index);range.setEnd(node,index+marker.length);
              const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0);
              const leaf=node.parentElement,clip=clipForLeaf(leaf);
              endRects=rects.length;
              fullyInside=rects.length>0&&rects.every(r=>r.top>=clip.top-1&&r.bottom<=clip.bottom+1&&r.left>=clip.left-1&&r.right<=clip.right+1);
              hitAll=fullyInside&&rects.every(r=>{
                const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
                return !!hit&&(leaf===hit||leaf.contains(hit));
              });
              endVisible=fullyInside&&hitAll;
              if(endVisible)break;
            }
          }
          let scroll=e;
          if(e.scrollHeight-e.clientHeight<=3){for(let a=e.parentElement;a&&a!==document.body;a=a.parentElement){
            if(/auto|scroll/.test(getComputedStyle(a).overflowY)&&a.scrollHeight-a.clientHeight>3){scroll=a;break;}
          }}
          return {kind:e.getAttribute("role")||e.tagName,focused:active===e||e.contains(active)||scroll===active&&scroll.contains(e),
            scrollTop:scroll.scrollTop,max:scroll.scrollHeight-scroll.clientHeight,endVisible,endRects,fullyInside,hitAll,
            overflowX:own.overflowX,connected:e.isConnected,
            dialogName:(()=>{const d=e.closest('[role="dialog"]');return d?.getAttribute("aria-label")||
              (d?.getAttribute("aria-labelledby")||"").split(/\s+/).map(id=>document.getElementById(id)?.textContent||"").join(" ").trim()||null;})()};
        });
        return {surfaces,activeTag:active?.tagName,activeText:(active?.getAttribute("aria-label")||active?.textContent||"").trim().slice(0,40)};
      },terminal);
      const isTooltip=s=>s.kind==="tooltip";
      const readable=x=>x.surfaces.some(s=>s.endVisible);
      const focusedSurface=x=>x.surfaces.some(s=>s.focused);
      const linkToTip=()=>original.evaluate((el,marker)=>(el.getAttribute("aria-describedby")||"").split(/\s+/).some(id=>{
        const target=document.getElementById(id);return target?.getAttribute("role")==="tooltip"&&target.textContent.includes(marker);
      }),terminal);
      const focusThroughTab=async()=>{
        await page.mouse.move(0,0);
        // Move to a real, unrelated editor field before the next presentation,
        // so the previous portal and its scroll offset can retire normally.
        if(await outer.isVisible())await name.focus();
        await tip.waitFor({state:"hidden",timeout:3000});
        await button.scrollIntoViewIfNeeded();
        // Programmatic seeding merely identifies this known button. The actual
        // focus/aria-tooltip witness is from Shift+Tab and Tab, not .focus().
        await button.focus();await page.keyboard.press("Shift+Tab");
        assert(!await focused(),"Could not tab away from the details opener");
        await tip.waitFor({state:"hidden",timeout:3000});
        await page.keyboard.press("Tab");await frame();
        assert(await focused()&&await original.evaluate(el=>el.matches(":focus-visible")),"Actual Tab did not reach focus-visible details button");
        await tip.waitFor();await frame();
        assert(await linkToTip(),"Visible tooltip is not the current opener's aria-describedby");
        return observe();
      };
      const clipped=start=>start.surfaces.some(s=>isTooltip(s)&&s.max>80&&!s.endVisible&&s.endRects>0&&s.scrollTop<=1);
      const start=await focusThroughTab();
      assert(clipped(start),"Long fixture lacks a freshly clipped, formally linked terminal marker",start);
      const onOpener=[];
      for(const key of ["PageDown","PageDown","End"]){
        if(!await focused())break;
        await page.keyboard.press(key);await frame();
        onOpener.push({key,observation:await observe()});
      }
      // Try actual Tab and Shift+Tab in separate fresh presentations.
      // Chromium may make a scrollable Tooltip itself sequentially focusable.
      // Only reading a terminal via genuine focus/key events counts.
      const tabPaths=[];
      for(const direction of ["Tab","Shift+Tab"]){
        const fresh=await focusThroughTab();assert(clipped(fresh),"Fresh Tab path lacks initial clipping",fresh);
        const steps=[];
        let reached=false;
        for(let i=0;i<12;i++){
          await page.keyboard.press(direction);await frame();
          const immediate=await observe();
          steps.push({key:direction,phase:"immediate",observation:immediate});
          reached||=focusedSurface(immediate);
          await page.waitForTimeout(190);await frame();
          const settled=await observe();
          steps.push({key:direction,phase:"settled",observation:settled});
          reached||=focusedSurface(settled);
          if(focusedSurface(immediate)||focusedSurface(settled)){
            for(const key of ["PageDown","PageDown","End","Control+End"]){
              await page.keyboard.press(key);await frame();
              const current=await observe();steps.push({key,phase:"focused-surface",observation:current});
              if(readable(current)||!focusedSurface(current))break;
            }
            break;
          }
          if(!settled.surfaces.some(isTooltip)||await focused())break;
        }
        tabPaths.push({direction,reached,steps,readable:steps.some(s=>readable(s.observation))});
      }
      const preReadable=onOpener.some(s=>readable(s.observation))||tabPaths.some(t=>t.readable);
      // Actual Enter or Space activation of the button, preserving draft.
      const activationStart=await focusThroughTab();assert(clipped(activationStart),"Fresh activation path lacks initial clipping",activationStart);
      await page.keyboard.press(failure?"Enter":"Space");await page.waitForTimeout(230);await frame();
      const activated=await observe(),afterKeys=[];
      const dialogCountAfterActivation=await page.getByRole("dialog").count();
      const beforeSurfaces=activationStart.surfaces;
      const hasNewContent=dialogCountAfterActivation>1||activated.surfaces.some(s=>isTooltip(s)||
        !beforeSurfaces.some(old=>old.kind===s.kind&&old.dialogName===s.dialogName&&old.max===s.max&&old.endVisible===s.endVisible));
      // A candidate may open a local disclosure: follow natural tab order,
      // never programmatically focus or scroll it.
      if(hasNewContent){
        for(let i=0;i<12;i++){
          const current=await observe();
          if(focusedSurface(current)||readable(current))break;
          await page.keyboard.press("Tab");await frame();
          afterKeys.push({key:"Tab",observation:await observe()});
        }
        for(const key of ["PageDown","PageDown","End","Control+End"]){
          const current=await observe();
          if(readable(current))break;
          if(!focusedSurface(current)&&!await focused())break;
          await page.keyboard.press(key);await frame();
          afterKeys.push({key,phase:"immediate",observation:await observe()});
          // Native keyboard scrolling can animate across many frames. Keep
          // the immediate observation, then sample the settled physical scroll.
          // Do not move focus or scroll through JavaScript.
          await page.waitForTimeout(350);await frame();
          afterKeys.push({key,phase:"settled",observation:await observe()});
        }
      }
      const activationReadable=[activated,...afterKeys.map(s=>s.observation)].some(readable);
      let activationRestored=null;
      if(hasNewContent&&(activationReadable||await page.getByRole("dialog").count()>1)){
        // If an explicit disclosure opened, Escape must restore the outer edit
        // draft and the same original opener. If no surface opened, never Escape
        // the ordinary editor just to manufacture a failed recovery requirement.
        await page.keyboard.press("Escape");await frame();
        activationRestored=await outer.isVisible()&&await name.inputValue()===draft&&await focused();
        assert(await outer.isVisible(),"Activation/Escape closed the ordinary unsaved editor");
      }
      assert(await outer.isVisible()&&await name.inputValue()===draft,"Unexpected editor or draft loss before pointer control");
      // Establish an independent pointer-access positive control. Hover opener
      // from ordinary keyboard focus elsewhere, then move into the same tooltip,
      // use real wheel events and record their trusted target. No JS scroll.
      await button.focus();await page.keyboard.press("Shift+Tab");await page.mouse.move(0,0);
      await tip.waitFor({state:"hidden",timeout:3000});
      await button.hover();await tip.waitFor();await frame();
      const pointerStart=await observe();
      assert(clipped(pointerStart),"Pointer tooltip does not begin with the same clipped marker",pointerStart);
      const point=await tip.evaluate(e=>{
        const r=e.getBoundingClientRect();
        const x=Math.max(1,Math.min(innerWidth-1,(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2));
        const y=Math.max(1,Math.min(innerHeight-1,(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2));
        const hit=document.elementFromPoint(x,y);
        return{x,y,hit:hit===e||e.contains(hit)};
      });
      assert(point.hit,"Pointer tooltip has no visible center hit target",point);
      await page.evaluate(marker=>{
        const audit=window.modelDisclosureAudit;
        const listener=ev=>{
          const target=ev.composedPath().find(n=>n instanceof HTMLElement&&n.getAttribute("role")==="tooltip"&&n.textContent.includes(marker));
          audit.wheel.push({trusted:ev.isTrusted,inside:!!target,deltaY:ev.deltaY});
        };
        window.modelDisclosureWheelListener=listener;
        document.addEventListener("wheel",listener,{capture:true,passive:true});
      },terminal);
      const wheel=[];
      try{
        // Direct physical move crosses the small Floating UI gap within its
        // ordinary 150 ms hide delay. Pointerenter cancels that delay.
        await page.mouse.move(point.x,point.y);await frame();
        for(let i=0;i<12;i++){
          if(!(await tip.isVisible()))break;
          await page.mouse.wheel(0,950);await page.waitForTimeout(140);await frame();
          const current=await observe();wheel.push(current);
          if(readable(current))break;
        }
      }finally{
        await page.evaluate(()=>{document.removeEventListener("wheel",window.modelDisclosureWheelListener,true);delete window.modelDisclosureWheelListener;});
      }
      const trustedWheel=await page.evaluate(()=>window.modelDisclosureAudit.wheel);
      const moved=wheel.some(x=>x.surfaces.some(s=>isTooltip(s)&&s.scrollTop>10));
      const validWheel=trustedWheel.length>0&&trustedWheel.every(e=>e.trusted&&e.inside&&e.deltaY>0);
      const pointerReadable=validWheel&&moved&&wheel.some(x=>x.surfaces.some(s=>isTooltip(s)&&s.endVisible));
      await page.mouse.move(0,0);
      await tip.waitFor({state:"hidden"});
      const draftRetained=await outer.isVisible()&&await name.inputValue()===draft;
      assert(draftRetained,"Pointer/keyboard detail exploration discarded current editor draft");
      await outer.getByRole("button",{name:"取消",exact:true}).click();await outer.waitFor({state:"hidden"});
      const keyboardReadable=preReadable||activationReadable;
      // Explicit activation is not required when the full content is already
      // legitimately readable by keyboard. A failed pointer positive does not
      // prove a keyboard-only bug and must not become a qualified RED.
      let verdict=keyboardReadable?"keyboard-readable":pointerReadable?"qualified-keyboard-gap":"inconclusive-pointer-control";
      if(activationReadable&&activationRestored===false&&!preReadable)verdict="readable-but-activation-focus-not-restored";
      result={mode,passed:keyboardReadable&&draftRetained&&(preReadable||activationRestored!==false),verdict,start,onOpener,tabPaths,
        preReadable,activated,dialogCountAfterActivation,hasNewContent,activationReadable,activationRestored,afterKeys,keyboardReadable,
        pointerStart,point,wheel,trustedWheel,validWheel,moved,pointerReadable,draftRetained};
    }
    const audit=await page.evaluate(()=>({...window.modelDisclosureAudit,saves:window.modelPromptFixture.saves.length}));
    assert(audit.attempts.length===1&&audit.denied.length===0&&audit.saves===0,"Synthetic-only/no-save boundary violated",audit);
    cases.push({...result,audit});
  }
  const controls=cases.filter(c=>c.mode.startsWith("short"));
  const longs=cases.filter(c=>c.mode.startsWith("long"));
  const controlsPassed=controls.length===2&&controls.every(c=>c.passed);
  return {passed:controlsPassed&&longs.every(c=>c.passed),controlsPassed,
    qualifiedKeyboardGap:controlsPassed&&longs.some(c=>c.verdict==="qualified-keyboard-gap"),
    inconclusive:longs.filter(c=>c.verdict==="inconclusive-pointer-control").map(c=>c.mode),
    cases,scope:"one exact synthetic local test response per fresh page; no saves or real provider; actual keyboard, trusted mouse wheel"};
}
