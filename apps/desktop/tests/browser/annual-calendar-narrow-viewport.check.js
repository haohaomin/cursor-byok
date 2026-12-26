// Exercise the real annual heatmap on the locally built product demo.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  url.search = "?locale=zh-CN"; url.hash = "/";
  await page.setViewportSize({ width: 1100, height: 1100 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(url.href);
  const region = page.getByRole("region", { name: "过去一年的 Token 用量", exact: true });
  const chart = region.getByRole("img");
  const slider = region.getByRole("slider");
  const marker = region.locator('span[aria-hidden="true"][style*="width"]');
  const state = () => region.evaluate(el => {
    const img = el.querySelector('[role="img"]');
    const mark = el.querySelector('span[aria-hidden="true"][style*="width"]');
    const scroller = img.parentElement, mb = mark.getBoundingClientRect(), sb = scroller.getBoundingClientRect();
    return {
      viewWidth: scroller.clientWidth, canvasWidth: img.clientWidth, scrollWidth: scroller.scrollWidth,
      scrollLeft: scroller.scrollLeft, markWidth: mb.width, markHeight: mb.height,
      markVisible: mb.left >= sb.left - 1 && mb.right <= sb.right + 1,
    };
  });
  const paint = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  const results = [];
  const tooltip = page.getByRole("tooltip").filter({ hasText: "Token 用量：" });
  await slider.waitFor();
  const hoverSelected = async () => {
    await chart.locator("canvas").first().waitFor();
    const box = await marker.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await tooltip.waitFor();
    const tip = await tooltip.innerText();
    const readout = await slider.getAttribute("aria-valuetext");
    if (!tip.includes(readout.split(" UTC · ")[1])) throw new Error("Pointer and keyboard readouts disagree: " + tip + " / " + readout);
    return tip;
  };
  for (const width of [390, 550, 820, 1100]) {
    await page.setViewportSize({ width, height: 720 });
    await slider.scrollIntoViewIfNeeded(); await slider.focus();
    await slider.press("End"); await marker.waitFor(); await paint();
    const newest = await state();
    if (newest.markWidth < 6 || newest.markHeight < 6 || !newest.markVisible ||
      (width < 820 && !(newest.canvasWidth > newest.viewWidth && newest.scrollLeft > 0)) ||
      (width >= 820 && (newest.canvasWidth !== newest.viewWidth || newest.scrollLeft !== 0))) {
      throw new Error(width + "px newest date is clipped or collapsed: " + JSON.stringify(newest));
    }
    const newestTip = await hoverSelected();
    await page.mouse.move(0, 0); await tooltip.waitFor({state:"hidden"});
    await slider.press("Home"); await paint();
    const oldest = await state();
    if (!oldest.markVisible || oldest.markWidth < 6 || oldest.scrollLeft !== 0) {
      throw new Error(width + "px oldest date is clipped: " + JSON.stringify(oldest));
    }
    const oldestTip = await hoverSelected();
    if (newestTip === oldestTip || await slider.inputValue() !== "0" ||
      !await slider.evaluate(el => document.activeElement === el)) {
      throw new Error("Pointer hover did not preserve the slider's selected date and keyboard focus");
    }
    await page.mouse.move(0, 0); await tooltip.waitFor({state:"hidden"});
    // When navigating dates in the same week after manually scrolling, the selected date is still revealed.
    if (width < 820) {
      await chart.evaluate(el => { el.parentElement.scrollLeft = el.parentElement.scrollWidth; });
      await slider.press("ArrowRight"); await paint();
      const nextDay = await state();
      if (!nextDay.markVisible || nextDay.scrollLeft !== 0) throw new Error("Adjacent date remained outside the scrolled viewport");
    }
    results.push({ width, newest, oldest, newestTip, oldestTip });
  }
  return { passed: true, results };
}
