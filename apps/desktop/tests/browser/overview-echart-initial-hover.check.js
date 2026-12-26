// Run against the built local product demo with synthetic data.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  await page.addInitScript(() => {
    window.meanLabelPaints = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
      if (this.canvas.closest('[_echarts_instance_]')?.getBoundingClientRect().height > 140 &&
        ["平均", "Average"].includes(String(text))) window.meanLabelPaints.push(String(text));
      return fillText.call(this, text, ...args);
    };
  });
  const results = [];
  const chart = page.locator('div[_echarts_instance_]').first();
  const readTooltip = () => chart.evaluate(el => {
    const tooltip = [...el.querySelectorAll("div")].find(div => div.firstChild?.nodeType === Node.TEXT_NODE &&
      div.innerHTML.includes("<br>") && /Token (用量|usage)/i.test(div.innerText));
    if (!tooltip) return null;
    const css = getComputedStyle(tooltip);
    return css.visibility !== "hidden" && Number(css.opacity) > 0 ? tooltip.innerText : null;
  });
  for (const reducedMotion of ["reduce", "no-preference"]) {
    await page.emulateMedia({ reducedMotion });
    for (const locale of ["zh-CN", "en-US"]) {
      url.search = "?locale=" + locale; url.hash = "/";
      for (const width of [820, 1100]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url.href); await page.reload();
        await chart.locator("canvas").first().waitFor();
        await chart.scrollIntoViewIfNeeded();
        await page.waitForTimeout(450);
        const box = await chart.boundingBox();
        await page.mouse.move(box.x - 10, box.y - 10);
        await page.waitForTimeout(250);
        await page.evaluate(() => { window.meanLabelPaints = []; });
        const first = await readTooltip();
        if (first) throw new Error("Tooltip unexpectedly visible before any hover");
        // A single trusted pointer move into a bucket, then hold still. A second
        // mousemove must not be necessary just because the average decoration appears.
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(350);
        const shown = await readTooltip();
        if (!shown) throw new Error(locale + " " + width + ": initial stationary hover lost the tooltip");
        if (!(await page.evaluate(() => window.meanLabelPaints.length))) throw new Error("Hover did not paint the average decoration");
        await page.waitForTimeout(500);
        if (await readTooltip() !== shown) throw new Error("Tooltip did not remain stable on the same bucket");
        await page.evaluate(() => { window.meanLabelPaints = []; });
        await page.mouse.move(box.x - 10, box.y - 10);
        await page.waitForTimeout(350);
        if (await readTooltip()) throw new Error("Mouse leave no longer hides the tooltip");
        if ((await page.evaluate(() => window.meanLabelPaints.length))) throw new Error("Mouse leave still paints the average decoration");
        await page.mouse.move(box.x + box.width * .65, box.y + box.height / 2);
        await page.waitForTimeout(350);
        if (!await readTooltip()) throw new Error("A later stationary reentry lost the tooltip");
        results.push({ locale, width, reducedMotion, firstHover: shown, averageVisibleOnHover: true, mouseLeave: true, reentry: true });
      }
    }
  }
  return { passed: true, results };
}
