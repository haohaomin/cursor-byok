// Run against the locally built product demo. All model usage is synthetic.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const results = [];
  const paint = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const [locale, language] of [["zh-CN", "简体中文"], ["en-US", "English"], ["pt-BR", "Português (Brasil)"], ["ru-RU", "Русский"]]) {
    await page.setViewportSize({ width: 1100, height: 1100 });
    url.search = "?locale=zh-CN"; url.hash = "/settings";
    await page.goto(url.href); await page.reload();
    await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
    if (locale !== "zh-CN") {
      await page.getByRole("button", { name: "界面语言", exact: true }).click();
      await page.getByRole("option", { name: language, exact: true }).click();
    }
    await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
    await page.evaluate(() => location.hash = "/");
    const cards = page.locator("article").filter({ has: page.locator("button[aria-describedby]") });
    // Open at a wide size first so the dialog can be tested independently of the overview toolbar and cards.
    for (const metric of [0, 2, 3]) {
      await page.setViewportSize({ width: 1100, height: 900 });
      await cards.nth(metric).getByRole("button").last().click();
      const dialog = page.getByRole("dialog");
      const row = dialog.locator("article").first();
      await row.waitFor();
      const expected = await row.locator("dl dt, dl dd").allTextContents();
      for (const width of [390, 550, 820, 1100, 320]) {
        await page.setViewportSize({ width, height: 720 }); await paint();
        const sample = await row.evaluate(el => {
          const pairs = [...el.querySelector("dl").children];
          const fields = pairs.flatMap(pair => [...pair.children].map(field => {
            const rect = field.getBoundingClientRect(), text = document.createRange();
            text.selectNodeContents(field);
            const outside = Math.ceil(Math.max(0, ...Array.from(text.getClientRects(), line =>
              Math.max(line.right - rect.right, rect.left - line.left))));
            return { text: field.textContent, title: field.title, overflow: field.scrollWidth - field.clientWidth, outside };
          }));
          return { columns: new Set(pairs.map(p => p.getBoundingClientRect().left)).size, fields };
        });
        if (sample.fields.length !== expected.length || sample.fields.some((field, i) =>
          field.text !== expected[i] || field.text !== field.title || field.overflow > 1 || field.outside > 1)) {
          throw new Error(locale + " " + width + " metric#" + metric + ": field clipped or changed " + JSON.stringify(sample));
        }
        if ((width === 390 && sample.columns !== 2) || (width === 320 && sample.columns !== 1) ||
          (width >= 820 && sample.columns !== 4)) throw new Error("Unexpected number of metric columns: " + JSON.stringify(sample));
        results.push({ locale, metric, width, columns: sample.columns, fields: sample.fields.length });
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
  }
  return { passed: true, results };
}
