// Measure the DOM Range text bounds of real localized month labels, not the nominal 28px box.
async page => {
  page.setDefaultTimeout(30000);
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  const copies={
    "zh-CN":["简体中文","系统设置","界面语言","数据概览","过去一年的 Token 用量","自定义","自定义概览筛选","应用"],
    "ru-RU":["Русский","Системные настройки","Язык интерфейса","Обзор","Использование токенов за прошедший год","Пользовательский","Пользовательские фильтры обзора","Применить"],
    "pt-BR":["Português (Brasil)","Configurações do sistema","Idioma da interface","Visão geral","Uso de tokens no último ano","Personalizado","Filtros personalizados da visão geral","Aplicar"],
    "en-US":["English","System settings","Display language","Overview","Token usage over the past year","Custom","Custom overview filters","Apply"],
  };
  const configs=[["ru-RU","2026-09-02 12:00"],["ru-RU","2026-02-02 12:00"],["ru-RU","2026-11-02 12:00"],["pt-BR","2026-09-02 12:00"],["en-US","2026-09-02 12:00"],["zh-CN","2026-09-02 12:00"]];
  await page.setViewportSize({width:1100,height:900}); await page.emulateMedia({reducedMotion:"reduce"});
  url.search="?locale=zh-CN";url.hash="/";await page.goto(url.href);await page.reload();
  let current="zh-CN";
  const results=[];
  const paint=()=>page.waitForTimeout(200);
  const inspect=region=>region.evaluate(el=>{
        const canvas=el.querySelector('[role="img"]'), bounds=canvas.getBoundingClientRect();
        const labels=[...canvas.parentElement.querySelectorAll('div[aria-hidden="true"] span')].filter(s=>getComputedStyle(s).visibility!=="hidden").map(s=>{
          const range=document.createRange();range.selectNodeContents(s);const r=range.getBoundingClientRect();return{text:s.textContent,left:r.left-bounds.left,right:r.right-bounds.left};
        });
        return {width:bounds.width,labels,clipped:labels.filter(l=>l.left<-.5||l.right>bounds.width+.5),overlap:labels.filter((l,i)=>i>0&&labels[i-1].right>l.left+.5)};
      });
  for(const [locale,end] of configs){
    await page.setViewportSize({width:1100,height:900});
    if(locale!==current){
      await page.getByRole("link",{name:copies[current][1],exact:true}).click();
      await page.getByRole("button",{name:copies[current][2],exact:true}).click();
      await page.getByRole("option",{name:copies[locale][0],exact:true}).click();
      await page.getByRole("link",{name:copies[locale][3],exact:true}).click();
    }
    current=locale;const copy=copies[locale];
    await page.getByRole("button",{name:copy[5],exact:true}).click();const dialog=page.getByRole("dialog",{name:copy[6],exact:true});
    await dialog.locator('input[type=text]').nth(0).fill(end.slice(0,7)+"-01 00:00");await dialog.locator('input[type=text]').nth(1).fill(end);
    await dialog.getByRole("button",{name:copy[7],exact:true}).click();await dialog.waitFor({state:"hidden"});
    const region=page.getByRole("region",{name:copy[4],exact:true});const slider=region.getByRole("slider"),chart=region.getByRole("img");
    await slider.waitFor();
    const expected=await page.evaluate(({locale,end})=>{
      const ms=new Date(end.replace(" ","T")).getTime();const day=new Date(Math.floor((ms-1)/86400000)*86400000);
      return {date:new Intl.DateTimeFormat(locale,{year:"numeric",month:"short",day:"numeric",timeZone:"UTC"}).format(day),month:new Intl.DateTimeFormat(locale,{month:"short",timeZone:"UTC"}).format(day)};
    },{locale,end});
    await page.waitForFunction(({name,date})=>[...document.querySelectorAll("section[aria-label]")].find(el=>el.getAttribute("aria-label")===name)?.querySelector('input[type=range]')?.getAttribute("aria-valuetext")?.startsWith(date+" UTC"),{name:copy[4],date:expected.date});
    await chart.locator("canvas").first().waitFor();
    for(const width of [1100,820]){
      await page.setViewportSize({width,height:900});await paint();
      const info=await inspect(region);
      if(info.clipped.length||info.overlap.length)throw new Error(locale+" "+width+" "+end+" clipped/overlapping month glyphs "+JSON.stringify(info));
      if(info.labels.length<10||width===1100&&(info.labels.length!==13||info.labels.at(-1).text!==expected.month))throw new Error("Unclipped month density or latest month regressed "+JSON.stringify(info));
      results.push({locale,end,viewport:width,canvasWidth:info.width,visibleMonths:info.labels.length,last:info.labels.at(-1),clipped:info.clipped.length,overlap:info.overlap.length});
    }
  }
  return {passed:true,results};
}
