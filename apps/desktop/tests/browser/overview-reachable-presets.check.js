// Test the real overview toolbar on a locally built product demo with synthetic usage.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const hit = (control) => control.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  const results = [];
  for (const [locale, language] of [["zh-CN", "简体中文"], ["en-US", "English"], ["pt-BR", "Português (Brasil)"], ["ru-RU", "Русский"]]) {
    // The public demo URL only seeds zh/en; use the actual settings control for every other language.
    await page.setViewportSize({ width: 1100, height: 1100 });
    url.search = "?locale=zh-CN"; url.hash = "/settings";
    await page.goto(url.href);
    await page.reload(); // A hash-only transition would retain the last selected language.
    await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
    if (locale !== "zh-CN") {
      await page.getByRole("button", { name: "界面语言", exact: true }).click();
      await page.getByRole("option", { name: language, exact: true }).click();
    }
    await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
    await page.evaluate(() => {
      const previous = window.fetch;
      window.compactRangeRequests = [];
      window.fetch = async (input, init) => {
        const text = String(input);
        if (text.includes("/api/overview?")) window.compactRangeRequests.push(new URL(text, location.href).searchParams.toString());
        return previous(input, init);
      };
      location.hash = "/";
    });
    const custom = page.locator('button[aria-haspopup="dialog"][aria-pressed]');
    await custom.waitFor();
    for (const width of [390, 550, 820, 1100]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const compact = page.locator("select:visible");
      if (width === 1100) {
        if (await compact.count() || !await custom.isVisible()) throw new Error("Wide preset toolbar changed");
        const buttons = custom.locator("..").getByRole("button");
        if (await buttons.count() !== 6) throw new Error("The five presets and custom action must remain");
        for (const b of await buttons.all()) if (!await hit(b)) throw new Error("Wide preset is clipped");
        await buttons.nth(3).click();
        if (await buttons.nth(3).getAttribute("aria-pressed") !== "true") throw new Error("Wide preset did not apply");
      } else {
        if (!await compact.count()) {
          const box = await custom.boundingBox();
          if (!await hit(custom)) throw new Error(locale + " " + width + ": Custom clipped (center x=" + Math.round(box.x + box.width / 2) + ")");
          throw new Error("No compact range control");
        }
        if (!await hit(compact)) throw new Error("Native range control is clipped");
        const refresh = compact.locator("../..").getByRole("button").last();
        if (!await hit(refresh)) throw new Error("Refresh is clipped");
        for (const preset of ["hour", "today", "ten-minutes", "week", "month"]) {
          await compact.selectOption(preset);
          if (await compact.inputValue() !== preset) throw new Error("Preset did not remain selected: " + preset);
        }
        await compact.selectOption("custom");
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        const fields = dialog.locator('input[type="text"]');
        await fields.nth(0).fill("2026-08-23 09:00");
        await fields.nth(1).fill("2026-08-23 10:00");
        await dialog.getByRole("button").last().click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => window.compactRangeRequests.some(item => {
          const p = new URLSearchParams(item);
          return Number(p.get("start_ms")) === new Date(2026, 7, 23, 9).getTime() &&
            Number(p.get("end_ms")) === new Date(2026, 7, 23, 10).getTime();
        }));
        // The already active custom range must remain re-openable from the native selector.
        await compact.selectOption("custom");
        await fields.nth(0).focus();
        await fields.nth(0).press("Escape");
        await dialog.waitFor({ state: "hidden" });
        if (!await compact.evaluate(el => el === document.activeElement)) throw new Error("Focus did not return to visible range control");
      }
      results.push([locale, width]);
    }
  }
  return { passed: true, results };
}
