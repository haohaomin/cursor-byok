// Use the desktop product demo over loopback. No provider or remote fixture is involved.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=en-US"; url.hash = "/settings";
  await page.setViewportSize({ width: 1130, height: 1300 });
  await page.goto(url.href);
  const settings = page.getByRole("button", { name: "Display language", exact: true });
  await settings.waitFor();
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (!String(args[0]).includes("/api/overview") || !response.ok) return response;
      const summary = await response.json();
      // The calendar accepts only a complete, aligned year. Mark its last day
      // without invalidating the real demo response or the other overview ranges.
      if (summary.token_usage_granularity === "day" && summary.token_usage_series.length === 365) {
        Object.assign(summary.token_usage_series.at(-1), {
          input_tokens: 1234567, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
        });
      }
      return Response.json(summary);
    };
    location.hash = "/";
  });
  const tip = page.getByRole("tooltip").filter({ hasText: "Token usage: 1,234,567" });
  const hoverLastDay = async () => {
    const chart = page.locator('div[role="img"]').filter({ has: page.locator("canvas") }).last();
    await chart.waitFor(); await chart.scrollIntoViewIfNeeded();
    const b = await chart.boundingBox(), day = await page.evaluate(() => (new Date().getUTCDay() + 6) % 7);
    const w = (b.width - 52 * 3) / 53, h = w / .9;
    await page.mouse.move(b.x + 51 * (w + 3) + w / 2, b.y + day * (h + 3) + h / 2);
    await page.mouse.move(b.x + 52 * (w + 3) + w / 2, b.y + day * (h + 3) + h / 2);
    await tip.waitFor();
  };
  await hoverLastDay();
  await page.waitForTimeout(200);
  if (!await tip.isVisible()) throw new Error("prematurely dismissed while still on the cell");
  const originalFocus = await page.evaluateHandle(() => document.activeElement);
  await page.keyboard.press("Escape"); // Pointer remains on the canvas, not a keyboard trigger.
  await tip.waitFor({ state: "hidden" });
  if (!await page.evaluate(el => document.activeElement === el, originalFocus)) throw new Error("Calendar dismissal moved focus");
  await originalFocus.dispose();
  await hoverLastDay();
  await page.goBack(); // Browser navigation does not first move the pointer off the calendar.
  await settings.waitFor();
  await page.waitForTimeout(500);
  const ghostOnSettings = await tip.isVisible(), ghostBounds = ghostOnSettings ? await tip.boundingBox() : null;
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await refresh.hover();
  const newTip = page.getByRole("tooltip").filter({ hasText: /^Refresh$/ });
  await newTip.waitFor();
  await page.waitForTimeout(200);
  if (!await newTip.isVisible() || await tip.isVisible()) throw new Error("newly active tooltip replaced by old anchor");
  await newTip.hover(); // Pointer is no longer on Refresh, but the popup stays visible.
  await page.waitForTimeout(250);
  if (!await newTip.isVisible()) throw new Error("Pointer could not enter tooltip portal");
  await page.keyboard.press("Escape");
  await newTip.waitFor({ state: "hidden" });
  await refresh.hover(); // Preserve the ordinary trigger Escape case as well.
  await newTip.waitFor();
  await page.keyboard.press("Escape");
  await newTip.waitFor({ state: "hidden" });
  await page.mouse.move(2, 2);
  await page.goForward();
  await hoverLastDay();
  await page.mouse.move(2, 2);
  await tip.waitFor({ state: "hidden" });
  if (ghostOnSettings) throw new Error("Calendar tooltip is still visible on Settings: " + JSON.stringify(ghostBounds));
  return { passed: true, ghostOnSettings, newControlSurvives: true, escapeHidesNewControl: true, escapeHidesCalendarAndHoveredPortal: true, hoverStillWorksAfterForward: true };
}
