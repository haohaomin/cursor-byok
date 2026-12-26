// Real UI custom range validation and exact query after correcting the dates.
async page => {
  const url=new URL(page.url());
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||!url.pathname.endsWith("/product-demo/demo/index.html"))throw new Error("Open local product demo first");
  const check=(ok,reason)=>{if(!ok)throw new Error(reason);};
  const results=[];
  for(const [width,height] of [[1100,900],[820,558]]){
    await page.setViewportSize({width,height});url.search="?locale=zh-CN";url.hash="/";await page.goto(url.href);await page.reload();
    await page.evaluate(()=>{window.fallbackDateQueries=[];const original=window.fetch;window.fetch=(input,init)=>{const u=new URL(String(input),location.href);if(u.pathname.endsWith("/api/overview")&&u.searchParams.has("start_ms")&&!u.searchParams.has("bucket_ms"))window.fallbackDateQueries.push([Number(u.searchParams.get("start_ms")),Number(u.searchParams.get("end_ms"))]);return original(input,init);};});
    const trigger=width===1100?page.getByRole("button",{name:"自定义",exact:true}):page.getByRole("combobox",{name:"概览时间范围",exact:true});
    if(width===1100)await trigger.click();else await trigger.selectOption("custom");
    const dialog=page.getByRole("dialog",{name:"自定义概览筛选",exact:true}),fields=dialog.locator('input[type="text"]'),apply=dialog.getByRole("button",{name:"应用",exact:true});
    const invalid=async(index,value)=>{
      await fields.nth(index).fill(value);
      const aria=await fields.nth(index).getAttribute("aria-invalid");
      check(aria==="true"&&!await apply.isEnabled(),`${width}px ${value} accepted as a real calendar date (aria-invalid=${aria})`);
      const message=await fields.nth(index).evaluate(el=>document.getElementById(el.getAttribute("aria-describedby"))?.textContent);
      check(message==="请输入有效的日期或时间","Wrong error message for an impossible calendar date: "+message);
    };
    await fields.nth(1).fill("2026-03-03 12:00 GMT");
    const invalidStarts=["2026-02-30 10:00 GMT","2026-02-30 10:00 UTC","2026/02/30 10:00 GMT","Feb 30, 2026 10:00 GMT","2026-02-30Z"];
    for(const value of invalidStarts)await invalid(0,value);
    await fields.nth(0).fill("2026-02-28 10:00 GMT");
    const invalidEnds=["Tue, 30 Feb 2026 10:00:00 GMT","02/30/2026 10:00 GMT","2026.02.30 10:00 UTC"];
    for(const value of invalidEnds)await invalid(1,value);
    await page.waitForTimeout(200);
    check(!await page.evaluate(()=>window.fallbackDateQueries.some(([s,e])=>s===Date.UTC(2026,2,2,10)||e===Date.UTC(2026,2,2,10))),"Invalid February 30 was sent as a March query while editing");
    const start=width===1100?"2024-02-29 10:00 GMT":"Thu, 29 Feb 2024 10:00:00 GMT";
    const end=width===1100?"2024/02/29 12:00 UTC":"2024-02-29T12:00:00Z";
    await fields.nth(0).fill(start);await fields.nth(1).fill(end);
    check(await apply.isEnabled()&&!await fields.nth(0).getAttribute("aria-invalid")&&!await fields.nth(1).getAttribute("aria-invalid"),"Valid leap-day/timezone range was rejected");
    await apply.click();await dialog.waitFor({state:"hidden"});
    await page.waitForFunction(()=>window.fallbackDateQueries.some(([s,e])=>s===Date.UTC(2024,1,29,10)&&e===Date.UTC(2024,1,29,12)));
    results.push({width,height,invalidStarts:invalidStarts.length,invalidEnds:invalidEnds.length,validExactQuery:true,invalidQuery:false});
  }
  return {passed:true,results};
}
