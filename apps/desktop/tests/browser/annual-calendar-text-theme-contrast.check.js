// Actual visible month labels and date/token readout on their real theme background.
async page => {
  page.setDefaultTimeout(30000);
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  const check=(ok,reason)=>{if(!ok)throw new Error(reason);};
  await page.setViewportSize({width:1100,height:1000});await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});
  url.search="?locale=en-US&theme=default-light";url.hash="/";await page.goto(url.href);await page.reload();
  const region=page.getByRole("region",{name:"Token usage over the past year",exact:true}),slider=region.getByRole("slider");
  const results=[];
  const parse=color=>color.match(/[\d.]+/g).map(Number);
  const lum=rgb=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const measure=async(theme,path)=>{
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await slider.waitFor();await region.locator('div[aria-hidden="true"] span').first().waitFor();
    const samples=await region.evaluate(el=>{
      const range=el.querySelector('input[type="range"]'),readout=document.getElementById(range.getAttribute("aria-describedby"));
      const month=[...el.querySelectorAll('div[aria-hidden="true"] span')].find(node=>getComputedStyle(node).visibility!=="hidden");
      return [month,readout].map(node=>{let bg=null;for(let parent=node;parent;parent=parent.parentElement){const css=getComputedStyle(parent).backgroundColor;if(css!=="rgba(0, 0, 0, 0)"&&css!=="transparent"){bg=css;break;}}const css=getComputedStyle(node);return{text:node.innerText,color:css.color,font:css.fontSize,bg,width:node.clientWidth,scroll:node.scrollWidth};});
    });
    for(const sample of samples){
      const fg=parse(sample.color),bg=parse(sample.bg),alpha=fg[3]??1;
      const blend=bg.slice(0,3).map((n,i)=>n*(1-alpha)+fg[i]*alpha),a=lum(blend),b=lum(bg.slice(0,3));sample.ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      check(sample.ratio>=4.5,path+" small annual chart text has insufficient contrast: "+JSON.stringify(sample));
      check(sample.color===(theme==="default-light"?"rgb(98, 98, 98)":"rgba(255, 255, 255, 0.7)"),"Unexpected annual text theme color "+sample.color);
    }
    results.push({path,theme,samples});
  };
  await measure("default-light","initial light");
  const change=async(name,theme)=>{
    await page.getByRole("link",{name:"System settings",exact:true}).click();await page.getByRole("button",{name,exact:true}).click();
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);await page.getByRole("link",{name:"Overview",exact:true}).click();await measure(theme,name);
  };
  await change("Dark","default-dark");await change("Light","default-light");await change("Use system theme","default-light");
  await slider.scrollIntoViewIfNeeded();await slider.focus();await slider.press("End");
  const marker=region.locator('span[aria-hidden="true"][style*="width"]');await marker.waitFor();await page.waitForTimeout(120);
  const box=await marker.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  const tip=page.getByRole("tooltip").filter({hasText:"Token usage: 110,000"});await tip.waitFor();
  const before=await slider.getAttribute("aria-valuetext"),tipText=await tip.innerText();
  await page.evaluate(()=>{window.annualThemeQueries=0;const original=window.fetch;window.fetch=(input,init)=>{if(String(input).includes("/api/overview"))window.annualThemeQueries++;return original(input,init);};});
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});await measure("default-dark","active system dark");
  check(await slider.getAttribute("aria-valuetext")===before&&await tip.innerText()===tipText,"Theme changed the selected day or hover data");
  await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});await measure("default-light","active system light");
  check(await slider.getAttribute("aria-valuetext")===before&&await tip.innerText()===tipText,"Theme dropped the selected day or hover data");
  await page.mouse.move(0,0);await tip.waitFor({state:"hidden"});
  await page.setViewportSize({width:820,height:558});await measure("default-light","short viewport resize");
  check(await page.evaluate(()=>window.annualThemeQueries)===0,"Pure theme or resize requested overview data");
  check(await slider.getAttribute("aria-valuetext")===before,"Resize changed selected date data");
  return {passed:true,results,selectedAndHoverPreserved:true,queries:0};
}
