// Real production chart pixels and hover text; only the overview response is synthetic.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  await page.setViewportSize({ width: 1100, height: 1000 });
  const cdp = await page.context().newCDPSession(page);
  const stamp = Date.UTC(2026, 11, 8, 0); // Tuesday, December 8 UTC; Monday evening in Los Angeles.
  const results = [];
  try {
    for (const [locale, label, zone] of [
      ["pt-BR", "Português (Brasil)", "America/Los_Angeles"],
      ["ru-RU", "Русский", "Asia/Kathmandu"],
      ["zh-CN", "简体中文", "America/Los_Angeles"],
      ["en-US", "English", "Asia/Kathmandu"],
    ]) {
      await cdp.send("Emulation.setTimezoneOverride", { timezoneId: zone });
      url.search = "?locale=zh-CN"; url.hash = "/settings";
      await page.goto(url.href); await page.reload();
      if (locale !== "zh-CN") {
        await page.getByRole("button", { name: "界面语言", exact: true }).click();
        await page.getByRole("option", { name: label, exact: true }).click();
      }
      await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
      await page.evaluate(stamp => {
        window.bucketFixtureMode = "day";
        window.bucketPaint = [];
        const fill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
          if (this.canvas.closest('[_echarts_instance_]')?.getBoundingClientRect().height > 140) window.bucketPaint.push(String(text));
          return fill.call(this, text, ...args);
        };
        const old = window.fetch;
        window.fetch = async (input, init) => {
          const response = await old(input, init);
          if (!String(input).includes("/api/overview") || !response.ok) return response;
          const data = await response.json();
          data.token_usage_granularity = window.bucketFixtureMode;
          data.token_usage_series = [{ bucket_start_ms: stamp, input_tokens: 20, output_tokens: 15, cache_read_tokens: 2, cache_write_tokens: 1 }];
          window.bucketFixtureRead = window.bucketFixtureMode;
          return Response.json(data);
        };
        location.hash = "/";
      }, stamp);
      const chart = page.locator('div[_echarts_instance_]').first();
      for (const mode of ["day", "hour"]) {
        if (mode === "hour") {
          await page.evaluate(() => { window.bucketFixtureMode = "hour"; window.bucketPaint = []; });
          // An actual range selection requests the second synthetic snapshot.
          await page.locator('button[aria-haspopup="dialog"][aria-pressed]').locator("..").getByRole("button").nth(1).click();
        }
        await page.waitForFunction(mode => window.bucketFixtureRead === mode, mode);
        await chart.locator("canvas").first().waitFor();
        await chart.scrollIntoViewIfNeeded();
        const box = await chart.boundingBox();
        await page.mouse.move(box.x - 4, box.y - 4);
        for (let i = 0; i < 3; i++) {
          await page.mouse.move(box.x + box.width / 2 + i, box.y + box.height / 2);
          await page.waitForTimeout(90);
        }
        const measurement = await chart.evaluate((el, { stamp, locale, mode }) => {
          const date = new Date(stamp);
          const formatted = new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", ...(mode === "day" ? { timeZone: "UTC" } : {}) }).format(date);
          const pad = value => String(value).padStart(2, "0");
          const expected = mode === "day" ? formatted : formatted + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
          const tooltip = [...el.querySelectorAll("div")].find(div => div.firstChild?.nodeType === Node.TEXT_NODE && div.innerHTML.includes("<br>") && div.innerText.includes("38"));
          return { expected, shown: tooltip?.firstChild?.nodeValue, axis: mode === "day" ? window.bucketPaint.includes(expected) : null };
        }, { stamp, locale, mode });
        if (measurement.shown !== measurement.expected || measurement.axis === false)
          throw new Error(JSON.stringify({ locale, zone, mode, ...measurement }));
        results.push({ locale, zone, mode, ...measurement });
      }
    }
    // The final English hourly chart remains mounted while the system timezone changes.
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
    const live = page.locator('div[_echarts_instance_]').first();
    const box = await live.boundingBox();
    await page.mouse.move(box.x - 5, box.y - 5);
    for (let i = 0; i < 3; i++) {
      await page.mouse.move(box.x + box.width / 2 + i, box.y + box.height / 2);
      await page.waitForTimeout(90);
    }
    const title = await live.evaluate(el => [...el.querySelectorAll("div")].find(div =>
      div.firstChild?.nodeType === Node.TEXT_NODE && div.innerHTML.includes("<br>") && div.innerText.includes("38")
    )?.firstChild?.nodeValue);
    if (title !== "12/7 16:00") throw new Error("The timezone changed while the chart was open: " + title);
    results.push({ locale: "en-US", liveZone: "America/Los_Angeles", shown: title });
  } finally { await cdp.detach(); }
  return { passed: true, results };
}
