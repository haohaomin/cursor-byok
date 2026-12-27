// Real keyboard navigation through a short Web sidebar. Only synthetic GET
// responses and loopback static content; screenshots compare actual focus pixels.
async (page, {origin, mode="candidate", theme="default-dark"}={}) => {
  const check = (v,m) => { if (!v) throw Error(m); };
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin??""), "Loopback only");
  check(["probe","candidate"].includes(mode),"Bad mode");
  check(["default-dark","default-light"].includes(theme),"Fixture theme");
  const blocked=[], errors=[], records=[];
  const safeReads={
    "/models":[], "/aliases":[], "/aliases/settings":{}, "/aliases/metrics":[],
    "/overview":{metrics:{},model_usage:[],token_usage_series:[],token_usage_granularity:"day"},
    "/settings/observability":{detailed:false},
    "/settings/ports":{proxy_port:32000,service_port:32001},
    "/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,cache_read_per_million:.5,cache_write_per_million:6.25},models:[]},
    "/harness/cursor/status":{settings_applied:false},
    "/plugins/runtime":{state:"unsupported"}, "/plugins":[],
    "/channels":{channels:[],selection:{mode:"all"}}, "/llm-calls":[]
  };
  const api="/__byok-api__/api";
  page.on("pageerror", e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem("cursor-byok.locale","zh-CN"));
  await page.route("**/*", route=>{
    const req=route.request(), u=new URL(req.url());
    if (u.origin!==origin || req.method()!=="GET") {
      blocked.push([req.method(),u.origin,u.pathname]); return route.abort();
    }
    if (u.pathname.startsWith(api+"/")) {
      const k=u.pathname.slice(api.length);
      if(k==="/settings/theme.js") return route.fulfill({contentType:"text/javascript",body:"document.documentElement.dataset.themePreference="+JSON.stringify(theme)+";"});
      if (Object.hasOwn(safeReads,k)) return route.fulfill({json:safeReads[k]});
      blocked.push([req.method(),u.pathname]); return route.abort();
    }
    return route.continue();
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const expected=["/","/calls","/harness/cursor","/model-groups","/plugins","/mcp","/settings","@tutorial"];
  async function stableClip(clip) {
    let before=await page.screenshot({clip,animations:"disabled"});
    for(let i=0;i<8;i++){
      await page.waitForTimeout(45);
      const after=await page.screenshot({clip,animations:"disabled"});
      if(before.equals(after)) return after;
      before=after;
    }
    throw Error("Focused target pixels never stabilized");
  }
  for(const [width,height] of [[620,180],[820,218]]){
    await page.setViewportSize({width,height});
    await page.goto(origin+"/__byok-api__/#/calls");
    const nav=page.getByRole("navigation",{name:"主菜单"});
    const host=nav.locator(".scroll-shadow-bottom");
    await host.waitFor();
    await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
    await nav.evaluate(el=>{
      document.querySelector("[data-nav-fade-before]")?.remove();
      const b=document.createElement("button"); b.type="button"; b.dataset.navFadeBefore="";
      b.textContent="fixture boundary";
      b.style.cssText="position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
      el.parentElement.before(b);
      window.__navFadeTabs=[];
      if(window.__navFadeListener) document.removeEventListener("keydown",window.__navFadeListener,true);
      window.__navFadeListener=e=>{
        if(e.key==="Tab") window.__navFadeTabs.push({trusted:e.isTrusted,shift:e.shiftKey});
      };
      document.addEventListener("keydown",window.__navFadeListener,true);
    });
    await page.mouse.move(width-25,height/2);
    await page.evaluate(()=>document.fonts.ready);
    await page.locator("[data-nav-fade-before]").focus();
    const measured=[];
    for(const expectedId of expected){
      await page.keyboard.press("Tab"); await frames();
      const f=await host.evaluate(el=>{
        const a=document.activeElement;
        const vp=[...el.querySelectorAll("div")].find(n=>getComputedStyle(n).overflowY==="auto"&&n.clientHeight>0);
        if(!vp || !el.contains(a)) return {id:"@outside"};
        const r=a.getBoundingClientRect(), b=vp.getBoundingClientRect(), css=getComputedStyle(el);
        const fade=parseFloat(css.getPropertyValue("--scroll-shadow-bottom-size"));
        const below=vp.scrollHeight-vp.scrollTop-vp.clientHeight;
        const x=Math.ceil(Math.max(r.left,b.left)),y=Math.ceil(Math.max(r.top,b.top));
        const right=Math.floor(Math.min(r.right,b.right)),bottom=Math.floor(Math.min(r.bottom,b.bottom));
        return {
          id:a instanceof HTMLAnchorElement?new URL(a.href).hash.slice(1):a instanceof HTMLButtonElement?"@tutorial":"@unexpected",
          focusVisible:a.matches(":focus-visible"),below,fade,mask:css.maskImage,
          top:vp.scrollTop, viewportHeight:vp.clientHeight,
          overlap:Math.max(0,Math.min(r.bottom,b.bottom)-Math.max(r.top,b.bottom-fade)),
          clip:{x,y,width:right-x,height:bottom-y}
        };
      });
      check(f.id===expectedId&&f.focusVisible,"Wrong real keyboard stop "+JSON.stringify(f));
      let painted=false;
      if(f.below>2 && f.mask!=="none" && f.overlap>2){
        check(f.clip.width>20&&f.clip.height>10,"Measure real focused pixels");
        const before=await stableClip(f.clip);
        const original=await host.evaluate(el=>{
          const prior=el.getAttribute("style");
          el.style.setProperty("mask-image","none"); el.style.setProperty("-webkit-mask-image","none");
          return prior;
        });
        try { await frames(); painted=!before.equals(await stableClip(f.clip)); }
        finally { await host.evaluate((el,prior)=>prior===null?el.removeAttribute("style"):el.setAttribute("style",prior),original); await frames(); }
      }
      measured.push({...f,paintedDifference:painted});
    }
    const keys=await page.evaluate(()=>window.__navFadeTabs);
    check(keys.length===expected.length&&keys.every(k=>k.trusted&&!k.shift),"Expected trusted Tab sequence "+JSON.stringify(keys));
    check(measured.some(f=>f.below>2),"Short viewport must overflow");
    check(page.url()===origin+"/__byok-api__/#/calls","No menu activation");
    check(await page.getByRole("alertdialog").count()===0,"No tutorial action");
    records.push({width,height,measured});
  }
  const hazards=records.flatMap(r=>r.measured.filter(f=>f.paintedDifference).map(f=>({width:r.width,height:r.height,id:f.id,overlap:f.overlap,below:f.below})));
  check(errors.length===0&&blocked.length===0,"Unexpected transport/error "+JSON.stringify({blocked,errors}));
  if(mode==="candidate") {
    check(hazards.length===0,"Keyboard-focused pixels still faded "+JSON.stringify(hazards));
    check(records.every(r=>r.measured.every(f=>f.below<=2 || f.mask!=="none"&&f.overlap<=1)),"Preserve overflow hint without masking any intermediate focus");
  } else check(hazards.length>0,"Baseline must actually change focused pixels");
  return {passed:true,mode,theme,records,hazards};
}
