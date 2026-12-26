// Real product demo, actual range and model controls, no external requests.
async page => {
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  const cases=[
    ["zh-CN",1100,720,"简体中文","自定义","概览时间范围","自定义概览筛选","近一周","筛选项：模型，全部","筛选项：模型，已选 1 项","筛选项：模型，已选 2 项","应用","取消","清除模型筛选"],
    ["en-US",820,558,"English","Custom","Overview time range","Custom overview filters","Last week","Filter: Model, All","Filter: Model, 1 selected","Filter: Model, 2 selected","Apply","Cancel","Clear Model filter"],
    ["pt-BR",550,520,"Português (Brasil)","Personalizado","Intervalo de tempo da visão geral","Filtros personalizados da visão geral","Última semana","Filtro: Modelo, Todos","Filtro: Modelo, 1 selecionados","Filtro: Modelo, 2 selecionados","Aplicar","Cancelar","Limpar filtro de Modelo"],
    ["ru-RU",390,558,"Русский","Пользовательский","Диапазон времени обзора","Пользовательские фильтры обзора","Последняя неделя","Фильтр: Модель, Все","Фильтр: Модель, Выбрано: 1","Фильтр: Модель, Выбрано: 2","Применить","Отмена","Очистить фильтр Модель"],
  ];
  const check=(ok,reason)=>{if(!ok)throw new Error(reason);};
  const results=[];
  for(const [locale,width,height,language,customName,timeName,dialogName,weekName,allName,oneName,twoName,applyName,cancelName,clearName] of cases){
    await page.setViewportSize({width,height});url.search="?locale=zh-CN";url.hash="/settings";await page.goto(url.href);await page.reload();
    if(locale!=="zh-CN"){await page.getByRole("button",{name:"界面语言",exact:true}).click();await page.getByRole("option",{name:language,exact:true}).click();}
    await page.evaluate(()=>{
      window.filterStatusQueries=[]; window.holdFilterStatus=false;
      const original=window.fetch;
      window.fetch=async(...args)=>{
        const response=await original(...args), u=new URL(String(args[0]),location.href);
        if(u.pathname.endsWith("/api/overview")&&u.searchParams.has("start_ms")&&!u.searchParams.has("bucket_ms")&&response.ok){
          if(window.holdFilterStatus&&u.searchParams.has("model_hashes")){
            window.holdFilterStatus=false;
            await new Promise(resolve=>window.releaseFilterStatus=resolve);
            return new Response("fixture filtered overview unavailable",{status:503});
          }
          const data=await response.clone().json();window.filterStatusQueries.push({models:JSON.parse(u.searchParams.get("model_hashes")??"null"),calls:data.metrics.llm_calls,start:Number(u.searchParams.get("start_ms")),end:Number(u.searchParams.get("end_ms"))});
        }
        return response;
      };
      location.hash="/";
    });
    const compact=page.getByRole("combobox",{name:timeName,exact:true}), custom=page.getByRole("button",{name:customName,exact:true});
    const open=()=>width===1100?custom.click():compact.selectOption("custom");
    const week=()=>width===1100?page.getByRole("button",{name:weekName,exact:true}).click():compact.selectOption("week");
    const dlg=page.getByRole("dialog",{name:dialogName,exact:true});
    const status=(name)=>page.getByRole("status").filter({hasText:name});
    const currentQuery=()=>page.evaluate(()=>window.filterStatusQueries.at(-1));
    const requestCount=()=>page.evaluate(()=>window.filterStatusQueries.length);
    const waitRequest=async (before,filtered)=>page.waitForFunction(({before,filtered})=>window.filterStatusQueries.length>before&&Array.isArray(window.filterStatusQueries.at(-1).models)===filtered,{before,filtered});
    await (width===1100?custom:compact).waitFor();
    await page.waitForFunction(()=>window.filterStatusQueries.length>0);
    let before=await requestCount();await week();await waitRequest(before,false);const unfiltered=await currentQuery();
    check(!await status(oneName).count()&&!await status(twoName).count(),"Unfiltered overview misleadingly says filtered");
    const selectModel=async (buttonName,option)=>{
      await dlg.getByRole("button",{name:buttonName,exact:true}).click();await page.getByRole("option",{name:option,exact:true}).click();await page.keyboard.press("Escape");
    };
    await open();await dlg.waitFor();await selectModel(allName,"GPT-5.2");
    if (locale === "zh-CN") {
      // A closed list can uncover an underlying Help button under the pointer.
      await page.getByRole("button", {name:"查看说明", exact:true}).first().hover();
      check(!await page.getByRole("tooltip").count(), "A background explanation covered the range filter");
    }
    check(!await status(oneName).count(),"Unapplied draft was exposed as an active model filter");
    await dlg.getByRole("button",{name:cancelName,exact:true}).click();await dlg.waitFor({state:"hidden"});
    if (locale === "zh-CN") {
      await page.getByRole("button", {name:"查看说明", exact:true}).nth(1).hover();
      await page.getByRole("tooltip").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("tooltip").waitFor({state:"hidden"});
    }
    check(!await status(oneName).count(),"Cancelled draft was exposed as an active model filter");
    await open();await selectModel(allName,"GPT-5.2");before=await requestCount();await dlg.getByRole("button",{name:applyName,exact:true}).click();await waitRequest(before,true);await dlg.waitFor({state:"hidden"});
    check(await status(oneName).count()===1,`${locale} ${width}: applied filter has no visible status`);
    await status(oneName).waitFor();
    before=await requestCount();
    if(locale==="zh-CN"){
      await page.evaluate(()=>{window.holdFilterStatus=true;}); await week();
      await page.waitForFunction(()=>typeof window.releaseFilterStatus==="function");
      await page.getByRole("status").filter({hasText:"正在加载概览"}).waitFor();
      check(await status(oneName).isVisible(),"Loading hid the still-active model filter");
      await page.evaluate(()=>window.releaseFilterStatus());
      await page.getByRole("alert").filter({hasText:"fixture filtered overview unavailable"}).waitFor();
      check(await status(oneName).isVisible(),"Failure hid the still-active model filter");
      await page.getByRole("button",{name:"重试",exact:true}).click();
    } else await week();
    await waitRequest(before,true);const filtered=await currentQuery();
    check(filtered.models?.length===1&&filtered.calls<unfiltered.calls, "Fixture did not actually retain the filtering across preset changes");
    await status(oneName).waitFor();
    const bounds=await status(oneName).evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom}));
    check(bounds.width>0&&bounds.scrollWidth<=bounds.width+1&&bounds.top>=0&&bounds.bottom<=height, "Applied-model status is clipped");
    await open();await selectModel(oneName,"Claude Sonnet 4");
    check(await status(oneName).count()===1&&!await status(twoName).count(),"Draft replaced the active count");
    await dlg.getByRole("button",{name:cancelName,exact:true}).click();await dlg.waitFor({state:"hidden"});
    check(await status(oneName).count()===1&&!await status(twoName).count(),"Cancellation changed the active count");
    await open();await dlg.getByRole("button",{name:clearName,exact:true}).click();
    check(await status(oneName).count()===1,"Draft clearing removed still-active model filter");
    before=await requestCount();await dlg.getByRole("button",{name:applyName,exact:true}).click();await waitRequest(before,false);await status(oneName).waitFor({state:"hidden"});
    before=await requestCount();await week();await waitRequest(before,false);
    const cleared=await currentQuery();check(cleared.models===null&&cleared.calls===unfiltered.calls,"Applied model clear did not restore the full week");
    results.push({locale,width,height,loadingAndFailure:locale==="zh-CN"?true:null,unfiltered:unfiltered.calls,filtered:filtered.calls,cleared:cleared.calls,bounds,activeStatus:oneName,cancelPreserved:true});
  }
  return {passed:true,results};
}
