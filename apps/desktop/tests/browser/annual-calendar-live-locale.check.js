// Switch languages through the actual settings UI without reloading the app.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const labels = {
    "zh-CN": ["简体中文", "系统设置", "界面语言", "数据概览", "过去一年的 Token 用量", "Token 用量：{tokens}"],
    "ru-RU": ["Русский", "Системные настройки", "Язык интерфейса", "Обзор", "Использование токенов за прошедший год", "Использование токенов: {tokens}"],
    "pt-BR": ["Português (Brasil)", "Configurações do sistema", "Idioma da interface", "Visão geral", "Uso de tokens no último ano", "Uso de tokens: {tokens}"],
    "en-US": ["English", "System settings", "Display language", "Overview", "Token usage over the past year", "Token usage: {tokens}"],
  };
  const count = index => {
    const wave = .72 + ((index * 17) % 31) / 50;
    return [800,79200,7500,12500].reduce((sum,n)=>sum+Math.round(n*wave),0);
  };
  await page.setViewportSize({ width:1100,height:1000 });
  await page.emulateMedia({ reducedMotion:"reduce" });
  url.search="?locale=zh-CN"; url.hash="/"; await page.goto(url.href); await page.reload();
  const sessionMarker = await page.evaluate(() => window.annualLocaleTestMarker = Math.random());
  let current="zh-CN";
  const results=[];
  for(const next of ["zh-CN","ru-RU","pt-BR","en-US","zh-CN"]){
    if(next!==current){
      await page.getByRole("link",{name:labels[current][1],exact:true}).click();
      await page.getByRole("button",{name:labels[current][2],exact:true}).click();
      await page.getByRole("option",{name:labels[next][0],exact:true}).click();
      await page.getByRole("link",{name:labels[next][3],exact:true}).click();
    }
    current=next;
    const region=page.getByRole("region",{name:labels[current][4],exact:true});
    const chart=region.getByRole("img"); const canvas=chart.locator("canvas").first();
    const slider=region.getByRole("slider"); const marker=region.locator('span[aria-hidden="true"][style*="width"]');
    await slider.waitFor(); await slider.scrollIntoViewIfNeeded(); await canvas.waitFor();
    if(await page.evaluate(()=>window.annualLocaleTestMarker)!==sessionMarker)throw new Error("Language setting reloaded the app");
    const tooltip=page.getByRole("tooltip").filter({hasText:labels[current][5].split("{tokens}")[0]});
    const probes=[];
    for(const [index,key] of [[364,"End"],[363,"ArrowLeft"]]){
      await slider.focus(); await slider.press(key); await marker.waitFor();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const expected=labels[current][5].replace("{tokens}",new Intl.NumberFormat(current).format(count(index)));
      const readout=await slider.getAttribute("aria-valuetext");
      if(await slider.inputValue()!==String(index)||!readout.endsWith(" · "+expected))throw new Error("Wrong localized date explorer: "+readout);
      const box=await marker.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await tooltip.waitFor();
      const text=await tooltip.innerText();
      if(!text.endsWith("\n"+expected))throw new Error(current+" hover uses stale locale: "+JSON.stringify({text,expected}));
      probes.push({index,text,readout});
      await page.mouse.move(0,0);await tooltip.waitFor({state:"hidden"});
    }
    results.push({locale:current,probes});
  }
  return {passed:true,results};
}
