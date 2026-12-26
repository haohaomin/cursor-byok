// Real demo settings UI; synthetic form edits only, canceled.
async page => {
  const check=(ok, message) => { if(!ok) throw Error(message); };
  const results=[];
  for(const labels of [
    {locale:"ru-RU", title:"Настройки прокси", edit:"Изменить", mode:"Режим прокси", custom:"Пользовательский", auth:"Прокси требует аутентификацию", cancel:"Отмена"},
    {locale:"pt-BR", title:"Configurações de proxy", edit:"Editar", mode:"Modo do proxy", custom:"Personalizado", auth:"O proxy requer autenticação", cancel:"Cancelar"},
  ]) {
    await page.setViewportSize({width:820,height:558});
    await page.goto(new URL("/__byok-api__/tests/browser/compaction.html?locale="+labels.locale+"#/settings",page.url()).href);
    const card=page.getByText(labels.title,{exact:true}).locator("xpath=ancestor::section[1]");
    await card.waitFor();
    await page.evaluate(()=>{
      const original=window.fetch;
      window.proxyLayoutWrites=0;
      window.fetch=(input,init)=>{
        const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
        if(path==="/__byok-api__/api/settings/proxy"&&(init?.method||"GET")!=="GET"){
          window.proxyLayoutWrites++;
          throw Error("Proxy edits must never save in a layout check");
        }
        return original(input,init);
      };
    });
    await card.getByRole("button",{name:labels.edit,exact:true}).click();
    const mode=card.getByRole("button",{name:labels.mode,exact:true});
    await mode.press("ArrowDown");
    await mode.press("Enter");
    const checkbox=card.getByRole("checkbox",{name:labels.auth,exact:true});
    await card.getByText(labels.auth,{exact:true}).click();
    check(await checkbox.isChecked(), "Enable synthetic authentication");
    for(const viewport of [{width:820,height:558},{width:640,height:480},{width:547,height:372}]) {
      await page.setViewportSize(viewport);
      await card.getByText(labels.auth,{exact:true}).scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const result=await checkbox.evaluate(input=>{
        const label=input.closest("label");
        const row=label.parentElement;
        const card=row.closest("section");
        const bounds=card.getBoundingClientRect();
        const rowRect=row.getBoundingClientRect(), labelRect=label.getBoundingClientRect();
        const titleRect=row.firstElementChild.getBoundingClientRect();
        const verticalOverlap=Math.min(titleRect.bottom,labelRect.bottom)-Math.max(titleRect.top,labelRect.top);
        const horizontalOverlap=Math.min(titleRect.right,labelRect.right)-Math.max(titleRect.left,labelRect.left);
        return { cardRight:bounds.right,rowRight:rowRect.right,labelRight:labelRect.right,labelLeft:labelRect.left,
          titleRight:titleRect.right, overflow:Math.max(0,labelRect.right-rowRect.right,rowRect.left-labelRect.left),
          overlap:verticalOverlap>1 ? Math.max(0,horizontalOverlap):0,
          visibleScreen:labelRect.right<=innerWidth+1&&labelRect.left>=-1, client:row.clientWidth, scroll:row.scrollWidth };
      });
      results.push({locale:labels.locale,viewport,...result});
    }
    await card.getByRole("button",{name:labels.cancel,exact:true}).click();
    check(await page.evaluate(()=>window.proxyLayoutWrites)===0,"Layout/cancel must never write proxy settings");
  }
  const failures=results.filter(r=>r.overflow>1||r.overlap>1||!r.visibleScreen);
  check(!failures.length,"Proxy authentication controls extend outside their row: "+JSON.stringify(failures));
  return {passed:true,results};
}
