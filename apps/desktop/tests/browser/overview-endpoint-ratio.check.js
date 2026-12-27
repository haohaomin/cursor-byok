async (page) => {
  const origin = new URL(page.url()).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Use isolated loopback fixture only");
  const check = (ok, why, details) => {
    if (!ok) throw Error(why + (details === undefined ? "" : ": " + JSON.stringify(details)));
  };
  const transport = [], popups = [], downloads = [];
  page.on("popup", popup => { popups.push("unexpected"); void popup.close(); });
  page.on("download", download => { downloads.push("unexpected"); void download.cancel(); });
  await page.route("**/*", route => {
    const url = new URL(route.request().url()), method = route.request().method();
    if (!["data:", "blob:"].includes(url.protocol) && (url.origin !== origin ||
      !["GET", "HEAD"].includes(method) || url.pathname.startsWith("/__byok-api__/api/"))) {
      transport.push([method, url.origin, url.pathname]);
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  // Fresh synthetic documents only. Keep the fixture's real i18n initialization,
  // substituting its hardcoded zh-CN seed with the requested initial locale.
  // No Settings route, user-account setting, or management write is involved.
  await page.addInitScript(() => {
    const locale = new URL(location.href).searchParams.get("rateLocale");
    const originalSet = Storage.prototype.setItem;
    if (locale === "zh-CN" || locale === "pt-BR") {
      originalSet.call(localStorage, "cursor-byok.locale", locale);
      Storage.prototype.setItem = function(key, value) {
        return originalSet.call(this, key, key === "cursor-byok.locale" && this === localStorage ? locale : value);
      };
    }
    const early = window.rateEarlyDenied = [];
    const guard = implementation => function(input, init) {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.origin !== location.origin || method !== "GET") {
        early.push([method, url.origin, url.pathname]);
        return Promise.resolve(Response.json({message:"GET-only fixture blocked operation"}, {status:403}));
      }
      return implementation.call(window, input, init);
    };
    // Wrap assignments by installDemoApi and the fixture itself, without
    // altering any permitted GET or recursively calling the latest wrapper.
    let installed = guard(window.fetch.bind(window));
    Object.defineProperty(window, "fetch", {
      configurable: true, enumerable: true, get: () => installed,
      set: value => { installed = guard(value); }
    });
  });
  await page.clock.setFixedTime(new Date("2026-12-18T00:00:00.000Z"));
  await page.setViewportSize({width:1100, height:900});
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const dictionary = {
    "zh-CN":{
      region:"调用统计", hourly:"近1小时", cacheButton:"按模型查看：缓存命中率",
      callsButton:"按模型查看：LLM 调用", info:"查看说明", noData:"暂无数据",
      current:"当前：", reuse:(x)=>`默认 ${x} / 计入创建 ${x}`,
      successRate:"成功占比：", successCount:"成功调用：", failureCount:"异常调用：",
      cache:"缓存命中率", fresh:"非缓存输入", read:"缓存读取", write:"缓存写入",
      gaugeName:(x)=>`缓存命中率 ${x}`, dialog:"缓存命中率 · 按模型统计", close:"关闭"
    },
    "pt-BR":{
      region:"Estatísticas de chamadas", hourly:"Última hora",
      cacheButton:"Ver por modelo: Taxa de acerto de cache", callsButton:"Ver por modelo: Chamadas LLM",
      info:"Ver instruções", noData:"Nenhum dado disponível",
      current:"Atual: ", reuse:(x)=>`Padrão ${x} / inclui criação ${x}`,
      successRate:"Taxa de sucesso: ", successCount:"Chamadas com sucesso: ", failureCount:"Chamadas com falha: ",
      cache:"Taxa de acerto de cache", fresh:"Entrada sem cache", read:"Leitura de cache", write:"Gravação em cache",
      gaugeName:(x)=>`Taxa de acerto de cache ${x}`, dialog:"Taxa de acerto de cache · Por modelo", close:"Fechar"
    }
  };
  const modes = [
    {name:"near-zero",fresh:2560000,read:128,success:1,calls:20001,bound:"low"},
    {name:"near-full",fresh:1,read:20000,success:20000,calls:20001,bound:"high"},
    {name:"exact-zero",fresh:4000,read:0,success:0,calls:4,ordinary:"0.00%"},
    {name:"exact-full",fresh:0,read:4000,success:4,calls:4,ordinary:"100.00%"},
    {name:"no-samples",fresh:0,read:0,success:0,calls:0,empty:true},
    {name:"ordinary-quarter",fresh:3000,read:1000,success:1,calls:4,ordinary:"25.00%"}
  ];
  const cases = [
    ...modes.map(mode=>({locale:"zh-CN",mode})),
    ...modes.slice(0,2).map(mode=>({locale:"pt-BR",mode}))
  ];
  const samples = [];
  for (const {locale,mode} of cases) {
    const l = dictionary[locale];
    const url = new URL("/__byok-api__/tests/browser/overview.html", origin);
    url.searchParams.set("rateLocale",locale);
    url.searchParams.set("endpointRate",mode.name);
    url.hash = "/";
    await page.goto(url.href,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => Boolean(window.overviewFixture));
    await page.waitForFunction(expected => document.documentElement.lang === expected, locale);
    // Use the real localized calls detail control; region label is not relied
    // upon for pt-BR in case its translated caption changes.
    const callsButton = page.getByRole("button",{name:l.callsButton,exact:true});
    await callsButton.getByText("9",{exact:true}).waitFor({state:"visible"});
    await page.waitForFunction(async () => {
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      return !appStore.getSnapshot().busy;
    });
    await frames();
    await callsButton.getByText("9",{exact:true}).waitFor({state:"visible"});
    await page.evaluate(mode => {
      if ("__TAURI_INTERNALS__" in window || !window.overviewFixture)
        throw Error("Use only the actual synthetic Web fixture");
      const prior = window.fetch;
      const audit = window.endpointRateAudit = {receipts:[],blocked:[]};
      const metrics = {
        llm_calls:mode.calls, successful_calls:mode.success, failed_calls:mode.calls-mode.success,
        prompt_tokens:mode.fresh+mode.read, input_tokens:mode.fresh,
        cache_read_tokens:mode.read,cache_write_tokens:0,output_tokens:0,
        token_usage:mode.fresh+mode.read
      };
      const row = {
        model_hash:"mock-gpt",model_id:"synthetic-rate-id",display_name:"Synthetic ratio model",
        provider_type:"openai",provider_url:"https://fixture.invalid/v1",metrics
      };
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"){
          audit.blocked.push([method,u.pathname]);
          return Promise.resolve(Response.json({message:"GET-only fixture blocked operation"},{status:403}));
        }
        if(u.pathname!=="/__byok-api__/api/overview"||!u.searchParams.has("start_ms"))return prior(input,init);
        const start=Number(u.searchParams.get("start_ms")),end=Number(u.searchParams.get("end_ms"));
        const explicit=Number(u.searchParams.get("bucket_ms")),day=86400000,hour=3600000,minute=60000;
        if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end)
          throw Error("Unexpected overview range");
        let step=explicit>=minute?explicit:end-start<=hour?minute:end-start<=60*hour?hour:day;
        let first=0,last=0,count=0;
        do {
          first=Math.floor(start/step)*step;
          last=Math.floor((end-1)/step)*step;
          count=Math.max(1,(last-first)/step+1);
          if(count>1440)step*=2;
        }while(count>1440);
        const granularity=step<hour?"minute":step<day?"hour":"day";
        // Invent all measured use in a single minute inside the rolling hour,
        // also inside the corresponding last annual day. Conserved totals.
        const measuredAt=end-1;
        const measuredBucket=Math.floor(measuredAt/step)*step;
        const series=Array.from({length:count},(_,i)=>{
          const bucket=first+i*step, includes=bucket===measuredBucket;
          return {bucket_start_ms:bucket,input_tokens:includes?mode.fresh:0,
            cache_read_tokens:includes?mode.read:0,cache_write_tokens:0,output_tokens:0};
        });
        const response=Response.json({metrics,model_usage:[row],token_usage_granularity:granularity,token_usage_series:series});
        audit.receipts.push({query:u.search,kind:explicit===day?"annual":"range",metrics,seriesCount:series.length,response});
        return Promise.resolve(response);
      };
    },mode);
    await page.getByRole("button",{name:l.hourly,exact:true}).click();
    await page.waitForFunction(() => {
      const a=window.endpointRateAudit;
      return a?.receipts.some(x=>x.kind==="range"&&x.response.bodyUsed);
    });
    const totalFmt=new Intl.NumberFormat(locale).format(mode.calls);
    await page.waitForFunction(({label,value}) => {
      const b=[...document.querySelectorAll("button[aria-label]")].find(e=>e.getAttribute("aria-label")===label);
      return Boolean(b?.querySelector("[title]")?.getAttribute("title")===value);
    },{label:l.callsButton,value:totalFmt});
    await frames();
    const cacheButton=page.getByRole("button",{name:l.cacheButton,exact:true});
    const gauge=cacheButton.locator('[role="img"]');
    await gauge.waitFor({state:"visible"});
    const gaugeRead=await gauge.evaluate(el=>({visible:el.innerText.trim(),declaredName:el.getAttribute("aria-label")}));
    check(gaugeRead.visible.length>0&&gaugeRead.declaredName,"Gauge lacks readable actual text/name");
    async function help(owner,prefix) {
      const button=owner.locator("..").getByRole("button",{name:l.info,exact:true});
      await button.focus();
      const tip=page.getByRole("tooltip");
      await tip.waitFor({state:"visible"});
      const text=await tip.textContent();
      const description=await button.evaluate(el=>{
        const ids=String(el.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
        return ids.map(id=>document.getElementById(id)?.textContent??"").join("\n");
      });
      check(text&&description&&text.includes(prefix)&&description.includes(prefix),"Actual help/description missing "+prefix);
      const line=value=>String(value).split("\n").map(x=>x.trim()).find(x=>x.startsWith(prefix.trimEnd()))??"";
      const read={visual:line(text),description:line(description),text,described:description};
      await page.keyboard.press("Escape");
      await tip.waitFor({state:"hidden"});
      return read;
    }
    const cacheHint=await help(cacheButton,l.current);
    const callsHint=await help(callsButton,l.successRate);
    const fmt=n=>new Intl.NumberFormat(locale).format(n);
    for(const [prefix,value] of [[l.successCount,mode.success],[l.failureCount,mode.calls-mode.success]]){
      const line=callsHint.text.split("\n").find(s=>s.startsWith(prefix.trimEnd()));
      check(line&&line.includes(fmt(value)), "Actual count evidence missing or inconsistent",{prefix,value,line});
    }
    await cacheButton.click();
    const dialog=page.getByRole("dialog",{name:l.dialog,exact:true});
    await dialog.waitFor({state:"visible"});
    const row=dialog.getByRole("article",{name:"Synthetic ratio model",exact:true});
    await row.waitFor({state:"visible"});
    const fields=await row.locator("dl > div").evaluateAll(nodes=>Object.fromEntries(nodes.map(node=>[
      node.querySelector("dt")?.textContent?.trim(),node.querySelector("dd")?.textContent?.trim()
    ])));
    check(fields[l.fresh]===fmt(mode.fresh)&&fields[l.read]===fmt(mode.read)&&fields[l.write]===fmt(0),
      "Actual per-model source counts differ from synthetic legal metrics",fields);
    const modelRate=fields[l.cache];
    check(typeof modelRate==="string"&&modelRate.length>0,"Missing actual per-model cache rate");
    await dialog.getByRole("button",{name:l.close,exact:true}).click();
    await dialog.waitFor({state:"hidden"});
    const observed=await page.evaluate(()=>{
      const a=window.endpointRateAudit;
      return {blocked:a.blocked,earlyDenied:window.rateEarlyDenied,receipts:a.receipts.map(x=>({
        query:x.query,kind:x.kind,metrics:x.metrics,seriesCount:x.seriesCount,consumed:x.response.bodyUsed
      }))};
    });
    check(!observed.blocked.length&&!observed.earlyDenied.length,"Unexpected nonGET/external fixture request",observed);
    const rangeReads=observed.receipts.filter(x=>x.kind==="range");
    check(rangeReads.length===1&&rangeReads[0].consumed&&rangeReads[0].metrics.llm_calls===mode.calls,
      "Did not consume exactly the one intended legal main query",observed);
    check(observed.receipts.every(x=>x.metrics.input_tokens+x.metrics.cache_read_tokens+
      x.metrics.cache_write_tokens===x.metrics.prompt_tokens&&x.metrics.prompt_tokens+x.metrics.output_tokens===x.metrics.token_usage),
      "Invented metrics do not conserve the backend's ordinary counts");
    const percentFormat=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
    const expected=mode.empty?l.noData:mode.bound==="low"?`<${percentFormat.format(0.01)}%`:
      mode.bound==="high"?`>${percentFormat.format(99.99)}%`:mode.ordinary;
    const values={
      gauge:gaugeRead.visible,
      gaugeName:gaugeRead.declaredName,
      cacheHint:cacheHint.visual, cacheDescription:cacheHint.description,
      reuse:cacheHint.text.split("\n").map(x=>x.trim()).includes(l.reuse(expected)),
      successHint:callsHint.visual, successDescription:callsHint.description, modelRate
    };
    const expectedValues={gauge:expected,gaugeName:l.gaugeName(expected),cacheHint:l.current+expected,
      cacheDescription:l.current+expected,reuse:true,successHint:l.successRate+expected,
      successDescription:l.successRate+expected,modelRate:expected};
    const pass=Object.keys(expectedValues).every(key=>values[key]===expectedValues[key]);
    const falseEndpoint=Boolean(mode.bound&&[values.gauge,values.modelRate].some(x=>
      mode.bound==="low"?x==="0.00%":x==="100.00%"));
    const sample={locale,mode:mode.name,passed:pass,falseEndpoint,expected,values,expectedValues,
      source:{cacheRate:mode.read+mode.fresh?100*mode.read/(mode.read+mode.fresh):null,
        successRate:mode.calls?100*mode.success/mode.calls:null,counts:fields},observed};
    samples.push(sample);
    console.log("OVERVIEW_ENDPOINT_RATE_CASE",JSON.stringify(sample));
  }
  check(!transport.length&&!popups.length&&!downloads.length,"Real transport or unexpected UI side effect",
    {transport,popups,downloads});
  return {passed:samples.every(x=>x.passed),qualifiedRed:samples.filter(x=>x.falseEndpoint).map(x=>x.locale+":"+x.mode),
    samples,transport,popups,downloads,scope:"Actual gauge, help and per-model ratio labels from legal synthesized GET data; no formula or requests changed"};
}
