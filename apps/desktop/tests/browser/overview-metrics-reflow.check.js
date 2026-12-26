// Run on the locally built product demo. The data are synthetic.
async page => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const results = [];
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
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
    await cards.first().waitFor();
    check(await cards.count() === 4, "Missing overview metrics");
    for (const [width, expectedColumns] of [[390, 1], [550, 2], [820, 4], [1100, 4]]) {
      await page.setViewportSize({ width, height: 720 });
      await paint();
      const columns = await cards.evaluateAll(items => new Set(items.map(el => el.getBoundingClientRect().left)).size);
      const samples = [];
      for (const card of await cards.all()) {
        await card.scrollIntoViewIfNeeded();
        await paint();
        samples.push(await card.evaluate(el => {
          const help = el.querySelector("button[aria-describedby]");
          const details = el.querySelector("button:not([aria-describedby])");
          const primary = details.firstElementChild.getAttribute("role") === "img"
            ? details.firstElementChild.lastElementChild : details.firstElementChild;
          const bounds = el.getBoundingClientRect(), icon = help.getBoundingClientRect();
          const hit = target => {
            const rect = target.getBoundingClientRect();
            return target.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
          };
          const heading = document.createRange();
          heading.selectNode(el.firstElementChild.firstChild);
          return {
            value: primary.innerText,
            primaryOverflow: primary.scrollWidth - primary.clientWidth,
            headingOverflow: Math.ceil(Math.max(0, ...Array.from(heading.getClientRects(), line => line.right - bounds.right), icon.right - bounds.right)),
            helpWidth: icon.width,
            helpReachable: hit(help),
            detailsReachable: hit(details),
          };
        }));
      }
      check(columns === expectedColumns && samples.every(s => s.value.length && s.primaryOverflow <= 1 && s.headingOverflow <= 1 && s.helpWidth >= 15 && s.helpReachable && s.detailsReachable),
        locale + " " + width + " unreadable/unreachable: " + JSON.stringify({ columns, samples }));

      // The reflowed cards remain normal interactive controls after scrolling.
      const last = cards.last();
      await last.getByRole("button").last().click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      results.push({ locale, width, columns, cards: samples.length });
    }
  }
  return { passed: true, results };
}
