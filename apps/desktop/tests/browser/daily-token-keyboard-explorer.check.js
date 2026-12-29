// Use the actual product demo with controlled overview data and Chromium's accessibility tree.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const copies = {
    "zh-CN": ["简体中文", "Token 消耗", "Token 用量：{tokens}", "输入（非缓存）", "缓存输入", "缓存写入", "模型输出"],
    "en-US": ["English", "Token usage", "Token usage: {tokens}", "Input (non-cached)", "Cached input", "Cache write", "Model output"],
    "pt-BR": ["Português (Brasil)", "Uso de tokens", "Uso de tokens: {tokens}", "Entrada (não em cache)", "Entrada em cache", "Gravação em cache", "Saída do modelo"],
    "ru-RU": ["Русский", "Использование токенов", "Использование токенов: {tokens}", "Ввод (без кэша)", "Кэшированный ввод", "Запись в кэш", "Вывод модели"],
  };
  const configs = [
    ["zh-CN", 1100, 900, "America/Los_Angeles", "day"],
    ["en-US", 820, 558, "Asia/Kathmandu", "hour"],
    ["pt-BR", 550, 520, "America/Los_Angeles", "minute"],
    ["ru-RU", 390, 558, "Asia/Kathmandu", "day"],
  ];
  const cdp = await page.context().newCDPSession(page);
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const chart = page.locator('div[_echarts_instance_]').first();
  const results = [];
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    for (const [locale, width, height, zone, granularity] of configs) {
      const copy = copies[locale];
      const description = `${locale} ${width}x${height} ${granularity}`;
      const step = { day: 86400000, hour: 3600000, minute: 60000 }[granularity];
      const start = Date.UTC(2026, 11, 8, 0, 0);
      const rows = [[0,0,0,0], [11,22,33,44], [12345,67890,123456,234567]].map((counts, i) => ({
        bucket_start_ms: start + i * step, input_tokens: counts[0], cache_read_tokens: counts[1], cache_write_tokens: counts[2], output_tokens: counts[3],
      }));
      await page.setViewportSize({ width, height });
      await cdp.send("Emulation.setTimezoneOverride", { timezoneId: zone });
      url.search = "?locale=zh-CN"; url.hash = "/settings";
      await page.goto(url.href); await page.reload();
      if (locale !== "zh-CN") {
        await page.getByRole("button", { name: "界面语言", exact: true }).click();
        await page.getByRole("option", { name: copy[0], exact: true }).click();
      }
      await page.evaluate(({ rows, granularity }) => {
        window.dailyRows = rows; window.dailyGranularity = granularity; window.dailyRequests = 0; window.dailyPaints = 0;
        const fill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(text,...args) {
          if (this.canvas.closest('[_echarts_instance_]')?.getBoundingClientRect().height > 140) window.dailyPaints++;
          return fill.call(this, text, ...args);
        };
        const original = window.fetch;
        window.fetch = async (input, init) => {
          const response = await original(input, init);
          const request = new URL(String(input), location.href);
          if (!request.pathname.endsWith("/api/overview") || !request.searchParams.has("start_ms") || request.searchParams.has("bucket_ms") || !response.ok)
            return response;
          window.dailyRequests++;
          const data = await response.json();
          data.token_usage_series = window.dailyRows;
          data.token_usage_granularity = window.dailyGranularity;
          return Response.json(data);
        };
        location.hash = "/";
      }, { rows, granularity });
      await chart.locator("canvas").first().waitFor();
      const slider = page.getByRole("slider", { name: copy[1], exact: true });
      check(await slider.count() === 1, description + ": no distinct keyboard stop for the day/hour/minute usage chart");
      await slider.waitFor();
      check(await slider.getAttribute("max") === "2" && await slider.inputValue() === "2", "Incorrect initial latest bucket");
      const id = await slider.getAttribute("id");
      const focused = () => slider.evaluate(el => el === document.activeElement);
      const label = i => page.evaluate(({ row, copy, granularity, locale }) => {
        const value = new Date(row.bucket_start_ms);
        const date = new Intl.DateTimeFormat(locale, { month:"numeric", day:"numeric", ...(granularity === "day" ? { timeZone:"UTC" } : {}) }).format(value);
        const pad=n=>String(n).padStart(2,"0");
        const time=granularity==="day" ? date+" UTC" : date+" "+pad(value.getHours())+":"+pad(value.getMinutes());
        const format = new Intl.NumberFormat(locale);
        const counts=[row.input_tokens, row.cache_read_tokens, row.cache_write_tokens, row.output_tokens];
        const lines = [time, copy[2].replace("{tokens}", format.format(counts.reduce((a,b)=>a+b,0))), ...counts.map((n,j)=>`${copy[3+j]}：${format.format(n)}`)];
        return lines;
      }, { row: rows[i], copy, granularity, locale });
      const read = async (i, expectFocus = true) => {
        const lines = await label(i), expected = lines.join(" · ");
        check(await slider.inputValue() === String(i), description + ": incorrect bucket index " + i);
        check(await slider.getAttribute("aria-valuetext") === expected, "Wrong exact bucket counts/date: " + await slider.getAttribute("aria-valuetext"));
        const display=await slider.evaluate(el=>{
          const r=document.getElementById(el.getAttribute("aria-describedby").split(/\s+/)[0]);
          return r && {text:r.innerText, width:r.clientWidth, scrollWidth:r.scrollWidth, rect:r.getBoundingClientRect().toJSON()};
        });
        check(display?.text===expected && display.width>0 && display.scrollWidth<=display.width+1, "Visual bucket readout is clipped or differs from accessibility");
        const ax=await cdp.send("Accessibility.getFullAXTree");
        const node=ax.nodes.find(n=>!n.ignored&&n.role?.value==="slider"&&n.name?.value===copy[1]);
        const additionalDescription = await slider.evaluate(el => {
          const ids = el.getAttribute("aria-describedby").split(/\s+/);
          return ids.length === 2 ? document.getElementById(ids[1])?.innerText : null;
        });
        check(additionalDescription && node && node.description?.value === `${expected} ${additionalDescription}`, "Real accessibility tree lacks the exact bucket and average descriptions");
        check(!expectFocus || (node.properties?.some(p=>p.name==="focused"&&p.value?.value===true) && await focused()),"Keyboard lost slider focus");
        return expected;
      };
      const latest=await read(2,false);
      // Navigate using real Tab, not programmatically focusing the control.
      await page.evaluate(()=>document.activeElement?.blur());
      for(let n=0;n<50&&!await focused();n++) await page.keyboard.press("Tab");
      check(await focused(),"The daily chart explorer was not reachable using Tab");
      const visible = await slider.boundingBox(), canvasBox = await chart.boundingBox();
      check(visible && visible.y >= -1 && visible.y + visible.height <= height + 1, "Focused range is outside the viewport");
      check(canvasBox && canvasBox.height === 200 && canvasBox.width > 0, "The new readout squeezed the existing chart");
      check(await slider.evaluate(el=>el.matches(":focus-visible")&&getComputedStyle(el).outlineStyle!=="none"),"Keyboard focus not visible");
      await page.waitForTimeout(250);
      const stable=await page.evaluate(()=>({requests:window.dailyRequests, paints:window.dailyPaints}));
      await page.keyboard.press("Home"); const first=await read(0);
      await page.keyboard.press("ArrowRight"); const middle=await read(1);
      await page.keyboard.press("End"); await read(2);
      await page.keyboard.press("ArrowLeft"); await read(1);
      const after=await page.evaluate(()=>({requests:window.dailyRequests, paints:window.dailyPaints}));
      check(after.requests === stable.requests,"Keyboard reading made an overview request");
      check(after.paints === stable.paints,"Keyboard reading redrew the chart");
      await page.keyboard.press("Tab"); check(!await focused(),"Tab was trapped in the chart");
      await page.keyboard.press("Shift+Tab"); check(await focused(),"Shift+Tab could not return to the chart");
      // Ordinary pointer tooltip remains available with the same time and all 5 values.
      await chart.scrollIntoViewIfNeeded();
      const box=await chart.boundingBox();
      await page.mouse.move(box.x-8,box.y-8); await page.waitForTimeout(120);
      for(let i=0;i<3;i++){await page.mouse.move(box.x+box.width/2+i,box.y+box.height*.65);await page.waitForTimeout(170);}
      const hover=await chart.evaluate(el=>[...el.querySelectorAll("div")].find(d=>d.firstChild?.nodeType===Node.TEXT_NODE&&d.innerHTML.includes("<br>")&&getComputedStyle(d).visibility!=="hidden"&&Number(getComputedStyle(d).opacity)>0)?.innerText);
      const same=await label(1);same[0]=same[0].replace(/ UTC$/,"");
      check(hover===same.join("\n"),description+": pointer tooltip differs: "+hover);
      results.push({description,latest,first,middle,hover,keyboardPaints:after.paints-stable.paints,keyboardRequests:after.requests-stable.requests});
    }
    // A real refresh first swaps to a single bucket, then an empty series.
    const [locale]=configs.at(-1);
    const slider=page.getByRole("slider",{name:copies[locale][1],exact:true});
    const refresh=page.getByRole("button",{name:"Обновить",exact:true});
    await page.evaluate(()=>{window.dailyRows=window.dailyRows.slice(0,1);});
    await refresh.click(); await slider.waitFor();
    await page.waitForFunction(label=>[...document.querySelectorAll('input[type="range"]')].some(el=>
      el.max==="0" && [...el.labels].some(node=>node.textContent===label)),copies[locale][1]);
    check(await slider.inputValue()==="0" && await slider.getAttribute("aria-valuetext")===results.at(-1).first,"Single bucket is not readable");
    await page.evaluate(()=>{
      window.dailyGranularity="minute";
      window.dailyRows=Array.from({length:1440},(_,i)=>({bucket_start_ms:Date.UTC(2026,11,8)+i*60000,input_tokens:i,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
    });
    await refresh.click();
    await page.waitForFunction(label=>[...document.querySelectorAll('input[type="range"]')].some(el=>
      el.max==="1439" && [...el.labels].some(node=>node.textContent===label)),copies[locale][1]);
    check(await slider.inputValue()==="1439","Long minute range lost buckets");
    await slider.focus(); await page.keyboard.press("Home");
    for(let n=0;n<12;n++) await page.keyboard.press("ArrowRight");
    check(await slider.inputValue()==="12","Long minute range skipped buckets");
    await page.keyboard.press("End"); check(await slider.inputValue()==="1439","Last minute unreachable");
    await page.evaluate(()=>{window.dailyRows=[];});
    await refresh.click(); await slider.waitFor({state:"hidden"});
    await chart.locator("canvas").first().waitFor();
    results.push({singleBucket:true,longRangeBuckets:1440,emptySeries:true});
  } finally { await cdp.detach(); }
  return {passed:true,results};
}
