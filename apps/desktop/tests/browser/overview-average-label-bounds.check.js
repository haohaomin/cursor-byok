// Measure glyph bounds from real Chromium Canvas rendering of the local product demo.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const results = [];
  for (const [locale, width] of [["zh-CN", 820], ["en-US", 1100]]) {
    for (const [name, totals] of [["single", [38]], ["equal", [38, 38, 0]], ["mixed", [10, 80, 0]], ["empty", [0, 0, 0]]]) {
      await page.setViewportSize({ width, height: 900 });
      url.search = "?locale=" + locale; url.hash = "/settings";
      await page.goto(url.href); await page.reload();
      await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
      await page.evaluate(({ totals, label }) => {
        window.averageLabelBounds = [];
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(text, x, y, ...rest) {
          if (String(text) === label && this.canvas.closest('[_echarts_instance_]')) {
            const matrix = this.getTransform(), point = matrix.transformPoint(new DOMPoint(x, y)), glyph = this.measureText(text);
            window.averageLabelBounds.push({
              left: point.x - glyph.actualBoundingBoxLeft * matrix.a,
              right: point.x + glyph.actualBoundingBoxRight * matrix.a,
              top: point.y - glyph.actualBoundingBoxAscent * matrix.d,
              bottom: point.y + glyph.actualBoundingBoxDescent * matrix.d,
              canvasWidth: this.canvas.width, canvasHeight: this.canvas.height,
            });
          }
          return fillText.call(this, text, x, y, ...rest);
        };
        const original = window.fetch;
        window.fetch = async (...args) => {
          const response = await original(...args);
          if (!String(args[0]).includes("/api/overview") || !response.ok) return response;
          const data = await response.json();
          data.token_usage_granularity = "day";
          data.token_usage_series = totals.map((n, index) => ({
            bucket_start_ms: Date.UTC(2026, 11, 8 + index), input_tokens: n,
            output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
          }));
          return Response.json(data);
        };
        location.hash = "/";
      }, { totals, label: locale === "zh-CN" ? "平均" : "Average" });
      const chart = page.locator('div[_echarts_instance_]').first();
      await chart.locator("canvas").first().waitFor();
      await chart.scrollIntoViewIfNeeded();
      const box = await chart.boundingBox();
      await page.mouse.move(box.x - 10, box.y - 10); await page.waitForTimeout(100);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForFunction(() => window.averageLabelBounds.length > 0);
      const label = await page.evaluate(() => window.averageLabelBounds.at(-1));
      if (label.left < -.5 || label.right > label.canvasWidth + .5 || label.top < -.5 || label.bottom > label.canvasHeight + .5)
        throw new Error(locale + " " + width + " " + name + ": average label glyphs outside canvas " + JSON.stringify(label));
      results.push({ locale, width, name, ...label });
    }
  }
  return { passed: true, results };
}
