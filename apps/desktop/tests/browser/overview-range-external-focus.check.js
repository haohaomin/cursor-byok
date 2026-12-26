// Real product demo; trusted browser Tab/Shift+Tab/Enter/Escape and pointer paths.
async page => {
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  const check=(ok,reason)=>{if(!ok)throw new Error(reason);};
  const draftStart="2026-08-23 09:00",draftEnd="2026-08-23 10:00";
  const results=[];
  for(const [width,height] of [[1100,900],[820,558],[390,558]]){
    await page.setViewportSize({width,height});url.search="?locale=zh-CN";url.hash="/";await page.goto(url.href);await page.reload();
    await page.evaluate(()=>{
      window.rangeFocusQueries=[];
      const original=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(String(input),location.href);
        if(u.pathname.endsWith("/api/overview")&&u.searchParams.has("start_ms")&&!u.searchParams.has("bucket_ms"))window.rangeFocusQueries.push(u.searchParams.toString());
        return original(input,init);
      };
    });
    const trigger=width===1100?page.getByRole("button",{name:"自定义",exact:true}):page.getByRole("combobox",{name:"概览时间范围",exact:true});
    const dialog=page.getByRole("dialog",{name:"自定义概览筛选",exact:true});
    const fields=dialog.locator('input[type="text"]');
    const settings=page.getByRole("link",{name:"系统设置",exact:true}),home=page.getByRole("link",{name:"数据概览",exact:true});
    const apply=dialog.getByRole("button",{name:"应用",exact:true});
    const open=async()=>{if(width===1100)await trigger.click();else await trigger.selectOption("custom");await dialog.waitFor();};
    const focused=el=>el.evaluate(e=>e===document.activeElement);
    const noDraft=async()=>check(!await page.evaluate(({start,end})=>window.rangeFocusQueries.some(q=>{
      const p=new URLSearchParams(q);
      return Number(p.get("start_ms"))===new Date(start.replace(" ","T")).getTime()&&Number(p.get("end_ms"))===new Date(end.replace(" ","T")).getTime()
        || JSON.parse(p.get("model_hashes")??"[]").includes("mock-gpt");
    }),{start:draftStart,end:draftEnd}),"Unapplied range or model filter was sent to the API");
    await open();await fields.nth(0).fill(draftStart);await fields.nth(1).fill(draftEnd);
    // The nested model selector is in a separate portal. Moving focus into it,
    // changing a model and Tabbing to its controls must not close the outer dialog.
    const models=dialog.getByRole("button",{name:"筛选项：模型，全部",exact:true});
    await models.click();const list=page.getByRole("listbox",{name:"模型",exact:true});await list.waitFor();
    await page.getByRole("option",{name:"GPT-5.2",exact:true}).click();
    await page.keyboard.press("Tab");
    check(await dialog.isVisible()&&await list.isVisible(),"Owned model portal focus dismissed its parent");
    check(await list.evaluate(el=>el.parentElement.contains(document.activeElement)),"Tab escaped the nested model portal unexpectedly");
    await page.keyboard.press("Escape");await list.waitFor({state:"hidden"});await dialog.waitFor();
    const selected=dialog.getByRole("button",{name:"筛选项：模型，已选 1 项",exact:true});
    check(await focused(selected),"Returning from nested portal lost focus");
    check(await fields.nth(0).inputValue()===draftStart&&await fields.nth(1).inputValue()===draftEnd,"Nested menu changed the date draft");
    // A natural external Tab must cancel, without returning focus to the opener.
    await apply.focus();
    let exterior=null;
    for(let n=0;n<35;n++){
      await page.keyboard.press("Tab");
      const next=await page.evaluate(()=>({tag:document.activeElement?.tagName,inside:!!document.activeElement?.closest('[role="dialog"]'),text:document.activeElement?.innerText?.trim().slice(0,60)}));
      if(next.tag!=="BODY"&&!next.inside){exterior=next;break;}
    }
    check(exterior,`${width}: range dialog trapped Tab`);
    check(!await dialog.isVisible(),`${width}: keyboard focus left the dialog but the draft is still open`);
    check(!await focused(trigger),"External Tab forcibly moved focus back to the range opener");
    for(let n=0;n<35&&!await focused(settings);n++)await page.keyboard.press("Tab");
    check(await focused(settings),"External navigation was no longer reachable by Tab");
    await page.keyboard.press("Enter");await page.getByRole("button",{name:"界面语言",exact:true}).waitFor();
    await home.press("Enter");await trigger.waitFor();
    check(!await dialog.isVisible(),"Keyboard route return reopened the obsolete draft");
    await noDraft();
    // A fresh opening must reset the abandoned range and model selections.
    await open();
    check(await fields.nth(0).inputValue()!==draftStart&&await dialog.getByRole("button",{name:"筛选项：模型，全部",exact:true}).count()===1,"Abandoned range/model draft reappeared");
    // Reverse keyboard navigation leaves naturally as well.
    await dialog.getByRole("button",{name:"近4小时",exact:true}).focus();
    let reverse=null;
    for(let n=0;n<25;n++){
      await page.keyboard.press("Shift+Tab");
      const next=await page.evaluate(()=>({tag:document.activeElement?.tagName,inside:!!document.activeElement?.closest('[role="dialog"]'),text:document.activeElement?.innerText?.trim().slice(0,60)}));
      if(next.tag!=="BODY"&&!next.inside){reverse=next;break;}
    }
    check(reverse&&!await dialog.isVisible(),"Shift+Tab left the dialog without cancelling it");
    check(!await focused(trigger),"Reverse Tab forcibly moved focus to the opener");
    // Existing pointer dismissal still works and keeps the clicked target's focus.
    await open();await fields.nth(0).fill(draftStart);await settings.click();await page.getByRole("button",{name:"界面语言",exact:true}).waitFor();
    check(await focused(settings),"Outside pointer dismissal stole focus from navigation");
    await home.click();await trigger.waitFor();check(!await dialog.isVisible(),"Pointer route return reopened the draft");
    if(width===1100){await open();await fields.nth(0).focus();await trigger.click();await dialog.waitFor({state:"hidden"});check(await focused(trigger),"Clicking the existing opener no longer toggles the dialog closed");}
    await noDraft();
    results.push({width,height,exterior,reverse,portalPreserved:true,routeReturnClosed:true,pointerPreserved:true,unappliedQuery:false});
  }
  return {passed:true,results};
}
