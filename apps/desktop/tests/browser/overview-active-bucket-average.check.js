// Exercise the actual product demo, with synthetic range data and real Chromium AX/canvas output.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const copies = {
    "zh-CN": ["简体中文", "Token 消耗", "平均", "非零用量时段的平均 Token 用量：{tokens}（{active}/{total} 个时段）", "没有非零用量时段（0/{total}；平均线为 0）", "刷新"],
    "en-US": ["English", "Token usage", "Average", "Average tokens per nonzero interval: {tokens} ({active}/{total} intervals)", "No nonzero-usage intervals (0/{total}; average line: 0)", "Refresh"],
    "pt-BR": ["Português (Brasil)", "Uso de tokens", "Média", "Média de tokens por intervalo com consumo não nulo: {tokens} ({active}/{total} intervalos)", "Nenhum intervalo com consumo não nulo (0/{total}; linha da média: 0)", "Atualizar"],
    "ru-RU": ["Русский", "Использование токенов", "Среднее", "Среднее число токенов по интервалам с ненулевым расходом: {tokens} ({active}/{total} интервалов)", "Нет интервалов с ненулевым расходом (0/{total}; линия среднего: 0)", "Обновить"],
  };
  // The first active bucket is entirely non-output. The values in the mixed, sparse,
  // fractional and all-zero rows exercise the intentional nonzero denominator.
  const scenes = [
    ["sparse", [0, 0, 90], "day", 90, 1],
    ["mixed", [0, 10, 80], "hour", 45, 2],
    ["fraction", [0, 1, 2], "minute", 1.5, 2],
    ["zero", [0, 0, 0], "day", 0, 0],
  ];
  const cdp = await page.context().newCDPSession(page);
  const check = (ok, msg) => { if (!ok) throw new Error(msg); };
  const results = [];
  const rowsFor = (totals, granularity) => totals.map((tokens, index) => ({
    bucket_start_ms: Date.UTC(2026, 11, 8) + index * ({ day: 86400000, hour: 3600000, minute: 60000 })[granularity],
    input_tokens: tokens, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0,
  }));
  const summaryFor = (locale, value, active, total) => {
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    return copies[locale][active ? 3 : 4]
      .replace("{tokens}", number.format(value)).replace("{active}", number.format(active)).replace("{total}", number.format(total));
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    for (const [locale, [language, sliderName, canvasLabel, , , refreshName]] of Object.entries(copies)) {
      for (const [name, totals, granularity, value, active] of scenes) {
        const label = `${locale} ${name} ${granularity}`;
        const expected = summaryFor(locale, value, active, totals.length);
        const width = locale === "ru-RU" ? 550 : 1100;
        await page.setViewportSize({ width, height: 900 });
        url.search = "?locale=zh-CN"; url.hash = "/settings";
        await page.goto(url.href); await page.reload();
        await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
        if (locale !== "zh-CN") {
          await page.getByRole("button", { name: "界面语言", exact: true }).click();
          await page.getByRole("option", { name: language, exact: true }).click();
        }
        await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
        await page.evaluate(({ rows, granularity, canvasLabel }) => {
          window.averageRows = rows; window.averageGranularity = granularity;
          window.averagePaints = []; window.averageRequests = 0;
          const fillText = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function(text, x, y, ...rest) {
            if (String(text) === canvasLabel && this.canvas.closest('[_echarts_instance_]')?.getBoundingClientRect().height === 200) {
              const point = this.getTransform().transformPoint(new DOMPoint(x, y));
              window.averagePaints.push({ x: point.x, y: point.y, width: this.canvas.width, height: this.canvas.height });
            }
            return fillText.call(this, text, x, y, ...rest);
          };
          const original = window.fetch;
          window.fetch = async (input, init) => {
            const response = await original(input, init);
            const request = new URL(String(input), location.href);
            if (!request.pathname.endsWith("/api/overview") || !request.searchParams.has("start_ms") || request.searchParams.has("bucket_ms") || !response.ok)
              return response;
            window.averageRequests++;
            const data = await response.json();
            data.token_usage_series = window.averageRows;
            data.token_usage_granularity = window.averageGranularity;
            return Response.json(data);
          };
          location.hash = "/";
        }, { rows: rowsFor(totals, granularity), granularity, canvasLabel });
        const chart = page.locator('div[_echarts_instance_]').first();
        const slider = page.getByRole("slider", { name: sliderName, exact: true });
        await slider.waitFor();
        check(await slider.getAttribute("max") === "2" && await slider.inputValue() === "2", label + ": wrong synthetic fixture");
        const description = async (text) => {
          const read = await slider.evaluate(el => {
            const ids = el.getAttribute("aria-describedby").split(/\s+/);
            const summary = document.getElementById(ids[1]);
            return { ids, bucket: document.getElementById(ids[0])?.innerText, summary: summary?.innerText,
              width: summary?.clientWidth, scrollWidth: summary?.scrollWidth, rect: summary?.getBoundingClientRect().toJSON(),
              value: el.getAttribute("aria-valuetext") };
          });
          check(read.ids.length === 2 && read.bucket === read.value && read.summary === text, label + ": wrong description " + JSON.stringify(read));
          check(read.width > 0 && read.scrollWidth <= read.width + 1 && read.rect.height > 0, label + ": clipped summary");
          const ax = await cdp.send("Accessibility.getFullAXTree");
          const node = ax.nodes.find(n => !n.ignored && n.role?.value === "slider" && n.name?.value === sliderName);
          check(node?.description?.value === `${read.value} ${text}`, label + ": actual AX mismatch " + node?.description?.value);
          return { read, focused: node.properties?.some(p => p.name === "focused" && p.value?.value === true) };
        };
        await chart.locator("canvas").first().waitFor(); await chart.scrollIntoViewIfNeeded();
        const box = await chart.boundingBox();
        check(box.height === 200, label + ": chart height changed");
        await page.mouse.move(box.x - 10, box.y - 10); await page.waitForTimeout(120);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForFunction(() => window.averagePaints.length > 0);
        const paint = await page.evaluate(() => window.averagePaints.at(-1));
        await page.mouse.move(box.x - 10, box.y - 10); await page.waitForTimeout(150);
        await page.evaluate(() => { window.averagePaints = []; document.activeElement?.blur(); });
        for (let i = 0; i < 50 && !await slider.evaluate(el => el === document.activeElement); i++) await page.keyboard.press("Tab");
        check(await slider.evaluate(el => el === document.activeElement), label + ": real Tab failed");
        const first = await description(expected);
        check(first.focused, label + ": AX slider is not focused");
        const requests = await page.evaluate(() => window.averageRequests);
        await page.keyboard.press("Home"); check(await slider.inputValue() === "0", label + ": Home failed"); await description(expected);
        await page.keyboard.press("End"); check(await slider.inputValue() === "2", label + ": End failed"); await description(expected);
        check(await page.evaluate(() => window.averageRequests) === requests, label + ": keyboard reading fetched again");
        check(await page.evaluate(() => window.averagePaints.length) === 0, label + ": keyboard reading repainted average");
        results.push({ locale, name, granularity, value, active, paint, summary: first.read.summary, keyboardExtraRequests: 0 });
        if (name === "zero") {
          // Same lengths but changed accepted bucket values must update the summary, then [] removes it.
          const refresh = page.getByRole("button", { name: refreshName, exact: true });
          await page.evaluate(rows => { window.averageRows = rows; }, rowsFor([0, 11, 24], granularity));
          await refresh.click();
          const next = summaryFor(locale, 17.5, 2, 3);
          await page.getByText(next, { exact: true }).waitFor(); await description(next);
          const summaryId = first.read.ids[1];
          await page.evaluate(() => { window.averageRows = []; }); await refresh.click();
          await slider.waitFor({ state: "hidden" });
          check(await page.evaluate(id => !document.getElementById(id), summaryId), label + ": empty series left stale average");
          results.push({ locale, refreshSameLength: true, emptySeries: true });
        }
      }
    }
  } finally { await cdp.detach(); }
  return { passed: true, results };
}
