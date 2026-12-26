// Only the existing synthetic Calls fixture; no native or provider operations.
async page => {
  const samples = [];
  const headers = [];
  const audits = [];
  const widths = [820, 480, 390, 320];
  const locales = ["zh-CN", "en-US", "ru-RU"];
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const check = (value, message) => { if (!value) throw new Error(message); };
  for (const locale of locales) {
    const fixture = new URL("/__byok-api__/tests/browser/aliases.html", page.url());
    fixture.searchParams.set("locale", locale);
    fixture.hash = "/calls";
    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto(fixture.href, { timeout: 60000 });
    await page.locator('html[lang="' + locale + '"]').waitFor({ state: "attached", timeout: 60000 });
    const viewport = page.locator('[class*="tableViewport"]').filter({ has: page.getByRole("table") });
    const first = viewport.locator("tbody tr").first();
    await first.waitFor({ timeout: 60000 });
    const eye = first.locator("td").last().getByRole("button");
    await eye.waitFor();

    // Audit subsequent management calls and clicks. The real application uses
    // synthetic demo responses; do not activate the eye or any real bridge.
    await page.evaluate(() => {
      const previous = window.fetch;
      const audit = { writes: 0, clicks: 0 };
      window.callsNarrowAudit = audit;
      document.addEventListener("click", () => { audit.clicks++; }, true);
      window.fetch = async (input, init) => {
        const method = init?.method || (input instanceof Request ? input.method : "GET");
        if (method !== "GET") {
          audit.writes++;
          return Response.json({ message: "Unexpected synthetic mutation" }, { status: 400 });
        }
        return previous(input, init);
      };
    });

    const sampleRow = () => viewport.evaluate(async element => {
      const row = element.querySelector("tbody tr");
      const cells = [...row.cells];
      const action = cells.at(-1);
      const button = action.querySelector("button");
      const results = [];
      element.scrollTop = 0;
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        element.scrollLeft = (element.scrollWidth - element.clientWidth) * fraction;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const region = element.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        const y = rowBox.top + rowBox.height / 2;
        let dataPixels = 0, actionPixels = 0;
        const visibleColumns = new Set();
        for (let x = Math.ceil(region.left) + 1; x < Math.floor(region.right) - 1; x++) {
          const cell = document.elementFromPoint(x, y)?.closest("td");
          const index = cells.indexOf(cell);
          if (index === cells.length - 1) actionPixels++;
          else if (index >= 0) { dataPixels++; visibleColumns.add(index); }
        }
        const b = button.getBoundingClientRect();
        const buttonHit = button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
        results.push({ fraction, scrollLeft: element.scrollLeft, width: element.clientWidth,
          dataPixels, actionPixels, buttonHit, visibleColumns: [...visibleColumns] });
      }
      return results;
    });
    const verify = (results, narrow) => {
      const beforeEnd = results.slice(0, -1);
      const end = results.at(-1);
      return beforeEnd.every(s => s.dataPixels > 0 && (narrow ? s.actionPixels === 0 && !s.buttonHit : s.actionPixels > 0 && s.buttonHit))
        && end.actionPixels > 0 && end.buttonHit
        && (narrow || end.dataPixels > 0)
        && new Set(beforeEnd.flatMap(s => s.visibleColumns)).size >= 3;
    };

    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await frames();
      const results = await sampleRow();
      const narrow = width <= 390;
      const beforeEnd = verify(results, narrow);
      // At the right edge the eye remains focusable and pointer-reachable.
      await eye.focus();
      const focused = await eye.evaluate(button => button === document.activeElement
        && button.contains(document.elementFromPoint(
          button.getBoundingClientRect().left + button.getBoundingClientRect().width / 2,
          button.getBoundingClientRect().top + button.getBoundingClientRect().height / 2)));

      // A real horizontal wheel event in the narrow table still moves columns.
      await viewport.evaluate(el => { el.scrollLeft = 0; el.scrollTop = 0; });
      await frames();
      check(await viewport.evaluate(el => el.scrollLeft) === 0, "Wheel test must start at the left edge");
      const view = await viewport.boundingBox();
      const row = await first.boundingBox();
      await page.mouse.move(view.x + view.width / 3, row.y + row.height / 2);
      await page.mouse.wheel(200, 0);
      await page.waitForFunction(() => document.querySelector('[class*="tableViewport"]')?.scrollLeft > 0);
      const wheelX = await viewport.evaluate(el => el.scrollLeft);
      samples.push({ locale, width, beforeEnd, focused, wheelX, results });
    }

    // Retain the vertically pinned header even when horizontal pinning is off.
    await page.setViewportSize({ width: 320, height: 558 });
    await frames();
    const header = await viewport.evaluate(async el => {
      el.scrollLeft = el.scrollWidth;
      el.scrollTop = Math.min(100, el.scrollHeight - el.clientHeight);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { top: el.scrollTop, offset: el.querySelector("thead th:last-child").getBoundingClientRect().top - el.getBoundingClientRect().top };
    });
    check(header.top > 0 && Math.abs(header.offset) <= 1, "The action header must still stick vertically: " + JSON.stringify(header));
    headers.push({ locale, ...header });

    if (locale === "zh-CN") {
      // The window stays desktop-sized while only the table parent is narrowed.
      // Restore the parent and ensure the original sticky layout comes back.
      await page.setViewportSize({ width: 820, height: 900 });
      await viewport.evaluate(el => { el.closest('[class*="tableRegion"]').style.width = "110px"; });
      await frames();
      const reduced = await sampleRow();
      await viewport.evaluate(el => { el.closest('[class*="tableRegion"]').style.removeProperty("width"); });
      await frames();
      const restored = await sampleRow();
      samples.push({ locale, embedded: true, width: 820, reduced, restored,
        passed: reduced[0].width < 144 && restored[0].width > 144 && verify(reduced, true) && verify(restored, false) });
    }
    const audit = await page.evaluate(() => window.callsNarrowAudit);
    check(audit.writes === 0 && audit.clicks === 0, "Unexpected fixture mutation or action");
    audits.push({ locale, ...audit });
  }

  const invalid = samples.filter(s => s.embedded ? !s.passed : !s.beforeEnd || !s.focused || s.wheelX <= 0);
  if (invalid.length) throw new Error("Calls data is masked by the pinned action or its button is unreachable: " + JSON.stringify(invalid));
  return { passed: true, samples, headers, audits };
}
