async page => {
  // Same production Overview view; only fabricated aggregate rows, not a real model/use ledger.
  const metric = page.getByRole("button",{name:"按模型查看：LLM 调用",exact:true});
  const label = "LLM 调用 · 按模型统计";
  const dialog = page.getByRole("dialog",{name:label,exact:true});
  const namedViewport = dialog.getByRole("region",{name:label,exact:true});
  const close = dialog.getByRole("button",{name:"关闭",exact:true});
  const refresh = page.getByRole("button",{name:"刷新",exact:true});
  const endRow = dialog.getByRole("article",{name:"Fixture usage 64",exact:true});
  let phase = 0;
  const paint = () => page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const snapshot = () => dialog.evaluate(d=>{
    const viewport=[...d.querySelectorAll("div")].find(el=>{
      const y=getComputedStyle(el).overflowY;
      return (y==="auto"||y==="scroll") && !!el.querySelector("article");
    });
    const focus=document.activeElement, last=d.querySelector('[aria-label="Fixture usage 64"]');
    const rect=viewport?.getBoundingClientRect(), lastRect=last?.getBoundingClientRect();
    return {
      focusWithinViewport:!!viewport && (focus===viewport || viewport.contains(focus)),
      focusName:focus?.getAttribute("aria-label")??focus?.textContent?.trim(),
      top:viewport?.scrollTop??null,
      overflow:!!viewport && viewport.scrollHeight>viewport.clientHeight+1,
      explicitTabIndex:viewport?.getAttribute("tabindex")??null,
      accessibleName:viewport?.getAttribute("aria-label")??null,
      visibleFootprint:viewport&&rect?{x:rect.x,y:rect.y,width:viewport.clientWidth,height:viewport.clientHeight}:null,
      endRowVisible:!!(rect&&lastRect&&lastRect.top<rect.bottom&&lastRect.bottom>rect.top),
    };
  });
  async function setup(count) {
    await page.setViewportSize({width:1140,height:870});
    await page.goto(new URL("/__byok-api__/tests/browser/overview.html?usageKeyboard="+(++phase)+"#/",page.url()).href);
    await metric.waitFor();
    await page.evaluate(count=>{
      const previous=window.fetch.bind(window);
      const metrics=(n)=>({llm_calls:n,successful_calls:n,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0});
      const rows=Array.from({length:count},(_,index)=>({model_hash:"synthetic-usage-"+(index+1),model_id:"synthetic-id-"+(index+1),display_name:"Fixture usage "+(index+1),provider_type:"synthetic",provider_url:"https://fixture.invalid",metrics:metrics(1)}));
      window.fetch=(input,init)=>{
        const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.href);
        if(url.pathname==="/__byok-api__/api/overview"&&url.searchParams.has("start_ms")&&url.searchParams.get("bucket_ms")!=="86400000"){
          return Promise.resolve(Response.json({metrics:metrics(count),model_usage:rows,token_usage_granularity:"day",token_usage_series:[]}));
        }
        return previous(input,init);
      };
    },count);
    await refresh.click();
    await metric.getByText(String(count),{exact:true}).waitFor();
    await metric.press("Enter");
    await dialog.waitFor();
    if(count) await dialog.getByRole("article",{name:"Fixture usage 1",exact:true}).waitFor();
    await paint();
  }
  async function escapeReturnsFocus(){
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    return metric.evaluate(el=>el===document.activeElement);
  }

  await setup(64);
  const long = {initial:await snapshot(),initialNamedRegionCount:await namedViewport.count()};
  await close.focus();
  await page.keyboard.press("Tab");
  long.forward=await snapshot();
  await page.keyboard.press("PageDown");
  await page.waitForTimeout(320);
  long.pageDown=await snapshot();
  await page.keyboard.press("End");
  if (long.forward.focusWithinViewport) await endRow.waitFor({timeout:1800}).catch(()=>{});
  await page.waitForTimeout(320);
  long.end=await snapshot();
  await page.keyboard.press("Shift+Tab");
  long.backOnClose=await close.evaluate(el=>el===document.activeElement);
  await page.keyboard.press("Tab");
  long.forwardAgain=await snapshot();
  long.restored=await escapeReturnsFocus();

  await setup(64);
  const bounds=(await snapshot()).visibleFootprint;
  if(!bounds) throw new Error("List viewport is missing");
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.wheel(0,15000);
  await endRow.waitFor();
  const mouse=await snapshot();
  const mouseRestored=await escapeReturnsFocus();

  await setup(4);
  const fit={initial:await snapshot(),initialNamedRegionCount:await namedViewport.count()};
  await close.focus();
  await page.keyboard.press("Tab");
  fit.closeRemainsOnlyTabStop=await close.evaluate(el=>el===document.activeElement);
  await page.setViewportSize({width:1140,height:430});
  await page.waitForFunction(()=>{
    const d=document.querySelector('[role="dialog"]');
    return [...(d?.querySelectorAll("div")??[])].some(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)
      && !!el.querySelector("article") && el.scrollHeight>el.clientHeight+1);
  });
  await paint();
  fit.narrow=await snapshot();
  fit.narrowNamedRegionCount=await namedViewport.count();
  await page.keyboard.press("Tab");
  fit.narrowForward=await snapshot();
  await page.setViewportSize({width:1140,height:870});
  await page.waitForFunction(()=>{
    const d=document.querySelector('[role="dialog"]');
    return [...(d?.querySelectorAll("div")??[])].some(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)
      && !!el.querySelector("article") && el.scrollHeight<=el.clientHeight+1);
  });
  await paint();
  fit.wide=await snapshot();
  fit.wideNamedRegionCount=await namedViewport.count();
  await page.keyboard.press("Tab");
  fit.afterResizeTabOnClose=await close.evaluate(el=>el===document.activeElement);
  fit.afterResizeEscReturnsFocus=await escapeReturnsFocus();

  await setup(0);
  const empty={text:await dialog.getByText("暂无数据",{exact:true}).isVisible(),namedRegionCount:await namedViewport.count(),
    actualCloseFocused:await close.evaluate(el=>el===document.activeElement),restored:await escapeReturnsFocus()};
  const cases={
    longListActuallyOverflows:long.initial.overflow && long.initial.top===0,
    scrollingViewportHasNameAndTabStop:long.initialNamedRegionCount===1 && long.initial.explicitTabIndex==="0" && long.initial.accessibleName===label,
    trustedKeysScrollToFinalRow:long.forward.focusWithinViewport && long.pageDown.top>0 && long.end.top>long.pageDown.top && long.end.endRowVisible,
    tabsCycleInsideDialog:long.forward.focusWithinViewport && long.backOnClose && long.forwardAgain.focusWithinViewport,
    escapeReturnsFocus:long.restored&&mouseRestored,
    mouseScrollingPreserved:mouse.top>0&&mouse.endRowVisible,
    fittingListAddsNoTabStop:!fit.initial.overflow&&fit.initialNamedRegionCount===0&&fit.initial.explicitTabIndex===null&&fit.closeRemainsOnlyTabStop,
    resizeOnlyAddsTabStopOnOverflow:fit.narrow.overflow&&fit.narrowNamedRegionCount===1&&fit.narrowForward.focusWithinViewport
      && !fit.wide.overflow&&fit.wideNamedRegionCount===0&&fit.wide.explicitTabIndex===null,
    focusRemainsNavigableAfterViewportStopsScrolling:fit.afterResizeTabOnClose&&fit.afterResizeEscReturnsFocus,
    emptyKeepsCloseAndHasNoTabStop:empty.text&&empty.namedRegionCount===0&&empty.actualCloseFocused&&empty.restored,
  };
  return {passed:Object.values(cases).every(Boolean),cases,long,mouse,fit,empty,boundary:"Ordinary overview and true Chromium key events, JSON fake usage aggregates only; blocked real API/history/provider traffic. No changes to defaults in other scroll surfaces."};
}
