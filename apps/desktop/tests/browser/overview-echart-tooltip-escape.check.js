// Exercise ECharts' own HTML tooltip, distinct from the shared React tooltip provider.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  const results = [];
  const chart = page.locator('div[_echarts_instance_]').first();
  const visibleTip = () => chart.evaluate(el => {
    const tooltip = [...el.querySelectorAll("div")].find(div => div.firstChild?.nodeType === Node.TEXT_NODE &&
      div.innerHTML.includes("<br>") && div.innerText.includes("Token 用量："));
    if (!tooltip) return null;
    const css = getComputedStyle(tooltip);
    return css.visibility !== "hidden" && Number(css.opacity) > 0 ? tooltip.innerText : null;
  });
  const hover = async fraction => {
    await chart.locator("canvas").first().waitFor();
    await chart.scrollIntoViewIfNeeded();
    const box = await chart.boundingBox();
    for (let i = 0; i < 3; i++) {
      await page.mouse.move(box.x + box.width * fraction + i, box.y + box.height / 2);
      await page.waitForTimeout(120);
    }
    const shown = await visibleTip();
    if (!shown) throw new Error("No actual chart tooltip to dismiss");
    return shown;
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [820, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url.href); await page.reload();
    // Keep keyboard focus outside the hovered chart, as in ordinary pointer exploration.
    const trigger = width === 1100
      ? page.getByRole("button", { name: "自定义", exact: true })
      : page.getByRole("combobox", { name: "概览时间范围", exact: true });
    await trigger.focus();
    const before = await hover(0.45);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600); // includes ECharts' hide delay/transition
    if (await visibleTip()) throw new Error(width + "px Escape left the ECharts tooltip visible: " + before);
    if (!await trigger.evaluate(el => el === document.activeElement) || !await chart.evaluate(el => el.matches(":hover")))
      throw new Error("Dismissal moved focus or required mouse movement");
    // New pointer movement over another bucket should still open the chart tooltip.
    const reopened = await hover(0.65);
    await page.keyboard.press("Escape"); await page.waitForTimeout(600);
    if (await visibleTip()) throw new Error("Reopened tooltip could not be dismissed");
    results.push({ width, before, reopened, focusPreserved: true });
  }
  return { passed: true, results };
}
