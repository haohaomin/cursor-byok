// Inspect actual ECharts Canvas date-label paint and its real page background.
async page => {
  page.setDefaultTimeout(30000);
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  await page.setViewportSize({width:1100,height:900});await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});
  await page.addInitScript(()=>{
    window.dailyAxisColors=[];
    const fill=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(text,...args){
      const chart=this.canvas.closest('[_echarts_instance_]');
      if(chart&&chart.getBoundingClientRect().height===200&&/^(?:\d{1,2}\/\d{1,2}|Sat|Sun)$/.test(String(text))){
        let bg=null;
        for(let el=this.canvas;el;el=el.parentElement){const css=getComputedStyle(el).backgroundColor;if(css!=="rgba(0, 0, 0, 0)"&&css!=="transparent"){bg=css;break;}}
        window.dailyAxisColors.push({text:String(text),fill:this.fillStyle,alpha:this.globalAlpha,bg,theme:document.documentElement.dataset.theme});
      }
      return fill.call(this,text,...args);
    };
  });
  url.search="?locale=en-US&theme=default-light";url.hash="/";await page.goto(url.href);await page.reload();
  const chart=page.locator('div[_echarts_instance_]').first();
  const check=(ok,reason)=>{if(!ok)throw new Error(reason);};
  const rgb=s=>s.startsWith("#")?s.slice(1).match(/../g).map(n=>parseInt(n,16)).slice(0,3):s.match(/[\d.]+/g).slice(0,3).map(Number);
  const luminance=color=>color.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const results=[];
  const reset=()=>page.evaluate(()=>{window.dailyAxisColors=[];});
  const observe=async (theme,path)=>{
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await chart.locator("canvas").first().waitFor();
    await page.waitForFunction(theme=>window.dailyAxisColors.some(p=>p.theme===theme),theme);
    await page.waitForTimeout(180);
    const samples=await page.evaluate(theme=>window.dailyAxisColors.filter(p=>p.theme===theme),theme);
    const expected=theme==="default-light"?"#626262":"#8c8c8c";
    const last=samples.at(-1), bg=rgb(last.bg), foreground=rgb(last.fill).map((n,i)=>n*last.alpha+bg[i]*(1-last.alpha)), l1=luminance(foreground),l2=luminance(bg);
    const ratio=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
    check(ratio>=4.5,`${path} actual small axis labels have insufficient contrast: `+JSON.stringify({last,ratio}));
    check(last.fill.toLowerCase()===expected,`${path} painted stale theme axis color: `+JSON.stringify(last));
    results.push({path,theme,color:last.fill,bg:last.bg,ratio,samples:samples.length});
  };
  await observe("default-light","initial light");
  const change=async (name,theme)=>{
    await page.getByRole("link",{name:"System settings",exact:true}).click();
    await page.getByRole("button",{name,exact:true}).click();
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await reset();await page.getByRole("link",{name:"Overview",exact:true}).click();
    await observe(theme,name);
  };
  await change("Dark","default-dark");await change("Light","default-light");await change("Use system theme","default-light");
  await page.evaluate(()=>{
    window.axisThemeQueries=0;const original=window.fetch;
    window.fetch=(input,init)=>{const u=new URL(String(input),location.href);if(u.pathname.endsWith("/api/overview"))window.axisThemeQueries++;return original(input,init);};
  });
  const box=await chart.boundingBox();await page.mouse.move(box.x-6,box.y-6);await page.waitForTimeout(120);
  for(let i=0;i<3;i++){await page.mouse.move(box.x+box.width*.5+i,box.y+box.height*.5);await page.waitForTimeout(130);}
  const tooltip=()=>chart.evaluate(el=>[...el.querySelectorAll("div")].find(d=>d.firstChild?.nodeType===Node.TEXT_NODE&&d.innerHTML.includes("<br>")&&getComputedStyle(d).visibility!=="hidden"&&Number(getComputedStyle(d).opacity)>0)?.innerText??null);
  const shown=await tooltip();check(shown,"No pointer tooltip before system theme change");
  // Actual media-query theme changes while the chart remains on screen.
  await reset();await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});await observe("default-dark","active system dark");
  const stationaryDark=await tooltip();
  await reset();await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});await observe("default-light","active system light");
  const stationaryLight=await tooltip();
  check(stationaryDark===shown&&stationaryLight===shown,"Theme updates interrupted the stationary pointer tooltip");
  // Re-applying animation preferences must not restore stale colors.
  await reset();await page.emulateMedia({colorScheme:"light",reducedMotion:"no-preference"});await observe("default-light","motion change in current theme");
  await reset();await page.setViewportSize({width:820,height:558});await observe("default-light","resize in current theme");
  const queries=await page.evaluate(()=>window.axisThemeQueries);check(queries===0,"Theme, motion or viewport changes fetched usage data");
  await chart.scrollIntoViewIfNeeded();const newBox=await chart.boundingBox();
  await page.mouse.move(newBox.x-6,newBox.y-6);await page.waitForTimeout(200);
  for(let i=0;i<3;i++){await page.mouse.move(newBox.x+newBox.width*.65+i,newBox.y+newBox.height*.5);await page.waitForTimeout(150);}
  check(await tooltip(),"Pointer tooltip no longer works after theme switching");
  return {passed:true,results,stationaryDark:stationaryDark===shown,stationaryLight:stationaryLight===shown,queries};
}
