// Local synthetic product demo. Exercise actual scrollable range editor at short viewport heights.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const results = [];
  const hit = control => control.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  });
  for (const [locale, language] of [["zh-CN", "简体中文"], ["ru-RU", "Русский"]]) {
    await page.setViewportSize({ width: 1100, height: 1100 });
    url.search = "?locale=zh-CN"; url.hash = "/settings";
    await page.goto(url.href); await page.reload();
    await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
    if (locale !== "zh-CN") {
      await page.getByRole("button", { name: "界面语言", exact: true }).click();
      await page.getByRole("option", { name: language, exact: true }).click();
    }
    await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
    await page.evaluate(() => {
      const original = window.fetch;
      window.shortRangeRequests = [];
      window.fetch = (input, init) => {
        const url = new URL(String(input), location.href);
        if (url.pathname.endsWith("/api/overview")) window.shortRangeRequests.push(url.searchParams.toString());
        return original(input, init);
      };
      location.hash = "/";
    });
    for (const [width, height] of [[390, 300], [550, 320], [820, 558]]) {
      await page.setViewportSize({ width, height });
      const select = page.locator("select:visible");
      const dialog = page.getByRole("dialog"), fields = dialog.locator('input[type="text"]');
      const cancel = dialog.getByRole("button").nth(-2), apply = dialog.getByRole("button").last();
      await select.selectOption("custom");
      await dialog.waitFor();
      await fields.nth(0).fill("invalid");
      await fields.nth(1).fill("invalid");
      const expectedShort = height < 400;
      // Wait for the floating layer to settle after changing validation content.
      await page.waitForTimeout(180);
      const geometry = await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, scrollable: el.scrollHeight > el.clientHeight &&
            ["auto", "scroll"].includes(getComputedStyle(el).overflowY) };
      });
      if (geometry.top < 0 || geometry.bottom > height || (expectedShort && !geometry.scrollable)) {
        throw new Error(locale + " short range panel is outside viewport: " + JSON.stringify({ width, height, ...geometry }));
      }
      if (!await apply.isDisabled()) throw new Error("Invalid times became applicable");
      await cancel.scrollIntoViewIfNeeded();
      if (!await hit(cancel)) throw new Error(locale + " " + width + "x" + height + ": Cancel is not reachable even after scrolling");
      await cancel.click();
      await dialog.waitFor({ state: "hidden" });

      await select.selectOption("custom");
      await fields.nth(0).fill("2026-08-23 09:00");
      await fields.nth(1).fill("2026-08-23 10:00");
      await apply.scrollIntoViewIfNeeded();
      if (!await hit(apply) || !await apply.isEnabled()) throw new Error("Valid Apply cannot be reached");
      const before = await page.evaluate(() => window.shortRangeRequests.length);
      await apply.click(); await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(before => window.shortRangeRequests.slice(before).some(text => {
        const p = new URLSearchParams(text);
        return Number(p.get("start_ms")) === new Date(2026, 7, 23, 9).getTime() &&
          Number(p.get("end_ms")) === new Date(2026, 7, 23, 10).getTime();
      }), before);
      results.push({ locale, width, height, ...geometry, cancelReachable: true, validApplySent: true });
    }
  }
  return { passed: true, results };
}
