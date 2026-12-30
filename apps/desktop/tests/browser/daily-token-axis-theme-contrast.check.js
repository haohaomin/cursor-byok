// Inspect actual ECharts Canvas date-label and average-label paint and its real page background.
async page => {
  page.setDefaultTimeout(30000);
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  await page.setViewportSize({width:1100,height:900});await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});
  await page.addInitScript(()=>{
    window.dailyAxisColors=[];
    window.dailyAverageColors=[];
    const fill=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(text,...args){
      const chart=this.canvas.closest('[_echarts_instance_]');
      if(chart&&chart.getBoundingClientRect().height===200&&(/^(?:\d{1,2}\/\d{1,2}|Sat|Sun)$/.test(String(text))||String(text)==="Average")){
        let bg=null;
        for(let el=this.canvas;el;el=el.parentElement){const css=getComputedStyle(el).backgroundColor;if(css!=="rgba(0, 0, 0, 0)"&&css!=="transparent"){bg=css;break;}}
        const samples=String(text)==="Average"?window.dailyAverageColors:window.dailyAxisColors;
        samples.push({text:String(text),fill:this.fillStyle,alpha:this.globalAlpha,bg,theme:document.documentElement.dataset.theme});
      }
      return fill.call(this,text,...args);
    };
  });
  url.search="?locale=en-US&theme=default-light";url.hash="/";await page.goto(url.href);await page.reload();
  const chart=page.locator('div[_echarts_instance_]').first();
  const check=(ok,reason)=>{if(!ok)throw new Error(reason);};
  const rgb=s=>s.startsWith("#")?s.slice(1).match(/../g).map(n=>parseInt(n,16)).slice(0,3):s.match(/[\d.]+/g).slice(0,3).map(Number);
  const luminance=color=>color.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const results=[], averageResults=[];
  const reset=()=>page.evaluate(()=>{window.dailyAxisColors=[];window.dailyAverageColors=[];});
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
  const observeAverage=async(theme,path)=>{
    await page.waitForFunction(theme=>window.dailyAverageColors.some(p=>p.theme===theme),theme);
    await page.waitForTimeout(180);
    const samples=await page.evaluate(theme=>window.dailyAverageColors.filter(p=>p.theme===theme),theme);
    const last=samples.at(-1), expected=theme==="default-light"?"#806600":"#e7b40b";
    check(last?.bg, path+" has no actual average label paint background");
    const bg=rgb(last.bg),foreground=rgb(last.fill).map((n,i)=>n*last.alpha+bg[i]*(1-last.alpha)),l1=luminance(foreground),l2=luminance(bg);
    const ratio=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
    check(last.alpha===1&&ratio>=4.5&&last.fill.toLowerCase()===expected,path+" average label color/contrast invalid: "+JSON.stringify({last,ratio}));
    averageResults.push({path,theme,color:last.fill,bg:last.bg,ratio,samples:samples.length});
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
  // A separate normal-paint case: zero usage buckets avoid the chart's intentional
  // faded series emphasis, preserving original tooltip/axis tests above.
  await page.setViewportSize({width:1100,height:1000});
  await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});
  url.search="?locale=en-US&theme=default-light";url.hash="/settings";
  await page.goto(url.href);await page.reload();
  await page.getByRole("button",{name:"Use system theme",exact:true}).click();
  await page.waitForFunction(()=>document.documentElement.dataset.themePreference==="system"&&document.documentElement.dataset.theme==="default-light");
  await page.evaluate(()=>{
    window.averageNormalFixture={queries:0,ranged:null};
    const original=window.fetch;
    window.fetch=async(input,init)=>{
      const u=new URL(String(input),location.href),isOverview=u.pathname.endsWith("/api/overview");
      if(isOverview)window.averageNormalFixture.queries++;
      const response=await original(input,init);
      if(!isOverview||!response.ok||!u.searchParams.has("start_ms")||!u.searchParams.has("end_ms")||u.searchParams.has("bucket_ms"))return response;
      const d=await response.json(),rows=d.token_usage_series,keys=["input_tokens","cache_read_tokens","cache_write_tokens","output_tokens"];
      if(d.token_usage_granularity!=="day"||!Array.isArray(rows)||rows.length<4)throw Error("Expected dense demo day range");
      const totals=Object.fromEntries(keys.map(k=>[k,rows.reduce((sum,r)=>sum+r[k],0)]));
      const total=Object.values(totals).reduce((s,n)=>s+n,0);
      if(!Object.values(totals).every(n=>Number.isSafeInteger(n)&&n>=0)||total<=0||total!==d.metrics.token_usage)throw Error("Expected original demo token totals");
      d.token_usage_series=rows.map((r,i)=>({...r,...Object.fromEntries(keys.map(k=>[k,i===rows.length-1?totals[k]:0]))}));
      window.averageNormalFixture.ranged={n:rows.length,total};
      return Response.json(d);
    };
  });
  await page.getByRole("link",{name:"Overview",exact:true}).click();
  const slider=page.getByRole("slider",{name:"Token usage",exact:true});
  await slider.waitFor({state:"visible"});
  await page.waitForFunction(()=>!!window.averageNormalFixture.ranged);
  const ranged=await page.evaluate(()=>window.averageNormalFixture.ranged);
  check(Number(await slider.getAttribute("max"))===ranged.n-1&&Number(await slider.inputValue())===ranged.n-1&&!(await slider.getAttribute("aria-valuetext")).includes("Token usage: 0"),"Actual accepted final bucket must be nonzero");
  await chart.locator("canvas").first().waitFor();await chart.scrollIntoViewIfNeeded();
  const normalBox=await chart.boundingBox();await page.mouse.move(normalBox.x-6,normalBox.y-6);await page.waitForTimeout(180);await reset();
  const averageQueriesBefore=await page.evaluate(()=>window.averageNormalFixture.queries);
  await page.mouse.move(normalBox.x+normalBox.width*.75,normalBox.y+normalBox.height*.70);
  await observeAverage("default-light","normal zero-bucket light");
  const normalTip=await tooltip();check(normalTip?.includes("Token usage: 0"),"Actual hover must be zero bucket, no faded bar emphasis");
  await reset();await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});await observeAverage("default-dark","stationary zero-bucket dark");
  check(await tooltip()===normalTip,"Normal zero-bucket tooltip changed on dark");
  await reset();await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});await observeAverage("default-light","stationary zero-bucket light");
  check(await tooltip()===normalTip,"Normal zero-bucket tooltip changed on restored light");
  const averageQueries=await page.evaluate(()=>window.averageNormalFixture.queries);check(averageQueries===averageQueriesBefore,"Theme change fetched usage data in normal paint scenario");
  return {passed:true,results,averageResults,stationaryDark:stationaryDark===shown,stationaryLight:stationaryLight===shown,queries,averageQueries:averageQueries-averageQueriesBefore};
}
